// Read-through stale-while-revalidate cache (plan §7.1/§7.3).
//
// Pure logic + a tiny store interface so the behavior can be unit-tested with
// an in-memory store under `deno test`; `createSupabaseCacheStore` wires the
// same interface to the `topscore_cache` table (service-role only).

export interface CacheRow {
  cache_key: string;
  resource: string;
  params_hash: string;
  body: unknown;
  etag: string | null;
  upstream_status: number;
  fetched_at: string;
  fresh_until: string;
  stale_until: string;
  last_access_at: string;
  last_error: string | null;
}

export interface CacheStore {
  get(key: string): Promise<CacheRow | null>;
  save(row: CacheRow): Promise<void>;
  touch(key: string, atIso: string): Promise<void>;
  recordError(key: string, message: string): Promise<void>;
}

export type FetchOutcome =
  | { kind: "body"; status: number; body: unknown; etag: string | null; cacheable?: boolean }
  | { kind: "not_modified" }
  | { kind: "error"; status: number; message: string };

export interface GetOrFetchOptions {
  key: string;
  resource: string;
  paramsHash: string;
  ttlMs: number;
  staleMs: number;
  store: CacheStore;
  fetcher: (etag: string | null) => Promise<FetchOutcome>;
  /** Background work registration (EdgeRuntime.waitUntil in production). */
  waitUntil?: (promise: Promise<unknown>) => void;
  now?: () => number;
  /** In-isolate single-flight table. Shared across calls for real concurrency safety. */
  singleFlight?: Map<string, Promise<CacheResult>>;
  /** When false for an existing row, the row is ignored and a fresh fetch is awaited. */
  isRowUsable?: (row: CacheRow) => boolean;
}

export interface CacheResult {
  body: unknown;
  source: "fresh" | "stale" | "upstream" | "stale-error";
  stale: boolean;
  fetchedAt: string;
  status: number;
  etag: string | null;
}

export class UpstreamError extends Error {
  status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.name = "UpstreamError";
    this.status = status;
  }
}

const defaultWaitUntil = (promise: Promise<unknown>): void => {
  const runtime = (globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } }).EdgeRuntime;
  if (runtime?.waitUntil) {
    runtime.waitUntil(promise);
    return;
  }
  void promise.catch(() => {});
};

function freshResult(row: CacheRow): CacheResult {
  return {
    body: row.body,
    source: "fresh",
    stale: false,
    fetchedAt: row.fetched_at,
    status: row.upstream_status,
    etag: row.etag,
  };
}

function staleResult(row: CacheRow, source: "stale" | "stale-error" = "stale"): CacheResult {
  return {
    body: row.body,
    source,
    stale: true,
    fetchedAt: row.fetched_at,
    status: row.upstream_status,
    etag: row.etag,
  };
}

export function createInMemoryCacheStore(seed: CacheRow[] = []): CacheStore & { rows: Map<string, CacheRow> } {
  const rows = new Map<string, CacheRow>(seed.map((row) => [row.cache_key, { ...row }]));
  return {
    rows,
    async get(key) {
      const row = rows.get(key);
      return row ? { ...row } : null;
    },
    async save(row) {
      rows.set(row.cache_key, { ...row });
    },
    async touch(key, atIso) {
      const row = rows.get(key);
      if (row) {
        row.last_access_at = atIso;
        rows.set(key, row);
      }
    },
    async recordError(key, message) {
      const row = rows.get(key);
      if (row) {
        row.last_error = message.slice(0, 500);
        rows.set(key, row);
      }
    },
  };
}

/**
 * Returns fresh rows immediately, stale rows immediately plus a background
 * refresh, and awaits upstream only on a miss (or when the row is past its
 * stale window). Upstream failures with any cached row serve the row stale and
 * record `last_error`; failures without a row throw `UpstreamError`.
 */
export async function getOrFetch(options: GetOrFetchOptions): Promise<CacheResult> {
  const now = options.now ?? (() => Date.now());
  const waitUntil = options.waitUntil ?? defaultWaitUntil;
  const singleFlight = options.singleFlight ?? new Map<string, Promise<CacheResult>>();
  const nowMs = now();
  const nowIso = new Date(nowMs).toISOString();

  const row = await options.store.get(options.key);
  const usableRow = row && (options.isRowUsable ? options.isRowUsable(row) : true) ? row : null;

  if (usableRow) {
    const freshUntil = Date.parse(usableRow.fresh_until);
    const staleUntil = Date.parse(usableRow.stale_until);
    void options.store.touch(options.key, nowIso).catch(() => {});

    if (Number.isFinite(freshUntil) && nowMs < freshUntil) {
      return freshResult(usableRow);
    }
    if (Number.isFinite(staleUntil) && nowMs < staleUntil) {
      const refresh = startSingleFlight(singleFlight, options.key, () => refreshRow(options, usableRow, now));
      waitUntil(refresh.catch(() => {}));
      return staleResult(usableRow, "stale");
    }
    // Past stale_until: await a refresh, but still fall back to the old row on failure.
    try {
      const refreshed = await startSingleFlight(singleFlight, options.key, () => refreshRow(options, usableRow, now));
      return refreshed;
    } catch {
      return refreshRowFallback(options, usableRow, now);
    }
  }

  return startSingleFlight(singleFlight, options.key, () => refreshRow(options, null, now));
}

