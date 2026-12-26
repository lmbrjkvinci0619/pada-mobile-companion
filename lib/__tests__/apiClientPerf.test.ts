jest.mock("@/services/auth", () => ({
  getValidAccessToken: jest.fn(async () => "test-token"),
  getLastAuthFailure: jest.fn(() => "none"),
}));

jest.mock("@/lib/perf", () => ({ trackPerf: jest.fn() }));

import {
  apiClient,
  clearCache,
  normalizeApiPathForPerf,
  resetConcurrencyLimiterForTests,
  MAX_CONCURRENT_GETS,
} from "@/lib/apiClient";
import { trackPerf } from "@/lib/perf";

global.fetch = jest.fn();
const fetchMock = global.fetch as jest.Mock;
const perfMock = trackPerf as jest.Mock;

function makeResponse(status: number, body: unknown, headers: Record<string, string> = {}) {
  const text = JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => text,
    headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  clearCache();
  resetConcurrencyLimiterForTests();
  fetchMock.mockReset();
  perfMock.mockReset();
});

describe("apiClient performance instrumentation", () => {
  it("normalizes paths for telemetry", () => {
    expect(normalizeApiPathForPerf("/api/events/123/standings?page=2#x")).toBe(
      "/api/events/[id]/standings",
    );
    expect(normalizeApiPathForPerf("/api/games?id=123")).toBe("/api/games");
  });

  it("emits api.request with method, status, attempts, bytes and route", async () => {
    fetchMock.mockResolvedValueOnce(
      makeResponse(200, { status: 200, result: [{ id: 1 }] }),
    );

    await apiClient.get("/api/teams/42/roster?x=1", { via: "edge" });

    expect(perfMock).toHaveBeenCalledTimes(1);
    const [metric, payload] = perfMock.mock.calls[0];
    expect(metric).toBe("api.request");
    expect(payload.attrs).toMatchObject({
      path: "/api/teams/[id]/roster",
      method: "GET",
      status: 200,
      attempts: 1,
      via: "edge",
    });
    expect(payload.attrs.bytes).toBeGreaterThan(0);
    expect(typeof payload.durationMs).toBe("number");
  });

  it("retries 429 responses honoring Retry-After", async () => {
    fetchMock
      .mockResolvedValueOnce(makeResponse(429, { message: "slow down" }, { "retry-after": "0" }))
      .mockResolvedValueOnce(makeResponse(200, { status: 200, result: { ok: true } }));

    await expect(apiClient.get("/api/teams")).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [, payload] = perfMock.mock.calls[0];
    expect(payload.attrs).toMatchObject({ status: 200, attempts: 2, ok: true });
  });

  it("caps concurrent GET requests", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const pending: Array<() => void> = [];

    fetchMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          inFlight++;
          maxInFlight = Math.max(maxInFlight, inFlight);
          pending.push(() => {
            inFlight--;
            resolve(makeResponse(200, { status: 200, result: [] }));
          });
        }),
    );

    const requests = Array.from({ length: MAX_CONCURRENT_GETS + 3 }, (_, i) =>
      apiClient.get(`/api/teams?page=${i}`),
    );

    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(MAX_CONCURRENT_GETS);

    for (let round = 0; round < 4; round++) {
      const batch = pending.splice(0);
      batch.forEach((resolve) => resolve());
      await flush();
    }

    await Promise.all(requests);
    expect(fetchMock).toHaveBeenCalledTimes(MAX_CONCURRENT_GETS + 3);
    expect(maxInFlight).toBeLessThanOrEqual(MAX_CONCURRENT_GETS);
  });

  it("dedupes identical in-flight GETs", async () => {
    let release: () => void = () => {};
    fetchMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve(makeResponse(200, { status: 200, result: [{ id: 1 }] }));
        }),
    );

    const a = apiClient.get("/api/teams?page=1");
    const b = apiClient.get("/api/teams?page=1");
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    release();
    await expect(Promise.all([a, b])).resolves.toEqual([[{ id: 1 }], [{ id: 1 }]]);
  });
});
