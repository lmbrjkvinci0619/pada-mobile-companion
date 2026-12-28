// TopScore upstream helpers shared by Worker routes: timeouts, response size
// limits, ETag capture, 429/Retry-After handling, the server-minted
// client-credentials token (never returned to clients), the resource allowlist
// with validated param shapes, and the TTL policy table.

import { runtime } from "./runtime.ts";
import { readTextCapped } from "./http.ts";
import { jsonResponse } from "./cors.ts";

export const USER_AGENT = "Pada.org Mobile App/1.0";
export const DEFAULT_TIMEOUT_MS = 8000;
export const MAX_UPSTREAM_BYTES = 2_000_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface TsFetchResult {
  status: number;
  body: unknown;
  etag: string | null;
  notModified: boolean;
  error: string | null;
  bytes: number;
  retryAfterSeconds: number | null;
}

export interface TsFetchOptions {
  token: string | null;
  etag?: string | null;
  timeoutMs?: number;
  maxBytes?: number;
  retries?: number;
  maxRetryWaitMs?: number;
}

export async function tsFetch(path: string, options: TsFetchOptions): Promise<TsFetchResult> {
  if (!path.startsWith("/api/")) {
    return { status: 0, body: null, etag: null, notModified: false, error: "Path not allowed", bytes: 0, retryAfterSeconds: null };
  }
  const baseUrl = runtime().topscoreBaseUrl;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? MAX_UPSTREAM_BYTES;
  const retries = options.retries ?? 0;
  const maxRetryWaitMs = options.maxRetryWaitMs ?? 3000;
  let attempt = 0;
  let last: TsFetchResult = { status: 0, body: null, etag: null, notModified: false, error: "Request failed", bytes: 0, retryAfterSeconds: null };

  while (attempt <= retries) {
    attempt++;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers: Record<string, string> = {
        "User-Agent": USER_AGENT,
        Accept: "application/json",
      };
      if (options.token) headers.Authorization = `Bearer ${options.token}`;
      if (options.etag) headers["If-None-Match"] = options.etag;
      const res = await fetch(`${baseUrl}${path}`, { headers, signal: controller.signal });
      const retryAfterHeader = res.headers.get("retry-after");
      const retryAfterSeconds = retryAfterHeader != null ? Number(retryAfterHeader) : null;
      if (res.status === 304) {
        await res.body?.cancel().catch(() => {});
        return { status: 304, body: null, etag: options.etag ?? null, notModified: true, error: null, bytes: 0, retryAfterSeconds: null };
      }
      if (res.status === 429) {
        await res.body?.cancel().catch(() => {});
        last = {
          status: 429,
          body: null,
          etag: null,
          notModified: false,
          error: "TopScore rate limited the request",
          bytes: 0,
          retryAfterSeconds: Number.isFinite(retryAfterSeconds) ? retryAfterSeconds : null,
        };
        if (attempt <= retries) {
          const waitMs = Math.min(maxRetryWaitMs, Math.max(250, (Number.isFinite(retryAfterSeconds) ? Number(retryAfterSeconds) : 1) * 1000));
          await sleep(waitMs);
          continue;
        }
        return last;
      }
      const textResult = await readTextCapped(res, maxBytes);
      if (!textResult.ok) {
        return { status: 413, body: null, etag: null, notModified: false, error: "Upstream response too large", bytes: 0, retryAfterSeconds: null };
      }
      const text = textResult.text;
      const bytes = textResult.bytes;
      let body: unknown = null;
      if (text.length > 0) {
        try {
          body = JSON.parse(text);
        } catch {
          return { status: 502, body: null, etag: null, notModified: false, error: "Invalid JSON from upstream", bytes, retryAfterSeconds: null };
        }
      }
      const result: TsFetchResult = {
        status: res.status,
        body,
        etag: res.headers.get("etag"),
        notModified: false,
        error: res.ok ? null : `Upstream returned ${res.status}`,
        bytes,
        retryAfterSeconds: null,
      };
      if (!res.ok && res.status >= 500 && attempt <= retries) {
        last = result;
        await sleep(Math.min(maxRetryWaitMs, 300 * attempt));
        continue;
      }
      return result;
    } catch (err) {
      last = {
        status: 0,
        body: null,
        etag: null,
        notModified: false,
        error: err instanceof Error ? err.message : String(err),
        bytes: 0,
        retryAfterSeconds: null,
      };
      if (attempt <= retries) {
        await sleep(Math.min(maxRetryWaitMs, 300 * attempt));
        continue;
      }
      return last;
    } finally {
      clearTimeout(timer);
    }
  }
  return last;
}

