jest.mock("@/constants/config", () => ({
  APP_VERSION: "1.2.3",
  OBSERVE_ENVIRONMENT: "preview",
}));

jest.mock("@/lib/edge", () => ({
  invokeEdge: jest.fn(),
}));

const mockStorageGet = jest.fn(async (_key: string): Promise<string | null> => null);
const mockStorageSet = jest.fn(async (_key: string, _value: string): Promise<void> => {});

jest.mock("@/lib/storage", () => ({
  storage: {
    getItem: (...args: unknown[]) => mockStorageGet(...(args as [string])),
    setItem: (...args: unknown[]) => mockStorageSet(...(args as [string, string])),
    removeItem: jest.fn(async () => {}),
  },
}));

import { Platform } from "react-native";
import { invokeEdge } from "@/lib/edge";
import {
  PERF_SAMPLE_RATE,
  flushPerf,
  initPerf,
  isPerfLoggingEnabled,
  measurePhase,
  normalizeRoutePattern,
  pendingPerfCount,
  resetPerfForTests,
  sanitizePerfAttrs,
  stopPerf,
  trackPerf,
} from "@/lib/perf";

const invokeMock = invokeEdge as jest.Mock;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const originalLog = console.log;
let randomSpy: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  stopPerf();
  resetPerfForTests();
  delete process.env.EXPO_PUBLIC_PERF_LOGGING;
  mockStorageGet.mockResolvedValue(null);
  console.log = jest.fn();
  randomSpy = jest.spyOn(Math, "random").mockReturnValue(0);
});

afterEach(() => {
  stopPerf();
  randomSpy.mockRestore();
  console.log = originalLog;
});

describe("perf logging gate", () => {
  it("drops every event unless EXPO_PUBLIC_PERF_LOGGING=1", async () => {
    expect(isPerfLoggingEnabled()).toBe(false);
    trackPerf("app.foreground", { route: "/" });
    expect(pendingPerfCount()).toBe(0);
    await flushPerf();
    expect(invokeMock).not.toHaveBeenCalled();

    process.env.EXPO_PUBLIC_PERF_LOGGING = "1";
    expect(isPerfLoggingEnabled()).toBe(true);
    trackPerf("app.foreground", { route: "/games/123" });
    expect(pendingPerfCount()).toBe(1);
  });

  it("logs only in development builds when enabled", () => {
    process.env.EXPO_PUBLIC_PERF_LOGGING = "1";
    trackPerf("screen.first_content", { route: "/teams", durationMs: 42 });
    expect(console.log).toHaveBeenCalledTimes(1);
    expect(String((console.log as jest.Mock).mock.calls[0][0])).toContain("[perf] screen.first_content /teams 42ms");
  });

  it("samples at 15% at the session level, not per event", () => {
    process.env.EXPO_PUBLIC_PERF_LOGGING = "1";
    expect(PERF_SAMPLE_RATE).toBe(0.15);

    // Roll above the rate: the whole session is dropped with a single roll.
    randomSpy.mockReturnValue(0.5);
    trackPerf("query.fetch");
    trackPerf("query.fetch");
    trackPerf("app.foreground");
    expect(pendingPerfCount()).toBe(0);
    expect(randomSpy).toHaveBeenCalledTimes(1);

    // A sampled-in session queues every event with one roll.
    resetPerfForTests();
    randomSpy.mockReset();
    randomSpy.mockReturnValue(0.1);
    trackPerf("query.fetch");
    trackPerf("query.fetch");
    trackPerf("app.foreground");
    expect(pendingPerfCount()).toBe(3);
    expect(randomSpy).toHaveBeenCalledTimes(1);
  });
});

describe("route and attribute sanitization", () => {
  it("normalizes concrete ids and odd path segments", () => {
    expect(normalizeRoutePattern("/games/48211")).toBe("/games/[id]");
    expect(normalizeRoutePattern("events/3b1f9c2e-1a44-4c3e-9d5f-2b7f3d8a1c00")).toBe(
      "/events/[id]",
    );
    expect(normalizeRoutePattern("/teams/team-7?tab=roster#top")).toBe("/teams/team-7");
    expect(normalizeRoutePattern("/p/a-very-long-slug-that-is-clearly-beyond-forty-characters")).toBe(
      "/p/[id]",
    );
    expect(normalizeRoutePattern("/settings/../../etc")).toBe("/settings/[id]/[id]/etc");
    expect(normalizeRoutePattern("")).toBeNull();
    expect(normalizeRoutePattern(null)).toBeNull();
  });

  it("drops PII, secrets, oversized strings and invalid attr names", () => {
    const attrs = sanitizePerfAttrs({
      route_id: 3,
      duration: 12.3456,
      ok: true,
      missing: null,
      email: "player@pada.org",
      note: "contact me at player@pada.org",
      header: "Bearer abcdef",
      token: "access_token=xyz",
      long: "x".repeat(161),
      bad: Number.NaN,
      inf: Number.POSITIVE_INFINITY,
      "bad key": "value",
      UPPER: "case-normalized",
      nested: { a: 1 } as unknown as string,
    });

    expect(attrs).toEqual({
      route_id: 3,
      duration: 12.35,
      ok: true,
      missing: null,
      upper: "case-normalized",
    });
    expect(attrs).not.toHaveProperty("bad key");
    expect(attrs).not.toHaveProperty("email");
    expect(attrs).not.toHaveProperty("note");
    expect(attrs).not.toHaveProperty("header");
    expect(attrs).not.toHaveProperty("token");
    expect(attrs).not.toHaveProperty("long");
    expect(attrs).not.toHaveProperty("bad");
    expect(attrs).not.toHaveProperty("inf");
    expect(attrs).not.toHaveProperty("nested");
  });

  it("keeps at most 20 attributes", () => {
    const input: Record<string, number> = {};
    for (let i = 0; i < 30; i++) input[`k${i}`] = i;
    const attrs = sanitizePerfAttrs(input);
    expect(Object.keys(attrs)).toHaveLength(20);
  });
});

