import { assert, assertEquals, assertRejects } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  createInMemoryCacheStore,
  getOrFetch,
  UpstreamError,
  type CacheRow,
  type FetchOutcome,
} from "../cache.ts";

const T0 = Date.parse("2026-12-20T12:00:00.000Z");
const MIN = 60_000;
const HOUR = 60 * MIN;

function fixedClock(start: number) {
  let now = start;
  return {
    now: () => now,
    advance(ms: number) {
      now += ms;
    },
  };
}

function row(overrides: Partial<CacheRow> = {}): CacheRow {
  return {
    cache_key: "k",
    resource: "events.list",
    params_hash: "events.list?page=1",
    body: { result: [], count: 0 },
    etag: '"v1"',
    upstream_status: 200,
    fetched_at: new Date(T0).toISOString(),
    fresh_until: new Date(T0 + 5 * MIN).toISOString(),
    stale_until: new Date(T0 + 6 * HOUR).toISOString(),
    last_access_at: new Date(T0).toISOString(),
    last_error: null,
    ...overrides,
  };
}

const baseOptions = {
  key: "k",
  resource: "events.list",
  paramsHash: "events.list?page=1",
  ttlMs: 5 * MIN,
  staleMs: 6 * HOUR,
};

Deno.test("fresh row is served without calling the fetcher or waitUntil", async () => {
  const store = createInMemoryCacheStore([row()]);
  const clock = fixedClock(T0 + MIN);
  let calls = 0;
  let waited = 0;
  const result = await getOrFetch({
    ...baseOptions,
    store,
    now: clock.now,
    waitUntil: () => {
      waited++;
    },
    fetcher: async () => {
      calls++;
      return { kind: "body", status: 200, body: { result: [1] }, etag: "x" };
    },
  });
  assertEquals(result.source, "fresh");
  assertEquals(result.stale, false);
  assertEquals(calls, 0);
  assertEquals(waited, 0);
});

Deno.test("stale row returns immediately and refreshes in the background", async () => {
  const store = createInMemoryCacheStore([row()]);
  const clock = fixedClock(T0 + 10 * MIN);
  const waited: Promise<unknown>[] = [];
  let calls = 0;
  const result = await getOrFetch({
    ...baseOptions,
    store,
    now: clock.now,
    waitUntil: (p) => {
      waited.push(p);
    },
    fetcher: async () => {
      calls++;
      return { kind: "body", status: 200, body: { result: ["fresh"], count: 1 }, etag: '"v2"' };
    },
  });
  assertEquals(result.source, "stale");
  assertEquals(result.stale, true);
  assertEquals(Array.isArray((result.body as { result: unknown[] }).result), true);
  assertEquals(waited.length, 1);
  await waited[0];
  assertEquals(calls, 1);
  const saved = store.rows.get("k")!;
  assertEquals((saved.body as { result: string[] }).result, ["fresh"]);
  assertEquals(saved.etag, '"v2"');
  assertEquals(Date.parse(saved.fresh_until), clock.now() + 5 * MIN);
  assertEquals(Date.parse(saved.stale_until), clock.now() + 5 * MIN + 6 * HOUR);
});

Deno.test("miss awaits upstream and stores the row", async () => {
  const store = createInMemoryCacheStore();
  const clock = fixedClock(T0);
  const result = await getOrFetch({
    ...baseOptions,
    store,
    now: clock.now,
    fetcher: async () => ({ kind: "body", status: 200, body: { result: ["a"] }, etag: '"e"' }),
  });
  assertEquals(result.source, "upstream");
  assertEquals(result.stale, false);
  assertEquals(store.rows.size, 1);
  const saved = store.rows.get("k")!;
  assertEquals(saved.last_error, null);
  assertEquals(saved.etag, '"e"');
  assertEquals(saved.upstream_status, 200);
});

