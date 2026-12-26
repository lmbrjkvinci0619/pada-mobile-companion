import { APP_USER_AGENT } from "@/constants/config";
import { getValidAccessToken, getLastAuthFailure } from "@/services/auth";
import { trackPerf } from "@/lib/perf";
import { ApiError, AuthError, NetworkError } from "./errors";
import { CacheManager } from "./api/cache";
import { RetryPolicy, DEFAULT_RETRY_CONFIG, sleep } from "./api/retry";
import { normalizeTopScoreBaseUrl } from "./urlUtils";

type AuthExpiredHandler = () => void | Promise<void>;

let authExpiredHandler: AuthExpiredHandler | null = null;

/**
 * Registers the app-wide reaction to a terminal 401. The auth store uses this
 * to clear every user-scoped cache and send the user back to the login gate.
 * Without it the app would keep rendering empty screens with a dead token.
 */
export function setAuthExpiredHandler(handler: AuthExpiredHandler | null): void {
  authExpiredHandler = handler;
}

function notifyAuthExpired(): void {
  const handler = authExpiredHandler;
  if (!handler) return;
  Promise.resolve(handler()).catch(() => {});
}

const DEFAULT_TIMEOUT = 15000;
const MIN_TIMEOUT = 5000;
const MAX_TIMEOUT = 60000;

export const MAX_PER_PAGE = 100;

/**
 * Single-resource TopScore lookups (`/api/events?id=X`, `/api/games/show?id=X`,
 * `/api/teams/show?id=X`, `/api/persons/me`) still wrap the record in the
 * response envelope's `result` array, so the unwrapped payload is an array
 * even though only one record exists. This collapses it to that record.
 */
export function unwrapSingle<T>(data: T | T[] | null | undefined): T | undefined {
  if (data === null || data === undefined) return undefined;
  if (Array.isArray(data)) return data[0] as T | undefined;
  return data as T;
}

interface RequestConfig {
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: unknown;
  signal?: AbortSignal;
  timeout?: number;
  skipAuth?: boolean;
  raw?: boolean;
  /** Telemetry attribution; edge fallbacks that call direct use `direct`. */
  via?: "direct" | "edge";
}

interface ApiResponseWrapper<T> {
  status?: string | number;
  count?: number;
  result?: T;
  errors?: Array<{ message?: string; code?: string }>;
}

interface ApiErrorDetail {
  message: string;
  field?: string | null;
  data?: unknown;
}

function extractErrorDetails(err: unknown): ApiErrorDetail {
  if (err && typeof err === "object") {
    const e = err as Record<string, unknown>;
    if ("errors" in e && Array.isArray(e.errors) && e.errors.length > 0) {
      const firstError = e.errors[0] as Record<string, unknown>;
      return {
        message: typeof firstError.message === "string" ? firstError.message : "Unknown error",
        field: firstError.field !== undefined ? String(firstError.field) : undefined,
        data: firstError.data ?? undefined,
      };
    }
    if ("message" in e && typeof e.message === "string") {
      return { message: e.message, field: undefined, data: undefined };
    }
  }
  return { message: "Unknown error", field: undefined, data: undefined };
}

function buildFieldsParam(fields: string | string[]): string {
  if (!fields) return "";
  const fieldArray = Array.isArray(fields) ? fields : [fields];
  return fieldArray.map((f) => `fields[]=${encodeURIComponent(f)}`).join("&");
}

function buildFieldsParamFromObject(
  obj: Record<string, string | string[] | undefined>
): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(obj)) {
    if (value === undefined || value === null) continue;
    const valueArray = Array.isArray(value) ? value : [value];
    for (const v of valueArray) {
      parts.push(`${encodeURIComponent(key)}[]=${encodeURIComponent(v)}`);
    }
  }
  return parts.join("&");
}

function unwrapResponse<T>(data: unknown): T {
  if (data === null || data === undefined) {
    return data as T;
  }
  if (Array.isArray(data)) {
    return data as unknown as T;
  }
  if (typeof data === "object") {
    const d = data as Record<string, unknown>;
    const status = d.status;
    const statusNum = typeof status === "number" ? status
                     : typeof status === "string" ? parseInt(status, 10)
                     : NaN;

    if (!isNaN(statusNum) && statusNum >= 400) {
      const errorDetails = extractErrorDetails(d);
      throw ApiError.fromStatus(statusNum, errorDetails.message, errorDetails.field, errorDetails.data);
    }

    // Treat a non-empty errors array with no result payload as a failure even
    // when status is missing/2xx — TopScore sometimes embeds errors in-band.
    if (Array.isArray(d.errors) && d.errors.length > 0 && !("result" in d)) {
      const errorDetails = extractErrorDetails(d);
      throw ApiError.fromStatus(502, errorDetails.message, errorDetails.field, errorDetails.data);
    }

    if ("result" in d) {
      return d.result as T;
    }

    return d as T;
  }
  return data as T;
}

