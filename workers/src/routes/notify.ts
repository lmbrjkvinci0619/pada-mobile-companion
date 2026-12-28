// Urgent announcement push fan-out.
//
// Authorization: `x-notify-secret` matching NOTIFY_FUNCTION_SECRET, or
// `Authorization: Bearer <SERVICE_SECRET>` (falling back to the notify secret),
// compared in constant time via SHA-256 digests. Internal callers (create /
// manage announcement) call notifyUrgent in-process, avoiding cross-function
// HTTP.

import type { D1Database, Env, ExecutionContext } from "../types.ts";
import { asBool, isRecord, jsonResponse } from "../shared/cors.ts";
import { readTextCapped, sleep } from "../shared/http.ts";
import { inputChunks } from "../shared/sql.ts";
import { getAppToken } from "../shared/topscore.ts";
import { tsGetSequential, sleepMs } from "../shared/tsSequential.ts";
import { timingSafeEqual } from "../shared/cors.ts";
import { readJsonBody } from "../shared/http.ts";
import { runtime } from "../shared/runtime.ts";
import { configureRuntime } from "../shared/runtime.ts";

const MAX_EVENTS_PER_RESOLUTION = 5;
const MAX_TEAMS_PER_EVENT = 40;
const MAX_PAGES = 5;
const TS_REQUEST_DELAY_MS = 400;
const IN_CHUNK = 80;

// Durable push fan-out tuning. The initial pass is bounded so a route response
// (and its 30 s waitUntil budget) is never held hostage by a huge audience; the
// remaining recipients are resumed by the scheduled handler.
const NOTIFY_PASS_BUDGET_MS = 20_000;
const JOB_LOCK_MS = 60_000;
const JOB_MAX_ATTEMPTS = 5;
const JOB_RECIPIENT_CHUNK = 100;
const EXPO_MAX_MESSAGES_PER_REQUEST = 100;
const EXPO_MAX_RESPONSE_BYTES = 512 * 1024;

interface PushTokenRecord {
  topscore_person_id: string;
  push_token: string;
}

interface PreferenceRecord {
  topscore_person_id: string;
  push_enabled: number | boolean;
  announcements_enabled: number | boolean;
  league_announcements_enabled: number | boolean;
  game_announcements_enabled: number | boolean;
  pada_org_announcements_enabled: number | boolean;
}

interface NotifyAnnouncementRow {
  id: string;
  title: string;
  content: string;
  announcement_type: string;
  target_type: string;
  target_id: string;
  is_urgent: number | boolean;
  expires_at: string | null;
}

function announcementIsExpired(announcement: NotifyAnnouncementRow, nowMs: number): boolean {
  if (!announcement.expires_at) return false;
  const expiresMs = Date.parse(announcement.expires_at);
  return Number.isFinite(expiresMs) && expiresMs <= nowMs;
}

function announcementIsActiveUrgent(announcement: NotifyAnnouncementRow, nowMs: number): boolean {
  return asBool(announcement.is_urgent) && !announcementIsExpired(announcement, nowMs);
}

export async function isNotifyAuthorized(req: Request): Promise<boolean> {
  const config = runtime();
  const notifySecret = config.notifySecret;
  const serviceSecret = config.serviceSecret;
  if (notifySecret) {
    const headerSecret = req.headers.get("x-notify-secret") ?? "";
    if (await timingSafeEqual(headerSecret, notifySecret)) return true;
  }
  if (serviceSecret) {
    const auth = req.headers.get("authorization") ?? "";
    if (await timingSafeEqual(auth, `Bearer ${serviceSecret}`)) return true;
  }
  return false;
}

function tsGet(path: string, token: string): Promise<unknown | null> {
  return tsGetSequential(path, token, {
    attempts: 4,
    delayMs: TS_REQUEST_DELAY_MS,
    timeoutMs: 8000,
  });
}

