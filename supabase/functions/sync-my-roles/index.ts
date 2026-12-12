import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

// Self-seeds the caller's own rows in `team_members` and `app_roles` from the
// caller's own TopScore token. Called once per login (best effort) so regular
// users never need a staff member to seed them.
//
// Why this works:
//   * `GET /api/teams?person_id=<me>&registration_role=<role>` filters teams
//     by the caller's registration role for that team. Verified live
//     2026-12-10: the filter is enforced server-side (0 vs 23 rows for a
//     non-player vs player) and returns the matching teams. The role is NOT
//     echoed back, so each role must be probed separately; the filter values
//     are the TopScore role vocabulary with spaces ("assistant coach").
//   * `/api/registrations` is 403 for regular users and (presumably) 200 for
//     coordinators/admins, so one call acts as a weak-but-useful oracle for
//     league authority ("registrationsProbe"). It is fail-closed: only a 200
//     upgrades authority, never a 403.
//   * `/api/persons/me` returns no role/permission fields at all, and
//     `is_desktop_edit_enabled` only means "may edit site content", so it is
//     never used here.
//
// Write policy:
//   * `team_members`: rows for THIS caller only. Rows whose role is managed
//     here (captain/coach/assistant_coach/admin) are upserted from the probe,
//     and stale managed-role rows are deleted — but only when every probe
//     succeeded. If any probe fails, no deletions happen.
//   * `app_roles`: rows seeded here carry source = 'api-seed'. Operator-created
//     rows (source = 'manual') are never modified — manual grants win over the
//     probe, in both directions. api-seed rows are refreshed on every login
//     (and may be revoked when the probes say the caller no longer holds the
//     role).
//   * `coordinator` grants come from `registration_role=coordinator`,
//     `registration_role=admin` (an admin outranks coordinator), or the
//     registrations oracle returning 200. `admin` additionally sets
//     is_org_admin, per the product decision that TopScore's "admin"
//     registration role maps to org-admin authority.

const TOPSCORE_BASE_URL = Deno.env.get("EXPO_PUBLIC_TOPSCORE_BASE_URL") ?? "https://pada.usetopscore.com";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

const REQUEST_DELAY_MS = 150;
const MAX_PAGES = 5;

// Roles we probe, and the team_members role we store for each (normalized).
// "coordinator" is probed for app_roles only, not stored on team_members.
const TEAM_ROLE_PROBES: Array<{ filter: string; stored: string }> = [
  { filter: "captain", stored: "captain" },
  { filter: "coach", stored: "coach" },
  { filter: "assistant coach", stored: "assistant_coach" },
  { filter: "admin", stored: "admin" },
];
const MANAGED_MEMBER_ROLES = new Set(TEAM_ROLE_PROBES.map((r) => r.stored));
const ROLE_PRIORITY: Record<string, number> = { captain: 0, admin: 1, coach: 2, assistant_coach: 3 };
const COORDINATOR_PROBE = "coordinator";
const ADMIN_PROBE = "admin";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface TsResult {
  status: number;
  body: Record<string, unknown> | null;
}

async function tsGet(path: string, token: string): Promise<TsResult> {
  await sleep(REQUEST_DELAY_MS);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(`${TOPSCORE_BASE_URL}${path}`, {
        headers: { "User-Agent": "Pada.org Mobile App/1.0", Authorization: `Bearer ${token}` },
      });
      if (res.status === 429) {
        const retryAfter = Number(res.headers.get("retry-after") ?? "5");
        await sleep((Number.isFinite(retryAfter) ? retryAfter : 5) * 1000);
        continue;
      }
      let body: Record<string, unknown> | null = null;
      try {
        body = await res.json();
      } catch {
        body = null;
      }
      return { status: res.status, body };
    } catch (err) {
      console.error(`sync-my-roles: GET ${path} failed:`, err);
      if (attempt === 2) return { status: 0, body: null };
    }
  }
  return { status: 0, body: null };
}

function rowsOf(res: TsResult): Array<Record<string, unknown>> {
  const result = res.body?.result;
  return Array.isArray(result) ? (result as Array<Record<string, unknown>>) : [];
}

async function fetchAllPages(path: string, token: string): Promise<{ ok: boolean; rows: Array<Record<string, unknown>> }> {
  const rows: Array<Record<string, unknown>> = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const sep = path.includes("?") ? "&" : "?";
    const res = await tsGet(`${path}${sep}per_page=100&page=${page}`, token);
    if (res.status !== 200) return { ok: false, rows };
    const batch = rowsOf(res);
    rows.push(...batch);
    if (batch.length < 100) return { ok: true, rows };
  }
  return { ok: true, rows };
}