describe("flushPerf", () => {
  it("sends one validated batch with stable ids and variant metadata", async () => {
    process.env.EXPO_PUBLIC_PERF_LOGGING = "1";
    invokeMock.mockResolvedValue({ data: null, error: null });

    trackPerf("cold_start.phase", {
      durationMs: 123.7,
      attrs: { phase: "auth", email: "player@pada.org" },
    });
    trackPerf("screen.fresh", { route: "/games/99", durationMs: 999_999 });

    await flushPerf();

    expect(invokeMock).toHaveBeenCalledTimes(1);
    const [fn, arg] = invokeMock.mock.calls[0];
    expect(fn).toBe("perf-log");
    const { events } = arg as { events: Array<Record<string, unknown>> };
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      app_version: "1.2.3",
      build_variant: "preview",
      platform: Platform.OS === "ios" ? "ios" : "android",
      metric: "cold_start.phase",
      route: null,
      duration_ms: 124,
      attrs: { phase: "auth" },
    });
    expect(events[1]).toMatchObject({
      metric: "screen.fresh",
      route: "/games/[id]",
      duration_ms: 600_000,
    });
    expect(events[0].install_id).toMatch(UUID_RE);
    expect(events[0].session_id).toMatch(UUID_RE);
    // The install id is minted once and persisted for later sessions.
    expect(mockStorageSet).toHaveBeenCalledWith(
      "padahub_perf_install_id",
      events[0].install_id,
    );
    expect(pendingPerfCount()).toBe(0);
  });

  it("reuses the persisted install id and the session id across flushes", async () => {
    process.env.EXPO_PUBLIC_PERF_LOGGING = "1";
    const persisted = "11111111-2222-4333-8444-555555555555";
    mockStorageGet.mockResolvedValue(persisted);
    invokeMock.mockResolvedValue({ data: null, error: null });

    trackPerf("app.foreground");
    await flushPerf();
    trackPerf("app.foreground");
    await flushPerf();

    const first = invokeMock.mock.calls[0][1].events[0] as Record<string, unknown>;
    const second = invokeMock.mock.calls[1][1].events[0] as Record<string, unknown>;
    expect(first.install_id).toBe(persisted);
    expect(second.install_id).toBe(persisted);
    expect(second.session_id).toBe(first.session_id);
    expect(mockStorageGet).toHaveBeenCalledTimes(1);
    expect(mockStorageSet).not.toHaveBeenCalled();
  });

  it("splits large queues into batches of 50", async () => {
    process.env.EXPO_PUBLIC_PERF_LOGGING = "1";
    invokeMock.mockResolvedValue({ data: null, error: null });

    for (let i = 0; i < 55; i++) trackPerf("query.fetch", { attrs: { q: i } });
    await flushPerf();

    const sizes = invokeMock.mock.calls.map(([, arg]) => (arg as { events: unknown[] }).events.length);
    expect(sizes.reduce((sum: number, n: number) => sum + n, 0)).toBe(55);
    expect(sizes).toEqual([50, 5]);
  });

  it("never throws when the telemetry endpoint fails", async () => {
    process.env.EXPO_PUBLIC_PERF_LOGGING = "1";
    invokeMock.mockRejectedValue(new Error("offline"));

    trackPerf("query.fetch");
    await expect(flushPerf()).resolves.toBeUndefined();
    expect(pendingPerfCount()).toBe(0);
  });
});

describe("measurePhase and lifecycle", () => {
  it("emits cold_start.phase with the elapsed duration even when fn throws", async () => {
    process.env.EXPO_PUBLIC_PERF_LOGGING = "1";

    await expect(
      measurePhase("fonts", async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return "loaded";
      }),
    ).resolves.toBe("loaded");
    await expect(
      measurePhase("auth", async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");

    expect(pendingPerfCount()).toBe(2);
  });

  it("initPerf is idempotent and stopPerf clears timers/listeners", () => {
    process.env.EXPO_PUBLIC_PERF_LOGGING = "1";
    const addListener = jest.spyOn(
      require("react-native").AppState,
      "addEventListener",
    );
    initPerf();
    initPerf();
    expect(addListener).toHaveBeenCalledTimes(1);
    stopPerf();
    stopPerf();
    expect(addListener).toHaveBeenCalledTimes(1);
    addListener.mockRestore();
  });
});
