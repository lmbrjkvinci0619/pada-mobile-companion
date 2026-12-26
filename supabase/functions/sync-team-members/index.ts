import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

// Populates the Supabase `teams` / `team_members` mirror from TopScore
// registrations.
//
// Why this exists: TopScore exposes no team role on any team or person
// endpoint. The only endpoint that carries a registration role is
// `/api/registrations`, which requires a coordinator/admin token. Regular
// captains therefore cannot resolve their own role live; the mirror is the
// only readable source for the client and the edge functions.
//
// Callers: an org admin or coordinator (their token can read registrations) or
// the service role (for a scheduled job). Anything else is rejected.

const TOPSCORE_BASE_URL = Deno.env.get("EXPO_PUBLIC_TOPSCORE_BASE_URL") ?? "https://pada.usetopscore.com";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const TS_CLIENT_ID = Deno.env.get("TOPSCORE_CLIENT_ID");
const TS_CLIENT_SECRET = Deno.env.get("TOPSCORE_CLIENT_SECRET");

const MAX_PAGES = 10;
const REQUEST_DELAY_MS = 400;
const DEFAULT_MAX_EVENTS = 5;
const HARD_MAX_EVENTS = 20;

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

function normalizeTeamRole(raw: unknown): string {
  const token = String(raw ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  switch (token) {
    case "":
      return "player";
    case "team_admin":
    case "administrator":
      return "admin";
    case "team_captain":
      return "captain";
    case "asst_coach":
      return "assistant_coach";
    default:
      return token;
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Constant-time string comparison to avoid leaking secrets via timing. */
async function timingSafeEqual(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const viewA = new Uint8Array(hashA);
  const viewB = new Uint8Array(hashB);
  if (viewA.length !== viewB.length) return false;
  let diff = 0;
  for (let i = 0; i < viewA.length; i++) diff |= viewA[i] ^ viewB[i];
  return diff === 0;
}

async function isServiceRoleSecret(candidate: string): Promise<boolean> {
  if (!SUPABASE_SERVICE_ROLE_KEY) return false;
  return timingSafeEqual(candidate, SUPABASE_SERVICE_ROLE_KEY);
}

async function tsGet(path: string, token: string): Promise<any | null> {
  await sleep(REQUEST_DELAY_MS);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(`${TOPSCORE_BASE_URL}${path}`, {
        headers: {
          "User-Agent": "Pada.org Mobile App/1.0",
          Authorization: `Bearer ${token}`,
        },
      });
      if (res.status === 429) {
        const retryAfter = Number(res.headers.get("retry-after") ?? "5");
        await sleep((Number.isFinite(retryAfter) ? retryAfter : 5) * 1000);
        continue;
      }
      if (!res.ok) {
        console.error(`sync-team-members: GET ${path} -> ${res.status}`);
        return null;
      }
      return await res.json();
    } catch (err) {
      console.error(`sync-team-members: GET ${path} failed:`, err);
      return null;
    }
  }
  return null;
}

function pickPersonId(row: Record<string, unknown>): string | null {
  const person = row.Person as Record<string, unknown> | undefined;
  const nested = row.person as Record<string, unknown> | undefined;
  const value = row.person_id ?? person?.id ?? nested?.id ?? nested?.person_id;
  if (value === undefined || value === null || value === "") return null;
  return String(value);
}

function pickTeam(row: Record<string, unknown>): { id: string; name?: string; division?: string } | null {
  const team = (row.Team ?? row.team) as Record<string, unknown> | undefined;
  const rawId = row.team_id ?? team?.id;
  if (rawId === undefined || rawId === null || rawId === "") return null;
  const name = typeof team?.name === "string" ? team.name : typeof row.team_name === "string" ? row.team_name : undefined;
  const division =
    typeof row.division_name === "string"
      ? row.division_name
      : typeof team?.division_name === "string"
        ? team.division_name
        : typeof team?.division === "string"
          ? team.division
          : undefined;
  return { id: String(rawId), name, division };
}

function pickRole(row: Record<string, unknown>): string {
  const person = row.Person as Record<string, unknown> | undefined;
  return normalizeTeamRole(row.role ?? row.registration_role ?? person?.role);
}

/** Mints an app token server-side for service-role (scheduled) callers. */
async function getAppToken(): Promise<string | null> {
  if (!TS_CLIENT_ID || !TS_CLIENT_SECRET) return null;
  try {
    const res = await fetch(`${TOPSCORE_BASE_URL}/api/oauth/server`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": "Pada.org Mobile App/1.0",
      },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: TS_CLIENT_ID,
        client_secret: TS_CLIENT_SECRET,
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      console.error("sync-team-members: client_credentials grant failed:", res.status);
      return null;
    }
    const data = await res.json();
    return typeof data?.access_token === "string" ? data.access_token : null;
  } catch (err) {
    console.error("sync-team-members: OAuth request failed:", err);
    return null;
  }
}