function extractPersonId(row: Record<string, unknown>): string | null {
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

function rowsOf(data: unknown): Array<Record<string, unknown>> {
  const result = (data as { result?: unknown } | null)?.result;
  return Array.isArray(result) ? (result as Array<Record<string, unknown>>) : [];
}

async function registrationsForEvent(eventId: string, token: string): Promise<string[] | null> {
  const ids: string[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const data = await tsGet(
      `/api/registrations?event_id=${encodeURIComponent(eventId)}&per_page=100&page=${page}`,
      token,
    );
    if (!data) return null;
    const rows = rowsOf(data);
    for (const row of rows) {
      const id = extractPersonId(row);
      if (id) ids.push(id);
    }
    if (rows.length < 100) break;
    await sleep(TS_REQUEST_DELAY_MS);
  }
  return ids;
}

async function personIdsOnTeamForEvent(
  teamId: string,
  eventId: string,
  token: string,
): Promise<string[] | null> {
  const ids: string[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const data = await tsGet(
      `/api/persons?team_id=${encodeURIComponent(teamId)}&event_id=${encodeURIComponent(eventId)}&per_page=100&page=${page}`,
      token,
    );
    if (!data) return null;
    const rows = rowsOf(data);
    for (const p of rows) {
      const id = p?.id ?? p?.person_id;
      if (id !== undefined && id !== null) ids.push(String(id));
    }
    if (rows.length < 100) break;
  }
  return ids;
}

async function teamsForEvent(eventId: string, token: string): Promise<string[] | null> {
  const ids: string[] = [];
  for (let page = 1; page <= MAX_PAGES && ids.length < MAX_TEAMS_PER_EVENT; page++) {
    const data = await tsGet(
      `/api/teams?event_id=${encodeURIComponent(eventId)}&per_page=100&page=${page}`,
      token,
    );
    if (!data) return null;
    const rows = rowsOf(data);
    for (const t of rows) {
      if (t?.id !== undefined && t?.id !== null) ids.push(String(t.id));
    }
    if (rows.length < 100) break;
  }
  return ids.slice(0, MAX_TEAMS_PER_EVENT);
}

async function eventsForTeam(teamId: string, token: string): Promise<string[] | null> {
  const seen = new Set<string>();
  for (let page = 1; page <= MAX_PAGES; page++) {
    const data = await tsGet(
      `/api/games?team_id=${encodeURIComponent(teamId)}&per_page=100&page=${page}`,
      token,
    );
    if (!data) return null;
    const games = rowsOf(data);
    for (const g of games) {
      const id = g?.event_id;
      if (id !== undefined && id !== null) seen.add(String(id));
      if (seen.size >= MAX_EVENTS_PER_RESOLUTION) return [...seen];
    }
    if (games.length < 100) break;
  }
  return [...seen];
}

function divisionNamesOf(ev: Record<string, unknown>): string[] {
  const embedded = ev?.Divisions;
  if (!embedded) return [];
  const divisions = Array.isArray(embedded) ? embedded : [embedded];
  return divisions
    .map((division) => (division as { name?: unknown } | null)?.name)
    .filter((name): name is string => typeof name === "string" && name.length > 0);
}

async function eventsInDivision(division: string, token: string): Promise<string[] | null> {
  const ids: string[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    // Must explicitly request embedded Divisions; otherwise TopScore omits the
    // field and division targeting silently resolves to zero recipients.
    const data = await tsGet(`/api/events?per_page=100&page=${page}&fields%5B%5D=Divisions`, token);
    if (!data) return null;
    const rows = rowsOf(data);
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
  const token = authorToken || (await getAppToken());
  if (!token) return null;
  const ids = new Set<string>();

  if (targetType === "team") {
    const eventIds = await eventsForTeam(targetId, token);
    if (eventIds === null) return null;
    if (eventIds.length === 0) return [];
    for (const ev of eventIds) {
      const roster = await personIdsOnTeamForEvent(targetId, ev, token);
      if (roster === null) return null;
      roster.forEach((id) => ids.add(id));
    }
    return [...ids];
  }

  let eventIds: string[] = [];
  if (targetType === "division") {
    const resolved = await eventsInDivision(targetId, token);
    if (resolved === null) return null;
    eventIds = resolved;
  } else if (targetType === "league") {
    eventIds = [targetId];
  }

  for (const eventId of eventIds.slice(0, MAX_EVENTS_PER_RESOLUTION)) {
    const registered = await registrationsForEvent(eventId, token);
    if (registered === null) return null;
    if (registered.length > 0) {
      registered.forEach((id) => ids.add(id));
      continue;
    }
    const teamIds = await teamsForEvent(eventId, token);
    if (teamIds === null) return null;
    for (const teamId of teamIds) {
      const roster = await personIdsOnTeamForEvent(teamId, eventId, token);
      if (roster === null) return null;
      roster.forEach((id) => ids.add(id));
    }
  }
  return [...ids];
}

async function resolveRecipientIds(
  db: D1Database,
  targetType: string,
  targetId: string,
  authorToken?: string,
): Promise<string[]> {
  if (targetType === "league" && targetId === "pada-global") {
    const { results } = await db
      .prepare("SELECT DISTINCT topscore_person_id FROM user_push_tokens")
      .all<{ topscore_person_id: string }>();
    return (results ?? []).map((row) => row.topscore_person_id);
  }

  let topScoreFailed = false;
  try {
    const fromTopScore = await resolveViaTopScore(targetType, targetId, authorToken);
    if (fromTopScore !== null) return fromTopScore;
    topScoreFailed = true;
  } catch (err) {
    topScoreFailed = true;
    console.error("TopScore recipient resolution failed, falling back to mirror:", err);
  }

  if (!topScoreFailed) return [];

  if (targetType === "team" && targetId) {
    const { results } = await db
      .prepare(
        `SELECT DISTINCT tm.topscore_person_id AS topscore_person_id
         FROM team_members tm
         JOIN teams t ON t.id = tm.team_id
         WHERE t.topscore_id = ?`,
      )
      .bind(targetId)
      .all<{ topscore_person_id: string }>();
    return (results ?? []).map((row) => row.topscore_person_id);
  }
  if (targetType === "division" && targetId) {
    const { results } = await db
      .prepare(
        `SELECT DISTINCT tm.topscore_person_id AS topscore_person_id
         FROM team_members tm
         JOIN teams t ON t.id = tm.team_id
         WHERE t.division = ?`,
      )
      .bind(targetId)
      .all<{ topscore_person_id: string }>();
    return (results ?? []).map((row) => row.topscore_person_id);
  }
  return [];
}

async function fetchTokensForUsers(db: D1Database, userIds: string[]): Promise<PushTokenRecord[]> {
  const tokens: PushTokenRecord[] = [];
  for (const chunk of inputChunks(userIds, IN_CHUNK)) {
    const placeholders = chunk.map(() => "?").join(", ");
    const { results } = await db
      .prepare(
        `SELECT topscore_person_id, push_token FROM user_push_tokens
         WHERE topscore_person_id IN (${placeholders})`,
      )
      .bind(...chunk)
      .all<PushTokenRecord>();
    tokens.push(...(results ?? []));
  }
  return tokens;
}

async function fetchPreferencesForUsers(db: D1Database, userIds: string[]): Promise<PreferenceRecord[]> {
  const preferences: PreferenceRecord[] = [];
  for (const chunk of inputChunks(userIds, IN_CHUNK)) {
    const placeholders = chunk.map(() => "?").join(", ");
    const { results } = await db
      .prepare(
        `SELECT topscore_person_id, push_enabled, announcements_enabled,
                league_announcements_enabled, game_announcements_enabled,
                pada_org_announcements_enabled
         FROM user_preferences
         WHERE topscore_person_id IN (${placeholders})`,
      )
      .bind(...chunk)
      .all<PreferenceRecord>();
    preferences.push(...(results ?? []));
  }
  return preferences;
}

interface ExpoTicket {
  status?: string;
  details?: { error?: string };
}

interface ExpoPushResult {
  ok: boolean;
  status: number;
  tickets: ExpoTicket[];
  error: string | null;
}

async function postExpoPush(
  messages: Array<Record<string, unknown>>,
  accessToken: string,
): Promise<ExpoPushResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch("https://exp.host/--/api/v2/push/send", {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify(messages),
      signal: controller.signal,
    });
    const textResult = await readTextCapped(response, EXPO_MAX_RESPONSE_BYTES);
    if (!textResult.ok) {
      return {
        ok: false,
        status: response.status,
        tickets: [],
        error: `Expo push response unreadable or too large (${response.status})`,
      };
    }
    let result: unknown = null;
    if (textResult.text.length > 0) {
      try {
        result = JSON.parse(textResult.text);
      } catch {
        return {
          ok: response.ok,
          status: response.status,
          tickets: [],
          error: response.ok ? "Invalid JSON from Expo push service" : `Expo push request failed (${response.status})`,
        };
      }
    }
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        tickets: [],
        error: `Expo push request failed (${response.status})`,
      };
    }
    const rawData = (result as { data?: unknown } | null)?.data;
    const tickets: ExpoTicket[] = Array.isArray(rawData)
      ? (rawData as ExpoTicket[])
      : rawData && typeof rawData === "object"
        ? [rawData as ExpoTicket]
        : [];
    return { ok: true, status: response.status, tickets, error: null };
  } catch (err) {
    const aborted = err instanceof Error && err.name === "AbortError";
    return {
      ok: false,
      status: 0,
      tickets: [],
      error: aborted
        ? "Expo push request timed out"
        : err instanceof Error
          ? err.message
          : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

interface PushJobRow {
  id: string;
  announcement_id: string;
  status: string;
  recipient_ids_json: string | null;
  delivered_count: number;
  notified: number;
  stale_removed: number;
  attempts: number;
  last_error: string | null;
  locked_until: string | null;
}

export interface PushJobPassResult {
  claimed: boolean;
  done: boolean;
  notified: number;
  staleRemoved: number;
  error: string | null;
  jobStatus: string | null;
}

function parseRecipientIds(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const entry of parsed) {
      if (typeof entry !== "string" || entry.length === 0) continue;
      const value = entry.trim();
      if (!value || seen.has(value)) continue;
      seen.add(value);
      out.push(value);
    }
    return out;
  } catch {
    return [];
  }
}

