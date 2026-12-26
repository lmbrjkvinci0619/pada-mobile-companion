// Minimal Cloudflare Workers/D1 types used by the Worker source. Kept local so
// `tsc --noEmit` works without generating full workers-types bindings.

export interface D1Meta {
  duration?: number;
  size_after?: number;
  rows_read?: number;
  rows_written?: number;
  last_row_id?: number;
  changed_db?: boolean;
  changes?: number;
}

export interface D1Result<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  meta: D1Meta;
  error?: string;
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
  raw<T = unknown[]>(options?: { columnNames?: boolean }): Promise<T[]>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]>;
  exec(query: string): Promise<{ count: number; duration: number }>;
}

export interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException?(): void;
}

export interface Env {
  DB: D1Database;
  // Secrets / vars (all optional so missing config fails closed with a clear error).
  TOPSCORE_CLIENT_ID?: string;
  TOPSCORE_CLIENT_SECRET?: string;
  TOPSCORE_BASE_URL?: string;
  TOPSCORE_OAUTH_URL?: string;
  EXPO_PUBLIC_TOPSCORE_BASE_URL?: string;
  PADA_ORG_URL?: string;
  EXPO_ACCESS_TOKEN?: string;
  NOTIFY_FUNCTION_SECRET?: string;
  SERVICE_SECRET?: string;
  API_KEYS?: string;
}