async function resolveCaller(token: string): Promise<string | null> {
  const res = await tsGet("/api/persons/me", token);
  if (res.status !== 200) return null;
  const raw = res.body?.result;
  const person = Array.isArray(raw) ? raw[0] : raw;
  const id = (person as Record<string, unknown> | undefined)?.person_id ??
    (person as Record<string, unknown> | undefined)?.id;
  if (id === undefined || id === null || id === "") return null;
  return String(id);
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  try {
    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      return jsonResponse({ error: "Function is not configured" }, 500);
    }

    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON body" }, 400);
    }
    const token = typeof body.topscoreToken === "string" ? body.topscoreToken : "";
    if (!token) return jsonResponse({ error: "Missing topscoreToken" }, 400);

    const personId = await resolveCaller(token);
    if (!personId) return jsonResponse({ error: "Invalid TopScore token" }, 401);

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

    // 1) Base team list — also used to upsert the teams mirror.
    const base = await fetchAllPages(`/api/teams?person_id=${encodeURIComponent(personId)}`, token);
    if (!base.ok) {
      return jsonResponse({ error: "TopScore teams lookup failed; nothing was changed" }, 502);
    }
    const teamsByTopscoreId = new Map<string, { name: string; division: string | null }>();
    for (const row of base.rows) {
      if (row.id === undefined || row.id === null) continue;
      const id = String(row.id);
      teamsByTopscoreId.set(id, {
        name: typeof row.name === "string" && row.name.trim() ? row.name : `Team ${id}`,
        division: typeof row.division_name === "string" ? row.division_name : null,
      });
    }

    // 2) Role probes. Each role is a separate filter; a failure anywhere
    //    disables destructive sync (deletes and downgrades), not upgrades we
    //    can still prove.
    let probesOk = true;
    const roleTeamIds: Record<string, Set<string>> = {};
    for (const { filter, stored } of [...TEAM_ROLE_PROBES, { filter: COORDINATOR_PROBE, stored: "coordinator" }]) {
      const res = await fetchAllPages(
        `/api/teams?person_id=${encodeURIComponent(personId)}&registration_role=${encodeURIComponent(filter)}`,
        token,
      );
      if (!res.ok) {
        probesOk = false;
        roleTeamIds[stored] = new Set();
        continue;
      }
      roleTeamIds[stored] = new Set(
        res.rows
          .map((row) => (row.id === undefined || row.id === null ? null : String(row.id)))
          .filter((id): id is string => id !== null),
      );
    }

    // 3) Weak registrations oracle: a coordinator/admin token reads
    //    /api/registrations (200); everyone else gets 403. Only used to
    //    *grant* coordinator, never to revoke on its own.
    let registrationsProbe: "granted" | "denied" | "unknown" = "unknown";
    const gamesRes = await tsGet(`/api/games?person_id=${encodeURIComponent(personId)}&per_page=1`, token);
    const firstGame = rowsOf(gamesRes)[0];
    const probeEventId = firstGame?.event_id;
    if (probeEventId !== undefined && probeEventId !== null) {
      const regRes = await tsGet(
        `/api/registrations?event_id=${encodeURIComponent(String(probeEventId))}&per_page=1`,
        token,
      );
      if (regRes.status === 200) registrationsProbe = "granted";
      else if (regRes.status === 403) registrationsProbe = "denied";
    }

    // 4) Upsert teams + this caller's team_members rows.
    const topscoreIds = [...teamsByTopscoreId.keys()];
    const teamIdByTopscoreId = new Map<string, string>();
    if (topscoreIds.length > 0) {
      const { error: teamsError } = await supabase.from("teams").upsert(
        topscoreIds.map((topscoreId) => ({
          topscore_id: topscoreId,
          name: teamsByTopscoreId.get(topscoreId)?.name ?? `Team ${topscoreId}`,
          division: teamsByTopscoreId.get(topscoreId)?.division ?? null,
        })),
        { onConflict: "topscore_id" },
      );
      if (teamsError) throw new Error(`Failed to upsert teams: ${teamsError.message}`);

      const { data: savedTeams, error: readError } = await supabase
        .from("teams")
        .select("id, topscore_id")
        .in("topscore_id", topscoreIds);
      if (readError) throw new Error(`Failed to read teams: ${readError.message}`);
      for (const team of savedTeams ?? []) {
        teamIdByTopscoreId.set(String(team.topscore_id), String(team.id));
      }
    }

    // Caller's desired managed-role membership: one row per team, highest
    // priority role wins when the same team shows up under several filters.
    const desired = new Map<string, string>(); // internal team id -> stored role
    const desiredPriority = new Map<string, number>();
    for (const { stored } of TEAM_ROLE_PROBES) {
      for (const topscoreId of roleTeamIds[stored] ?? []) {
        const internalId = teamIdByTopscoreId.get(topscoreId);
        if (!internalId) continue;
        const priority = ROLE_PRIORITY[stored] ?? 99;
        if (priority < (desiredPriority.get(internalId) ?? 99)) {
          desired.set(internalId, stored);
          desiredPriority.set(internalId, priority);
        }
      }
    }

    let membersUpserted = 0;
    if (desired.size > 0) {
      const rows = [...desired.entries()].map(([team_id, role]) => ({
        team_id,
        topscore_person_id: personId,
        role,
      }));
      const { error: upsertError } = await supabase
        .from("team_members")
        .upsert(rows, { onConflict: "team_id,topscore_person_id" });
      if (upsertError) throw new Error(`Failed to upsert team members: ${upsertError.message}`);
      membersUpserted = rows.length;
    }

    let membersRemoved = 0;
    if (probesOk) {
      const { data: existingRows, error: readError } = await supabase
        .from("team_members")
        .select("id, role, teams!inner(topscore_id)")
        .eq("topscore_person_id", personId);
      if (readError) throw new Error(`Failed to read team members: ${readError.message}`);
      const staleIds = (existingRows ?? [])
        .filter((row) => MANAGED_MEMBER_ROLES.has(String((row as { role?: unknown }).role ?? "")))
        .filter((row) => {
          const related = (row as { teams?: unknown }).teams;
          const team = Array.isArray(related) ? related[0] : related;
          const topscoreId = String((team as { topscore_id?: unknown } | undefined)?.topscore_id ?? "");
          return !desired.has(teamIdByTopscoreId.get(topscoreId) ?? "");
        })
        .map((row) => (row as { id: string }).id);
      if (staleIds.length > 0) {
        const { error: deleteError } = await supabase.from("team_members").delete().in("id", staleIds);
        if (deleteError) throw new Error(`Failed to prune stale memberships: ${deleteError.message}`);
        membersRemoved = staleIds.length;
      }
    }

    // 5) app_roles: seed or refresh api-seed rows from the probes; never touch
    //    manual rows. Coordinator: coordinator probe, admin probe, or the
    //    registrations oracle saying 200. Org admin: admin probe only.
    const adminCount = roleTeamIds[ADMIN_PROBE]?.size ?? 0;
    const coordinatorCount = roleTeamIds[COORDINATOR_PROBE]?.size ?? 0;
    const wantCoordinator = coordinatorCount > 0 || adminCount > 0 || registrationsProbe === "granted";
    const wantOrgAdmin = adminCount > 0;

    const { data: existingRole, error: roleReadError } = await supabase
      .from("app_roles")
      .select("topscore_person_id, is_org_admin, is_coordinator, source")
      .eq("topscore_person_id", personId)
      .maybeSingle();
    if (roleReadError) throw new Error(`Failed to read app_roles: ${roleReadError.message}`);

    let appRolesAction: "unchanged" | "seeded" | "refreshed" | "manual-kept" | "skipped-probe-failure" = "unchanged";
    const source = (existingRole as { source?: string } | null)?.source ?? (existingRole ? "manual" : undefined);

    if (existingRole && source !== "api-seed") {
      appRolesAction = "manual-kept";
      if ((existingRole.is_coordinator === true) !== wantCoordinator || (existingRole.is_org_admin === true) !== wantOrgAdmin) {
        console.warn(`sync-my-roles: manual app_roles row for person ${personId} disagrees with probes (coordinator=${wantCoordinator}, admin=${wantOrgAdmin}); leaving manual row untouched`);
      }
    } else if (!probesOk) {
      appRolesAction = "skipped-probe-failure";
    } else if (!existingRole) {
      if (wantCoordinator || wantOrgAdmin) {
        const { error } = await supabase.from("app_roles").upsert({
          topscore_person_id: personId,
          is_coordinator: wantCoordinator,
          is_org_admin: wantOrgAdmin,
          source: "api-seed",
          updated_at: new Date().toISOString(),
        });
        if (error) throw new Error(`Failed to seed app_roles: ${error.message}`);
        appRolesAction = "seeded";
      }
    } else {
      const { error } = await supabase
        .from("app_roles")
        .update({
          is_coordinator: wantCoordinator,
          is_org_admin: wantOrgAdmin,
          updated_at: new Date().toISOString(),
        })
        .eq("topscore_person_id", personId)
        .eq("source", "api-seed");
      if (error) throw new Error(`Failed to refresh app_roles: ${error.message}`);
      appRolesAction = "refreshed";
    }

    return jsonResponse({
      ok: true,
      teams: teamsByTopscoreId.size,
      teamMembersUpserted: membersUpserted,
      teamMembersRemoved: membersRemoved,
      coordinatorTeams: coordinatorCount,
      adminTeams: adminCount,
      registrationsProbe,
      probesOk,
      is_coordinator: existingRole && source !== "api-seed" ? existingRole.is_coordinator === true : wantCoordinator,
      is_org_admin: existingRole && source !== "api-seed" ? existingRole.is_org_admin === true : wantOrgAdmin,
      appRolesAction,
    });
  } catch (err) {
    console.error("sync-my-roles error:", err);
    return jsonResponse({ error: "Internal server error" }, 500);
  }
});