// ─── Server-held app token ───────────────────────────────────────────────────

let cachedAppToken: { token: string; expiresAt: number; clientId: string; clientSecret: string; oauthUrl: string } | null = null;
let appTokenInFlight: Promise<string | null> | null = null;

function decodeJwtExpiry(token: string): number | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const normalized = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized.padEnd(normalized.length + ((4 - (normalized.length % 4)) % 4), "=");
    const payload = JSON.parse(atob(padded)) as { exp?: unknown };
    return typeof payload.exp === "number" ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

/**
 * Mints (and caches in the isolate) a client-credentials token for shared
 * public reads. Never leaves the Worker.
 */
export async function getAppToken(forceRefresh = false): Promise<string | null> {
  const config = runtime();
  const clientId = config.clientId;
  const clientSecret = config.clientSecret;
  const oauthUrl = config.topscoreOauthUrl;
  if (!clientId || !clientSecret) return null;
  const now = Date.now();
  if (
    !forceRefresh &&
    cachedAppToken &&
    cachedAppToken.expiresAt > now + 60_000 &&
    cachedAppToken.clientId === clientId &&
    cachedAppToken.clientSecret === clientSecret &&
    cachedAppToken.oauthUrl === oauthUrl
  ) {
    return cachedAppToken.token;
  }
  if (appTokenInFlight) return appTokenInFlight;
  appTokenInFlight = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const res = await fetch(oauthUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": USER_AGENT,
        },
        body: new URLSearchParams({
          grant_type: "client_credentials",
          client_id: clientId,
          client_secret: clientSecret,
        }),
        signal: controller.signal,
      });
      const tokenText = await readTextCapped(res, 64 * 1024);
      if (!res.ok) {
        console.error("topscore: client_credentials grant failed:", res.status);
        return null;
      }
      if (!tokenText.ok) {
        console.error("topscore: client_credentials response too large");
        return null;
      }
      let data: { access_token?: unknown } = {};
      try {
        data = JSON.parse(tokenText.text) as { access_token?: unknown };
      } catch {
        console.error("topscore: client_credentials returned invalid JSON");
        return null;
      }
      if (typeof data?.access_token !== "string" || data.access_token.length === 0) return null;
      const token = data.access_token;
      const exp = decodeJwtExpiry(token);
      cachedAppToken = { token, expiresAt: exp ?? now + 45 * 60_000, clientId, clientSecret, oauthUrl };
      return token;
    } catch (err) {
      console.error("topscore: OAuth request failed:", err instanceof Error ? err.message : String(err));
      return null;
    } finally {
      clearTimeout(timer);
      appTokenInFlight = null;
    }
  })();
  return appTokenInFlight;
}

export function resetAppTokenForTests(): void {
  cachedAppToken = null;
  appTokenInFlight = null;
}

export interface ResolvedPerson {
  personId: string;
  canEditSite: boolean;
  raw: Record<string, unknown>;
}

export type ResolvedCaller =
  | { ok: true; person: ResolvedPerson }
  | { ok: false; reason: "invalid_token"; status: 401; message: string }
  | { ok: false; reason: "upstream"; status: 502 | 503 | 504; message: string };

export function upstreamFailureStatus(status: number): 502 | 503 | 504 {
  if (status === 0 || status === 504) return 504;
  if (status === 429) return 503;
  return 502;
}

