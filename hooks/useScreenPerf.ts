import { useEffect, useRef } from "react";
import { normalizeRoutePattern, trackPerf } from "@/lib/perf";

export interface ScreenPerfOptions {
  /** Cached data is available (first content can render). */
  hasCache: boolean;
  /** Fresh data is available (not only a stale cached copy). */
  isFresh: boolean;
  /** Screen is interactive. Defaults to true. */
  interactive?: boolean;
  /** Optional flat attrs (no PII). */
  attrs?: Record<string, string | number | boolean | null>;
}

/**
 * Screen-level performance marks (plan §5.1):
 *  - `screen.first_content` — first time cached/loaded content is on screen
 *  - `screen.fresh` — first time fresh data has rendered
 *  - `screen.interactive` — screen is interactive
 *
 * Durations are measured from mount (or route change). Each metric fires once
 * per route. No-op unless `EXPO_PUBLIC_PERF_LOGGING=1`.
 */
export function useScreenPerf(route: string, options: ScreenPerfOptions): void {
  const normalized = normalizeRoutePattern(route);
  const startedAt = useRef(Date.now());
  const emitted = useRef({ first: false, fresh: false, interactive: false });
  const attrsRef = useRef(options.attrs);
  attrsRef.current = options.attrs;

  useEffect(() => {
    startedAt.current = Date.now();
    emitted.current = { first: false, fresh: false, interactive: false };
  }, [normalized]);

  const hasCache = options.hasCache;
  const isFresh = options.isFresh;
  const interactive = options.interactive !== false;

  useEffect(() => {
    const durationMs = Date.now() - startedAt.current;
    const attrs = attrsRef.current;
    if (hasCache && !emitted.current.first) {
      emitted.current.first = true;
      trackPerf("screen.first_content", { route: normalized, durationMs, attrs });
    }
    if (isFresh && !emitted.current.fresh) {
      emitted.current.fresh = true;
      trackPerf("screen.fresh", { route: normalized, durationMs, attrs });
    }
    if (hasCache && interactive && !emitted.current.interactive) {
      emitted.current.interactive = true;
      trackPerf("screen.interactive", { route: normalized, durationMs, attrs });
    }
  }, [normalized, hasCache, isFresh, interactive]);
}