const retryPolicy = new RetryPolicy(DEFAULT_RETRY_CONFIG);
const GET_CACHE_TTL_MS = 60 * 1000;

// ─── Telemetry helpers ───────────────────────────────────────────────────────

/**
 * Collapses a TopScore path to a route pattern with no query string and no
 * raw ids: `/api/events/123/standings?x=1` → `/api/events/[id]/standings`.
 */
export function normalizeApiPathForPerf(path: string): string {
  const pathname = path.split("?")[0].split("#")[0];
  return pathname
    .split("/")
    .map((segment) => (/^\d+$/.test(segment) ? "[id]" : segment))
    .join("/")
    .slice(0, 120);
}

function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
}

// ─── GET concurrency limiter (plan §9) ───────────────────────────────────────

export const MAX_CONCURRENT_GETS = 4;
let activeGetFetches = 0;

interface GetSlotWaiter {
  cancelled: boolean;
  signal: AbortSignal;
  onAbort: () => void;
  grant: () => void;
  reject: (error: unknown) => void;
}
const getSlotWaiters: GetSlotWaiter[] = [];

function abortError(): Error {
  const error = new Error("Aborted");
  error.name = "AbortError";
  return error;
}

function acquireGetSlot(signal: AbortSignal): Promise<() => void> {
  if (signal.aborted) return Promise.reject(abortError());
  if (activeGetFetches < MAX_CONCURRENT_GETS) {
    activeGetFetches++;
    return Promise.resolve(releaseGetSlot);
  }
  return new Promise<() => void>((resolve, reject) => {
    const waiter: GetSlotWaiter = {
      cancelled: false,
      signal,
      onAbort: () => {
        if (waiter.cancelled) return;
        waiter.cancelled = true;
        const index = getSlotWaiters.indexOf(waiter);
        if (index >= 0) getSlotWaiters.splice(index, 1);
        reject(abortError());
      },
      grant: () => {
        signal.removeEventListener("abort", waiter.onAbort);
        activeGetFetches++;
        resolve(releaseGetSlot);
      },
      reject,
    };
    signal.addEventListener("abort", waiter.onAbort, { once: true });
    getSlotWaiters.push(waiter);
  });
}

function releaseGetSlot(): void {
  activeGetFetches = Math.max(0, activeGetFetches - 1);
  while (activeGetFetches < MAX_CONCURRENT_GETS && getSlotWaiters.length > 0) {
    const next = getSlotWaiters.shift() as GetSlotWaiter;
    if (next.cancelled) continue;
    next.grant();
    break;
  }
}

export function resetConcurrencyLimiterForTests(): void {
  activeGetFetches = 0;
  getSlotWaiters.length = 0;
}

async function buildHeaders(
  skipAuth: boolean | undefined,
  headers: Record<string, string> | undefined,
  tokenOverride?: string | null
): Promise<Record<string, string>> {
  const token = skipAuth
    ? null
    : tokenOverride !== undefined
      ? tokenOverride
      : await getValidAccessToken();
  return {
    "Content-Type": "application/json",
    "User-Agent": APP_USER_AGENT,
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...headers,
  };
}

async function parseErrorBody(res: Response): Promise<{ message: string; field?: string | null; data?: unknown }> {
  const err = await res.json().catch(() => ({}));
  return extractErrorDetails(err);
}

