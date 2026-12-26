import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

// Audience-scoped announcement reads.
//
// Announcements cannot be filtered with RLS because the app carries no
// Supabase JWT (identity is a TopScore OAuth token), and a public SELECT policy
// leaked every non-expired announcement to anyone with the project key. This
// function authenticates the TopScore token, resolves the caller's audience
// keys from TopScore + the Supabase mirror, and reads through two
// service-role-only SQL functions.
//
// `action: "get"` deliberately ignores expiry so a push deep link to an
// announcement that expires while in flight still renders (with the expired
// banner) instead of a 404.

const TOPSCORE_BASE_URL = Deno.env.get("EXPO_PUBLIC_TOPSCORE_BASE_URL") ?? "https://pada.usetopscore.com";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const TOPSCORE_TIMEOUT_MS = 8000;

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

async function tsGet(path: string, token: string): Promise<any | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TOPSCORE_TIMEOUT_MS);
  try {
    const res = await fetch(`${TOPSCORE_BASE_URL}${path}`, {
      headers: {
        "User-Agent": "Pada.org Mobile App/1.0",
        Authorization: `Bearer ${token}`,
      },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function resolvePerson(token: string): Promise<string | null> {
  const data = await tsGet("/api/persons/me", token);
  const raw = data?.result;
  const person = Array.isArray(raw) ? raw[0] : raw;
  const id = person?.person_id ?? person?.id;
  if (id === undefined || id === null || id === "") return null;
  return String(id);
}

function addDivisionKeys(keys: Set<string>, event: Record<string, unknown>): void {
  const embedded = event?.Divisions;
  const divisions = embedded ? (Array.isArray(embedded) ? embedded : [embedded]) : [];
  for (const division of divisions) {
    const name = (division as { name?: unknown })?.name;
    if (typeof name === "string" && name.length > 0) keys.add(name);
  }
  if (typeof event?.division_name === "string" && event.division_name.length > 0) {
    keys.add(event.division_name);
  }
  if (typeof event?.division === "string" && event.division.length > 0) {
    keys.add(event.division);
  }
}

async function resolveAudienceKeys(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  personId: string,
  token: string,
): Promise<string[]> {
  const keys = new Set<string>(["pada-global"]);

  // Mirror memberships cover teams whose role rows exist in Supabase.
  const { data: memberships } = await supabase
    .from("team_members")
    .select("teams!inner(topscore_id, division)")
    .eq("topscore_person_id", personId);
  for (const row of memberships ?? []) {
    const related = (row as { teams?: unknown }).teams;
    const team = Array.isArray(related) ? related[0] : related;
    const topscoreId = (team as { topscore_id?: unknown } | null | undefined)?.topscore_id;
    const division = (team as { division?: unknown } | null | undefined)?.division;
    if (typeof topscoreId === "string" && topscoreId.length > 0) keys.add(topscoreId);
    if (typeof division === "string" && division.length > 0) keys.add(division);
  }

  // Live teams are the authoritative membership list; they also carry the
  // current division name (`division_name`), which the mirror may not have.
  const teamsPayload = await tsGet(
    `/api/teams?person_id=${encodeURIComponent(personId)}&per_page=100`,
    token,
  );
  const teams = Array.isArray(teamsPayload?.result) ? teamsPayload.result : [];
  for (const team of teams) {
    if (team?.id !== undefined && team?.id !== null) keys.add(String(team.id));
    if (typeof team?.division_name === "string" && team.division_name.length > 0) {
      keys.add(team.division_name);
    }
    if (typeof team?.division === "string" && team.division.length > 0) keys.add(team.division);
  }

  // Events the person is registered in (league announcements target an event).
  const eventsPayload = await tsGet(
    `/api/events?person_id=${encodeURIComponent(personId)}&start=all&per_page=100&fields%5B%5D=Divisions`,
    token,
  );
  const events = Array.isArray(eventsPayload?.result) ? eventsPayload.result : [];
  for (const event of events) {
    if (event?.id !== undefined && event?.id !== null) keys.add(String(event.id));
    if (event && typeof event === "object") addDivisionKeys(keys, event);
  }

  // Guard the RPC payload: audience keys are opaque strings, but an unbounded
  // list could exceed request limits on an unusually long membership history.
  return [...keys].filter((key) => typeof key === "string" && key.length > 0 && key.length <= 200).slice(0, 1500);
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

    const personId = await resolvePerson(token);
    if (!personId) return jsonResponse({ error: "Invalid TopScore token" }, 401);

    const action = body.action === "get" ? "get" : "list";
    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
    const audienceKeys = await resolveAudienceKeys(supabase, personId, token);

    if (action === "get") {
      const id = typeof body.id === "string" ? body.id : "";
      const uuidRe = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
      if (!uuidRe.test(id)) return jsonResponse({ error: "Invalid announcement id" }, 400);

      const { data, error } = await supabase.rpc("get_announcement_for_audience", {
        announcement_id: id,
        audience_keys: audienceKeys,
        person_id: personId,
      });
      if (error) throw new Error(`get_announcement_for_audience failed: ${error.message}`);

      const row = Array.isArray(data) ? data[0] : data;
      return jsonResponse({ data: row ?? null });
    }

    const requestedLimit = Number(body.limit ?? DEFAULT_LIMIT);
    const limit = Math.min(
      Math.max(Number.isFinite(requestedLimit) ? Math.floor(requestedLimit) : DEFAULT_LIMIT, 1),
      MAX_LIMIT,
    );
    const requestedOffset = Number(body.offset ?? 0);
    const offset = Math.max(Number.isFinite(requestedOffset) ? Math.floor(requestedOffset) : 0, 0);

    const { data, error } = await supabase.rpc("list_announcements_for_audience", {
      audience_keys: audienceKeys,
      person_id: personId,
      page_offset: offset,
      page_limit: limit,
    });
    if (error) throw new Error(`list_announcements_for_audience failed: ${error.message}`);

    const rows = Array.isArray(data) ? data : [];
    const total = rows.length > 0 ? Number(rows[0].total_count ?? rows.length) : 0;
    const dataRows = rows.map((row: Record<string, unknown>) => {
      const { total_count: _totalCount, ...announcement } = row;
      return announcement;
    });

    return jsonResponse({
      data: dataRows,
      pagination: {
        total,
        limit,
        offset,
        hasMore: offset + dataRows.length < total,
        nextOffset: offset + dataRows.length,
      },
    });
  } catch (err) {
    console.error("list-announcements error:", err);
    return jsonResponse({ error: "Internal server error" }, 500);
  }
});