export function callerFailureResponse(failure: Extract<ResolvedCaller, { ok: false }>): Response {
  return jsonResponse({ error: failure.message }, failure.status);
}

/**
 * Resolves the caller from `/api/persons/me`. Only upstream 401/403/419 are
 * reported as an invalid token; upstream outages and rate limits stay retryable.
 */
export async function resolveCaller(token: string, retries = 0): Promise<ResolvedCaller> {
  const res = await tsFetch("/api/persons/me", { token, retries });
  if (res.status !== 200) {
    if (res.status === 401 || res.status === 403 || res.status === 419) {
      return { ok: false, reason: "invalid_token", status: 401, message: "Invalid TopScore token" };
    }
    return {
      ok: false,
      reason: "upstream",
      status: upstreamFailureStatus(res.status),
      message: res.error ?? `TopScore returned ${res.status}`,
    };
  }
  const result = (res.body as { result?: unknown } | null)?.result;
  const raw = Array.isArray(result) ? result[0] : result;
  const record = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
  const id = record?.person_id ?? record?.id;
  if (!record || id === undefined || id === null || id === "") {
    return { ok: false, reason: "upstream", status: 502, message: "Invalid TopScore response" };
  }
  return {
    ok: true,
    person: {
      personId: String(id),
      canEditSite:
        record.is_desktop_edit_enabled === true || record.is_mobile_edit_enabled === true,
      raw: record,
    },
  };
}

// ─── Resource allowlist + TTL policy ─────────────────────────────────────────

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export interface ResourceTtl {
  freshMs: number;
  staleMs: number;
}

export const TTL: Record<string, ResourceTtl> = {
  "events.list": { freshMs: 5 * MINUTE, staleMs: 6 * HOUR },
  "event.show": { freshMs: 10 * MINUTE, staleMs: DAY },
  "event.fields": { freshMs: 10 * MINUTE, staleMs: DAY },
  "event.standings": { freshMs: 2 * MINUTE, staleMs: DAY },
  "event.bracket": { freshMs: 2 * MINUTE, staleMs: DAY },
  "teams.list": { freshMs: HOUR, staleMs: 7 * DAY },
  "team.show": { freshMs: HOUR, staleMs: 7 * DAY },
  "team.roster": { freshMs: 6 * HOUR, staleMs: 7 * DAY },
  "games.list": { freshMs: 5 * MINUTE, staleMs: 2 * HOUR },
  "person.games": { freshMs: 2 * MINUTE, staleMs: 45 * MINUTE },
  "game.show": { freshMs: 5 * MINUTE, staleMs: DAY },
  "home.bootstrap": { freshMs: 45_000, staleMs: 10 * MINUTE },
};

const GAMES_ORDER_MAP: Record<string, string> = {
  start_date_asc: "start_date asc",
  start_date_desc: "start_date desc",
  date_asc: "start_date asc",
  date_desc: "start_date desc",
};

export type ResourceName = keyof typeof TTL;

const ID_RE = /^\d{1,12}$/;
const PERSON_ID_RE = /^(\d{1,12}|me)$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const START_VALUES = new Set(["all", "current", "future", "past", "ongoing"]);
const ORDER_VALUES = new Set(["start_date_asc", "start_date_desc", "date_asc", "date_desc", "name_asc"]);
const TEAM_SHOW_FIELDS = new Set(["StandingRoster", "ActiveRoster"]);
const ROLE_VALUES = new Set(["captain", "coach", "assistant_coach", "admin", "player"]);
const REGISTRATION_ROLES = new Set(["captain", "coach", "assistant coach", "admin", "coordinator"]);

