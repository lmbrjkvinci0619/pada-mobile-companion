// Single aggregated Home request.
//
// POST { topscoreToken, range? } authenticates the caller via /api/persons/me
// and loads in parallel: audience announcements, the user's teams, the public
// current-events list (both via the shared D1 cache), and the user's games for
// the canonical +/- 6 month window.
//
// A per-user row `home.bootstrap:<personId>:<from>:<to>` caches the aggregate
// for the requested window for 45 s (stale up to 10 min) ONLY when no game is
// in the live window and there were no partial errors.
//
// Phase 1: derived next/upcoming/recent game slices were removed from the
// payload (Home derives them locally from `games`).

import type { D1Database, Env, ExecutionContext } from "../types.ts";
import { isRecord, jsonResponse, optionsResponse } from "../shared/cors.ts";
import { enforceRateLimit, readJsonBody } from "../shared/http.ts";
import { configureRuntime } from "../shared/runtime.ts";
import {
  cacheKeyFor,
  callerFailureResponse,
  canonicalParamsHash,
  DATE_RE,
  getAppToken,
  hashToken,
  isLiveWindowGame,
  resolveCaller,
  resolveResource,
  tsFetch,
  TTL,
} from "../shared/topscore.ts";
import {
  createD1CacheStore,
  getOrFetch,
  UpstreamError,
  type CacheResult,
  type CacheRow,
  type FetchOutcome,
} from "../shared/cache.ts";
import { listAudienceAnnouncements } from "../shared/announcements.ts";
import { mapAnnouncementRow, mapEvent, mapGame, mapTeam } from "../shared/mappers.ts";
import { mapLimit } from "../shared/roles.ts";

const DAY = 24 * 60 * 60 * 1000;
const HOME_TTL = TTL["home.bootstrap"];
const MAX_GAME_PAGES = 5;
const GAME_PAGE_CONCURRENCY = 3;
const MAX_UPSTREAM_CONCURRENCY = 6;
const MAX_RANGE_SPAN_DAYS = 400;

const HOME_EVENTS_QUERY = { start: "current", order_by: "start_date_asc", page: 1, per_page: 20, fields: "lite" };
const HOME_EVENTS_PARAMS = { start: "current" as const, orderBy: "start_date_asc" as const, page: 1 as const, perPage: 20 as const };

const waiters: Array<() => void> = [];
let activeUpstream = 0;

