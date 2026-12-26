jest.mock("@/lib/edge", () => ({
  invokeEdge: jest.fn(),
  isApiConfigured: jest.fn(() => true),
}));
jest.mock("@/services/auth", () => ({ getValidAccessToken: jest.fn(async () => "user-token") }));

import { invokeEdge, isApiConfigured } from "@/lib/edge";
import { getValidAccessToken } from "@/services/auth";
import { fetchCachedResource, isEdgeCacheEnabled, tryCachedResource } from "@/services/api/cached";

const invokeMock = invokeEdge as jest.Mock;
const configuredMock = isApiConfigured as jest.Mock;
const tokenMock = getValidAccessToken as jest.Mock;

beforeEach(() => {
  invokeMock.mockReset();
  configuredMock.mockReturnValue(true);
  tokenMock.mockResolvedValue("user-token");
  delete process.env.EXPO_PUBLIC_EDGE_CACHE;
});

describe("edge cache client wrapper", () => {
  it("is disabled when the API is not configured or the kill switch is set", async () => {
    configuredMock.mockReturnValue(false);
    expect(isEdgeCacheEnabled()).toBe(false);
    await expect(fetchCachedResource("events.list", {})).resolves.toBeNull();
    expect(invokeMock).not.toHaveBeenCalled();

    configuredMock.mockReturnValue(true);
    process.env.EXPO_PUBLIC_EDGE_CACHE = "0";
    expect(isEdgeCacheEnabled()).toBe(false);
    await expect(fetchCachedResource("events.list", {})).resolves.toBeNull();
    expect(invokeMock).not.toHaveBeenCalled();
    delete process.env.EXPO_PUBLIC_EDGE_CACHE;
    expect(isEdgeCacheEnabled()).toBe(true);
  });

  it("maps the edge response and forwards tokens / bypass flag", async () => {
    invokeMock.mockResolvedValue({
      data: { status: 200, body: { result: [{ id: 1 }, { id: 2 }], count: 7 }, stale: true },
      error: null,
    });

    const result = await fetchCachedResource<{ id: number }>("events.list", { page: 1 }, { bypassCache: true });

    expect(invokeMock).toHaveBeenCalledWith("topscore-cache", {
      resource: "events.list",
      params: { page: 1 },
      topscoreToken: "user-token",
      bypassCache: true,
    });
    expect(result).toEqual({
      rows: [{ id: 1 }, { id: 2 }],
      count: 7,
      source: "edge",
      stale: true,
    });
  });

  it("wraps a single-object result and falls back to row length for count", async () => {
    invokeMock.mockResolvedValue({
      data: { status: 200, body: { result: { id: 9 } } },
      error: null,
    });
    const result = await fetchCachedResource<{ id: number }>("event.show", { id: "9" });
    expect(result?.rows).toEqual([{ id: 9 }]);
    expect(result?.count).toBe(1);
    expect(result?.stale).toBe(false);
  });

  it("returns null on edge errors so callers fall back to direct TopScore", async () => {
    invokeMock.mockResolvedValue({ data: null, error: new Error("boom") });
    await expect(tryCachedResource("events.list", {})).resolves.toBeNull();

    invokeMock.mockResolvedValue({ data: { error: "unknown resource" }, error: null });
    await expect(tryCachedResource("events.list", {})).resolves.toBeNull();

    invokeMock.mockResolvedValue({ data: { body: null }, error: null });
    await expect(tryCachedResource("events.list", {})).resolves.toBeNull();

    invokeMock.mockRejectedValue(new Error("network down"));
    await expect(tryCachedResource("events.list", {})).resolves.toBeNull();
  });

  it("propagates caller aborts and omits the token when signed out", async () => {
    tokenMock.mockResolvedValue(null);
    const controller = new AbortController();
    controller.abort();
    await expect(
      tryCachedResource("events.list", {}, { signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(invokeMock).not.toHaveBeenCalled();

    invokeMock.mockResolvedValue({
      data: { status: 200, body: { result: [], count: 0 } },
      error: null,
    });
    await fetchCachedResource("events.list", {});
    const body = invokeMock.mock.calls[0][1];
    expect(body).not.toHaveProperty("topscoreToken");
    expect(body).not.toHaveProperty("bypassCache");
  });
});