function validateEnumParams(resource: string, params: NormalizedParams): string | null {
  if (resource === "events.list") {
    if (params.start !== undefined && !START_VALUES.has(String(params.start))) return "Invalid param: start";
    if (params.order_by !== undefined && !ORDER_VALUES.has(String(params.order_by))) return "Invalid param: order_by";
    if (params.fields !== undefined && params.fields !== "lite" && params.fields !== "full") {
      return "Invalid param: fields";
    }
  }
  if (resource === "games.list") {
    if (params.order_by !== undefined && !(typeof params.order_by === "string" && params.order_by in GAMES_ORDER_MAP)) {
      return "Invalid param: order_by";
    }
    for (const key of ["min_date", "max_date"]) {
      const value = params[key];
      if (value !== undefined && !(typeof value === "string" && isRecentDate(value))) {
        return `Invalid param: ${key}`;
      }
    }
  }
  if (resource === "teams.list") {
    if (params.registration_role !== undefined && !REGISTRATION_ROLES.has(String(params.registration_role))) {
      return "Invalid param: registration_role";
    }
  }
  if (resource === "team.show") {
    if (params.fields !== undefined && !(typeof params.fields === "string" && TEAM_SHOW_FIELDS.has(params.fields))) {
      return "Invalid param: fields";
    }
  }
  if (resource === "team.roster") {
    if (params.role !== undefined && !(typeof params.role === "string" && ROLE_VALUES.has(params.role))) {
      return "Invalid param: role";
    }
  }
  return null;
}

export type NormalizedParams = Record<string, string | number | boolean>;

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.floor(n), min), max);
}

function isRecentDate(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const parsed = Date.parse(`${value}T00:00:00Z`);
  if (!Number.isFinite(parsed)) return false;
  // Allow any reasonable historical date, reject nonsense far outside reality.
  return parsed > Date.parse("2000-01-01T00:00:00Z") && parsed < Date.parse("2100-01-01T00:00:00Z");
}

function fieldsSuffix(fields: string[]): string {
  return fields.map((f) => `fields%5B%5D=${encodeURIComponent(f)}`).join("&");
}

interface BuiltPath {
  path: string;
  userScoped: boolean;
}

