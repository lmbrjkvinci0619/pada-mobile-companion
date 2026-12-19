import type { LogEventOptions, ObserveAttributes, ObserveErrorBoundaryFallbackProps } from "expo-observe";
import React, { useEffect, useRef, type ReactNode } from "react";
import { OBSERVE_DISPATCH_IN_DEBUG, OBSERVE_ENVIRONMENT } from "@/constants/config";
import { redactSensitiveText } from "@/lib/redaction";

export { redactSensitiveText } from "@/lib/redaction";

type ObserveModule = typeof import("expo-observe");

/**
 * Route params that must never leave the device with a navigation metric.
 * TopScore ids are not personal data, but auth codes, emails, and the
 * arbitrary URL passed to `/browse` can be.
 */
const FILTERED_ROUTE_PARAMS = [
  "token",
  "access_token",
  "refresh_token",
  "id_token",
  "code",
  "email",
  "password",
  "url",
  "sig",
  "signature",
  "api_key",
];

/**
 * Expo Go does not ship the `expo-observe` / `expo-app-metrics` native modules,
 * and the package resolves them at import time, so a static import throws
 * before the first screen renders. Requiring it behind a guard keeps the app
 * runnable in Expo Go, where every telemetry call becomes a no-op, while
 * development and production builds keep the real implementation.
 */
function loadObserveModule(): ObserveModule | null {
  try {
    return require("expo-observe") as ObserveModule;
  } catch (error) {
    if (__DEV__) {
      console.warn(
        "[observe] native module unavailable, telemetry disabled:",
        error instanceof Error ? error.message : error,
      );
    }
    return null;
  }
}

const observeModule = loadObserveModule();

export const observeAvailable = observeModule !== null;

if (observeModule) {
  observeModule.Observe.configure({
    environment: OBSERVE_ENVIRONMENT,
    dispatchInDebug: OBSERVE_DISPATCH_IN_DEBUG,
    integrations: {
      "expo-router": { filteredParams: FILTERED_ROUTE_PARAMS },
      "expo-image": true,
      "react-native-reanimated": { reportWarnings: true },
    },
  });
}

/**
 * Observe never receives PII. Error messages are the one place the app does
 * not control the text, because TopScore and Supabase echo request details
 * back. `redactSensitiveText` strips emails, bearer credentials, and secret
 * query values before they leave the device.
 */
function redactError(error: unknown): unknown {
  if (error instanceof Error) {
    const message = redactSensitiveText(error.message);
    const stack = error.stack ? redactSensitiveText(error.stack) : undefined;
    if (message === error.message && stack === error.stack) return error;
    const redacted = new Error(message);
    redacted.name = error.name;
    if (stack) redacted.stack = stack;
    return redacted;
  }
  return typeof error === "string" ? redactSensitiveText(error) : error;
}

function redactAttributes(attributes: ObserveAttributes): ObserveAttributes {
  let changed = false;
  const redacted: ObserveAttributes = {};
  for (const [key, value] of Object.entries(attributes)) {
    if (typeof value === "string") {
      const safe = redactSensitiveText(value);
      if (safe !== value) changed = true;
      redacted[key] = safe;
    } else {
      redacted[key] = value;
    }
  }
  return changed ? redacted : attributes;
}

export function logObserveEvent(name: string, options?: LogEventOptions): void {
  observeModule?.Observe.logEvent(name, options);
}

export function reportObserveError(error: unknown, attributes?: ObserveAttributes): void {
  observeModule?.Observe.reportError(
    redactError(error),
    attributes ? { attributes: redactAttributes(attributes) } : undefined,
  );
}

/**
 * Records Time to Interactive once the screen is actually usable. With the
 * Expo Router integration the metric is tagged with the current route, and
 * only the first call per navigation counts.
 */
function useObserveMarkInteractive(ready = true): void {
  const { markInteractive } = observeModule!.useObserve();
  const marked = useRef(false);

  useEffect(() => {
    if (!ready || marked.current) return;
    marked.current = true;
    // The router-scoped implementation is async internally even though the
    // type is `void`; a telemetry failure must not become an unhandled
    // rejection that the global error handler then reports as an app error.
    void Promise.resolve(markInteractive()).catch((error: unknown) => {
      if (__DEV__) console.warn("[observe] markInteractive failed:", error);
    });
  }, [ready, markInteractive]);
}

function useNoopMarkInteractive(): void {}

export const useMarkInteractive: (ready?: boolean) => void = observeModule
  ? useObserveMarkInteractive
  : useNoopMarkInteractive;

type AppRootProps = {
  children: ReactNode;
  errorBoundaryFallback?: (props: ObserveErrorBoundaryFallbackProps) => ReactNode;
};

/**
 * Stands in for `ObserveRoot`. Without the native module there is no crash
 * reporter behind the boundary, so children render directly.
 */
function AppRoot({ children, errorBoundaryFallback }: AppRootProps) {
  const module = observeModule;
  if (!module) return React.createElement(React.Fragment, null, children);
  return React.createElement(module.ObserveRoot, { errorBoundaryFallback, children });
}

export { AppRoot };