function startSingleFlight(
  table: Map<string, Promise<CacheResult>>,
  key: string,
  work: () => Promise<CacheResult>,
): Promise<CacheResult> {
  const existing = table.get(key);
  if (existing) return existing;
  const promise = (async () => {
    try {
      return await work();
    } finally {
      table.delete(key);
    }
  })();
  table.set(key, promise);
  return promise;
}

async function refreshRowFallback(
  options: GetOrFetchOptions,
  row: CacheRow | null,
  now: () => number,
): Promise<CacheResult> {
  if (row) return staleResult(row, "stale-error");
  throw new UpstreamError("Upstream unavailable", 502);
}

async function refreshRow(
  options: GetOrFetchOptions,
  row: CacheRow | null,
  now: () => number,
): Promise<CacheResult> {
  const existingUsable = row && (options.isRowUsable ? options.isRowUsable(row) : true) ? row : null;
  let outcome: FetchOutcome;
  try {
    outcome = await options.fetcher(existingUsable?.etag ?? null);
  } catch (err) {
    outcome = { kind: "error", status: 502, message: err instanceof Error ? err.message : String(err) };
  }

  const nowMs = now();
  const nowIso = new Date(nowMs).toISOString();

  if (outcome.kind === "body") {
    if (outcome.cacheable === false) {
      return {
        body: outcome.body,
        source: "upstream",
        stale: false,
        fetchedAt: nowIso,
        status: outcome.status,
        etag: outcome.etag,
      };
    }
    const next: CacheRow = {
      cache_key: options.key,
      resource: options.resource,
      params_hash: options.paramsHash,
      body: outcome.body,
      etag: outcome.etag,
      upstream_status: outcome.status,
      fetched_at: nowIso,
      fresh_until: new Date(nowMs + options.ttlMs).toISOString(),
      stale_until: new Date(nowMs + options.ttlMs + options.staleMs).toISOString(),
      last_access_at: nowIso,
      last_error: null,
    };
    await options.store.save(next);
    return {
      body: next.body,
      source: "upstream",
      stale: false,
      fetchedAt: next.fetched_at,
      status: next.upstream_status,
      etag: next.etag,
    };
  }

  if (outcome.kind === "not_modified") {
    if (existingUsable) {
      const refreshed: CacheRow = {
        ...existingUsable,
        fetched_at: nowIso,
        fresh_until: new Date(nowMs + options.ttlMs).toISOString(),
        stale_until: new Date(nowMs + options.ttlMs + options.staleMs).toISOString(),
        last_access_at: nowIso,
        last_error: null,
      };
      await options.store.save(refreshed);
      return {
        body: refreshed.body,
        source: "upstream",
        stale: false,
        fetchedAt: refreshed.fetched_at,
        status: refreshed.upstream_status,
        etag: refreshed.etag,
      };
    }
    outcome = { kind: "error", status: 502, message: "Unexpected 304 without cached row" };
  }

  // Error outcome.
  if (existingUsable) {
    await options.store.recordError(options.key, outcome.message);
    return {
      body: existingUsable.body,
      source: "stale-error",
      stale: true,
      fetchedAt: existingUsable.fetched_at,
      status: existingUsable.upstream_status,
      etag: existingUsable.etag,
    };
  }
  throw new UpstreamError(outcome.message, outcome.status || 502);
}

export function touchOnlyFresh<T extends { fresh_until: string; stale_until: string }>(row: T): boolean {
  return Date.parse(row.fresh_until) > Date.now();
}

/**
 * Minimal structural Supabase client type so this module stays import-free
 * for `deno test`.
 */
/* deno-lint-ignore no-explicit-any */
export type CacheDbClient = { from(table: string): any };

export function createSupabaseCacheStore(client: CacheDbClient): CacheStore {
  return {
    async get(key) {
      const { data, error } = await client
        .from("topscore_cache")
        .select("cache_key, resource, params_hash, body, etag, upstream_status, fetched_at, fresh_until, stale_until, last_access_at, last_error")
        .eq("cache_key", key)
        .maybeSingle();
      if (error || !data) return null;
      return data as unknown as CacheRow;
    },
    async save(row) {
      const { error } = await client.from("topscore_cache").upsert(row as unknown as Record<string, unknown>, { onConflict: "cache_key" });
      if (error) console.error("topscore_cache save failed:", error.message);
    },
    async touch(key, atIso) {
      await client.from("topscore_cache").update({ last_access_at: atIso }).eq("cache_key", key);
    },
    async recordError(key, message) {
      await client.from("topscore_cache").update({ last_error: message.slice(0, 500) }).eq("cache_key", key);
    },
  };
}