function buildResourcePath(resource: string, params: NormalizedParams): BuiltPath | null {
  switch (resource) {
    case "events.list": {
      const page = clampInt(params.page, 1, 1, 20);
      const perPage = clampInt(params.per_page, 20, 1, 100);
      const start = typeof params.start === "string" && START_VALUES.has(params.start) ? params.start : "all";
      const orderBy = typeof params.order_by === "string" && ORDER_VALUES.has(params.order_by) ? params.order_by : "start_date_asc";
      const qs: string[] = [`page=${page}`, `per_page=${perPage}`, `start=${start}`, `order_by=${orderBy}`];
      let userScoped = false;
      if (typeof params.person_id === "string" && PERSON_ID_RE.test(params.person_id)) {
        qs.push(`person_id=${encodeURIComponent(params.person_id)}`);
        userScoped = true;
      }
      if (typeof params.team_id === "string" && ID_RE.test(params.team_id)) qs.push(`team_id=${params.team_id}`);
      const fields = params.fields === "lite" ? ["Location"] : ["Location", "Divisions", "Tags"];
      qs.push(fieldsSuffix(fields));
      return { path: `/api/events?${qs.join("&")}`, userScoped };
    }
    case "event.show": {
      if (typeof params.id !== "string" || !ID_RE.test(params.id)) return null;
      return {
        path: `/api/events?id=${params.id}&${fieldsSuffix(["Location", "Divisions", "Tags"])}`,
        userScoped: false,
      };
    }
    case "event.fields": {
      if (typeof params.event_id !== "string" || !ID_RE.test(params.event_id)) return null;
      const page = clampInt(params.page, 1, 1, 20);
      const perPage = clampInt(params.per_page, 100, 1, 100);
      return {
        path: `/api/fields?event_id=${params.event_id}&page=${page}&per_page=${perPage}&${fieldsSuffix(["Location"])}`,
        userScoped: false,
      };
    }
    case "teams.list": {
      const page = clampInt(params.page, 1, 1, 20);
      const perPage = clampInt(params.per_page, 100, 1, 100);
      const qs = [`page=${page}`, `per_page=${perPage}`];
      let userScoped = false;
      const personId = typeof params.person_id === "string" && PERSON_ID_RE.test(params.person_id) ? params.person_id : null;
      const eventId = typeof params.event_id === "string" && ID_RE.test(params.event_id) ? params.event_id : null;
      if (!personId && !eventId) return null;
      if (personId) {
        qs.push(`person_id=${encodeURIComponent(personId)}`);
        if (personId !== "me" || params.registration_role) userScoped = Boolean(params.registration_role) || personId !== "me";
      }
      if (eventId) qs.push(`event_id=${eventId}`);
      if (params.active === true || params.active === "true") qs.push("active=true");
      const role = typeof params.registration_role === "string" ? params.registration_role : null;
      if (role && ["captain", "coach", "assistant coach", "admin", "coordinator"].includes(role)) {
        qs.push(`registration_role=${encodeURIComponent(role)}`);
      }
      return { path: `/api/teams?${qs.join("&")}`, userScoped };
    }
    case "team.show": {
      if (typeof params.id !== "string" || !ID_RE.test(params.id)) return null;
      let path = `/api/teams/show?id=${params.id}`;
      if (typeof params.fields === "string" && TEAM_SHOW_FIELDS.has(params.fields)) {
        path += `&${fieldsSuffix([params.fields])}`;
      }
      return { path, userScoped: false };
    }
    case "team.roster": {
      if (typeof params.team_id !== "string" || !ID_RE.test(params.team_id)) return null;
      if (typeof params.event_id !== "string" || !ID_RE.test(params.event_id)) return null;
      const perPage = clampInt(params.per_page, 100, 1, 100);
      let qs = `team_id=${params.team_id}&event_id=${params.event_id}&per_page=${perPage}`;
      if (typeof params.role === "string" && ROLE_VALUES.has(params.role)) {
        qs += `&role=${encodeURIComponent(params.role)}`;
      }
      return {
        path: `/api/persons?${qs}`,
        userScoped: true,
      };
    }
    case "games.list": {
      const page = clampInt(params.page, 1, 1, 20);
      const perPage = clampInt(params.per_page, 20, 1, 100);
      const qs: string[] = [`page=${page}`, `per_page=${perPage}`];
      let userScoped = false;
      if (typeof params.event_id === "string" && ID_RE.test(params.event_id)) {
        qs.push(`event_id=${params.event_id}`);
      } else if (typeof params.person_id === "string" && PERSON_ID_RE.test(params.person_id)) {
        qs.push(`person_id=${encodeURIComponent(params.person_id)}`);
        userScoped = true;
      } else if (typeof params.team_id === "string" && ID_RE.test(params.team_id)) {
        qs.push(`team_id=${params.team_id}`);
      } else {
        return null;
      }
      if (typeof params.min_date === "string" && isRecentDate(params.min_date)) qs.push(`min_date=${params.min_date}`);
      if (typeof params.max_date === "string" && isRecentDate(params.max_date)) qs.push(`max_date=${params.max_date}`);
      const orderKey = typeof params.order_by === "string" ? params.order_by : "start_date_asc";
      const order = GAMES_ORDER_MAP[orderKey] ?? "start_date asc";
      qs.push(`order_by=${encodeURIComponent(order)}`);
      qs.push(fieldsSuffix(["Location"]));
      return { path: `/api/games?${qs.join("&")}`, userScoped };
    }
    case "game.show": {
      if (typeof params.id !== "string" || !ID_RE.test(params.id)) return null;
      return { path: `/api/games?id=${params.id}&${fieldsSuffix(["Location"])}`, userScoped: false };
    }
    case "event.standings": {
      if (typeof params.event_id !== "string" || !ID_RE.test(params.event_id)) return null;
      return { path: `/api/events/${params.event_id}/standings`, userScoped: false };
    }
    case "event.bracket": {
      if (typeof params.event_id !== "string" || !ID_RE.test(params.event_id)) return null;
      return { path: `/api/events/${params.event_id}/bracket`, userScoped: false };
    }
    default:
      return null;
  }
}

