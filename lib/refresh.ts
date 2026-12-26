import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { trackPerf } from "@/lib/perf";

/**
 * Pull-to-refresh helper (plan §10.2).
 *
 * Refetches only queries that are currently stale, active, and match one of
 * the given key prefixes. Fresh queries are untouched. Live queries use
 * staleTime 0, so they are always stale and therefore always refreshed.
 */
export async function refreshStale(
  queryClient: QueryClient,
  prefixes: ReadonlyArray<QueryKey>,
  attrs?: { surface?: string },
): Promise<void> {
  const startedAt = Date.now();
  try {
    await Promise.all(
      prefixes.map((queryKey) =>
        queryClient.refetchQueries({ queryKey, stale: true, type: "active" }),
      ),
    );
  } finally {
    trackPerf("refresh.pull", {
      durationMs: Date.now() - startedAt,
      attrs: { ...(attrs ?? {}), prefixes: prefixes.length },
    });
  }
}

export async function invalidatePrefixes(
  queryClient: QueryClient,
  prefixes: ReadonlyArray<QueryKey>,
): Promise<void> {
  await Promise.all(prefixes.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
}
