import { APP_USER_AGENT } from "@/constants/config";
import { getValidAccessToken, getLastAuthFailure } from "@/services/auth";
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

async function buildHeaders(
  skipAuth: boolean | undefined,
  headers: Record<string, string> | undefined,
  forceRefresh: boolean = false
): Promise<Record<string, string>> {
  const token = skipAuth ? null : await getValidAccessToken(forceRefresh ? { forceRefresh: true } : undefined);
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
  } = config;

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

  const doSingleAttempt = async (forceRefreshAuth: boolean): Promise<{ res: Response }> => {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), clampedTimeout);
    const externalSignal = signal;

    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) controller.abort();
      else externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }

    try {
      const requestHeaders = await buildHeaders(skipAuth, headers, forceRefreshAuth);
      const bodyStr = method === "GET" || body === undefined ? undefined : JSON.stringify(body);
      const res = await fetch(url, {
        method,
        headers: requestHeaders,
        body: bodyStr,
        signal: controller.signal,
      });
      return { res };
    } finally {
      clearTimeout(timeoutId);
      if (externalSignal) externalSignal.removeEventListener("abort", onExternalAbort);
    }
  };

  const handleResponse = async (res: Response): Promise<T> => {
    if (!res.ok) {
      const details = await parseErrorBody(res);
      throw ApiError.fromStatus(res.status, details.message, details.field, details.data);
    }
    const responseText = await res.text();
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
    try {
      let { res } = await doSingleAttempt(false);

      // 401 → force-refresh the access token once and retry within this attempt.
      if (res.status === 401 && !skipAuth) {
        CacheManager.clear();
        const refreshed = await getValidAccessToken({ forceRefresh: true });
        if (refreshed) {
          ({ res } = await doSingleAttempt(true));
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
          await sleep(retryPolicy.getDelay(attemptIndex), signal);
          return execRequest(attemptIndex + 1);
        }
        throw new NetworkError("Request timed out. Please try again.");
      }

      if (method === "GET" && retryPolicy.shouldRetry(attemptIndex, null, false, true)) {
        await sleep(retryPolicy.getDelay(attemptIndex), signal);
        return execRequest(attemptIndex + 1);
      }

      throw new NetworkError("Network error. Please check your connection.");
    }
  };

  let requestPromise: Promise<T>;

  if (method === "GET") {
    let resolveInflight!: (value: T) => void;
    let rejectInflight!: (reason: unknown) => void;
    requestPromise = new Promise<T>((resolve, reject) => {
      resolveInflight = resolve;
      rejectInflight = reject;
    });

    CacheManager.setInFlight(cacheKey, requestPromise as unknown as Promise<unknown>);

    execRequest(0)
      .then((data) => {
        CacheManager.deleteInFlight(cacheKey);
        resolveInflight(data);
      })
      .catch((err) => {
        CacheManager.deleteInFlight(cacheKey);
        rejectInflight(err);
      });
  } else {
    requestPromise = execRequest(0);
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
