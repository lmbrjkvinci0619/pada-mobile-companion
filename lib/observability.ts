import { Observe, useObserve } from "expo-observe";
import type { LogEventOptions, ObserveAttributes } from "expo-observe";
import { useEffect, useRef } from "react";
import { OBSERVE_DISPATCH_IN_DEBUG, OBSERVE_ENVIRONMENT } from "@/constants/config";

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

const REDACTED = "[redacted]";
const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const BEARER_PATTERN = /\b(bearer\s+)[A-Za-z0-9._~+/-]+=*/gi;
const SECRET_PARAM_PATTERN =
  /\b(token|access_token|refresh_token|id_token|password|secret|api_key|sig|signature)=([^&\s"'#]+)/gi;

/**
 * Observe never receives PII. Error messages are the one place the app does
 * not control the text, because TopScore and Supabase echo request details
 * back. Strip emails, bearer credentials, and secret query values before they
 * leave the device.
 */
export function redactSensitiveText(text: string): string {
  return text
    .replace(EMAIL_PATTERN, REDACTED)
    .replace(BEARER_PATTERN, `$1${REDACTED}`)
    .replace(SECRET_PARAM_PATTERN, `$1=${REDACTED}`);
}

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

Observe.configure({
  environment: OBSERVE_ENVIRONMENT,
  dispatchInDebug: OBSERVE_DISPATCH_IN_DEBUG,
  integrations: {
    "expo-router": { filteredParams: FILTERED_ROUTE_PARAMS },
    "expo-image": true,
    "react-native-reanimated": { reportWarnings: true },
  },
});

export function logObserveEvent(name: string, options?: LogEventOptions): void {
  Observe.logEvent(name, options);
}

export function reportObserveError(error: unknown, attributes?: ObserveAttributes): void {
  Observe.reportError(redactError(error), attributes ? { attributes: redactAttributes(attributes) } : undefined);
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
    // The router-scoped implementation is async internally even though the
    // type is `void`; a telemetry failure must not become an unhandled
    // rejection that the global error handler then reports as an app error.
    void Promise.resolve(markInteractive()).catch((error: unknown) => {
      if (__DEV__) console.warn("[observe] markInteractive failed:", error);
    });
  }, [ready, markInteractive]);
}