export interface ResolvedResource {
  resource: ResourceName;
  params: NormalizedParams;
  path: string;
  userScoped: boolean;
  ttl: ResourceTtl;
}

/**
 * Validates `{ resource, params }` against the allowlist and returns the
 * canonical TopScore path plus normalized params. Unknown resources, unknown
 * param keys, and malformed values are rejected (never a free-form proxy).
 */
export function resolveResource(resourceInput: unknown, rawParams: unknown): ResolvedResource | { error: string } {
  if (
    typeof resourceInput !== "string" ||
    !Object.prototype.hasOwnProperty.call(TTL, resourceInput) ||
    resourceInput === "home.bootstrap" ||
    resourceInput === "person.games"
  ) {
    return { error: "Unknown resource" };
  }
  const resource = resourceInput as ResourceName;
  const specs: Record<string, string[]> = {
    "events.list": ["start", "order_by", "page", "per_page", "person_id", "team_id", "fields"],
    "event.show": ["id"],
    "event.fields": ["event_id", "page", "per_page"],
    "event.standings": ["event_id"],
    "event.bracket": ["event_id"],
    "teams.list": ["person_id", "event_id", "page", "per_page", "active", "registration_role"],
    "team.show": ["id", "fields"],
    "team.roster": ["team_id", "event_id", "per_page", "role"],
    "games.list": ["event_id", "person_id", "team_id", "page", "per_page", "min_date", "max_date", "order_by"],
    "game.show": ["id"],
  };
  const allowed = new Set(specs[resource] ?? []); // resource is a validated own key of TTL
  const input = rawParams && typeof rawParams === "object" && !Array.isArray(rawParams)
    ? (rawParams as Record<string, unknown>)
    : {};
  const INT_KEYS = new Set(["page", "per_page"]);
  const params: NormalizedParams = {};
  for (const [key, value] of Object.entries(input)) {
    if (!allowed.has(key)) return { error: `Unknown param: ${key}` };
    if (value === undefined || value === null) continue;
    if (typeof value === "number") {
      if (!Number.isFinite(value)) return { error: `Invalid param: ${key}` };
      params[key] = value;
    } else if (typeof value === "boolean") {
      params[key] = value;
    } else if (typeof value === "string") {
      if (value.length > 80) return { error: `Invalid param: ${key}` };
      const trimmed = value.trim();
      if (INT_KEYS.has(key) && !/^\d{1,4}$/.test(trimmed)) return { error: `Invalid param: ${key}` };
      params[key] = trimmed;
    } else {
      return { error: `Invalid param: ${key}` };
    }
  }
  const enumError = validateEnumParams(resource, params);
  if (enumError) return { error: enumError };
  const built = buildResourcePath(resource, params);
  if (!built) return { error: "Invalid params" };
  const canonical: NormalizedParams = {};
  for (const key of Object.keys(params).sort()) canonical[key] = params[key];
  if (resource === "events.list") {
    canonical.page = clampInt(params.page, 1, 1, 20);
    canonical.per_page = clampInt(params.per_page, 20, 1, 100);
    canonical.start = typeof params.start === "string" && START_VALUES.has(params.start) ? params.start : "all";
    canonical.order_by = typeof params.order_by === "string" && ORDER_VALUES.has(params.order_by) ? params.order_by : "start_date_asc";
    canonical.fields = params.fields === "lite" ? "lite" : "full";
  }
  if (resource === "teams.list") {
    canonical.page = clampInt(params.page, 1, 1, 20);
    canonical.per_page = clampInt(params.per_page, 100, 1, 100);
  }
  if (resource === "event.fields") {
    canonical.page = clampInt(params.page, 1, 1, 20);
    canonical.per_page = clampInt(params.per_page, 100, 1, 100);
  }
  if (resource === "games.list") {
    canonical.page = clampInt(params.page, 1, 1, 20);
    canonical.per_page = clampInt(params.per_page, 20, 1, 100);
    const orderKey = typeof params.order_by === "string" ? params.order_by : "start_date_asc";
    canonical.order_by = GAMES_ORDER_MAP[orderKey] ? orderKey : "start_date_asc";
  }
  if (canonical.person_id === "me") canonical.person_id = "me";
  const personScopedGames = resource === "games.list" && typeof canonical.person_id === "string";
  const effectiveResource: ResourceName = personScopedGames ? "person.games" : resource;
  return {
    resource: effectiveResource,
    params: canonical,
    path: built.path,
    userScoped: built.userScoped,
    ttl: TTL[effectiveResource],
  };
}

