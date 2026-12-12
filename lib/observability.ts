import { Observe, useObserve } from "expo-observe";
import type { LogEventOptions, ObserveAttributes } from "expo-observe";
import { useEffect, useRef } from "react";
import { OBSERVE_DISPATCH_IN_DEBUG } from "@/constants/config";

/**
 * Route params that must never leave the device with a navigation metric.
 * TopScore ids are not personal data, but auth codes and emails can be.
 */
const FILTERED_ROUTE_PARAMS = ["token", "access_token", "refresh_token", "code", "email"];

Observe.configure({
  dispatchInDebug: OBSERVE_DISPATCH_IN_DEBUG,
  integrations: {
    "expo-router": { filteredParams: FILTERED_ROUTE_PARAMS },
    "react-native-reanimated": true,
  },
});

export function logObserveEvent(name: string, options?: LogEventOptions): void {
  Observe.logEvent(name, options);
}

export function reportObserveError(error: unknown, attributes?: ObserveAttributes): void {
  Observe.reportError(error, attributes ? { attributes } : undefined);
}

/**
 * Records Time to Interactive once the screen is actually usable. With the
 * Expo Router integration the metric is tagged with the current route, and
 * only the first call per navigation counts.
 */
export function useMarkInteractive(ready = true): void {
  const { markInteractive } = useObserve();
  const marked = useRef(false);

  useEffect(() => {
    if (!ready || marked.current) return;
    marked.current = true;
    markInteractive();
  }, [ready, markInteractive]);
}