async function request<T>(
  path: string,
  config: RequestConfig = {}
): Promise<T> {
  const {
    method = "GET",
    headers = {},
    body,
    signal,
    timeout = DEFAULT_TIMEOUT,
    skipAuth = false,
    via = "direct",
  } = config;

  const startedAt = Date.now();
  const stats = { status: 0, attempts: 0, bytes: 0 };
  const clampedTimeout = Math.min(Math.max(timeout, MIN_TIMEOUT), MAX_TIMEOUT);
  const cacheVariant = config.raw ? "raw" : "data";

  const cacheKey = CacheManager.getCacheKey(path, method, cacheVariant);
  const cacheTtl = method === "GET" ? GET_CACHE_TTL_MS : 0;

  if (method === "GET") {
    const cached = CacheManager.get<T>(cacheKey, cacheTtl);
    if (cached) return cached;

    const inFlight = CacheManager.getInFlight<T>(cacheKey);
    if (inFlight) return inFlight;
  }

  const url = `${normalizeTopScoreBaseUrl()}${path}`;

  /**
   * Starts one HTTP attempt. The caller must invoke `finish()` once the
   * response body has been consumed (or the attempt is abandoned) so the
   * concurrency slot, timeout and external abort listener cover body reads as
   * well as the initial fetch.
   */
  const doSingleAttempt = async (
    tokenOverride?: string | null,
  ): Promise<{ res: Response; finish: () => void }> => {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), clampedTimeout);
    const externalSignal = signal;

    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) controller.abort();
      else externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }

    let releaseSlot: (() => void) | null = null;
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      releaseSlot?.();
      releaseSlot = null;
      clearTimeout(timeoutId);
      if (externalSignal) externalSignal.removeEventListener("abort", onExternalAbort);
    };

    try {
      const requestHeaders = await buildHeaders(skipAuth, headers, tokenOverride);
      const bodyStr = method === "GET" || body === undefined ? undefined : JSON.stringify(body);
      // Cap concurrent TopScore GETs (plan §9); other methods are rare writes.
      if (method === "GET") releaseSlot = await acquireGetSlot(controller.signal);
      stats.attempts++;
      const res = await fetch(url, {
        method,
        headers: requestHeaders,
        body: bodyStr,
        signal: controller.signal,
      });
      stats.status = res.status;
      return { res, finish };
    } catch (error) {
      finish();
      throw error;
    }
  };

  const handleResponse = async (res: Response): Promise<T> => {
    if (!res.ok) {
      const details = await parseErrorBody(res);
      throw ApiError.fromStatus(res.status, details.message, details.field, details.data);
    }
    const responseText = await res.text();
    stats.bytes = utf8ByteLength(responseText);
    stats.status = res.status;
    let rawData: unknown = {};
    try {
      rawData = responseText.length > 0 ? JSON.parse(responseText) : {};
    } catch {
      rawData = {};
    }
    const data = config.raw ? (rawData as T) : unwrapResponse<T>(rawData);
    if (method === "GET" && cacheTtl > 0 && !config.raw) {
      CacheManager.set(cacheKey, data, cacheTtl);
    }
    return data;
  };

  const execRequest = async (attemptIndex: number): Promise<T> => {
    let attempt: { res: Response; finish: () => void } | null = null;
    try {
      attempt = await doSingleAttempt();
      let res = attempt.res;

      // 401 → force-refresh the access token once and retry within this attempt.
      if (res.status === 401 && !skipAuth) {
        void res.body?.cancel?.().catch(() => {});
        attempt.finish();
        attempt = null;
        CacheManager.clear();
        const refreshed = await getValidAccessToken({ forceRefresh: true });
        if (refreshed) {
          // Retry with the freshly minted token directly so the retry does not
          // force a second refresh.
          attempt = await doSingleAttempt(refreshed);
          res = attempt.res;
          if (res.status === 401) {
            void res.body?.cancel?.().catch(() => {});
            attempt.finish();
            attempt = null;
            notifyAuthExpired();
            throw new AuthError("Session expired");
          }
        } else {
          // Distinguish a dead session from a transient renewal failure: a
          // network blip must not sign the user out.
          if (getLastAuthFailure() === "transient") {
            throw new NetworkError(
              "Your session needs to be refreshed. Please try again.",
            );
          }
          notifyAuthExpired();
          throw new AuthError("Session expired");
        }
      }

      if (!res.ok) {
        const details = await parseErrorBody(res);
        attempt.finish();
        attempt = null;

        if (res.status >= 500) {
          if (retryPolicy.shouldRetry(attemptIndex, null, false, true)) {
            await sleep(retryPolicy.getDelay(attemptIndex), signal);
            return execRequest(attemptIndex + 1);
          }
        }

        if (res.status === 429) {
          if (retryPolicy.shouldRetry(attemptIndex, null, true, false)) {
            await sleep(retryPolicy.getDelay(attemptIndex, res.headers.get("Retry-After") ?? undefined), signal);
            return execRequest(attemptIndex + 1);
          }
        }

        throw ApiError.fromStatus(res.status, details.message, details.field, details.data);
      }

      return await handleResponse(res);
    } catch (error) {
      if (error instanceof AuthError || error instanceof ApiError || error instanceof NetworkError) {
        throw error;
      }

      const isAbort =
        (error instanceof Error && error.name === "AbortError") ||
        (typeof DOMException !== "undefined" && error instanceof DOMException && error.name === "AbortError");
      if (signal?.aborted || isAbort) {
        if (signal?.aborted) throw new NetworkError("Request aborted");
        // Internal timeout (our controller aborted) — treat as retryable network error for GETs.
        if (method === "GET" && retryPolicy.shouldRetry(attemptIndex, null, false, true)) {
          attempt?.finish();
          attempt = null;
          await sleep(retryPolicy.getDelay(attemptIndex), signal);
          return execRequest(attemptIndex + 1);
        }
        throw new NetworkError("Request timed out. Please try again.");
      }

      if (method === "GET" && retryPolicy.shouldRetry(attemptIndex, null, false, true)) {
        attempt?.finish();
        attempt = null;
        await sleep(retryPolicy.getDelay(attemptIndex), signal);
        return execRequest(attemptIndex + 1);
      }

      throw new NetworkError("Network error. Please check your connection.");
    } finally {
      attempt?.finish();
    }
  };

  const trackedRequest = execRequest(0).finally(() => {
    trackPerf("api.request", {
      durationMs: Date.now() - startedAt,
      attrs: {
        path: normalizeApiPathForPerf(path),
        method,
        status: stats.status,
        ok: stats.status >= 200 && stats.status < 300,
        attempts: stats.attempts,
        bytes: stats.bytes,
        via,
      },
    });
  });

  let requestPromise: Promise<T>;

  if (method === "GET") {
    let resolveInflight!: (value: T) => void;
    let rejectInflight!: (reason: unknown) => void;
    requestPromise = new Promise<T>((resolve, reject) => {
      resolveInflight = resolve;
      rejectInflight = reject;
    });

    CacheManager.setInFlight(cacheKey, requestPromise as unknown as Promise<unknown>);

    trackedRequest
      .then((data) => {
        CacheManager.deleteInFlight(cacheKey);
        resolveInflight(data);
      })
      .catch((err) => {
        CacheManager.deleteInFlight(cacheKey);
        rejectInflight(err);
      });
  } else {
    requestPromise = trackedRequest;
  }

  return requestPromise;
}