Deno.test("concurrent misses share a single upstream fetch (single-flight)", async () => {
  const store = createInMemoryCacheStore();
  const clock = fixedClock(T0);
  const singleFlight = new Map();
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const fetcher = async (): Promise<FetchOutcome> => {
    calls++;
    await gate;
    return { kind: "body", status: 200, body: { result: ["x"] }, etag: null };
  };
  const options = { ...baseOptions, store, now: clock.now, fetcher, singleFlight };
  const p1 = getOrFetch(options);
  const p2 = getOrFetch(options);
  const p3 = getOrFetch(options);
  release();
  const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
  assertEquals(calls, 1);
  assertEquals(r1.source, "upstream");
  assertEquals(r2.source, "upstream");
  assertEquals(r3.source, "upstream");
  // The in-flight entry is cleared afterwards.
  assertEquals(singleFlight.size, 0);
});

Deno.test("upstream failure with a cached row serves stale and records last_error", async () => {
  const store = createInMemoryCacheStore([row()]);
  const clock = fixedClock(T0 + 7 * HOUR); // past stale_until → awaited refresh
  const result = await getOrFetch({
    ...baseOptions,
    store,
    now: clock.now,
    fetcher: async () => ({ kind: "error", status: 502, message: "TopScore exploded" }),
  });
  assertEquals(result.source, "stale-error");
  assertEquals(result.stale, true);
  assertEquals(store.rows.get("k")!.last_error, "TopScore exploded");
  // The stale body is kept.
  assertEquals(store.rows.get("k")!.body, { result: [], count: 0 });
});

Deno.test("upstream failure without a cached row throws UpstreamError", async () => {
  const store = createInMemoryCacheStore();
  await assertRejects(
    () =>
      getOrFetch({
        ...baseOptions,
        store,
        fetcher: async () => ({ kind: "error", status: 503, message: "down" }),
      }),
    UpstreamError,
    "down",
  );
});

Deno.test("304 Not Modified refreshes timestamps but keeps the cached body", async () => {
  const store = createInMemoryCacheStore([row()]);
  const clock = fixedClock(T0 + 7 * HOUR); // past stale_until → awaited refresh
  const originalBody = store.rows.get("k")!.body;
  let receivedEtag: string | null = null;
  const result = await getOrFetch({
    ...baseOptions,
    store,
    now: clock.now,
    fetcher: async (etag) => {
      receivedEtag = etag;
      return { kind: "not_modified" };
    },
  });
  assertEquals(receivedEtag, '"v1"');
  assertEquals(result.source, "upstream");
  assertEquals(result.body, originalBody);
  const saved = store.rows.get("k")!;
  assertEquals(saved.body, originalBody);
  assertEquals(Date.parse(saved.fetched_at), clock.now());
  assertEquals(Date.parse(saved.fresh_until), clock.now() + 5 * MIN);
  assertEquals(saved.last_error, null);
});

Deno.test("rows past stale_until await a refresh and fall back to the old row on error", async () => {
  const store = createInMemoryCacheStore([row()]);
  const clock = fixedClock(T0 + 7 * HOUR);
  const result = await getOrFetch({
    ...baseOptions,
    store,
    now: clock.now,
    fetcher: async () => ({ kind: "error", status: 500, message: "boom" }),
  });
  assertEquals(result.source, "stale-error");
  assertEquals(result.body, { result: [], count: 0 });
  assert(store.rows.get("k")!.last_error!.includes("boom"));
});

Deno.test("isRowUsable=false ignores an existing row and awaits upstream", async () => {
  const store = createInMemoryCacheStore([row()]);
  const clock = fixedClock(T0 + MIN);
  let calls = 0;
  const result = await getOrFetch({
    ...baseOptions,
    store,
    now: clock.now,
    isRowUsable: () => false,
    fetcher: async () => {
      calls++;
      return { kind: "body", status: 200, body: { result: ["new"] }, etag: null };
    },
  });
  assertEquals(calls, 1);
  assertEquals(result.source, "upstream");
  assertEquals((result.body as { result: string[] }).result, ["new"]);
});

Deno.test("cacheable=false responses are returned but not persisted", async () => {
  const store = createInMemoryCacheStore();
  const result = await getOrFetch({
    ...baseOptions,
    store,
    fetcher: async () => ({
      kind: "body",
      status: 200,
      body: { result: ["user-specific"] },
      etag: null,
      cacheable: false,
    }),
  });
  assertEquals(result.source, "upstream");
  assertEquals(store.rows.size, 0);
});
