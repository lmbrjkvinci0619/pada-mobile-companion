import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { isRecord, jsonResponse, optionsResponse, type SupabaseLike } from "../_shared/cors.ts";
import { clientIp, createRateLimiter, readJsonBody } from "../_shared/http.ts";
import {
  cacheKeyFor,
  canonicalParamsHash,
  DATE_RE,
  getAppToken,
  hashToken,
  resolveCaller,
  resolveResource,
  tsFetch,
  TTL,
} from "../_shared/topscore.ts";
import {
  createSupabaseCacheStore,
  getOrFetch,
  UpstreamError,
  type CacheResult,
  type CacheRow,
  type CacheStore,
  type FetchOutcome,
} from "../_shared/cache.ts";
import { listAudienceAnnouncements } from "../_shared/announcements.ts";
import { mapAnnouncementRow, mapEvent, mapGame, mapTeam } from "../_shared/mappers.ts";
import { mapLimit } from "../_shared/roles.ts";

// Single aggregated Home request (plan §8.1).
//
// POST { topscoreToken, range? } authenticates the caller via /api/persons/me
// and then loads, in parallel:
//   * announcements (audience RPCs shared with list-announcements)
//   * the user's teams (via the shared topscore_cache, caller token)
//   * the public current-events list (via topscore_cache, app token if usable)
//   * the user's games for the canonical ±6 month window (caller token,
//     pages fetched with bounded concurrency)
//
// Response sections mirror the client's existing React Query shapes
// (`Announcement[]`, `Team[]`, `Event[]`, `Event[]` games) so Home can seed
// `announcements.all`, `teams.byPerson`, `events.listFiltered` and
// `events.personGames` without firing follow-up requests.
//
// A per-user row `home.bootstrap:<personId>:<from>:<to>` caches the aggregate
// for the requested date window for 45 s (stale up to 10 min) ONLY when no
// game is in progress or scheduled within a day of now; live/today game days
// always recompute.

const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const HOME_TTL = TTL["home.bootstrap"];
const MAX_GAME_PAGES = 5;
const GAME_PAGE_CONCURRENCY = 3;

const HOME_EVENTS_QUERY = { start: "current", order_by: "start_date_asc", page: 1, per_page: 20, fields: "lite" };
const HOME_EVENTS_PARAMS = { start: "current" as const, orderBy: "start_date_asc" as const, page: 1 as const, perPage: 20 as const };

const waiters: Array<() => void> = [];
let activeUpstream = 0;
const MAX_UPSTREAM_CONCURRENCY = 6;

async function withUpstreamSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (activeUpstream >= MAX_UPSTREAM_CONCURRENCY) {
    // A releasing caller hands its slot directly to us (activeUpstream stays
    // unchanged), so a fresh caller cannot slip in and exceed the cap.
    await new Promise<void>((resolve) => waiters.push(resolve));
  } else {
    activeUpstream++;
  }
  try {
    return await fn();
  } finally {
    const next = waiters.shift();
    if (next) {
      next();
    } else {
      activeUpstream--;
    }
  }
}

const rateLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 60 });

const defaultWaitUntil = (promise: Promise<unknown>): void => {
  const runtime = (globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } }).EdgeRuntime;
  if (runtime?.waitUntil) {
    runtime.waitUntil(promise);
    return;
  }
  void promise.catch(() => {});
};

interface DateRange {
  from: string;
  to: string;
}

interface HomePayload {
  personId: string;
  generatedAt: string;
  range: DateRange;
  eventsParams: typeof HOME_EVENTS_PARAMS;
  announcements: { data: unknown[]; pagination: Record<string, unknown> } | null;
  teams: { data: unknown[]; pagination: Record<string, unknown> } | null;
  events: { data: unknown[]; pagination: Record<string, unknown> } | null;
  games: unknown[];
  nextGame: unknown | null;
  upcomingGames: unknown[];
  recentGames: unknown[];
  live: boolean;
  partialErrors?: string[];
}

function formatDateUtc(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function addMonthsUtc(date: Date, months: number): Date {
  const d = new Date(date.getTime());
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay));
  return d;
}

