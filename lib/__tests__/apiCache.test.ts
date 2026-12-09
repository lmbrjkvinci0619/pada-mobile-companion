import { CacheManager } from "../api/cache";

describe("CacheManager", () => {
  beforeEach(() => {
    CacheManager.setUserContext(null);
    CacheManager.clear();
  });

  it("keeps raw and unwrapped variants of the same path separate", () => {
    const rawKey = CacheManager.getCacheKey("/api/persons/me", "GET", "raw");
    const dataKey = CacheManager.getCacheKey("/api/persons/me", "GET", "data");

    expect(rawKey).not.toBe(dataKey);

    CacheManager.set(dataKey, { unwrapped: true }, 1000);

    expect(CacheManager.get(rawKey, 1000)).toBeNull();
    expect(CacheManager.get(dataKey, 1000)).toEqual({ unwrapped: true });
  });

  it("normalizes query parameter order and trailing slashes", () => {
    expect(CacheManager.getCacheKey("/api/events/?b=2&a=1", "GET")).toBe(
      CacheManager.getCacheKey("/api/events?a=1&b=2", "GET")
    );
  });

  it("isolates cache entries per user context", () => {
    CacheManager.setUserContext("user-a");
    const keyA = CacheManager.getCacheKey("/api/teams", "GET");
    CacheManager.set(keyA, ["a"], 1000);
    expect(CacheManager.get(keyA, 1000)).toEqual(["a"]);

    CacheManager.setUserContext("user-b");
    const keyB = CacheManager.getCacheKey("/api/teams", "GET");

    expect(keyB).not.toBe(keyA);
    expect(CacheManager.get(keyB, 1000)).toBeNull();
  });

  it("clears a path subtree including query variants", () => {
    const listKey = CacheManager.getCacheKey("/api/events", "GET");
    const detailKey = CacheManager.getCacheKey("/api/events/show?id=1", "GET");
    const otherKey = CacheManager.getCacheKey("/api/teams", "GET");

    CacheManager.set(listKey, [1], 1000);
    CacheManager.set(detailKey, { id: 1 }, 1000);
    CacheManager.set(otherKey, [2], 1000);

    CacheManager.clear("/api/events");

    expect(CacheManager.get(listKey, 1000)).toBeNull();
    expect(CacheManager.get(detailKey, 1000)).toBeNull();
    expect(CacheManager.get(otherKey, 1000)).toEqual([2]);
  });

  it("expires entries once the ttl has elapsed", () => {
    const nowSpy = jest.spyOn(Date, "now");
    nowSpy.mockReturnValue(1_000_000);

    const key = CacheManager.getCacheKey("/api/events", "GET");
    CacheManager.set(key, [1], 60_000);

    nowSpy.mockReturnValue(1_000_000 + 60_001);
    expect(CacheManager.get(key, 60_000)).toBeNull();

    nowSpy.mockRestore();
  });

  it("evicts the oldest entry when the cache is full", () => {
    const nowSpy = jest.spyOn(Date, "now");
    nowSpy.mockReturnValue(1_000_000);

    for (let i = 0; i < 205; i++) {
      const key = CacheManager.getCacheKey(`/api/events?page=${i}`, "GET");
      CacheManager.set(key, i, 60_000);
    }

    const oldest = CacheManager.getCacheKey("/api/events?page=0", "GET");
    const newest = CacheManager.getCacheKey("/api/events?page=204", "GET");

    expect(CacheManager.get(oldest, 60_000)).toBeNull();
    expect(CacheManager.get(newest, 60_000)).toBe(204);

    nowSpy.mockRestore();
  });
});
