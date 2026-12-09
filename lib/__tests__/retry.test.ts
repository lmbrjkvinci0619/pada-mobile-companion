import { RetryPolicy, sleep } from "../api/retry";

const policy = new RetryPolicy({
  maxRetries: 2,
  baseDelay: 1000,
  maxDelay: 60000,
  maxRateLimitRetries: 3,
});

describe("RetryPolicy.getDelay", () => {
  it("clamps a Retry-After header to maxDelay", () => {
    expect(policy.getDelay(0, "600")).toBe(60000);
  });

  it("uses the Retry-After value when it is within the cap", () => {
    expect(policy.getDelay(0, "5")).toBe(5000);
  });

  it("ignores a malformed Retry-After header", () => {
    expect(policy.getDelay(1, "soon")).toBe(2000);
  });

  it("falls back to exponential backoff without a header", () => {
    expect(policy.getDelay(0)).toBe(1000);
    expect(policy.getDelay(1)).toBe(2000);
  });
});

describe("RetryPolicy.shouldRetry", () => {
  it("does not retry client errors", () => {
    expect(policy.shouldRetry(0, { status: 400 })).toBe(false);
    expect(policy.shouldRetry(0, { status: 404 })).toBe(false);
    expect(policy.shouldRetry(0, { status: 422 })).toBe(false);
  });

  it("retries server errors, timeouts and rate limits", () => {
    expect(policy.shouldRetry(0, { status: 500 })).toBe(true);
    expect(policy.shouldRetry(0, { status: 503 })).toBe(true);
    expect(policy.shouldRetry(0, { status: 408 })).toBe(true);
    expect(policy.shouldRetry(0, { status: 429 })).toBe(true);
  });

  it("stops once the retry budget is spent", () => {
    expect(policy.shouldRetry(2, { status: 500 })).toBe(false);
  });
});

describe("sleep", () => {
  it("rejects immediately when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(sleep(1000, controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
  });

  it("rejects when the signal is aborted while waiting", async () => {
    const controller = new AbortController();
    const pending = sleep(5000, controller.signal);
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });
});