export function canonicalParamsHash(resource: string, params: NormalizedParams): string {
  const stable = Object.keys(params)
    .sort()
    .map((key) => `${key}=${String(params[key])}`)
    .join("&");
  return `${resource}?${stable}`;
}

/** Cache key shared by `topscore-cache` and `home-bootstrap`. */
export function cacheKeyFor(resolved: Pick<ResolvedResource, "resource" | "params">, scopeSuffix = ""): string {
  return `${resolved.resource}:${canonicalParamsHash(resolved.resource, resolved.params)}${scopeSuffix}`.slice(0, 700);
}

/** Hash a bearer token so user-scoped cache keys never contain the token. */
export async function hashToken(token: string): Promise<string> {
  const bytes = new TextEncoder().encode(token);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].slice(0, 12).map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ─── Live-window detection (server-side cache bypass) ────────────────────────

/** Parses client-shaped `startDate` / TopScore `start_date` strings. */
export function startMsOfRow(game: unknown): number | null {
  if (!game || typeof game !== "object") return null;
  const raw = (game as { startDate?: unknown; start_datetime_tz?: unknown; start_date?: unknown }).startDate ??
    (game as { start_datetime_tz?: unknown }).start_datetime_tz ??
    (game as { start_date?: unknown }).start_date;
  if (typeof raw !== "string" || raw.length === 0) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  let normalized: string;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    normalized = `${trimmed}T00:00:00Z`;
  } else {
    normalized = trimmed.includes("T") ? trimmed : trimmed.replace(" ", "T");
    if (!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized)) normalized = `${normalized}Z`;
  }
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Conservative live check used for cache bypass: in progress, or scheduled
 * within ±24 h of now (covers "today" in any client timezone).
 */
export function isLiveWindowGame(game: unknown, nowMs: number = Date.now()): boolean {
  if (!game || typeof game !== "object") return false;
  const status = (game as { status?: unknown }).status;
  if (status === "in_progress") return true;
  if (status !== "scheduled") return false;
  const ms = startMsOfRow(game);
  if (ms == null) return false;
  return Math.abs(ms - nowMs) <= 24 * 60 * 60 * 1000;
}

function rowLooksLikeGame(row: unknown): boolean {
  if (!row || typeof row !== "object" || Array.isArray(row)) return false;
  const record = row as Record<string, unknown>;
  if (typeof record.status !== "string") return false;
  return (
    "start_date" in record ||
    "startDate" in record ||
    "start_datetime_tz" in record
  );
}

/**
 * True when a TopScore response body (single game, list or envelope) contains
 * a game in the live window. Used by the cache routes to bypass cached rows
 * for live/today game data.
 */
export function bodyContainsLiveWindowGame(body: unknown, nowMs: number = Date.now()): boolean {
  if (!body || typeof body !== "object") return false;
  if (Array.isArray(body)) return body.some((item) => bodyContainsLiveWindowGame(item, nowMs));
  const record = body as Record<string, unknown>;
  if (rowLooksLikeGame(record)) return isLiveWindowGame(record, nowMs);
  if ("result" in record) return bodyContainsLiveWindowGame(record.result, nowMs);
  if ("data" in record) return bodyContainsLiveWindowGame(record.data, nowMs);
  return false;
}

export { DATE_RE, isRecentDate };
