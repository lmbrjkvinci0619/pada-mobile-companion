import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient, SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const EXPO_ACCESS_TOKEN = Deno.env.get("EXPO_ACCESS_TOKEN");
const NOTIFY_FUNCTION_SECRET = Deno.env.get("NOTIFY_FUNCTION_SECRET");
const TOPSCORE_BASE_URL = Deno.env.get("EXPO_PUBLIC_TOPSCORE_BASE_URL") ?? "https://pada.usetopscore.com";
// Server-side secrets only — never fall back to EXPO_PUBLIC_* values.
const TS_CLIENT_ID = Deno.env.get("TOPSCORE_CLIENT_ID");
const TS_CLIENT_SECRET = Deno.env.get("TOPSCORE_CLIENT_SECRET");

interface PushTokenRecord {
  topscore_person_id: string;
  push_token: string;
}

// This function sends push notifications to real devices. It must never be
// callable by the public, so every caller must prove it is either the
// service-role backend (create-announcement / a database webhook configured
// with the shared secret) — never the anon key.
async function isAuthorized(req: Request): Promise<boolean> {
  if (SUPABASE_SERVICE_ROLE_KEY && (await timingSafeEqual(req.headers.get("authorization") ?? "", `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`))) {
    return true;
  }
  if (NOTIFY_FUNCTION_SECRET && (await timingSafeEqual(req.headers.get("x-notify-secret") ?? "", NOTIFY_FUNCTION_SECRET))) {
    return true;
  }
  return false;
}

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
  // `/api/registrations` has not been observed with a live coordinator token,
  // so accept the documented shapes only. `row.id` is the registration id, not
  // a person id - using it would notify the wrong people.
  const person = row.Person as Record<string, unknown> | undefined;
  const nested = row.person as Record<string, unknown> | undefined;
  const registration = row.registration as Record<string, unknown> | undefined;
  const candidates = [
    row.person_id,
    person?.id,
    person?.person_id,
    nested?.id,
    nested?.person_id,
    registration?.person_id,
  ];
  for (const c of candidates) {
    if (c !== undefined && c !== null && String(c).length > 0) return String(c);
  }
  return null;
}

/** Announcement/push bodies are plain text; never forward markup tags. */
function toPlainText(input: unknown): string {
  if (typeof input !== "string") return "";
  return input
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li)>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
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
  // Page through every game instead of taking the most recent N ordered by
  // date. A busy team can have many games in one recent event, which used to
  // crowd out its other active events and drop part of the audience.
  const seen = new Set<string>();
  for (let page = 1; page <= MAX_PAGES; page++) {
    const data = await tsGet(
      `/api/games?team_id=${encodeURIComponent(teamId)}&per_page=100&page=${page}`,
      token,
    );
    const games = Array.isArray(data?.result) ? data.result : [];
    for (const g of games) {
      const id = g?.event_id;
      if (id !== undefined && id !== null) seen.add(String(id));
      if (seen.size >= MAX_EVENTS_PER_RESOLUTION) return [...seen];
    }
    if (games.length < 100) break;
  }
  return [...seen];
}

/**
 * The division names attached to an event.
 *
 * TopScore exposes divisions only through the embedded `fields[]=Divisions`
 * field, which is always an array. The singular `fields[]=Division` is
 * rejected with 403 ("Division may not be requested").
 */
function divisionNamesOf(ev: any): string[] {
  const embedded = ev?.Divisions;
  if (!embedded) return [];
  const divisions = Array.isArray(embedded) ? embedded : [embedded];
  return divisions
    .map((division: any) => division?.name)
    .filter((name: unknown): name is string => typeof name === "string" && name.length > 0);
}