function preferenceAllows(pref: PreferenceRecord | undefined, announcement: NotifyAnnouncementRow): boolean {
  // No preferences row means the user never opted out — default to enabled.
  if (!pref) return true;
  if (!asBool(pref.push_enabled)) return false;
  if (!asBool(pref.announcements_enabled)) return false;
  if (announcement.announcement_type === "game" && !asBool(pref.game_announcements_enabled)) return false;
  if (
    announcement.announcement_type === "league_longterm" &&
    !asBool(pref.league_announcements_enabled)
  ) {
    return false;
  }
  if (
    announcement.announcement_type === "pada_org" &&
    !asBool(pref.pada_org_announcements_enabled)
  ) {
    return false;
  }
  return true;
}

function buildPushMessage(
  pushToken: string,
  announcement: NotifyAnnouncementRow,
): Record<string, unknown> {
  return {
    to: pushToken,
    sound: "default",
    title: `🚨 ${toPlainText(announcement.title)}`,
    body: toPlainText(announcement.content).slice(0, 200),
    data: { announcementId: announcement.id, type: announcement.announcement_type },
    channelId: "urgent",
    priority: "high",
  };
}

async function saveJobProgress(
  db: D1Database,
  jobId: string,
  nextOffset: number,
  notifiedDelta: number,
  staleDelta: number,
  final: boolean,
  nowMs: number,
): Promise<void> {
  const nowIso = new Date(nowMs).toISOString();
  const lockedUntil = final ? null : new Date(nowMs + JOB_LOCK_MS).toISOString();
  await db
    .prepare(
      `UPDATE push_delivery_jobs
       SET delivered_count = ?, notified = notified + ?, stale_removed = stale_removed + ?,
           status = ?, last_error = NULL, attempts = 0, locked_until = ?, updated_at = ?
       WHERE id = ? AND status = 'processing'`,
    )
    .bind(
      nextOffset,
      notifiedDelta,
      staleDelta,
      final ? "done" : "processing",
      lockedUntil,
      nowIso,
      jobId,
    )
    .run();
}

