import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { isRecord, jsonResponse, optionsResponse, type SupabaseLike } from "../_shared/cors.ts";
import { clientIp, createRateLimiter, readJsonBody } from "../_shared/http.ts";
import { hashToken, resolveCaller, type ResolvedPerson } from "../_shared/topscore.ts";
import { normalizeTeamRole, runRoleSync } from "../_shared/roles.ts";

// Consolidated identity/capabilities call (plan §7.5).
//
// Collapses `user-capabilities` + `sync-my-roles` + profile into one request.
// Role probes only run when `role_sync_state.synced_at` is older than 24 h
// (or when the caller forces a login-time refresh), and they run with bounded
// concurrency inside `_shared/roles.ts`. Existing `user-capabilities` and
// `sync-my-roles` stay deployed unchanged for older clients.

const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

const ROLE_SYNC_TTL_MS = 24 * 60 * 60 * 1000;
const PERSON_CACHE_TTL_MS = 60 * 1000;
const MAX_PERSON_CACHE = 500;

interface CachedPerson {
  person: ResolvedPerson;
  expiresAt: number;
}

const personCache = new Map<string, CachedPerson>();
const syncInFlight = new Map<string, Promise<RoleSyncOutcome>>();
const rateLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 60 });

interface RoleSyncOutcome {
  ok: boolean;
  syncedAt: string | null;
  error?: string;
}

async function cachedResolveCaller(token: string): Promise<ResolvedPerson | null> {
  const key = await hashToken(token);
  const now = Date.now();
  const cached = personCache.get(key);
  if (cached && cached.expiresAt > now) return cached.person;
  const person = await resolveCaller(token, 1);
  if (!person) return null;
  if (personCache.size >= MAX_PERSON_CACHE) {
    for (const [k, v] of personCache) {
      if (v.expiresAt <= now) personCache.delete(k);
    }
    while (personCache.size >= MAX_PERSON_CACHE) {
      const oldest = personCache.keys().next().value;
      if (oldest === undefined) break;
      personCache.delete(oldest);
    }
  }
  personCache.set(key, { person, expiresAt: now + PERSON_CACHE_TTL_MS });
  return person;
}

async function syncRolesOnce(
  supabase: SupabaseLike,
  personId: string,
  token: string,
): Promise<RoleSyncOutcome> {
  const existing = syncInFlight.get(personId);
  if (existing) return existing;
  const work = (async (): Promise<RoleSyncOutcome> => {
    const nowIso = new Date().toISOString();
    try {
      await runRoleSync(supabase, personId, token);
      const { error } = await supabase
        .from("role_sync_state")
        .upsert(
          { topscore_person_id: personId, synced_at: nowIso, last_error: null },
          { onConflict: "topscore_person_id" },
        );
      if (error) console.error("me-bootstrap role_sync_state upsert error:", error.message);
      return { ok: true, syncedAt: nowIso };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error("me-bootstrap role sync failed:", message);
      await supabase
        .from("role_sync_state")
        .update({ last_error: message.slice(0, 500) })
        .eq("topscore_person_id", personId)
        .then(() => {}, () => {});
      return { ok: false, syncedAt: null, error: "Role sync failed" };
    }
  })();
  syncInFlight.set(personId, work);
  try {
    return await work;
  } finally {
    syncInFlight.delete(personId);
  }
}

serve(async (req) => {
  if (req.method === "OPTIONS") return optionsResponse();
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);

  try {
    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      return jsonResponse({ error: "Function is not configured" }, 500);
    }
    if (rateLimiter.isLimited(clientIp(req))) {
      return jsonResponse({ error: "Rate limit exceeded" }, 429);
    }

    const parsed = await readJsonBody(req);
    if (!parsed.ok) return parsed.response;
    const body = parsed.body;
    if (!isRecord(body)) return jsonResponse({ error: "Expected a JSON object" }, 400);

    const token = typeof body.topscoreToken === "string" ? body.topscoreToken : "";
    if (!token) return jsonResponse({ error: "Missing topscoreToken" }, 400);

    const caller = await cachedResolveCaller(token);
    if (!caller) return jsonResponse({ error: "Invalid TopScore token" }, 401);

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
    const personId = caller.personId;
    const now = Date.now();

    const { data: syncRow } = await supabase
      .from("role_sync_state")
      .select("synced_at, last_error")
      .eq("topscore_person_id", personId)
      .maybeSingle();

    let syncedAtIso: string | null =
      typeof (syncRow as { synced_at?: unknown } | null)?.synced_at === "string"
        ? ((syncRow as { synced_at: string }).synced_at)
        : null;
    const syncedAtMs = syncedAtIso ? Date.parse(syncedAtIso) : NaN;
    const force = body.forceRoleSync === true;
    let roleSyncFresh = Number.isFinite(syncedAtMs) && now - syncedAtMs < ROLE_SYNC_TTL_MS;
    let roleSyncError: string | undefined;

    if (force || !roleSyncFresh) {
      const outcome = await syncRolesOnce(supabase, personId, token);
      if (outcome.ok && outcome.syncedAt) {
        syncedAtIso = outcome.syncedAt;
        roleSyncFresh = true;
      } else {
        roleSyncError = outcome.error;
        // If the previous sync is still within TTL (forced refresh failed),
        // keep reporting it as fresh so the client doesn't spin.
        roleSyncFresh = Number.isFinite(syncedAtMs) && now - syncedAtMs < ROLE_SYNC_TTL_MS;
      }
    }

    const [{ data: roleRow }, { data: memberships }] = await Promise.all([
      supabase
        .from("app_roles")
        .select("is_org_admin, is_coordinator")
        .eq("topscore_person_id", personId)
        .maybeSingle(),
      supabase
        .from("team_members")
        .select("role, teams!inner(topscore_id)")
        .eq("topscore_person_id", personId),
    ]);

    const teamRoles: Record<string, string> = {};
    for (const row of memberships ?? []) {
      const related = (row as { teams?: unknown }).teams;
      const team = Array.isArray(related) ? related[0] : related;
      const topscoreId = (team as { topscore_id?: unknown } | null | undefined)?.topscore_id;
      const role = normalizeTeamRole((row as { role?: unknown }).role);
      if (typeof topscoreId === "string" && topscoreId.length > 0 && role) {
        teamRoles[topscoreId] = role;
      }
    }

    const response: Record<string, unknown> = {
      personId,
      person: caller.raw,
      capabilities: {
        is_org_admin: (roleRow as { is_org_admin?: unknown } | null)?.is_org_admin === true,
        is_coordinator: (roleRow as { is_coordinator?: unknown } | null)?.is_coordinator === true,
        can_edit_site: caller.canEditSite,
        team_roles: teamRoles,
      },
      rolesSyncedAt: syncedAtIso,
      roleSyncFresh,
    };
    if (roleSyncError) response.roleSyncError = roleSyncError;
    return jsonResponse(response);
  } catch (err) {
    console.error("me-bootstrap error:", err instanceof Error ? err.message : String(err));
    return jsonResponse({ error: "Internal server error" }, 500);
  }
});
