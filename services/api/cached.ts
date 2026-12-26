import { invokeEdge, isApiConfigured } from "@/lib/edge";
import { isAbortError } from "@/lib/errors";
import { getValidAccessToken } from "@/services/auth";

/**
 * Client wrapper around the `topscore-cache` edge function (plan §7.3).
 *
 * Returns `null` on any edge failure so callers transparently fall back to
 * the direct TopScore API client. A caller abort always throws an AbortError
 * (never treated as a cache miss).
 */

export interface FetchCachedResourceOptions {
  signal?: AbortSignal;
  bypassCache?: boolean;
}

export interface CachedResourceResult<T> {
  rows: T[];
  count: number;
  source: "edge";
  stale: boolean;
}

interface EdgeCacheResponse<T> {
  status?: number;
  body?: {
    result?: T | T[];
    count?: number;
  } | null;
  source?: string;
  stale?: boolean;
  fetchedAt?: string;
  error?: string;
}

export function isEdgeCacheEnabled(): boolean {
  if (process.env.EXPO_PUBLIC_EDGE_CACHE === "0") return false;
  try {
    return typeof isApiConfigured === "function" ? isApiConfigured() : false;
  } catch {
    return false;
  }
}

function makeAbortError(): Error {
  const error = new Error("Aborted");
  error.name = "AbortError";
  return error;
}

export async function fetchCachedResource<T>(
  resource: string,
  params: Record<string, unknown>,
  options: FetchCachedResourceOptions = {},
): Promise<CachedResourceResult<T> | null> {
  const { signal, bypassCache = false } = options;
  if (signal?.aborted) throw makeAbortError();
  if (!isEdgeCacheEnabled()) return null;

  let token: string | null = null;
  try {
    token = await getValidAccessToken();
  } catch {
    token = null;
  }
  if (signal?.aborted) throw makeAbortError();

  const body: Record<string, unknown> = { resource, params };
  if (token) body.topscoreToken = token;
  if (bypassCache) body.bypassCache = true;

  let abortListener: (() => void) | null = null;
  const invokePromise = signal
    ? invokeEdge<EdgeCacheResponse<T>>("topscore-cache", body, { signal })
    : invokeEdge<EdgeCacheResponse<T>>("topscore-cache", body);
  const result = signal
    ? await Promise.race([
        invokePromise,
        new Promise<never>((_resolve, reject) => {
          abortListener = () => reject(makeAbortError());
          signal.addEventListener("abort", abortListener, { once: true });
        }),
      ]).finally(() => {
        if (signal && abortListener) signal.removeEventListener("abort", abortListener);
      })
    : await invokePromise;

  if (signal?.aborted) throw makeAbortError();

  const data = result.data;
  if (result.error || !data || data.error) return null;
  if (!data.body || typeof data.body !== "object") return null;

  const rawResult = data.body.result;
  let rows: T[] = [];
  if (Array.isArray(rawResult)) {
    rows = rawResult as T[];
  } else if (rawResult !== undefined && rawResult !== null) {
    rows = [rawResult as T];
  }
  const count =
    typeof data.body.count === "number" && Number.isFinite(data.body.count)
      ? data.body.count
      : rows.length;

  return {
    rows,
    count,
    source: "edge",
    stale: data.stale === true,
  };
}

/**
 * Like `fetchCachedResource`, but any non-abort failure resolves to `null`
 * so callers can fall back to the direct TopScore client.
 */
export async function tryCachedResource<T>(
  resource: string,
  params: Record<string, unknown>,
  options: FetchCachedResourceOptions = {},
): Promise<CachedResourceResult<T> | null> {
  try {
    return await fetchCachedResource<T>(resource, params, options);
  } catch (err) {
    if (isAbortError(err)) throw err;
    return null;
  }
}
