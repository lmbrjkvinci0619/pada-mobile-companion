import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient, SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const EXPO_ACCESS_TOKEN = Deno.env.get("EXPO_ACCESS_TOKEN");
const NOTIFY_FUNCTION_SECRET = Deno.env.get("NOTIFY_FUNCTION_SECRET");
const TOPSCORE_BASE_URL = Deno.env.get("EXPO_PUBLIC_TOPSCORE_BASE_URL") ?? "https://pada.usetopscore.com";
const TS_CLIENT_ID = Deno.env.get("TOPSCORE_CLIENT_ID") ?? Deno.env.get("EXPO_PUBLIC_TOPSCORE_CLIENT_ID");
const TS_CLIENT_SECRET = Deno.env.get("TOPSCORE_CLIENT_SECRET") ?? Deno.env.get("EXPO_PUBLIC_TOPSCORE_CLIENT_SECRET");

interface AnnouncementRecord {
  id: string;
  title: string;
  content: string;
  announcement_type: string;
  target_type: string;
  target_id: string;
  is_urgent: boolean;
}

interface PushTokenRecord {
  topscore_person_id: string;
  push_token: string;
}

// This function sends push notifications to real devices. It must never be
// callable by the public, so every caller must prove it is either the
// service-role backend (create-announcement / a database webhook configured
// with the shared secret) — never the anon key.
function isAuthorized(req: Request): boolean {
  if (SUPABASE_SERVICE_ROLE_KEY && req.headers.get("authorization") === `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`) {
    return true;
  }
  if (NOTIFY_FUNCTION_SECRET && req.headers.get("x-notify-secret") === NOTIFY_FUNCTION_SECRET) {
    return true;
  }
  return false;
}

const TS_HEADERS = { "User-Agent": "Pada.org Mobile App/1.0" };
const MAX_EVENTS_PER_RESOLUTION = 5;
const MAX_TEAMS_PER_EVENT = 40;
const MAX_PAGES = 5;
// The TopScore API rate-limits aggressively (429 after a burst of quick calls).
// Sequential requests with a gap, plus patient retry with Retry-After on 429.
const TS_REQUEST_DELAY_MS = 400;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function getTopScoreToken(authorToken?: string): Promise<string | null> {
  // Prefer the author's own token: league coordinators/org admins can read
  // event registrations, which is the cheapest way to resolve an event audience.
  if (authorToken) return authorToken;
  if (!TS_CLIENT_ID || !TS_CLIENT_SECRET) return null;
  try {
    const body = new URLSearchParams({
      grant_type: "client_credentials",
      client_id: TS_CLIENT_ID,
      client_secret: TS_CLIENT_SECRET,
    });
    const res = await fetch(`${TOPSCORE_BASE_URL}/api/oauth/server`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", ...TS_HEADERS },
      body,
    });
    if (!res.ok) {
      console.error("TopScore client_credentials grant failed:", res.status);
      return null;
    }
    const data = await res.json();
    return data?.access_token ?? null;
  } catch (err) {
    console.error("TopScore OAuth request failed:", err);
    return null;
  }
}

function extractPersonId(row: Record<string, unknown>): string | null {
  const candidates = [
    row.person_id,
    (row.person as Record<string, unknown> | undefined)?.id,
    (row.person as Record<string, unknown> | undefined)?.person_id,
    (row.registration as Record<string, unknown> | undefined)?.person_id,
    row.id,
  ];
  for (const c of candidates) {
    if (c !== undefined && c !== null && String(c).length > 0) return String(c);
  }
  return null;
}

/** Registered person ids for an event (coordinator/admin token required). */
async function registrationsForEvent(eventId: string, token: string): Promise<string[] | null> {
  const ids: string[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const data = await tsGet(`/api/registrations?event_id=${encodeURIComponent(eventId)}&per_page=100&page=${page}`, token);
    if (!data) return null; // caller falls back to per-team roster walk
    const rows = Array.isArray(data?.result) ? data.result : [];
    for (const row of rows) {
      const id = extractPersonId(row);
      if (id) ids.push(id);
    }
    if (rows.length < 100) break;
    await sleep(TS_REQUEST_DELAY_MS);
  }
  return ids;
}