function defaultRange(now = new Date()): DateRange {
  return {
    from: formatDateUtc(addMonthsUtc(now, -6)),
    to: formatDateUtc(addMonthsUtc(now, 6)),
  };
}

const MAX_RANGE_SPAN_DAYS = 400;

function parseRange(input: unknown): DateRange | null {
  if (!isRecord(input)) return null;
  const from = typeof input.from === "string" ? input.from : "";
  const to = typeof input.to === "string" ? input.to : "";
  if (!DATE_RE.test(from) || !DATE_RE.test(to)) return null;
  const fromMs = Date.parse(`${from}T00:00:00.000Z`);
  const toMs = Date.parse(`${to}T00:00:00.000Z`);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return null;
  // Reject calendar rollovers such as 2026-02-31.
  if (new Date(fromMs).toISOString().slice(0, 10) !== from) return null;
  if (new Date(toMs).toISOString().slice(0, 10) !== to) return null;
  if (fromMs > toMs) return null;
  if (toMs - fromMs > MAX_RANGE_SPAN_DAYS * DAY) return null;
  return { from, to };
}

function homeCacheKey(personId: string, range: DateRange): string {
  return `home.bootstrap:${personId}:${range.from}:${range.to}`;
}

/** Parses client-shaped `startDate` / TopScore `start_date` strings. */
function startMsOf(game: unknown): number | null {
  if (!game || typeof game !== "object") return null;
  const raw = (game as { startDate?: unknown; start_datetime_tz?: unknown; start_date?: unknown }).startDate ??
    (game as { start_datetime_tz?: unknown }).start_datetime_tz ??
    (game as { start_date?: unknown }).start_date;
  if (typeof raw !== "string" || raw.length === 0) return null;
  const normalized = raw.includes("T") ? raw : raw.replace(" ", "T");
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Conservative live check used for cache bypass: in progress, or scheduled
 * within ±24 h of now (covers "today" in any client timezone).
 */
function isLiveWindowGame(game: unknown, nowMs: number = Date.now()): boolean {
  if (!game || typeof game !== "object") return false;
  const status = (game as { status?: unknown }).status;
  if (status === "in_progress") return true;
  if (status !== "scheduled") return false;
  const ms = startMsOf(game);
  if (ms == null) return false;
  return Math.abs(ms - nowMs) <= DAY;
}

function deriveGameSlices(games: unknown[], nowMs: number) {
  const sorted = [...games].sort((a, b) => (startMsOf(a) ?? 0) - (startMsOf(b) ?? 0));
  const upcoming = sorted.filter((game) => {
    const status = (game as { status?: unknown }).status;
    if (status === "in_progress") return true;
    if (status !== "scheduled") return false;
    const ms = startMsOf(game);
    return ms != null && ms >= nowMs - 6 * HOUR;
  });
  const recent = sorted
    .filter((game) => {
      const status = (game as { status?: unknown }).status;
      if (status === "completed" || status === "cancelled" || status === "postponed") return true;
      const ms = startMsOf(game);
      return ms != null && ms < nowMs - 6 * HOUR && status !== "in_progress";
    })
    .sort((a, b) => (startMsOf(b) ?? 0) - (startMsOf(a) ?? 0));
  return {
    nextGame: upcoming[0] ?? null,
    upcomingGames: upcoming.slice(0, 4),
    recentGames: recent.slice(0, 4),
  };
}

async function fetchOutcome(path: string, token: string, etag: string | null): Promise<FetchOutcome> {
  const res = await withUpstreamSlot(() =>
    tsFetch(path, { token, etag, retries: 2, timeoutMs: 8000, maxRetryWaitMs: 2500 })
  );
  if (res.status === 304) return { kind: "not_modified" };
  if (res.status === 200) return { kind: "body", status: 200, body: res.body, etag: res.etag };
  const status = res.status >= 400 && res.status < 600 ? res.status : 502;
  return { kind: "error", status, message: res.error ?? `Upstream returned ${res.status}` };
}

function countFromBody(body: unknown, fallback: number): number {
  if (body && typeof body === "object") {
    const count = Number((body as { count?: unknown }).count);
    if (Number.isFinite(count) && count >= 0) return count;
  }
  return fallback;
}

function resultRows(body: unknown): unknown[] {
  if (!body || typeof body !== "object") return [];
  const result = (body as { result?: unknown }).result;
  if (Array.isArray(result)) return result;
  if (result && typeof result === "object") return [result];
  return [];
}

async function fetchPersonGamesPages(
  personId: string,
  token: string,
  range: DateRange,
): Promise<{ ok: boolean; games: unknown[]; error?: string }> {
  const buildPath = (page: number) =>
    `/api/games?person_id=${encodeURIComponent(personId)}&page=${page}&per_page=100&order_by=${encodeURIComponent("start_date asc")}&min_date=${range.from}&max_date=${range.to}&fields%5B%5D=Location`;

  const first = await withUpstreamSlot(() =>
    tsFetch(buildPath(1), { token, retries: 1, timeoutMs: 8000, maxRetryWaitMs: 2500 })
  );
  if (first.status !== 200 || !first.body) {
    return { ok: false, games: [], error: first.error ?? `Upstream returned ${first.status}` };
  }
  const rawRows = resultRows(first.body);
  const count = countFromBody(first.body, rawRows.length);
  const totalPages = Math.min(MAX_GAME_PAGES, Math.max(1, Math.ceil(count / 100)));

  const allRaw: unknown[] = [...rawRows];
  if (totalPages > 1 && rawRows.length >= 100) {
    const pages = Array.from({ length: totalPages - 1 }, (_, i) => i + 2);
    const results = await mapLimit(pages, GAME_PAGE_CONCURRENCY, async (page) => {
      const res = await withUpstreamSlot(() =>
        tsFetch(buildPath(page), { token, retries: 1, timeoutMs: 8000, maxRetryWaitMs: 2500 })
      );
      return res.status === 200 && res.body ? resultRows(res.body) : [];
    });
    for (const batch of results) {
      if (allRaw.length >= count) break;
      allRaw.push(...batch);
    }
  }
  return { ok: true, games: allRaw.slice(0, count > 0 ? count : allRaw.length).map(mapGame) };
}

const sharedSingleFlight = new Map<string, Promise<CacheResult>>();

async function computeHome(
  supabase: SupabaseLike,
  personId: string,
  token: string,
  range: DateRange,
): Promise<HomePayload> {
  const partialErrors: string[] = [];
  const store = createSupabaseCacheStore(supabase);

  const eventsResolved = resolveResource("events.list", HOME_EVENTS_QUERY);
  if ("error" in eventsResolved) throw new Error(`events.list: ${eventsResolved.error}`);
  const teamsResolved = resolveResource("teams.list", { person_id: personId, page: 1, per_page: 100 });
  if ("error" in teamsResolved) throw new Error(`teams.list: ${teamsResolved.error}`);

  const appToken = eventsResolved.userScoped ? null : await getAppToken();
  const eventsToken = appToken ?? token;
  const eventsScope = appToken ? "" : `:u:${await hashToken(token)}`;
  const teamsScope = `:u:${await hashToken(token)}`;

  const fetchEventsSection = async (): Promise<CacheResult> => {
    try {
      return await getOrFetch({
        key: cacheKeyFor(eventsResolved, eventsScope),
        resource: eventsResolved.resource,
        paramsHash: canonicalParamsHash(eventsResolved.resource, eventsResolved.params),
        ttlMs: eventsResolved.ttl.freshMs,
        staleMs: eventsResolved.ttl.staleMs,
        store,
        fetcher: (etag) => fetchOutcome(eventsResolved.path, eventsToken, etag),
        singleFlight: sharedSingleFlight,
      });
    } catch (err) {
      // Shared cache key + rejected app token: retry with the caller token
      // outside single-flight so another caller never receives this caller's
      // fallback response.
      if (
        appToken &&
        err instanceof UpstreamError &&
        (err.status === 401 || err.status === 403)
      ) {
        const fallback = await fetchOutcome(eventsResolved.path, token, null);
        if (fallback.kind === "body") {
          return {
            body: fallback.body,
            source: "upstream",
            stale: false,
            fetchedAt: new Date().toISOString(),
            status: fallback.status,
            etag: fallback.etag,
          };
        }
        if (fallback.kind === "error") throw new UpstreamError(fallback.message, fallback.status);
      }
      throw err;
    }
  };

  const [announcementsRes, eventsRes, teamsRes, gamesRes] = await Promise.allSettled([
    listAudienceAnnouncements(supabase, personId, token, { limit: 100, offset: 0 }),
    fetchEventsSection(),
    getOrFetch({
      key: cacheKeyFor(teamsResolved, teamsScope),
      resource: teamsResolved.resource,
      paramsHash: canonicalParamsHash(teamsResolved.resource, teamsResolved.params),
      ttlMs: teamsResolved.ttl.freshMs,
      staleMs: teamsResolved.ttl.staleMs,
      store,
      fetcher: (etag) => fetchOutcome(teamsResolved.path, token, etag),
      singleFlight: sharedSingleFlight,
    }),
    fetchPersonGamesPages(personId, token, range),
  ]);

  let announcements: HomePayload["announcements"] = null;
  if (announcementsRes.status === "fulfilled") {
    const result = announcementsRes.value;
    announcements = {
      data: result.rows.map((row) => mapAnnouncementRow(row)),
      pagination: result.pagination,
    };
  } else {
    partialErrors.push("announcements");
    console.error("home-bootstrap announcements failed:", announcementsRes.reason instanceof Error ? announcementsRes.reason.message : String(announcementsRes.reason));
  }

  let events: HomePayload["events"] = null;
  if (eventsRes.status === "fulfilled") {
    const rows = resultRows(eventsRes.value.body);
    const total = countFromBody(eventsRes.value.body, rows.length);
    events = {
      data: rows.map(mapEvent),
      pagination: {
        page: 1,
        per_page: HOME_EVENTS_PARAMS.perPage,
        total,
        total_pages: total > 0 ? Math.ceil(total / HOME_EVENTS_PARAMS.perPage) : 0,
      },
    };
  } else {
    partialErrors.push("events");
    console.error("home-bootstrap events failed:", eventsRes.reason instanceof Error ? eventsRes.reason.message : String(eventsRes.reason));
  }

  let teams: HomePayload["teams"] = null;
  if (teamsRes.status === "fulfilled") {
    const rows = resultRows(teamsRes.value.body);
    const total = countFromBody(teamsRes.value.body, rows.length);
    teams = {
      data: rows.map(mapTeam),
      pagination: {
        page: 1,
        per_page: 100,
        total,
        total_pages: total > 0 ? Math.ceil(total / 100) : 0,
      },
    };
  } else {
    partialErrors.push("teams");
    console.error("home-bootstrap teams failed:", teamsRes.reason instanceof Error ? teamsRes.reason.message : String(teamsRes.reason));
  }

  const nowMs = Date.now();
  let games: unknown[] = [];
  if (gamesRes.status === "fulfilled" && gamesRes.value.ok) {
    games = gamesRes.value.games;
  } else {
    partialErrors.push("games");
    const reason = gamesRes.status === "rejected"
      ? (gamesRes.reason instanceof Error ? gamesRes.reason.message : String(gamesRes.reason))
      : (gamesRes.value.error ?? "games lookup failed");
    console.error("home-bootstrap games failed:", reason);
  }

  const slices = deriveGameSlices(games, nowMs);
  const live = games.some((game) => isLiveWindowGame(game, nowMs));
  const payload: HomePayload = {
    personId,
    generatedAt: new Date(nowMs).toISOString(),
    range,
    eventsParams: HOME_EVENTS_PARAMS,
    announcements,
    teams,
    events,
    games,
    nextGame: slices.nextGame,
    upcomingGames: slices.upcomingGames,
    recentGames: slices.recentGames,
    live,
  };
  if (partialErrors.length > 0) payload.partialErrors = partialErrors;
  return payload;
}

function payloadIsLive(body: unknown, nowMs: number): boolean {
  if (!body || typeof body !== "object") return true;
  const games = (body as { games?: unknown }).games;
  if (!Array.isArray(games)) return false;
  return games.some((game) => isLiveWindowGame(game, nowMs));
}

function rowIsUsable(
  row: CacheRow | null,
  personId: string,
  range: DateRange,
  nowMs: number,
): row is CacheRow {
  if (!row || !row.body || typeof row.body !== "object") return false;
  const body = row.body as Partial<HomePayload>;
  if (row.params_hash !== `${range.from}|${range.to}`) return false;
  if (body.personId !== personId) return false;
  if (!body.range || body.range.from !== range.from || body.range.to !== range.to) return false;
  return !payloadIsLive(row.body, nowMs);
}

const homeRefreshInFlight = new Map<string, Promise<HomePayload>>();

async function refreshHome(
  supabase: SupabaseLike,
  store: CacheStore,
  personId: string,
  token: string,
  range: DateRange,
): Promise<HomePayload> {
  const homeKey = homeCacheKey(personId, range);
  const existing = homeRefreshInFlight.get(homeKey);
  if (existing) return existing;
  const work = (async () => {
    const payload = await computeHome(supabase, personId, token, range);
    if (!payload.live && !payload.partialErrors) {
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      await store.save({
        cache_key: homeKey,
        resource: "home.bootstrap",
        params_hash: `${range.from}|${range.to}`,
        body: payload,
        etag: null,
        upstream_status: 200,
        fetched_at: nowIso,
        fresh_until: new Date(nowMs + HOME_TTL.freshMs).toISOString(),
        stale_until: new Date(nowMs + HOME_TTL.staleMs).toISOString(),
        last_access_at: nowIso,
        last_error: null,
      });
    }
    return payload;
  })();
  homeRefreshInFlight.set(homeKey, work);
  try {
    return await work;
  } finally {
    homeRefreshInFlight.delete(homeKey);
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

    const caller = await resolveCaller(token, 1);
    if (!caller) return jsonResponse({ error: "Invalid TopScore token" }, 401);

    const personId = caller.personId;
    const range = body.range === undefined ? defaultRange() : parseRange(body.range);
    if (!range) return jsonResponse({ error: "Invalid range" }, 400);
    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
    const store = createSupabaseCacheStore(supabase);
    const homeKey = homeCacheKey(personId, range);
    const nowMs = Date.now();

    const cached = await store.get(homeKey);
    const usable = rowIsUsable(cached, personId, range, nowMs) ? cached : null;

    if (usable) {
      const freshUntil = Date.parse(usable.fresh_until);
      const staleUntil = Date.parse(usable.stale_until);
      void store.touch(homeKey, new Date(nowMs).toISOString()).catch(() => {});

      if (Number.isFinite(freshUntil) && nowMs < freshUntil) {
        return jsonResponse({ ...(usable.body as HomePayload), source: "fresh", stale: false, fetchedAt: usable.fetched_at });
      }
      if (Number.isFinite(staleUntil) && nowMs < staleUntil) {
        const background = refreshHome(supabase, store, personId, token, range).catch((err) => {
          const message = err instanceof Error ? err.message : String(err);
          void store.recordError(homeKey, message).catch(() => {});
        });
        defaultWaitUntil(background);
        return jsonResponse({ ...(usable.body as HomePayload), source: "stale", stale: true, fetchedAt: usable.fetched_at });
      }
      try {
        const payload = await refreshHome(supabase, store, personId, token, range);
        return jsonResponse({ ...payload, source: "upstream", stale: false, fetchedAt: payload.generatedAt });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        void store.recordError(homeKey, message).catch(() => {});
        return jsonResponse({ ...(usable.body as HomePayload), source: "stale-error", stale: true, fetchedAt: usable.fetched_at });
      }
    }

    try {
      const payload = await refreshHome(supabase, store, personId, token, range);
      return jsonResponse({ ...payload, source: "upstream", stale: false, fetchedAt: payload.generatedAt });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error("home-bootstrap failed:", message);
      return jsonResponse({ error: "Unable to load home data" }, 502);
    }
  } catch (err) {
    console.error("home-bootstrap error:", err instanceof Error ? err.message : String(err));
    return jsonResponse({ error: "Internal server error" }, 500);
  }
});