async function isStaff(supabase: any, personId: string): Promise<boolean> {
  const { data } = await supabase
    .from("app_roles")
    .select("is_org_admin, is_coordinator")
    .eq("topscore_person_id", personId)
    .maybeSingle();
  return data?.is_org_admin === true || data?.is_coordinator === true;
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

    let body: Record<string, unknown> = {};
    try {
      body = await req.json();
    } catch {
      body = {};
    }

    const token = typeof body.topscoreToken === "string" ? body.topscoreToken : "";
    // The service-role key is the highest-value credential in the system;
    // compare it in constant time, like notify-urgent-announcement does.
    const serviceAuthorized =
      typeof body.serviceToken === "string" && (await isServiceRoleSecret(body.serviceToken));
    const authHeader = req.headers.get("authorization") ?? "";
    const bearer = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
    const serviceHeader = bearer.length > 0 ? await isServiceRoleSecret(bearer) : false;

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
    const isServiceCaller = serviceAuthorized || serviceHeader;

    let effectiveToken = token;
    if (!effectiveToken && isServiceCaller) {
      effectiveToken = (await getAppToken()) ?? "";
    }
    if (!effectiveToken) return jsonResponse({ error: "Missing topscoreToken" }, 400);

    let callerPersonId: string | null = null;
    if (!isServiceCaller) {
      const me = await tsGet("/api/persons/me", effectiveToken);
      const raw = me?.result;
      const person = Array.isArray(raw) ? raw[0] : raw;
      const id = person?.person_id ?? person?.id;
      if (id === undefined || id === null || id === "") {
        return jsonResponse({ error: "Invalid TopScore token" }, 401);
      }
      callerPersonId = String(id);
      if (!(await isStaff(supabase, callerPersonId))) {
        return jsonResponse({ error: "Coordinator or admin role required" }, 403);
      }
    }

    const requested = Number(body.maxEvents ?? DEFAULT_MAX_EVENTS);
    const maxEvents = Math.min(
      Math.max(Number.isFinite(requested) ? Math.floor(requested) : DEFAULT_MAX_EVENTS, 1),
      HARD_MAX_EVENTS,
    );

    const eventsPayload = await tsGet(
      `/api/events?start=current&per_page=100&fields%5B%5D=Divisions`,
      effectiveToken,
    );
    const events = Array.isArray(eventsPayload?.result) ? eventsPayload.result : [];
    const eventIds = events
      .map((event: Record<string, unknown>) => event?.id)
      .filter((id: unknown) => id !== undefined && id !== null)
      .slice(0, maxEvents)
      .map(String);

    let registrations = 0;
    let teamRows = 0;
    let memberRows = 0;
    const teamCache = new Map<string, { name?: string; division?: string }>();
    const registrationsByEvent = new Map<string, Array<Record<string, unknown>>>();

    for (const eventId of eventIds) {
      const rows: Array<Record<string, unknown>> = [];
      for (let page = 1; page <= MAX_PAGES; page++) {
        const payload = await tsGet(
          `/api/registrations?event_id=${encodeURIComponent(eventId)}&per_page=100&page=${page}`,
          effectiveToken,
        );
        const batch = Array.isArray(payload?.result) ? payload.result : [];
        rows.push(...batch);
        if (batch.length < 100) break;
      }
      registrationsByEvent.set(eventId, rows);
      registrations += rows.length;

      for (const row of rows) {
        const team = pickTeam(row);
        if (!team) continue;
        const cached = teamCache.get(team.id) ?? {};
        teamCache.set(team.id, {
          name: cached.name ?? team.name,
          division: cached.division ?? team.division,
        });
      }
    }

    const topscoreIds = [...teamCache.keys()];
    if (topscoreIds.length > 0) {
      const { error: teamError } = await supabase.from("teams").upsert(
        topscoreIds.map((topscoreId) => ({
          topscore_id: topscoreId,
          name: teamCache.get(topscoreId)?.name ?? `Team ${topscoreId}`,
          division: teamCache.get(topscoreId)?.division ?? null,
        })),
        { onConflict: "topscore_id" },
      );
      if (teamError) throw new Error(`Failed to upsert teams: ${teamError.message}`);

      const { data: savedTeams, error: savedError } = await supabase
        .from("teams")
        .select("id, topscore_id")
        .in("topscore_id", topscoreIds);
      if (savedError) throw new Error(`Failed to read teams: ${savedError.message}`);
      teamRows = savedTeams?.length ?? 0;

      const teamIdByTopscoreId = new Map<string, string>();
      for (const team of savedTeams ?? []) {
        teamIdByTopscoreId.set(String(team.topscore_id), String(team.id));
      }

      const memberships: Array<{ team_id: string; topscore_person_id: string; role: string }> = [];
      for (const rows of registrationsByEvent.values()) {
        for (const row of rows) {
          const personId = pickPersonId(row);
          const team = pickTeam(row);
          if (!personId || !team) continue;
          const teamId = teamIdByTopscoreId.get(team.id);
          if (!teamId) continue;
          memberships.push({
            team_id: teamId,
            topscore_person_id: personId,
            role: pickRole(row),
          });
        }
      }

      if (memberships.length > 0) {
        const unique = new Map<string, { team_id: string; topscore_person_id: string; role: string }>();
        for (const m of memberships) unique.set(`${m.team_id}:${m.topscore_person_id}`, m);
        const { error: memberError } = await supabase
          .from("team_members")
          .upsert([...unique.values()], { onConflict: "team_id,topscore_person_id" });
        if (memberError) throw new Error(`Failed to upsert team members: ${memberError.message}`);
        memberRows = unique.size;
      }
    }

    return jsonResponse({
      eventsScanned: eventIds.length,
      registrations,
      teams: teamRows,
      members: memberRows,
      service: isServiceCaller,
      callerPersonId,
    });
  } catch (err) {
    console.error("sync-team-members error:", err);
    return jsonResponse({ error: "Internal server error" }, 500);
  }
});
