import { QueryClient } from "@tanstack/react-query";
import { CACHE_CONFIG, REQUEST_CONFIG } from "@/constants/cache";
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

export const queryClient = new QueryClient({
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