async function withUpstreamSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (activeUpstream >= MAX_UPSTREAM_CONCURRENCY) {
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

const HOME_RATE_WINDOW_MS = 60_000;
const HOME_RATE_MAX_REQUESTS = 60;
const sharedSingleFlight = new Map<string, Promise<CacheResult>>();
const homeRefreshInFlight = new Map<string, Promise<HomePayload>>();

export interface DateRange {
  from: string;
  to: string;
}

export interface HomePayload {
  personId: string;
  generatedAt: string;
  range: DateRange;
  eventsParams: typeof HOME_EVENTS_PARAMS;
  announcements: { data: unknown[]; pagination: Record<string, unknown> } | null;
  teams: { data: unknown[]; pagination: Record<string, unknown> } | null;
  events: { data: unknown[]; pagination: Record<string, unknown> } | null;
  games: unknown[] | null;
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

export function parseRange(input: unknown): DateRange | null {
  if (!isRecord(input)) return null;
  const from = typeof input.from === "string" ? input.from : "";
  const to = typeof input.to === "string" ? input.to : "";
  if (!DATE_RE.test(from) || !DATE_RE.test(to)) return null;
  const fromMs = Date.parse(`${from}T00:00:00.000Z`);
  const toMs = Date.parse(`${to}T00:00:00.000Z`);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return null;
  if (new Date(fromMs).toISOString().slice(0, 10) !== from) return null;
  if (new Date(toMs).toISOString().slice(0, 10) !== to) return null;
  if (fromMs > toMs) return null;
  if (toMs - fromMs > MAX_RANGE_SPAN_DAYS * DAY) return null;
  return { from, to };
}

function homeCacheKey(personId: string, range: DateRange): string {
  return `home.bootstrap:${personId}:${range.from}:${range.to}`;
}

async function fetchOutcome(path: string, token: string, etag: string | null): Promise<FetchOutcome> {
  const res = await withUpstreamSlot(() =>
    tsFetch(path, { token, etag, retries: 2, timeoutMs: 8000, maxRetryWaitMs: 2500 }),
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
    tsFetch(buildPath(1), { token, retries: 1, timeoutMs: 8000, maxRetryWaitMs: 2500 }),
  );
  if (first.status !== 200 || !first.body) {
    return { ok: false, games: [], error: first.error ?? `Upstream returned ${first.status}` };
  }
  const rawRows = resultRows(first.body);
  const count = countFromBody(first.body, rawRows.length);
  const totalPages = Math.min(MAX_GAME_PAGES, Math.max(1, Math.ceil(count / 100)));

  // More pages than the Worker is willing to fetch: report the truncation
  // instead of silently returning a partial games list.
  const trueTotalPages = Math.max(1, Math.ceil(count / 100));
  if (trueTotalPages > MAX_GAME_PAGES) {
    return {
      ok: false,
      games: [],
      error: `Games response truncated (${count} games across ${trueTotalPages} pages)`,
    };
  }

  const allRaw: unknown[] = [...rawRows];
  if (totalPages > 1 && rawRows.length >= 100) {
    const pages = Array.from({ length: totalPages - 1 }, (_, i) => i + 2);
    const results = await mapLimit(pages, GAME_PAGE_CONCURRENCY, async (page) => {
      const res = await withUpstreamSlot(() =>
        tsFetch(buildPath(page), { token, retries: 1, timeoutMs: 8000, maxRetryWaitMs: 2500 }),
      );
      if (res.status !== 200 || !res.body) {
        return { ok: false as const, rows: [] as unknown[], error: res.error ?? `Upstream returned ${res.status}` };
      }
      return { ok: true as const, rows: resultRows(res.body), error: null as string | null };
    });
    for (const result of results) {
      if (!result.ok) {
        return { ok: false, games: [], error: `Games page fetch failed: ${result.error}` };
      }
      if (allRaw.length >= count) break;
      allRaw.push(...result.rows);
    }
  }
  if (count > 0 && allRaw.length < Math.min(count, trueTotalPages * 100)) {
    return { ok: false, games: [], error: "Games response truncated" };
  }
  return { ok: true, games: allRaw.slice(0, count > 0 ? count : allRaw.length).map(mapGame) };
}

async function computeHome(
  db: D1Database,
  personId: string,
  token: string,
  range: DateRange,
  waitUntil: (promise: Promise<unknown>) => void,
): Promise<HomePayload> {
  const partialErrors: string[] = [];
  const store = createD1CacheStore(db);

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
        waitUntil,
      });
    } catch (err) {
      if (appToken && err instanceof UpstreamError && (err.status === 401 || err.status === 403)) {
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
    listAudienceAnnouncements(db, personId, token, { limit: 100, offset: 0 }),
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
      waitUntil,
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
    console.error(
      "home-bootstrap announcements failed:",
      announcementsRes.reason instanceof Error ? announcementsRes.reason.message : String(announcementsRes.reason),
    );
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
    console.error(
      "home-bootstrap events failed:",
      eventsRes.reason instanceof Error ? eventsRes.reason.message : String(eventsRes.reason),
    );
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
    console.error(
      "home-bootstrap teams failed:",
      teamsRes.reason instanceof Error ? teamsRes.reason.message : String(teamsRes.reason),
    );
  }

  const nowMs = Date.now();
  let games: unknown[] | null = null;
  if (gamesRes.status === "fulfilled" && gamesRes.value.ok) {
    games = gamesRes.value.games;
  } else {
    partialErrors.push("games");
    const reason =
      gamesRes.status === "rejected"
        ? gamesRes.reason instanceof Error
          ? gamesRes.reason.message
          : String(gamesRes.reason)
        : gamesRes.value.error ?? "games lookup failed";
    console.error("home-bootstrap games failed:", reason);
  }

  const live = (games ?? []).some((game) => isLiveWindowGame(game, nowMs));
  const payload: HomePayload = {
    personId,
    generatedAt: new Date(nowMs).toISOString(),
    range,
    eventsParams: HOME_EVENTS_PARAMS,
    announcements,
    teams,
    events,
    games,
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

async function refreshHome(
  db: D1Database,
  store: ReturnType<typeof createD1CacheStore>,
  personId: string,
  token: string,
  range: DateRange,
  waitUntil: (promise: Promise<unknown>) => void,
): Promise<HomePayload> {
  const homeKey = homeCacheKey(personId, range);
  const existing = homeRefreshInFlight.get(homeKey);
  if (existing) return existing;
  const work = (async () => {
    const payload = await computeHome(db, personId, token, range, waitUntil);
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
        stale_until: new Date(nowMs + HOME_TTL.freshMs + HOME_TTL.staleMs).toISOString(),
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

export async function handleHomeBootstrap(
  req: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  configureRuntime(env);
  if (req.method === "OPTIONS") return optionsResponse();
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);
  const limited = await enforceRateLimit(env.DB, req, "home-bootstrap", HOME_RATE_MAX_REQUESTS, HOME_RATE_WINDOW_MS);
  if (limited) return limited;

  try {
    const parsed = await readJsonBody(req);
    if (!parsed.ok) return parsed.response;
    const body = parsed.body;
    if (!isRecord(body)) return jsonResponse({ error: "Expected a JSON object" }, 400);

    const token = typeof body.topscoreToken === "string" ? body.topscoreToken : "";
    if (!token) return jsonResponse({ error: "Missing topscoreToken" }, 400);

    const caller = await resolveCaller(token, 1);
    if (!caller.ok) return callerFailureResponse(caller);

    const personId = caller.person.personId;
    const range = body.range === undefined ? defaultRange() : parseRange(body.range);
    if (!range) return jsonResponse({ error: "Invalid range" }, 400);

    const db = env.DB;
    const store = createD1CacheStore(db);
    const homeKey = homeCacheKey(personId, range);
    const nowMs = Date.now();

    const cached = await store.get(homeKey);
    const usable = rowIsUsable(cached, personId, range, nowMs) ? cached : null;

    if (usable) {
      const freshUntil = Date.parse(usable.fresh_until);
      const staleUntil = Date.parse(usable.stale_until);
      ctx.waitUntil(
        store.touch(homeKey, new Date(nowMs).toISOString()).catch((err) => {
          console.error("home cache touch failed:", err instanceof Error ? err.message : String(err));
        }),
      );

      if (Number.isFinite(freshUntil) && nowMs < freshUntil) {
        return jsonResponse({ ...(usable.body as HomePayload), source: "fresh", stale: false, fetchedAt: usable.fetched_at });
      }
      if (Number.isFinite(staleUntil) && nowMs < staleUntil) {
        const background = refreshHome(db, store, personId, token, range, (promise) => ctx.waitUntil(promise)).catch((err) => {
          const message = err instanceof Error ? err.message : String(err);
          return store.recordError(homeKey, message).catch(() => {});
        });
        ctx.waitUntil(background);
        return jsonResponse({ ...(usable.body as HomePayload), source: "stale", stale: true, fetchedAt: usable.fetched_at });
      }
      try {
        const payload = await refreshHome(db, store, personId, token, range, (promise) => ctx.waitUntil(promise));
        return jsonResponse({ ...payload, source: "upstream", stale: false, fetchedAt: payload.generatedAt });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        ctx.waitUntil(store.recordError(homeKey, message).catch(() => {}));
        return jsonResponse({ ...(usable.body as HomePayload), source: "stale-error", stale: true, fetchedAt: usable.fetched_at });
      }
    }

    try {
      const payload = await refreshHome(db, store, personId, token, range, (promise) => ctx.waitUntil(promise));
      return jsonResponse({ ...payload, source: "upstream", stale: false, fetchedAt: payload.generatedAt });
    } catch (err) {
      console.error("home-bootstrap failed:", err instanceof Error ? err.message : String(err));
      return jsonResponse({ error: "Unable to load home data" }, 502);
    }
  } catch (err) {
    console.error("home-bootstrap error:", err instanceof Error ? err.message : String(err));
    return jsonResponse({ error: "Internal server error" }, 500);
  }
}
