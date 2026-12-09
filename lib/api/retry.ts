export interface RetryConfig {
  maxRetries: number;
  baseDelay: number;
  maxDelay: number;
  maxRateLimitRetries: number;
}

export const DEFAULT_RETRY_CONFIG: RetryConfig = {
  maxRetries: 2,
  baseDelay: 1000,
  maxDelay: 60000,
  maxRateLimitRetries: 3,
};

/**
 * Abort rejection used across the HTTP layer. `DOMException` is not guaranteed
 * to exist in every React Native runtime, so use a plain Error with the
 * standard `AbortError` name instead.
 */
export function createAbortError(): Error {
  const error = new Error("Aborted");
  error.name = "AbortError";
  return error;
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError());
      return;
    }
    const timeoutId = setTimeout(() => {
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timeoutId);
      reject(createAbortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function getErrorStatus(error: unknown): number | undefined {
  if (error !== null && typeof error === "object" && "status" in error) {
    const status = (error as { status?: unknown }).status;
    return typeof status === "number" ? status : undefined;
  }
  return undefined;
}

/**
 * Determines if an error is retryable based on HTTP status code
 * - 429 (rate limit): always retryable (handled separately)
 * - 5xx (server errors): retryable
 * - 408 (timeout): retryable
 * - 4xx (client errors): NOT retryable (except 408, 429)
 */
function isRetryableStatus(status: number): boolean {
  if (status === 429 || status === 408) return true;
  if (status >= 500) return true;
  return false;
}

export class RetryPolicy {
  constructor(private config: RetryConfig = DEFAULT_RETRY_CONFIG) {}

  shouldRetry(attemptIndex: number, error: unknown, isRateLimit = false, isNetworkError = false): boolean {
    if (isRateLimit) {
      return attemptIndex < this.config.maxRateLimitRetries;
    }
    if (isNetworkError) {
      return attemptIndex < this.config.maxRetries;
    }

    const status = getErrorStatus(error);
    if (status !== undefined && !isRetryableStatus(status)) {
      return false;
    }

    return attemptIndex < this.config.maxRetries;
  }

  getDelay(attemptIndex: number, retryAfterHeader?: string): number {
    if (retryAfterHeader) {
      const retryAfter = parseInt(retryAfterHeader, 10);
      if (!isNaN(retryAfter)) {
        // Never park a request longer than maxDelay, regardless of server header.
        return Math.min(retryAfter * 1000, this.config.maxDelay);
      }
    }
    return Math.min(this.config.baseDelay * Math.pow(2, attemptIndex), this.config.maxDelay);
  }
}
