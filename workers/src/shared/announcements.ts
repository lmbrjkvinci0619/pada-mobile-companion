// Audience resolution + D1 reads shared between `list-announcements`,
// `announcement-reads`, and `home-bootstrap`.

import type { D1Database } from "../types.ts";
import { tsFetch } from "./topscore.ts";
import { asBool } from "./cors.ts";

export const DEFAULT_ANNOUNCEMENT_LIMIT = 50;
export const MAX_ANNOUNCEMENT_LIMIT = 100;

export const ANNOUNCEMENT_COLUMNS =
  "a.id, a.author_id, a.author_name, a.author_role, a.announcement_type, a.target_type, a.target_id, a.title, a.content, a.is_urgent, a.created_at, a.expires_at";

const AUDIENCE_FRESH_MS = 5 * 60 * 1000;
const AUDIENCE_STALE_MS = 60 * 60 * 1000;
const AUDIENCE_DEGRADED_MS = 60 * 1000;
const MAX_AUDIENCE_PAGES = 20;

interface AudienceCacheRow {
  keys_json: string;
  degraded: number;
  refreshed_at: string;
  fresh_until: string;
  stale_until: string;
}

interface ListFetchResult {
  ok: boolean;
  rows: Array<Record<string, unknown>>;
  error?: string;
}

async function fetchAllAudienceRows(path: string, token: string): Promise<ListFetchResult> {
  const rows: Array<Record<string, unknown>> = [];
  const sep = path.includes("?") ? "&" : "?";
  for (let page = 1; page <= MAX_AUDIENCE_PAGES; page++) {
    const res = await tsFetch(`${path}${sep}per_page=100&page=${page}`, {
      token,
      retries: 1,
      maxRetryWaitMs: 1500,
    });
    if (res.status !== 200) {
      return {
        ok: false,
        rows,
        error: res.error ?? `TopScore returned ${res.status}`,
      };
    }
    const result = (res.body as { result?: unknown } | null)?.result;
    if (!Array.isArray(result)) {
      return { ok: false, rows, error: "TopScore returned a malformed list" };
    }
    for (const row of result) {
      if (row && typeof row === "object" && !Array.isArray(row)) {
        rows.push(row as Record<string, unknown>);
      }
    }
    if (result.length < 100) return { ok: true, rows };
  }
  return { ok: true, rows };
}

function parseCachedKeys(row: AudienceCacheRow | null): string[] | null {
  if (!row || typeof row.keys_json !== "string") return null;
  try {
    const parsed = JSON.parse(row.keys_json) as unknown;
    if (!Array.isArray(parsed)) return null;
    return parsed.filter(
      (key): key is string => typeof key === "string" && key.length > 0 && key.length <= 200,
    );
  } catch {
    return null;
  }
}

async function readAudienceCache(
  db: D1Database,
  personId: string,
): Promise<AudienceCacheRow | null> {
  try {
    return await db
      .prepare(
        `SELECT keys_json, degraded, refreshed_at, fresh_until, stale_until
         FROM audience_cache WHERE topscore_person_id = ?`,
      )
      .bind(personId)
      .first<AudienceCacheRow>();
  } catch (err) {
    console.error("audience_cache read failed:", err instanceof Error ? err.message : String(err));
    return null;
  }
}

async function writeAudienceCache(
  db: D1Database,
  personId: string,
  keys: string[],
  degraded: boolean,
  nowMs: number,
): Promise<void> {
  const nowIso = new Date(nowMs).toISOString();
  const freshUntil = new Date(
    nowMs + (degraded ? AUDIENCE_DEGRADED_MS : AUDIENCE_FRESH_MS),
  ).toISOString();
  const staleUntil = new Date(nowMs + (degraded ? AUDIENCE_DEGRADED_MS : AUDIENCE_STALE_MS)).toISOString();
  try {
    await db
      .prepare(
        `INSERT INTO audience_cache
           (topscore_person_id, keys_json, degraded, refreshed_at, fresh_until, stale_until)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(topscore_person_id) DO UPDATE SET
           keys_json = excluded.keys_json,
           degraded = excluded.degraded,
           refreshed_at = excluded.refreshed_at,
           fresh_until = excluded.fresh_until,
           stale_until = excluded.stale_until`,
      )
      .bind(personId, JSON.stringify(keys), degraded ? 1 : 0, nowIso, freshUntil, staleUntil)
      .run();
  } catch (err) {
    console.error("audience_cache write failed:", err instanceof Error ? err.message : String(err));
  }
}

