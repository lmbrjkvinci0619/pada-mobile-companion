// Read-through stale-while-revalidate cache.
//
// Pure logic + a tiny store interface so the behavior can be unit-tested with
// an in-memory store; `createD1CacheStore` wires the same interface to the
// `topscore_cache` table via D1.

import type { D1Database } from "../types.ts";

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
  /** Background work registration (ExecutionContext.waitUntil in production). */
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
  void promise.catch((err) => {
    console.error("cache background task failed:", err instanceof Error ? err.message : String(err));
  });
};
const defaultSingleFlight = new Map<string, Promise<CacheResult>>();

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
  const singleFlight = options.singleFlight ?? defaultSingleFlight;
  const nowMs = now();
  const nowIso = new Date(nowMs).toISOString();

  const row = await options.store.get(options.key);
  const usableRow = row && (options.isRowUsable ? options.isRowUsable(row) : true) ? row : null;

  if (usableRow) {
    const freshUntil = Date.parse(usableRow.fresh_until);
    const staleUntil = Date.parse(usableRow.stale_until);
    waitUntil(
      options.store.touch(options.key, nowIso).catch((err) => {
        console.error("cache touch failed:", err instanceof Error ? err.message : String(err));
      }),
    );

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
  _options: GetOrFetchOptions,
  row: CacheRow | null,
  _now: () => number,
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

interface CacheDbRow {
  cache_key: string;
  resource: string;
  params_hash: string;
  body: string;
  etag: string | null;
  upstream_status: number;
  fetched_at: string;
  fresh_until: string;
  stale_until: string;
  last_access_at: string;
  last_error: string | null;
}

function parseDbRow(row: CacheDbRow): CacheRow | null {
  try {
    return {
      cache_key: row.cache_key,
      resource: row.resource,
      params_hash: row.params_hash,
      body: JSON.parse(row.body),
      etag: row.etag ?? null,
      upstream_status: Number(row.upstream_status),
      fetched_at: row.fetched_at,
      fresh_until: row.fresh_until,
      stale_until: row.stale_until,
      last_access_at: row.last_access_at,
      last_error: row.last_error ?? null,
    };
  } catch {
    return null;
  }
}

/** D1-backed CacheStore for the `topscore_cache` table. */
export function createD1CacheStore(db: D1Database): CacheStore {
  return {
    async get(key) {
      try {
        const row = await db
          .prepare(
            "SELECT cache_key, resource, params_hash, body, etag, upstream_status, fetched_at, fresh_until, stale_until, last_access_at, last_error FROM topscore_cache WHERE cache_key = ?",
          )
          .bind(key)
          .first<CacheDbRow>();
        return row ? parseDbRow(row) : null;
      } catch (err) {
        console.error("topscore_cache read failed:", err instanceof Error ? err.message : String(err));
        return null;
      }
    },
    async save(row) {
      try {
        await db
          .prepare(
            `INSERT INTO topscore_cache
              (cache_key, resource, params_hash, body, etag, upstream_status, fetched_at, fresh_until, stale_until, last_access_at, last_error)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(cache_key) DO UPDATE SET
               resource = excluded.resource,
               params_hash = excluded.params_hash,
               body = excluded.body,
               etag = excluded.etag,
               upstream_status = excluded.upstream_status,
               fetched_at = excluded.fetched_at,
               fresh_until = excluded.fresh_until,
               stale_until = excluded.stale_until,
               last_access_at = excluded.last_access_at,
               last_error = excluded.last_error`,
          )
          .bind(
            row.cache_key,
            row.resource,
            row.params_hash,
            JSON.stringify(row.body ?? null),
            row.etag,
            row.upstream_status,
            row.fetched_at,
            row.fresh_until,
            row.stale_until,
            row.last_access_at,
            row.last_error,
          )
          .run();
      } catch (err) {
        console.error("topscore_cache save failed:", err instanceof Error ? err.message : String(err));
      }
    },
    async touch(key, atIso) {
      try {
        await db.prepare("UPDATE topscore_cache SET last_access_at = ? WHERE cache_key = ?").bind(atIso, key).run();
      } catch (err) {
        console.error("topscore_cache touch failed:", err instanceof Error ? err.message : String(err));
      }
    },
    async recordError(key, message) {
      try {
        await db
          .prepare("UPDATE topscore_cache SET last_error = ? WHERE cache_key = ?")
          .bind(message.slice(0, 500), key)
          .run();
      } catch (err) {
        console.error("topscore_cache error telemetry failed:", err instanceof Error ? err.message : String(err));
      }
    },
  };
}
