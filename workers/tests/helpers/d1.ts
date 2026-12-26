// Test-only D1 adapter backed by Node's built-in SQLite (`node:sqlite`).
// Runs the real Worker migration so route SQL, indexes, constraints, and the
// perf view are exercised in tests.

import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import type { D1Database, D1Meta, D1PreparedStatement, D1Result } from "../../src/types.ts";

type SqlValue = string | number | bigint | null | Uint8Array;

function normalizeValue(value: unknown): SqlValue {
  if (value === undefined || value === null) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "number" || typeof value === "bigint" || typeof value === "string") return value;
  if (value instanceof Uint8Array) return value;
  return String(value);
}

class NodePreparedStatement implements D1PreparedStatement {
  readonly db: DatabaseSync;
  readonly sql: string;
  readonly params: SqlValue[];

  constructor(db: DatabaseSync, sql: string, params: SqlValue[] = []) {
    this.db = db;
    this.sql = sql;
    this.params = params;
  }

  bind(...values: unknown[]): D1PreparedStatement {
    return new NodePreparedStatement(this.db, this.sql, values.map(normalizeValue));
  }

  async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
    const stmt = this.db.prepare(this.sql);
    const row = stmt.get(...this.params) as Record<string, unknown> | undefined;
    if (!row) return null;
    if (colName) {
      const value = row[colName];
      return (value === undefined ? null : value) as T | null;
    }
    return { ...row } as T;
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const stmt = this.db.prepare(this.sql);
    const rows = stmt.all(...this.params) as Array<Record<string, unknown>>;
    return {
      results: rows.map((row) => ({ ...row }) as T),
      success: true,
      meta: {},
    };
  }

  async raw<T = unknown[]>(options?: { columnNames?: boolean }): Promise<T[]> {
    const stmt = this.db.prepare(this.sql);
    if (options?.columnNames) stmt.setReturnArrays?.(true);
    return stmt.all(...this.params) as T[];
  }

  async run(): Promise<D1Result> {
    const stmt = this.db.prepare(this.sql);
    const info = stmt.run(...this.params);
    const meta: D1Meta = {
      changes: Number(info.changes),
      last_row_id: Number(info.lastInsertRowid),
      changed_db: Number(info.changes) > 0,
    };
    return { results: [], success: true, meta };
  }
}

export function createTestD1(): { db: D1Database; raw: DatabaseSync } {
  const raw = new DatabaseSync(":memory:");
  const migrationsDir = fileURLToPath(new URL("../../migrations", import.meta.url));
  const files = readdirSync(migrationsDir)
    .filter((name) => name.endsWith(".sql"))
    .sort();
  for (const file of files) {
    raw.exec(readFileSync(join(migrationsDir, file), "utf8"));
  }

  const db: D1Database = {
    prepare(query: string): D1PreparedStatement {
      return new NodePreparedStatement(raw, query);
    },
    async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
      const results: D1Result<T>[] = [];
      raw.exec("BEGIN");
      try {
        for (const statement of statements) {
          const nodeStmt = statement as unknown as NodePreparedStatement;
          const info = nodeStmt.db.prepare(nodeStmt.sql).run(...nodeStmt.params);
          results.push({
            results: [],
            success: true,
            meta: {
              changes: Number(info.changes),
              last_row_id: Number(info.lastInsertRowid),
              changed_db: Number(info.changes) > 0,
            },
          } as D1Result<T>);
        }
        raw.exec("COMMIT");
      } catch (err) {
        try {
          raw.exec("ROLLBACK");
        } catch {
          // ignore rollback failure
        }
        throw err;
      }
      return results;
    },
    async exec(query: string): Promise<{ count: number; duration: number }> {
      raw.exec(query);
      return { count: 0, duration: 0 };
    },
  };

  return { db, raw };
}

export function testContext() {
  const pending: Promise<unknown>[] = [];
  return {
    waitUntil(promise: Promise<unknown>): void {
      pending.push(Promise.resolve(promise).catch(() => {}));
    },
    async settle(): Promise<void> {
      await Promise.allSettled(pending);
    },
  };
}

export function jsonRequest(
  url: string,
  body: unknown,
  headers: Record<string, string> = {},
): Request {
  return new Request(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

export function mockFetch(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
): void {
  (globalThis as unknown as { fetch: typeof fetch }).fetch = (async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    return handler(url, init);
  }) as typeof fetch;
}

export function jsonBody(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}