async function tsGet(path: string, token: string): Promise<any | null> {
  await sleep(TS_REQUEST_DELAY_MS);
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch(`${TOPSCORE_BASE_URL}${path}`, {
        headers: { ...TS_HEADERS, Authorization: `Bearer ${token}` },
      });
      if (res.status === 429) {
        const retryAfter = Number(res.headers.get("retry-after") ?? "5");
        const waitMs = (Number.isFinite(retryAfter) ? retryAfter : 5) * 1000;
        console.warn(`TopScore rate limited on ${path}; retrying in ${waitMs}ms`);
        await sleep(waitMs);
        continue;
      }
      if (!res.ok) {
        console.error(`TopScore GET ${path} -> ${res.status}`);
        return null;
      }
      return await res.json();
    } catch (err) {
      console.error(`TopScore GET ${path} failed:`, err);
      return null;
    }
  }
  console.error(`TopScore GET ${path} -> still rate limited after retries`);
  return null;
}

async function personIdsOnTeamForEvent(teamId: string, eventId: string, token: string): Promise<string[]> {
  const ids: string[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const data = await tsGet(`/api/persons?team_id=${encodeURIComponent(teamId)}&event_id=${encodeURIComponent(eventId)}&per_page=100&page=${page}`, token);
    const rows = Array.isArray(data?.result) ? data.result : [];
    for (const p of rows) {
      const id = p?.id ?? p?.person_id;
      if (id !== undefined && id !== null) ids.push(String(id));
    }
    if (rows.length < 100) break;
  }
  return ids;
}

async function teamsForEvent(eventId: string, token: string): Promise<string[]> {
  const ids: string[] = [];
  for (let page = 1; page <= MAX_PAGES && ids.length < MAX_TEAMS_PER_EVENT; page++) {
    const data = await tsGet(`/api/teams?event_id=${encodeURIComponent(eventId)}&per_page=100&page=${page}`, token);
    const rows = Array.isArray(data?.result) ? data.result : [];
    for (const t of rows) {
      if (t?.id !== undefined && t?.id !== null) ids.push(String(t.id));
    }
    if (rows.length < 100) break;
  }
  return ids.slice(0, MAX_TEAMS_PER_EVENT);
}

async function eventsForTeam(teamId: string, token: string): Promise<string[]> {
  const data = await tsGet(`/api/games?team_id=${encodeURIComponent(teamId)}&per_page=100&order_by=start_date%20desc`, token);
  const games = Array.isArray(data?.result) ? data.result : [];
  // Most recent distinct event ids, newest first.
  const seen = new Set<string>();
  for (const g of games) {
    const id = g?.event_id;
    if (id !== undefined && id !== null) seen.add(String(id));
    if (seen.size >= MAX_EVENTS_PER_RESOLUTION) break;
  }
  return [...seen];
}

async function eventsInDivision(division: string, token: string): Promise<string[]> {
  const ids: string[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const data = await tsGet(`/api/events?per_page=100&page=${page}`, token);
    const rows = Array.isArray(data?.result) ? data.result : [];
    for (const ev of rows) {
      const div = ev?.division ?? ev?.division_name;
      if (typeof div === "string" && div === division && ev?.id !== undefined) {
        ids.push(String(ev.id));
      }
      if (ids.length >= MAX_EVENTS_PER_RESOLUTION) return ids;
    }
    if (rows.length < 100) break;
  }
  return ids;
}

async function resolveViaTopScore(
  targetType: string,
  targetId: string,
  authorToken?: string,
): Promise<string[] | null> {
  const token = await getTopScoreToken(authorToken);
  if (!token) return null;
  const ids = new Set<string>();

  if (targetType === "team") {
    const eventIds = await eventsForTeam(targetId, token);
    if (eventIds.length === 0) return [];
    for (const ev of eventIds) {
      const roster = await personIdsOnTeamForEvent(targetId, ev, token);
      roster.forEach((id) => ids.add(id));
    }
    return [...ids];
  }

  let eventIds: string[] = [];
  if (targetType === "division") {
    eventIds = await eventsInDivision(targetId, token);
  } else if (targetType === "league") {
    eventIds = [targetId]; // league announcements target a specific event id
  }

  for (const eventId of eventIds.slice(0, MAX_EVENTS_PER_RESOLUTION)) {
    // Prefer the authoritative registration list (one call, paginated).
    // Falls back to walking teams' rosters if the author's role can't read registrations.
    const registered = await registrationsForEvent(eventId, token);
    if (registered && registered.length > 0) {
      registered.forEach((id) => ids.add(id));
      continue;
    }
    const teamIds = await teamsForEvent(eventId, token);
    for (const teamId of teamIds) {
      const roster = await personIdsOnTeamForEvent(teamId, eventId, token);
      roster.forEach((id) => ids.add(id));
    }
  }
  return [...ids];
}