export function addDivisionKeys(keys: Set<string>, event: Record<string, unknown>): void {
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

function normalizeKeys(keys: Iterable<string>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const key of keys) {
    if (typeof key !== "string") continue;
    const trimmed = key.trim();
    if (!trimmed || trimmed.length > 200 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

async function readMirrorAudienceKeys(db: D1Database, personId: string): Promise<Set<string>> {
  const keys = new Set<string>();
  try {
    const { results } = await db
      .prepare(
        `SELECT t.topscore_id AS topscore_id, t.division AS division
         FROM team_members tm
         JOIN teams t ON t.id = tm.team_id
         WHERE tm.topscore_person_id = ?`,
      )
      .bind(personId)
      .all<{ topscore_id: string | null; division: string | null }>();
    for (const row of results ?? []) {
      if (typeof row.topscore_id === "string" && row.topscore_id.length > 0) keys.add(row.topscore_id);
      if (typeof row.division === "string" && row.division.length > 0) keys.add(row.division);
    }
  } catch (err) {
    console.error("resolveAudienceKeys mirror lookup failed:", err instanceof Error ? err.message : String(err));
  }
  return keys;
}

/**
 * Resolves every audience key the caller should see. Results are cached in
 * `audience_cache` (5 min fresh / 60 min stale) so announcement list, home and
 * signal polling do not hit TopScore live on every request.
 *
 * Upstream failures are never silently reported as "no teams":
 *   - a still-usable stale cache row is served instead;
 *   - otherwise mirror memberships + `pada-global` are returned and a short
 *     degraded cache entry (60 s) avoids hammering a failing upstream.
 * Pagination walks all pages (up to 20 x 100 rows) and no keys are sliced away.
 */
export async function resolveAudienceKeys(
  db: D1Database,
  personId: string,
  token: string,
): Promise<string[]> {
  const nowMs = Date.now();
  const cached = await readAudienceCache(db, personId);
  const cachedKeys = parseCachedKeys(cached);
  if (cached && cachedKeys) {
    const freshUntil = Date.parse(cached.fresh_until);
    if (Number.isFinite(freshUntil) && nowMs < freshUntil) {
      return normalizeKeys(["pada-global", ...cachedKeys]);
    }
  }

  const keys = new Set<string>(["pada-global"]);
  for (const key of await readMirrorAudienceKeys(db, personId)) keys.add(key);

  const [teamsFetch, eventsFetch] = await Promise.all([
    fetchAllAudienceRows(`/api/teams?person_id=${encodeURIComponent(personId)}`, token),
    fetchAllAudienceRows(
      `/api/events?person_id=${encodeURIComponent(personId)}&start=all&fields%5B%5D=Divisions`,
      token,
    ),
  ]);

  const upstreamOk = teamsFetch.ok && eventsFetch.ok;
  if (!upstreamOk) {
    const errors = [
      teamsFetch.ok ? null : `teams: ${teamsFetch.error}`,
      eventsFetch.ok ? null : `events: ${eventsFetch.error}`,
    ]
      .filter(Boolean)
      .join("; ");
    console.error(`resolveAudienceKeys upstream lookup degraded for ${personId}: ${errors}`);

    // Prefer a still-usable stale cache row over a partial live result.
    if (cached && cachedKeys) {
      const staleUntil = Date.parse(cached.stale_until);
      if (Number.isFinite(staleUntil) && nowMs < staleUntil) {
        return normalizeKeys(["pada-global", ...cachedKeys]);
      }
    }
  }

  for (const team of teamsFetch.rows) {
    if (team.id !== undefined && team.id !== null) keys.add(String(team.id));
    if (typeof team.division_name === "string" && team.division_name.length > 0) {
      keys.add(team.division_name);
    }
    if (typeof team.division === "string" && team.division.length > 0) keys.add(team.division);
  }

  for (const event of eventsFetch.rows) {
    if (event.id !== undefined && event.id !== null) keys.add(String(event.id));
    addDivisionKeys(keys, event);
  }

  const result = normalizeKeys(keys);
  await writeAudienceCache(db, personId, result, !upstreamOk, nowMs);
  return result;
}

export function normalizeAnnouncementRow<T extends Record<string, unknown>>(row: T): T {
  if (!row || typeof row !== "object") return row;
  return { ...row, is_urgent: asBool(row.is_urgent) };
}

export interface AnnouncementListResult {
  rows: Array<Record<string, unknown>>;
  pagination: { total: number; limit: number; offset: number; hasMore: boolean; nextOffset: number };
}

export async function listAudienceAnnouncements(
  db: D1Database,
  personId: string,
  token: string,
  options: { limit?: number; offset?: number; audienceKeys?: string[] } = {},
): Promise<AnnouncementListResult> {
  const requestedLimit = Number(options.limit ?? DEFAULT_ANNOUNCEMENT_LIMIT);
  const limit = Math.min(
    Math.max(Number.isFinite(requestedLimit) ? Math.floor(requestedLimit) : DEFAULT_ANNOUNCEMENT_LIMIT, 1),
    MAX_ANNOUNCEMENT_LIMIT,
  );
  const requestedOffset = Number(options.offset ?? 0);
  const offset = Math.max(Number.isFinite(requestedOffset) ? Math.floor(requestedOffset) : 0, 0);
  const audienceKeys = options.audienceKeys ?? (await resolveAudienceKeys(db, personId, token));

  const nowIso = new Date().toISOString();
  const audienceJson = JSON.stringify(audienceKeys);
  const whereClause = `WHERE (a.expires_at IS NULL OR a.expires_at > ?)
         AND (
           a.author_id = ?
           OR EXISTS (
             SELECT 1 FROM announcement_audiences aa
             WHERE aa.announcement_id = a.id
               AND aa.audience_key IN (SELECT value FROM json_each(?))
           )
         )`;

  // Total is counted independently of the requested page: COUNT(*) OVER ()
  // disappears once an offset lands past the final row.
  const [countRow, { results }] = await Promise.all([
    db
      .prepare(`SELECT COUNT(*) AS total FROM announcements a ${whereClause}`)
      .bind(nowIso, personId, audienceJson)
      .first<{ total: number }>(),
    db
      .prepare(
        `SELECT ${ANNOUNCEMENT_COLUMNS}
         FROM announcements a
         ${whereClause}
         ORDER BY a.created_at DESC
         LIMIT ? OFFSET ?`,
      )
      .bind(nowIso, personId, audienceJson, limit, offset)
      .all<Record<string, unknown>>(),
  ]);

  const rows = Array.isArray(results) ? results : [];
  const total = Number(countRow?.total ?? 0);
  const dataRows = rows.map((row) => normalizeAnnouncementRow(row));

  return {
    rows: dataRows,
    pagination: {
      total,
      limit,
      offset,
      hasMore: offset + dataRows.length < total,
      nextOffset: offset + dataRows.length,
    },
  };
}

export async function getAudienceAnnouncement(
  db: D1Database,
  personId: string,
  token: string,
  id: string,
  audienceKeys?: string[],
): Promise<Record<string, unknown> | null> {
  const keys = audienceKeys ?? (await resolveAudienceKeys(db, personId, token));
  const row = await db
    .prepare(
      `SELECT ${ANNOUNCEMENT_COLUMNS}
       FROM announcements a
       WHERE a.id = ?
         AND (
           a.author_id = ?
           OR EXISTS (
             SELECT 1 FROM announcement_audiences aa
             WHERE aa.announcement_id = a.id
               AND aa.audience_key IN (SELECT value FROM json_each(?))
           )
         )
       LIMIT 1`,
    )
    .bind(id, personId, JSON.stringify(keys))
    .first<Record<string, unknown>>();
  return row ? normalizeAnnouncementRow(row) : null;
}