async function releaseJobPending(db: D1Database, jobId: string, nowMs: number): Promise<void> {
  const nowIso = new Date(nowMs).toISOString();
  await db
    .prepare(
      `UPDATE push_delivery_jobs
       SET status = 'pending', attempts = 0, locked_until = NULL, updated_at = ?
       WHERE id = ? AND status = 'processing'`,
    )
    .bind(nowIso, jobId)
    .run();
}

async function failJobPass(
  db: D1Database,
  jobId: string,
  attempts: number,
  message: string,
  nowMs: number,
): Promise<"failed" | "pending"> {
  const nowIso = new Date(nowMs).toISOString();
  const failed = attempts >= JOB_MAX_ATTEMPTS;
  const retryAt = new Date(nowMs + Math.min(60_000, Math.max(5_000, attempts * 10_000))).toISOString();
  await db
    .prepare(
      `UPDATE push_delivery_jobs
       SET status = ?, last_error = ?, locked_until = ?, updated_at = ?
       WHERE id = ?`,
    )
    .bind(
      failed ? "failed" : "pending",
      message.slice(0, 500),
      failed ? null : retryAt,
      nowIso,
      jobId,
    )
    .run();
  return failed ? "failed" : "pending";
}

/**
 * Atomically claims a durable push job and delivers a bounded number of Expo
 * chunks. Progress (`delivered_count`, `notified`, `stale_removed`) is persisted
 * after every successful batch, so cron can resume after a timeout or isolate
 * eviction without duplicate sends or lost recipients.
 */
