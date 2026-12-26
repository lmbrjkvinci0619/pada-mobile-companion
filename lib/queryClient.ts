import { QueryCache, QueryClient } from "@tanstack/react-query";
import { CACHE_CONFIG, REQUEST_CONFIG } from "@/constants/cache";
import { trackPerf } from "@/lib/perf";
import { AuthError, ApiError } from "./errors";

function shouldRetry(failureCount: number, error: unknown): boolean {
  if (error instanceof AuthError) return false;
  // Never retry deterministic client errors (except 408/429, which are transient).
  if (error instanceof ApiError && error.status !== undefined) {
    const s = error.status;
    if (s >= 400 && s < 500 && s !== 408 && s !== 429) return false;
  }
  return failureCount < REQUEST_CONFIG.maxRetries;
}

function shouldRetryMutation(failureCount: number, error: unknown): boolean {
  if (error instanceof AuthError) return false;
  if (error instanceof ApiError && error.status !== undefined) {
    const s = error.status;
    if (s >= 400 && s < 500 && s !== 408 && s !== 429) return false;
  }
  return failureCount < 2;
}

const fetchStarts = new WeakMap<object, number>();

/** Current polling interval of a query, or 0 when it does not poll. */
function pollIntervalMs(query: unknown): number {
  const option = (query as { options?: { refetchInterval?: unknown } } | null | undefined)?.options
    ?.refetchInterval;
  if (typeof option === "number") return option;
  if (typeof option === "function") {
    try {
      const resolved = (option as (q: unknown) => unknown)(query);
      return typeof resolved === "number" && resolved > 0 ? resolved : 0;
    } catch {
      return 0;
    }
  }
  return 0;
}

function queryKind(queryKey: readonly unknown[]): string {
  const first = queryKey[0];
  const second = queryKey[1];
  if (typeof first !== "string") return "unknown";
  if (typeof second === "string" && (first === "events" || first === "teams" || first === "games" || first === "announcements")) {
    return `${first}.${second}`;
  }
  return first;
}

const queryCache = new QueryCache({
  onSettled: (_data, error, query) => {
    const startedAt = fetchStarts.get(query);
    fetchStarts.delete(query);
    if (startedAt === undefined) return;
    const durationMs = Date.now() - startedAt;
    const key = queryKind(query.queryKey);
    trackPerf("query.fetch", {
      durationMs,
      attrs: { key, ok: !error },
    });
    // Live policy (plan §10.3): while a query polls (today/in-progress games)
    // every completed cycle is a live refresh; measure it as its own metric.
    if (pollIntervalMs(query) > 0) {
      trackPerf("live.poll", { durationMs, attrs: { key, ok: !error } });
    }
    if (error && __DEV__) {
      console.warn(`[query] ${key} failed`);
    }
  },
});

// Record when a fetch actually starts so onSettled can report its duration.
queryCache.subscribe((event) => {
  if (event.type !== "updated") return;
  if (event.action.type === "fetch" && event.query.state.fetchStatus === "fetching") {
    if (!fetchStarts.has(event.query)) fetchStarts.set(event.query, Date.now());
  }
});

export const queryClient = new QueryClient({
  queryCache,
  defaultOptions: {
    queries: {
      staleTime: CACHE_CONFIG.defaultStaleTime,
      gcTime: CACHE_CONFIG.defaultGcTime,
      retry: shouldRetry,
      retryDelay: (attemptIndex) => Math.min(REQUEST_CONFIG.retryDelayBase * 2 ** attemptIndex, REQUEST_CONFIG.maxRetryDelay),
      refetchOnWindowFocus: true,
      refetchOnReconnect: true,
    },
    mutations: {
      retry: shouldRetryMutation,
    },
  },
});

export function invalidateQueries(queryKey: string | string[]): void {
  queryClient.invalidateQueries({ queryKey: Array.isArray(queryKey) ? queryKey : [queryKey] });
}

export async function prefetchQuery<T>(queryKey: readonly string[], queryFn: () => Promise<T>): Promise<void> {
  await queryClient.prefetchQuery({
    queryKey: [...queryKey],
    queryFn,
  });
}

export function setQueryData<T>(queryKey: string[], data: T): void {
  queryClient.setQueryData<T>(queryKey, data);
}

export function getQueryData<T>(queryKey: string[]): T | undefined {
  return queryClient.getQueryData<T>(queryKey);
}