async function resolveRecipientIds(
  supabase: SupabaseClient,
  targetType: string,
  targetId: string,
  authorToken?: string,
): Promise<string[]> {
  // Primary source of truth: the live TopScore API (same data the app renders).
  // Falls back to the Supabase team_members mirror if TopScore is unreachable
  // or credentials are not configured.
  if (targetType !== "league" || targetId !== "pada-global") {
    try {
      const fromTopScore = await resolveViaTopScore(targetType, targetId, authorToken);
      if (fromTopScore && fromTopScore.length > 0) return fromTopScore;
      if (fromTopScore) console.warn(`TopScore resolution returned 0 recipients for ${targetType}:${targetId}; trying Supabase fallback`);
    } catch (err) {
      console.error("TopScore recipient resolution failed, falling back to Supabase:", err);
    }
  }

  if (targetType === "team" && targetId) {
    // target_id is the TopScore team id, stored on teams.topscore_id —
    // team_members.team_id is the internal UUID, never the TopScore id.
    const { data, error } = await supabase
      .from("team_members")
      .select("topscore_person_id, teams!inner(topscore_id)")
      .eq("teams.topscore_id", targetId);
    if (error) throw new Error(`Failed to fetch team members: ${error.message}`);
    return [...new Set((data ?? []).map((m: { topscore_person_id: string }) => m.topscore_person_id))];
  }
  if (targetType === "division" && targetId) {
    const { data, error } = await supabase
      .from("team_members")
      .select("topscore_person_id, teams!inner(division)")
      .eq("teams.division", targetId);
    if (error) throw new Error(`Failed to fetch division members: ${error.message}`);
    return [...new Set((data ?? []).map((m: { topscore_person_id: string }) => m.topscore_person_id))];
  }
  if (targetType === "league") {
    if (targetId === "pada-global") {
      // Org-wide announcement: every registered device.
      const { data, error } = await supabase
        .from("user_push_tokens")
        .select("topscore_person_id");
      if (error) throw new Error(`Failed to fetch recipients: ${error.message}`);
      return [...new Set((data ?? []).map((m: { topscore_person_id: string }) => m.topscore_person_id))];
    }
    const { data, error } = await supabase
      .from("team_members")
      .select("topscore_person_id");
    if (error) throw new Error(`Failed to fetch league members: ${error.message}`);
    return [...new Set((data ?? []).map((m: { topscore_person_id: string }) => m.topscore_person_id))];
  }
  return [];
}