export async function processPushJob(
  db: D1Database,
  jobId: string,
  options: { maxDurationMs?: number; now?: () => number } = {},
): Promise<PushJobPassResult> {
  const nowFn = options.now ?? Date.now;
  const startMs = nowFn();
  const budgetMs = options.maxDurationMs ?? NOTIFY_PASS_BUDGET_MS;
  const claimNow = nowFn();
  const claimIso = new Date(claimNow).toISOString();
  const limitIso = new Date(claimNow + JOB_LOCK_MS).toISOString();
  const claim = await db
    .prepare(
      `UPDATE push_delivery_jobs
       SET status = 'processing', attempts = attempts + 1, locked_until = ?, updated_at = ?
       WHERE id = ? AND status IN ('pending', 'processing')
         AND (locked_until IS NULL OR locked_until <= ?)`,
    )
    .bind(limitIso, claimIso, jobId, claimIso)
    .run();
  if ((claim.meta?.changes ?? 0) === 0) {
    const current = await db
      .prepare("SELECT notified, stale_removed, status FROM push_delivery_jobs WHERE id = ?")
      .bind(jobId)
      .first<{ notified: number; stale_removed: number; status: string }>();
    return {
      claimed: false,
      done: current?.status === "done",
      notified: 0,
      staleRemoved: 0,
      error: current?.status === "failed" ? "Push delivery failed" : null,
      jobStatus: current?.status ?? null,
    };
  }

  const job = await db
    .prepare(
      `SELECT id, announcement_id, status, recipient_ids_json, delivered_count,
              notified, stale_removed, attempts, last_error, locked_until
       FROM push_delivery_jobs WHERE id = ?`,
    )
    .bind(jobId)
    .first<PushJobRow>();
  if (!job) {
    return { claimed: true, done: false, notified: 0, staleRemoved: 0, error: "Push job not found", jobStatus: null };
  }

  let notifiedDelta = 0;
  let staleDelta = 0;
  const attempts = Number(job.attempts ?? 1);
  const recipients = parseRecipientIds(job.recipient_ids_json);
  let offset = Math.max(0, Math.min(Number(job.delivered_count ?? 0), recipients.length));

  const announcement = await db
    .prepare(
      `SELECT id, title, content, announcement_type, target_type, target_id, is_urgent, expires_at
       FROM announcements WHERE id = ?`,
    )
    .bind(job.announcement_id)
    .first<NotifyAnnouncementRow>();
  if (!announcement) {
    const jobStatus = await failJobPass(db, jobId, JOB_MAX_ATTEMPTS, "Announcement not found", nowFn());
    return { claimed: true, done: false, notified: 0, staleRemoved: 0, error: "Announcement not found", jobStatus };
  }
  if (!announcementIsActiveUrgent(announcement, nowFn())) {
    await saveJobProgress(db, jobId, recipients.length, 0, 0, true, nowFn());
    return { claimed: true, done: true, notified: 0, staleRemoved: 0, error: null, jobStatus: "done" };
  }

  const expoAccessToken = runtime().expoAccessToken;
  if (!expoAccessToken) {
    const message = "EXPO_ACCESS_TOKEN not set, push not sent";
    console.warn(`EXPO_ACCESS_TOKEN not set; skipping delivery of job ${jobId}`);
    const jobStatus = await failJobPass(db, jobId, JOB_MAX_ATTEMPTS, message, nowFn());
    return { claimed: true, done: false, notified: 0, staleRemoved: 0, error: message, jobStatus };
  }

  if (offset >= recipients.length) {
    await saveJobProgress(db, jobId, offset, 0, 0, true, nowFn());
    return { claimed: true, done: true, notified: 0, staleRemoved: 0, error: null, jobStatus: "done" };
  }

  const seenTokens = new Set<string>();

  while (offset < recipients.length) {
    if (notifiedDelta > 0 || staleDelta > 0 || offset > Number(job.delivered_count ?? 0)) {
      if (nowFn() - startMs >= budgetMs) {
        await releaseJobPending(db, jobId, nowFn());
        return { claimed: true, done: false, notified: notifiedDelta, staleRemoved: staleDelta, error: null, jobStatus: "pending" };
      }
    } else if (nowFn() - startMs >= budgetMs) {
      await releaseJobPending(db, jobId, nowFn());
      return { claimed: true, done: false, notified: notifiedDelta, staleRemoved: staleDelta, error: null, jobStatus: "pending" };
    }
    if (!announcementIsActiveUrgent(announcement, nowFn())) {
      await saveJobProgress(db, jobId, recipients.length, notifiedDelta, staleDelta, true, nowFn());
      return { claimed: true, done: true, notified: notifiedDelta, staleRemoved: staleDelta, error: null, jobStatus: "done" };
    }

    const slice = recipients.slice(offset, offset + JOB_RECIPIENT_CHUNK);
    if (slice.length === 0) break;
    const tokens = await fetchTokensForUsers(db, slice);
    const tokensByUser = new Map<string, PushTokenRecord[]>();
    for (const token of tokens) {
      const list = tokensByUser.get(token.topscore_person_id) ?? [];
      list.push(token);
      tokensByUser.set(token.topscore_person_id, list);
    }
    const userIdsWithTokens = [...tokensByUser.keys()];
    const preferences = userIdsWithTokens.length > 0 ? await fetchPreferencesForUsers(db, userIdsWithTokens) : [];
    const prefMap = new Map(preferences.map((p) => [p.topscore_person_id, p]));

    const batch: Array<{ message: Record<string, unknown>; pushToken: string }> = [];
    let consumed = 0;
    for (const recipient of slice) {
      const pref = prefMap.get(recipient);
      if (!preferenceAllows(pref, announcement)) {
        consumed++;
        continue;
      }
      const userTokens = tokensByUser.get(recipient) ?? [];
      const unseen = userTokens.filter((token) => !seenTokens.has(token.push_token));
      if (batch.length > 0 && batch.length + unseen.length > EXPO_MAX_MESSAGES_PER_REQUEST) {
        break;
      }
      for (const token of unseen) {
        if (batch.length >= EXPO_MAX_MESSAGES_PER_REQUEST) break;
        seenTokens.add(token.push_token);
        batch.push({
          message: buildPushMessage(token.push_token, announcement),
          pushToken: token.push_token,
        });
      }
      consumed++;
    }

    let nextOffset = offset + consumed;
    if (consumed === 0) {
      // Defensive: never spin without making progress.
      break;
    }
    if (nextOffset >= recipients.length && batch.length === 0) {
      await saveJobProgress(db, jobId, nextOffset, notifiedDelta, staleDelta, true, nowFn());
      return { claimed: true, done: true, notified: notifiedDelta, staleRemoved: staleDelta, error: null, jobStatus: "done" };
    }
    if (batch.length === 0) {
      await saveJobProgress(db, jobId, nextOffset, 0, 0, nextOffset >= recipients.length, nowFn());
      if (nextOffset >= recipients.length) {
        return { claimed: true, done: true, notified: notifiedDelta, staleRemoved: staleDelta, error: null, jobStatus: "done" };
      }
      offset = nextOffset;
      continue;
    }

    const pushResult = await postExpoPush(
      batch.map((entry) => entry.message),
      expoAccessToken,
    );
    if (!pushResult.ok || pushResult.error) {
      const message = pushResult.error ?? `Expo push request failed (${pushResult.status})`;
      console.error("Expo push request failed:", pushResult.status, message);
      const jobStatus = await failJobPass(db, jobId, attempts, message, nowFn());
      return { claimed: true, done: false, notified: notifiedDelta, staleRemoved: staleDelta, error: message, jobStatus };
    }

    const staleTokens = new Set<string>();
    pushResult.tickets.forEach((ticket, idx) => {
      if (ticket?.status === "error" && ticket?.details?.error === "DeviceNotRegistered") {
        const entry = batch[idx];
        if (entry) staleTokens.add(entry.pushToken);
      }
    });
    let staleRemoved = 0;
    if (staleTokens.size > 0) {
      for (const chunk of inputChunks([...staleTokens], IN_CHUNK)) {
        const placeholders = chunk.map(() => "?").join(", ");
        try {
          await db
            .prepare(`DELETE FROM user_push_tokens WHERE push_token IN (${placeholders})`)
            .bind(...chunk)
            .run();
          staleRemoved += chunk.length;
        } catch (err) {
          console.error(
            "Failed to delete stale push tokens:",
            err instanceof Error ? err.message : String(err),
          );
        }
      }
    }

    notifiedDelta += batch.length;
    staleDelta += staleRemoved;
    const final = nextOffset >= recipients.length;
    await saveJobProgress(db, jobId, nextOffset, batch.length, staleRemoved, final, nowFn());
    offset = nextOffset;
    if (final) {
      return { claimed: true, done: true, notified: notifiedDelta, staleRemoved: staleDelta, error: null, jobStatus: "done" };
    }
  }

  if (offset >= recipients.length) {
    await saveJobProgress(db, jobId, offset, notifiedDelta, staleDelta, true, nowFn());
    return { claimed: true, done: true, notified: notifiedDelta, staleRemoved: staleDelta, error: null, jobStatus: "done" };
  }
  await releaseJobPending(db, jobId, nowFn());
  return { claimed: true, done: false, notified: notifiedDelta, staleRemoved: staleDelta, error: null, jobStatus: "pending" };
}