export interface ApiResponseMeta<T> {
  data: T;
  count: number;
  status: number;
}

export function buildFormEncodedBody(body: unknown): string {
  if (!body || typeof body !== "object") {
    return "";
  }
  const params = new URLSearchParams();
  const obj = body as Record<string, unknown>;
  for (const [key, value] of Object.entries(obj)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      for (const v of value) {
        params.append(`${key}[]`, String(v));
      }
    } else {
      params.append(key, String(value));
    }
  }
  return params.toString();
}

export const apiClient = {
  get: <T>(path: string, config?: Omit<RequestConfig, "method" | "body">) =>
    request<T>(path, { ...config, method: "GET" }),
  getRaw: <T>(path: string, config?: Omit<RequestConfig, "method" | "body">) =>
    request<T>(path, { ...config, method: "GET", raw: true }),
  getWithMeta: async <T>(path: string, config?: Omit<RequestConfig, "method" | "body">): Promise<ApiResponseMeta<T>> => {
    const response = await request<{ result?: T; count?: number; status?: number }>(path, { ...config, method: "GET", raw: true });
    return {
      data: (response as { result?: T }).result ?? (response as unknown as T),
      count: (response as { count?: number }).count ?? 0,
      status: (response as { status?: number }).status ?? 200,
    };
  },
  post: <T>(path: string, body: unknown, config?: Omit<RequestConfig, "method">) =>
    request<T>(path, { ...config, method: "POST", body }),
  /**
   * TopScore only accepts GET and POST, so a delete has to be expressed as a
   * POST carrying the documented `_method: "DELETE"` override. There is no
   * PUT/PATCH helper for the same reason — callers that need one send the
   * override in the POST body explicitly.
   */
  delete: <T>(path: string, config?: Omit<RequestConfig, "method" | "body">) =>
    request<T>(path, { ...config, method: "POST", body: { _method: "DELETE" } }),
};

export function invalidateCache(pattern?: string): void {
  CacheManager.clear(pattern);
}

export function setCacheUserContext(userHash: string | null): void {
  CacheManager.setUserContext(userHash);
}

export function getCacheUserContext(): string | null {
  return CacheManager.getUserContext();
}

export function clearCache(): void {
  CacheManager.clear();
}

export { buildFieldsParam, buildFieldsParamFromObject };