serve(async (req) => {
  if (!isAuthorized(req)) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  }

  try {
    const payload = await req.json();
    const announcement: AnnouncementRecord | undefined = payload.record ?? payload.announcement;
    // Author's TopScore token, supplied by create-announcement. Lets the
    // resolver read registrations/rosters with the author's own permissions
    // (e.g. coordinators can list event registrations).
    const authorToken: string | undefined =
      typeof payload.topscoreToken === "string" && payload.topscoreToken.length > 0 ? payload.topscoreToken : undefined;

    if (!announcement || !announcement.id) {
      return new Response(JSON.stringify({ error: "No announcement record found" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      return new Response(JSON.stringify({ error: "Function is not configured" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    }

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

    const targetType = announcement.target_type;
    const targetId = announcement.target_id;
    const announcementType = announcement.announcement_type;

    const userIds = await resolveRecipientIds(supabase, targetType, targetId, authorToken);

    if (userIds.length === 0) {
      return new Response(JSON.stringify({ message: "No users to notify", notified: 0 }), {
        headers: { "Content-Type": "application/json" },
      });
    }

    // PostgREST .in() filters go in the URL — chunk to stay well under URL limits.
    const IN_CHUNK = 150;
    const tokens: PushTokenRecord[] = [];
    for (let i = 0; i < userIds.length; i += IN_CHUNK) {
      const { data, error: tokensError } = await supabase
        .from("user_push_tokens")
        .select("topscore_person_id, push_token")
        .in("topscore_person_id", userIds.slice(i, i + IN_CHUNK));
      if (tokensError) {
        throw new Error(`Failed to fetch push tokens: ${tokensError.message}`);
      }
      tokens.push(...(data ?? []));
    }

    if (tokens.length === 0) {
      return new Response(JSON.stringify({ message: "No push tokens found for users", notified: 0 }), {
        headers: { "Content-Type": "application/json" },
      });
    }

    const userIdsWithTokens = [...new Set(tokens.map((t) => t.topscore_person_id))];

    const preferences: Array<Record<string, unknown> & { topscore_person_id: string }> = [];
    for (let i = 0; i < userIdsWithTokens.length; i += IN_CHUNK) {
      const { data, error: prefsError } = await supabase
        .from("user_preferences")
        .select("topscore_person_id, push_enabled, quiet_hours_start, quiet_hours_end, league_announcements_enabled, game_announcements_enabled, pada_org_announcements_enabled")
        .in("topscore_person_id", userIdsWithTokens.slice(i, i + IN_CHUNK));
      if (prefsError) {
        throw new Error(`Failed to fetch user preferences: ${prefsError.message}`);
      }
      preferences.push(...(data ?? []));
    }

    const prefMap = new Map(preferences.map((p) => [p.topscore_person_id, p]));

    const enabledTokens: PushTokenRecord[] = [];
    // NOTE: quiet hours are compared in UTC. We do not store each user's timezone,
    // so quiet hours are interpreted as UTC until a timezone column is added.
    const now = new Date();
    const currentTime = now.toISOString().slice(11, 16); // HH:MM UTC

    for (const token of tokens) {
      const pref = prefMap.get(token.topscore_person_id);

      // No preferences row means the user never opted out — default to enabled.
      if (pref && pref.push_enabled === false) continue;
      if (announcementType === "game" && pref?.game_announcements_enabled === false) continue;
      if (announcementType === "league_longterm" && pref?.league_announcements_enabled === false) continue;
      if (announcementType === "pada_org" && pref?.pada_org_announcements_enabled === false) continue;

      if (pref?.quiet_hours_start && pref?.quiet_hours_end) {
        const start = String(pref.quiet_hours_start).slice(0, 5);
        const end = String(pref.quiet_hours_end).slice(0, 5);
        const inQuietHours = start <= end
          ? currentTime >= start && currentTime <= end
          : currentTime >= start || currentTime <= end; // overnight range, e.g. 22:00-07:00
        if (inQuietHours) continue;
      }

      enabledTokens.push({ topscore_person_id: token.topscore_person_id, push_token: token.push_token });
    }

    if (enabledTokens.length === 0) {
      return new Response(JSON.stringify({ message: "No users with notifications enabled", notified: 0 }), {
        headers: { "Content-Type": "application/json" },
      });
    }

    const messages = enabledTokens.map((t) => ({
      to: t.push_token,
      sound: "default",
      title: announcement.is_urgent ? `🚨 ${announcement.title}` : announcement.title,
      body: String(announcement.content ?? "").slice(0, 200),
      data: { announcementId: announcement.id, type: announcementType },
      channelId: announcement.is_urgent ? "urgent" : "default",
      priority: announcement.is_urgent ? "high" : "default",
    }));

    if (!EXPO_ACCESS_TOKEN) {
      console.warn(`EXPO_ACCESS_TOKEN not set; skipping delivery of ${messages.length} push(es)`);
      return new Response(JSON.stringify({ message: "EXPO_ACCESS_TOKEN not set, push not sent", notified: 0 }), {
        headers: { "Content-Type": "application/json" },
      });
    }

    // Expo accepts at most 100 messages per request.
    const staleTokens: string[] = [];
    for (let i = 0; i < messages.length; i += 100) {
      const chunk = messages.slice(i, i + 100);
      const response = await fetch("https://exp.host/--/api/v2/push/send", {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${EXPO_ACCESS_TOKEN}`,
        },
        body: JSON.stringify(chunk),
      });

      const result = await response.json();
      const tickets: Array<{ status?: string; details?: { error?: string } }> = Array.isArray(result?.data)
        ? result.data
        : [result?.data].filter(Boolean);

      tickets.forEach((ticket, idx) => {
        if (ticket?.status === "error" && ticket?.details?.error === "DeviceNotRegistered") {
          staleTokens.push(chunk[idx].to);
        }
      });
      if (!response.ok) {
        console.error("Expo push request failed:", response.status, JSON.stringify(result));
      }
    }

    // Clean up tokens for uninstalled apps so future sends stay lean.
    if (staleTokens.length > 0) {
      const { error: cleanupError } = await supabase
        .from("user_push_tokens")
        .delete()
        .in("push_token", staleTokens);
      if (cleanupError) console.error("Failed to delete stale push tokens:", cleanupError.message);
    }

    return new Response(JSON.stringify({
      message: "Push notifications sent",
      notified: messages.length,
      staleTokensRemoved: staleTokens.length,
    }), {
      headers: { "Content-Type": "application/json" },
    });
  } catch (error) {
    console.error("Push notification error:", error);
    const message = error instanceof Error ? error.message : String(error);
    return new Response(JSON.stringify({ error: message }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
});