/** Continues a specific pending job within the caller's remaining time budget. */
export async function drainPushJobById(
  db: D1Database,
  jobId: string,
  maxDurationMs: number = NOTIFY_PASS_BUDGET_MS,
): Promise<PushJobPassResult | null> {
  const start = Date.now();
  let last: PushJobPassResult | null = null;
  while (Date.now() - start < maxDurationMs) {
    const remaining = maxDurationMs - (Date.now() - start);
    if (remaining <= 0) break;
    last = await processPushJob(db, jobId, { maxDurationMs: remaining });
    if (!last.claimed || last.done || last.error) break;
  }
  return last;
}

/**
 * Resumes queued/incomplete urgent push jobs (called by the cron handler). A
 * bounded per-run budget keeps each invocation within the Worker's limits.
 */
export async function drainPendingPushJobs(
  db: D1Database,
  options: { maxDurationMs?: number; limit?: number } = {},
): Promise<{ processed: number; remaining: number }> {
  const budgetMs = options.maxDurationMs ?? NOTIFY_PASS_BUDGET_MS;
  const limit = options.limit ?? 10;
  const start = Date.now();
  const nowIso = new Date(start).toISOString();
  const { results } = await db
    .prepare(
      `SELECT id FROM push_delivery_jobs
       WHERE status IN ('pending', 'processing')
         AND (locked_until IS NULL OR locked_until <= ?)
       ORDER BY created_at ASC
       LIMIT ?`,
    )
    .bind(nowIso, limit)
    .all<{ id: string }>();
  const jobs = results ?? [];
  let processed = 0;
  for (const job of jobs) {
    const remaining = budgetMs - (Date.now() - start);
    if (remaining <= 0) break;
    const result = await processPushJob(db, job.id, { maxDurationMs: remaining });
    if (result.claimed) processed++;
  }
  const { results: pending } = await db
    .prepare(
      `SELECT id FROM push_delivery_jobs
       WHERE status IN ('pending', 'processing')
         AND (locked_until IS NULL OR locked_until <= ?)
       LIMIT 100`,
    )
    .bind(new Date().toISOString())
    .all<{ id: string }>();
  return { processed, remaining: (pending ?? []).length };
}

