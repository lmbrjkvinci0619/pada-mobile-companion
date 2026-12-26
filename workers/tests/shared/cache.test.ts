import { describe, expect, it } from "vitest";
import {
  createInMemoryCacheStore,
  getOrFetch,
  UpstreamError,
  type CacheRow,
  type FetchOutcome,
} from "../../src/shared/cache.ts";

function row(overrides: Partial<CacheRow> = {}): CacheRow {
  const now = Date.now();
  return {
    cache_key: "k",
    resource: "events.list",
    params_hash: "p",
    body: { result: [] },
    etag: null,
    upstream_status: 200,
    fetched_at: new Date(now).toISOString(),
    fresh_until: new Date(now + 60_000).toISOString(),
    stale_until: new Date(now + 120_000).toISOString(),
    last_access_at: new Date(now).toISOString(),
    last_error: null,
    ...overrides,
  };
}

describe("getOrFetch (SWR)", () => {
  it("serves fresh rows without calling upstream", async () => {
    const store = createInMemoryCacheStore([row()]);
    let calls = 0;
    const result = await getOrFetch({
      key: "k",
      resource: "events.list",
      paramsHash: "p",
      ttlMs: 60_000,
      staleMs: 120_000,
      store,
      fetcher: async () => {
        calls++;
        return { kind: "body", status: 200, body: { result: [1] }, etag: null };
      },
    });
    expect(result.source).toBe("fresh");
    expect(result.stale).toBe(false);
    expect(calls).toBe(0);
  });

  it("serves stale rows immediately and refreshes in the background (single-flight)", async () => {
    const past = Date.now() - 90_000;
    const store = createInMemoryCacheStore([
      row({
        fresh_until: new Date(past).toISOString(),
        stale_until: new Date(Date.now() + 60_000).toISOString(),
      }),
    ]);
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const background: Promise<unknown>[] = [];
    const options = {
      key: "k",
      resource: "events.list",
      paramsHash: "p",
      ttlMs: 60_000,
      staleMs: 120_000,
      store,
      waitUntil: (p: Promise<unknown>) => background.push(p),
      fetcher: async (): Promise<FetchOutcome> => {
        calls++;
        await gate;
        return { kind: "body", status: 200, body: { result: ["new"] }, etag: "e1" };
      },
    };
    const first = await getOrFetch(options);
    const second = await getOrFetch(options);
    expect(first.source).toBe("stale");
    expect(first.body).toEqual({ result: [] });
    expect(second.source).toBe("stale");
    expect(calls).toBe(1);
    release();
    await Promise.all(background);
    const after = await getOrFetch(options);
    expect(after.source).toBe("fresh");
    expect(after.body).toEqual({ result: ["new"] });
    expect(after.etag).toBe("e1");
  });

  it("returns stale-error with the old row when an expired row's refresh fails", async () => {
    const old = Date.now() - 300_000;
    const store = createInMemoryCacheStore([
      row({
        body: { old: true },
        fetched_at: new Date(old).toISOString(),
        fresh_until: new Date(old).toISOString(),
        stale_until: new Date(old).toISOString(),
      }),
    ]);
    const result = await getOrFetch({
      key: "k",
      resource: "events.list",
      paramsHash: "p",
      ttlMs: 60_000,
      staleMs: 120_000,
      store,
      fetcher: async () => ({ kind: "error", status: 502, message: "boom" }),
    });
    expect(result.source).toBe("stale-error");
    expect(result.stale).toBe(true);
    expect(result.body).toEqual({ old: true });
    expect(store.rows.get("k")?.last_error).toBe("boom");
  });

  it("throws UpstreamError on a miss when upstream fails", async () => {
    const store = createInMemoryCacheStore();
    await expect(
      getOrFetch({
        key: "k",
        resource: "events.list",
        paramsHash: "p",
        ttlMs: 60_000,
        staleMs: 120_000,
        store,
        fetcher: async () => ({ kind: "error", status: 429, message: "rate limited" }),
      }),
    ).rejects.toBeInstanceOf(UpstreamError);
  });

  it("does not write rows when cacheable is false", async () => {
    const store = createInMemoryCacheStore();
    const result = await getOrFetch({
      key: "k",
      resource: "games.list",
      paramsHash: "p",
      ttlMs: 60_000,
      staleMs: 120_000,
      store,
      fetcher: async () => ({
        kind: "body",
        status: 200,
        body: { live: true },
        etag: null,
        cacheable: false,
      }),
    });
    expect(result.source).toBe("upstream");
    expect(result.body).toEqual({ live: true });
    expect(store.rows.has("k")).toBe(false);
  });

  it("extends TTLs on 304 and ignores unusable rows", async () => {
    const now = Date.now();
    const store = createInMemoryCacheStore([
      row({
        body: { v: 1 },
        etag: "etag-1",
        fresh_until: new Date(now - 300_000).toISOString(),
        stale_until: new Date(now - 100_000).toISOString(),
      }),
    ]);
    const result = await getOrFetch({
      key: "k",
      resource: "events.list",
      paramsHash: "p",
      ttlMs: 60_000,
      staleMs: 120_000,
      store,
      fetcher: async (etag) => {
        expect(etag).toBe("etag-1");
        return { kind: "not_modified" };
      },
    });
    expect(result.source).toBe("upstream");
    expect(result.body).toEqual({ v: 1 });
    expect(store.rows.get("k")?.etag).toBe("etag-1");
    expect(Date.parse(store.rows.get("k")!.fresh_until)).toBeGreaterThan(now);

    // Unusable row -> treated as a miss and not served even if fresh.
    const store2 = createInMemoryCacheStore([row({ body: { live: true } })]);
    await expect(
      getOrFetch({
        key: "k",
        resource: "games.list",
        paramsHash: "p",
        ttlMs: 60_000,
        staleMs: 120_000,
        store: store2,
        isRowUsable: () => false,
        fetcher: async () => ({ kind: "error", status: 500, message: "down" }),
      }),
    ).rejects.toBeInstanceOf(UpstreamError);
  });
});