async function eventsInDivision(division: string, token: string): Promise<string[]> {
  const ids: string[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const data = await tsGet(
      `/api/events?per_page=100&page=${page}&fields%5B%5D=Divisions`,
      token,
    );
    const rows = Array.isArray(data?.result) ? data.result : [];
    for (const ev of rows) {
      const names = divisionNamesOf(ev);
      if (names.length === 0 && typeof ev?.division === "string") names.push(ev.division);
      if (names.length === 0 && typeof ev?.division_name === "string") names.push(ev.division_name);
      if (names.includes(division) && ev?.id !== undefined) {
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
  let topScoreFailed = false;
  if (targetType !== "league" || targetId !== "pada-global") {
    try {
      const fromTopScore = await resolveViaTopScore(targetType, targetId, authorToken);
      // An empty array is a real answer ("nobody is registered"), not a
      // failure. Falling back to the mirror in that case notified every user
      // in every team for a league/division post.
      if (fromTopScore !== null) return fromTopScore;
      topScoreFailed = true;
    } catch (err) {
      topScoreFailed = true;
      console.error("TopScore recipient resolution failed, falling back to Supabase:", err);
    }
  }

  if (targetType === "league" && targetId === "pada-global") {
    // Org-wide announcement: every registered device.
    const { data, error } = await supabase
      .from("user_push_tokens")
      .select("topscore_person_id");
    if (error) throw new Error(`Failed to fetch recipients: ${error.message}`);
    return [...new Set((data ?? []).map((m: { topscore_person_id: string }) => m.topscore_person_id))];
  }

  // Mirror fallbacks are safe only when the target itself scopes the rows.
  // For a league event the mirror has no event linkage, and returning every
  // team member would notify people outside the league.
  if (!topScoreFailed) return [];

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
  return [];
}

serve(async (req) => {
  if (!(await isAuthorized(req))) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  }

  try {
    const payload = await req.json();
    // Author's TopScore token, supplied by create-announcement. Lets the
    // resolver read registrations/rosters with the author's own permissions
    // (e.g. coordinators can list event registrations).
    const authorToken: string | undefined =
      typeof payload.topscoreToken === "string" && payload.topscoreToken.length > 0 ? payload.topscoreToken : undefined;

    // Never trust a caller-supplied announcement record: re-read it from the
    // database so a leaked webhook secret cannot fabricate titles/targets.
    const announcementId: string | undefined =
      payload?.record?.id ?? payload?.announcement_id ?? payload?.announcement?.id;

    if (!announcementId || typeof announcementId !== "string") {
      return new Response(JSON.stringify({ error: "No announcement id found in payload" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      console.error("notify-urgent-announcement: missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY");
      return new Response(JSON.stringify({ error: "Function is not configured" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    }

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

    const { data: announcement, error: loadError } = await supabase
      .from("announcements")
      .select("id, title, content, announcement_type, target_type, target_id, is_urgent")
      .eq("id", announcementId)
      .single();

    if (loadError || !announcement) {
      console.error("notify-urgent-announcement: announcement not found:", announcementId, loadError?.message);
      return new Response(JSON.stringify({ error: "Announcement not found" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    }

    // Defense in depth: this function sends immediate pushes, and the app's
    // composer promises that only urgent posts do that. Never push a normal
    // announcement even if a caller invokes the function directly.
    if (announcement.is_urgent !== true) {
      return new Response(JSON.stringify({ message: "Not urgent, no push sent", notified: 0 }), {
        headers: { "Content-Type": "application/json" },
      });
    }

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
        .select("topscore_person_id, push_enabled, announcements_enabled, notification_timing, quiet_hours_start, quiet_hours_end, quiet_hours_timezone, league_announcements_enabled, game_announcements_enabled, pada_org_announcements_enabled")
        .in("topscore_person_id", userIdsWithTokens.slice(i, i + IN_CHUNK));
      if (prefsError) {
        throw new Error(`Failed to fetch user preferences: ${prefsError.message}`);
      }
      preferences.push(...(data ?? []));
    }

    const prefMap = new Map(preferences.map((p) => [p.topscore_person_id, p]));

    const enabledTokens: PushTokenRecord[] = [];
    const now = new Date();
    // Quiet hours are wall-clock times in the user's own timezone (IANA name
    // stored with their preferences). Falls back to UTC when unset/invalid.
    const timeInZone = (tz: unknown): string => {
      const zone = typeof tz === "string" && tz ? tz : "UTC";
      try {
        return new Intl.DateTimeFormat("en-GB", {
          timeZone: zone,
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
        }).format(now);
      } catch {
        return now.toISOString().slice(11, 16);
      }
    };

    for (const token of tokens) {
      const pref = prefMap.get(token.topscore_person_id);

      // No preferences row means the user never opted out — default to enabled.
      if (pref && pref.push_enabled === false) continue;
      // `announcements_enabled` is the master switch the settings screen shows.
      if (pref && pref.announcements_enabled === false) continue;
      // Only immediate delivery is implemented. A user who selected batched or
      // digest must not receive an immediate push; their feed still updates.
      const timing = typeof pref?.notification_timing === "string" ? pref.notification_timing : "immediate";
      if (timing !== "immediate") continue;
      if (announcementType === "game" && pref?.game_announcements_enabled === false) continue;
      if (announcementType === "league_longterm" && pref?.league_announcements_enabled === false) continue;
      if (announcementType === "pada_org" && pref?.pada_org_announcements_enabled === false) continue;

      if (pref?.quiet_hours_start && pref?.quiet_hours_end) {
        const currentTime = timeInZone((pref as { quiet_hours_timezone?: string | null }).quiet_hours_timezone);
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

    const plainBody = toPlainText(announcement.content);
    const messages = enabledTokens.map((t) => ({
      to: t.push_token,
      sound: "default",
      title: `🚨 ${toPlainText(announcement.title)}`,
      body: plainBody.slice(0, 200),
      data: { announcementId: announcement.id, type: announcementType },
      channelId: "urgent",
      priority: "high",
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
    return new Response(JSON.stringify({ error: "Internal server error" }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
});
