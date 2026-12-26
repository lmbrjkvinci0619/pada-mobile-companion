import { API_URL, API_KEY } from "@/constants/config";
import { trackPerf } from "@/lib/perf";

export interface EdgeInvokeResult<T> {
  data: T | null;
  error: Error | null;
}

export interface InvokeEdgeOptions {
  /** Caller cancellation. An aborted caller never triggers a retry. */
  signal?: AbortSignal;
  /** Per-attempt timeout. Defaults to 15 seconds. */
  timeoutMs?: number;
  /** Extra attempts after the first. Defaults to 1. */
  retries?: number;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_RETRIES = 1;
const RETRY_BASE_DELAY_MS = 300;

/** True when the app has a Worker base URL and caller key configured. */
export function isApiConfigured(): boolean {
  return Boolean(API_URL && API_KEY);
}

function apiBaseUrl(): string {
  return (API_URL ?? "").replace(/\/+$/, "");
}

function errorMessageFrom(payload: unknown, status: number): string {
  if (payload && typeof payload === "object") {
    const record = payload as { error?: unknown; message?: unknown };
    if (typeof record.error === "string" && record.error.length > 0) return record.error;
    if (typeof record.message === "string" && record.message.length > 0) return record.message;
  }
  return `Request failed (${status})`;
}

function makeAbortError(): Error {
  const error = new Error("Request aborted");
  error.name = "AbortError";
  return error;
}

function makeTimeoutError(timeoutMs: number): Error {
  const error = new Error(`Request timed out after ${timeoutMs}ms`);
  error.name = "TimeoutError";
  return error;
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(makeAbortError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(makeAbortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Thin wrapper around the `pada-api` Worker JSON routes (`POST /v1/<name>`)
 * that emits `edge.call` telemetry (route name, duration, ok). Never throws;
 * callers decide whether an edge failure should fall back to direct TopScore
 * reads.
 *
 * Each attempt has its own timeout and is cancelled when the caller's signal
 * aborts. Transient failures (network error, timeout, 429, 5xx) are retried
 * with a short linear backoff. A 2xx response whose body is not valid JSON is
 * treated as an error rather than silently returning `null` data.
 */
export async function invokeEdge<T>(
  name: string,
  body: Record<string, unknown>,
  options: InvokeEdgeOptions = {},
): Promise<EdgeInvokeResult<T>> {
  if (!API_URL || !API_KEY) {
    return { data: null, error: new Error("API is not configured") };
  }

  const startedAt = Date.now();
  const timeoutMs =
    typeof options.timeoutMs === "number" && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_TIMEOUT_MS;
  const retries =
    typeof options.retries === "number" && options.retries >= 0
      ? Math.floor(options.retries)
      : DEFAULT_RETRIES;
  const callerSignal = options.signal;

  let data: T | null = null;
  let finalError: Error | null = null;

  if (callerSignal?.aborted) {
    finalError = makeAbortError();
  } else {
    try {
      const payloadText = JSON.stringify(body ?? {});
      for (let attempt = 0; attempt <= retries; attempt++) {
        if (callerSignal?.aborted) {
          finalError = makeAbortError();
          break;
        }

        let retryable = false;
        let attemptError: Error | null = null;
        let attemptData: T | null = null;

        const controller = new AbortController();
        let timedOut = false;
        const onCallerAbort = () => controller.abort();
        callerSignal?.addEventListener("abort", onCallerAbort, { once: true });
        const timeoutId = setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs);

        try {
          const res = await fetch(`${apiBaseUrl()}/v1/${name}`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              apikey: API_KEY,
              Authorization: `Bearer ${API_KEY}`,
            },
            body: payloadText,
            signal: controller.signal,
          });

          const text = await res.text();
          let payload: unknown = null;
          let parsedOk = false;
          if (text) {
            try {
              payload = JSON.parse(text);
              parsedOk = true;
            } catch {
              parsedOk = false;
            }
          }

          if (!res.ok) {
            attemptError = new Error(errorMessageFrom(payload, res.status));
            retryable = isRetryableStatus(res.status);
          } else if (!parsedOk) {
            // A 2xx HTML error page / truncated body must not look like a
            // successful empty payload.
            attemptError = new Error("Invalid JSON response from API");
            retryable = true;
          } else {
            attemptData = (payload as T) ?? null;
          }
        } catch (err) {
          if (callerSignal?.aborted) {
            attemptError = makeAbortError();
            retryable = false;
          } else if (timedOut) {
            attemptError = makeTimeoutError(timeoutMs);
            retryable = true;
          } else {
            attemptError = err instanceof Error ? err : new Error(String(err));
            retryable = true;
          }
        } finally {
          clearTimeout(timeoutId);
          callerSignal?.removeEventListener("abort", onCallerAbort);
        }

        if (!attemptError) {
          data = attemptData;
          finalError = null;
          break;
        }

        finalError = attemptError;
        if (!retryable || attempt >= retries) break;

        try {
          await wait(RETRY_BASE_DELAY_MS * (attempt + 1), callerSignal);
        } catch (waitErr) {
          finalError = waitErr instanceof Error ? waitErr : makeAbortError();
          break;
        }
      }
    } catch (err) {
      finalError = err instanceof Error ? err : new Error(String(err));
    }
  }

  const error = finalError;
  trackPerf("edge.call", {
    durationMs: Date.now() - startedAt,
    attrs: { fn: name, ok: !error },
  });
  return {
    data: error ? null : data,
    error,
  };
}