export interface NotifyPayload {
  record?: unknown;
  announcement_id?: unknown;
  announcement?: unknown;
  topscoreToken?: unknown;
}

export interface NotifyOutcome {
  status: number;
  body: Record<string, unknown>;
}

/**
 * Re-reads the announcement by id and pushes only when urgent. Used both by
 * the HTTP route and by create/manage-announcement in-process.
 */
export interface NotifyUrgentOptions {
  maxDurationMs?: number;
  waitUntil?: (promise: Promise<unknown>) => void;
  now?: () => number;
}

/**
 * Re-reads the announcement by id and pushes only when urgent. Used both by
 * the HTTP route and by create/manage-announcement in-process.
 *
 * Recipient ids are persisted in `push_delivery_jobs` before any push is sent.
 * A bounded pass delivers as many Expo chunks as fit in the budget; if work
 * remains the job stays pending and is continued by `waitUntil` (when provided)
 * and by the scheduled cron handler.
 */
export async function notifyUrgent(
  db: D1Database,
  payload: NotifyPayload,
  options: NotifyUrgentOptions = {},
): Promise<NotifyOutcome> {
  const record = isRecord(payload.record) ? payload.record : null;
  const announcementRecord = isRecord(payload.announcement) ? payload.announcement : null;
  const rawId = record?.id ?? payload.announcement_id ?? announcementRecord?.id;
  if (!rawId || typeof rawId !== "string") {
    return { status: 400, body: { error: "No announcement id found in payload" } };
  }
  const announcementId = rawId;

  const announcement = await db
    .prepare(
      `SELECT id, title, content, announcement_type, target_type, target_id, is_urgent, expires_at
       FROM announcements WHERE id = ?`,
    )
    .bind(announcementId)
    .first<NotifyAnnouncementRow>();
  if (!announcement) {
    console.error("notify-urgent-announcement: announcement not found:", announcementId);
    return { status: 404, body: { error: "Announcement not found" } };
  }

  if (!asBool(announcement.is_urgent)) {
    return { status: 200, body: { message: "Not urgent, no push sent", notified: 0 } };
  }
  if (announcementIsExpired(announcement, (options.now ?? Date.now)())) {
    return { status: 200, body: { message: "Announcement expired, no push sent", notified: 0 } };
  }

  // One durable job per announcement (id == announcementId) makes retries and
  // duplicate toggle/HTTP calls idempotent.
  const existingJob = await db
    .prepare("SELECT id, status FROM push_delivery_jobs WHERE id = ?")
    .bind(announcementId)
    .first<{ id: string; status: string }>();
  if (existingJob) {
    if (existingJob.status === "done") {
      const row = await db
        .prepare("SELECT notified, stale_removed FROM push_delivery_jobs WHERE id = ?")
        .bind(announcementId)
        .first<{ notified: number; stale_removed: number }>();
      return {
        status: 200,
        body: {
          message: "Push notifications sent",
          notified: Number(row?.notified ?? 0),
          staleTokensRemoved: Number(row?.stale_removed ?? 0),
          alreadySent: true,
        },
      };
    }
    if (existingJob.status === "failed") {
      await db
        .prepare(
          `UPDATE push_delivery_jobs
           SET status = 'pending', attempts = 0, locked_until = NULL, last_error = NULL, updated_at = ?
           WHERE id = ? AND status = 'failed'`,
        )
        .bind(new Date().toISOString(), announcementId)
        .run();
    }
  } else {
    const authorToken =
      typeof payload.topscoreToken === "string" && payload.topscoreToken.length > 0
        ? payload.topscoreToken
        : undefined;

    const userIds = await resolveRecipientIds(
      db,
      announcement.target_type,
      announcement.target_id,
      authorToken,
    );
    if (userIds.length === 0) {
      return { status: 200, body: { message: "No users to notify", notified: 0 } };
    }

    await db
      .prepare(
        `INSERT OR IGNORE INTO push_delivery_jobs (id, announcement_id, recipient_ids_json, status)
         VALUES (?, ?, ?, 'pending')`,
      )
      .bind(announcementId, announcementId, JSON.stringify(userIds))
      .run();
  }

  const result = await processPushJob(db, announcementId, {
    maxDurationMs: options.maxDurationMs ?? NOTIFY_PASS_BUDGET_MS,
    now: options.now,
  });

  if (result.error && result.error.includes("EXPO_ACCESS_TOKEN")) {
    return {
      status: 200,
      body: { message: "EXPO_ACCESS_TOKEN not set, push not sent", notified: 0 },
    };
  }
  if (result.error) {
    return {
      status: 200,
      body: {
        message: "Push delivery queued for retry",
        notified: result.notified,
        queued: true,
        jobStatus: result.jobStatus,
      },
    };
  }
  if (!result.done) {
    if (options.waitUntil) {
      options.waitUntil(
        drainPushJobById(db, announcementId, NOTIFY_PASS_BUDGET_MS).catch((err) => {
          console.error(
            "notify-urgent-announcement background drain failed:",
            err instanceof Error ? err.message : String(err),
          );
        }),
      );
    }
    return {
      status: 200,
      body: {
        message: "Push notifications queued",
        notified: result.notified,
        staleTokensRemoved: result.staleRemoved,
        queued: true,
        jobStatus: result.jobStatus,
      },
    };
  }
  if (result.notified === 0) {
    return {
      status: 200,
      body: { message: "No users with notifications enabled", notified: 0, staleTokensRemoved: result.staleRemoved },
    };
  }
  return {
    status: 200,
    body: {
      message: "Push notifications sent",
      notified: result.notified,
      staleTokensRemoved: result.staleRemoved,
    },
  };
}

export async function handleNotifyUrgentAnnouncement(
  req: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  configureRuntime(env);
  if (!(await isNotifyAuthorized(req))) {
    return jsonResponse({ error: "Unauthorized" }, 401);
  }

  try {
    const parsed = await readJsonBody(req);
    if (!parsed.ok) return parsed.response;
    if (!isRecord(parsed.body)) return jsonResponse({ error: "Invalid JSON body" }, 400);

    const payload = parsed.body as NotifyPayload;
    const outcome = await notifyUrgent(env.DB, payload, {
      waitUntil: (promise) => ctx.waitUntil(promise),
    });
    return jsonResponse(outcome.body, outcome.status);
  } catch (error) {
    console.error("Push notification error:", error);
    return jsonResponse({ error: "Internal server error" }, 500);
  }
}

export { sleepMs };
