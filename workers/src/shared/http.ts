// Shared request guards: bounded JSON body reads, client-IP extraction, and
// durable D1-backed fixed-window rate limiting (plus the legacy in-memory
// limiter used by unit tests / helpers).

import type { D1Database } from "../types.ts";
import { jsonResponse, timingSafeEqual } from "./cors.ts";
import { runtime } from "./runtime.ts";

export const MAX_JSON_BODY_BYTES = 16 * 1024;

export type JsonBodyResult =
  | { ok: true; body: unknown }
  | { ok: false; response: Response };

/**
 * Reads a JSON request body while enforcing a byte cap. Never throws; errors
 * are returned as JSON responses.
 */
export async function readJsonBody(
  req: Request,
  maxBytes: number = MAX_JSON_BODY_BYTES,
): Promise<JsonBodyResult> {
  const declared = req.headers.get("content-length");
  if (declared !== null) {
    const length = Number(declared);
    if (Number.isFinite(length) && length > maxBytes) {
      void req.body?.cancel().catch(() => {});
      return { ok: false, response: jsonResponse({ error: "Request body too large" }, 413) };
    }
  }

  const stream = req.body;
  if (!stream) {
    return { ok: false, response: jsonResponse({ error: "Invalid JSON body" }, 400) };
  }

  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        void reader.cancel().catch(() => {});
        return { ok: false, response: jsonResponse({ error: "Request body too large" }, 413) };
      }
      chunks.push(value);
    }
  } catch {
    void reader.cancel().catch(() => {});
    return { ok: false, response: jsonResponse({ error: "Invalid JSON body" }, 400) };
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Already released/cancelled.
    }
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let text: string;
  try {
    text = new TextDecoder().decode(merged);
  } catch {
    return { ok: false, response: jsonResponse({ error: "Invalid JSON body" }, 400) };
  }
  try {
    return { ok: true, body: JSON.parse(text) };
  } catch {
    return { ok: false, response: jsonResponse({ error: "Invalid JSON body" }, 400) };
  }
}

export interface RateLimiterOptions {
  windowMs: number;
  maxRequests: number;
  /** Upper bound on tracked keys; clears the table when exceeded. */
  maxKeys?: number;
}

export interface RateLimiter {
  isLimited(key: string, now?: number): boolean;
}

export function createRateLimiter(options: RateLimiterOptions): RateLimiter {
  const { windowMs, maxRequests, maxKeys = 5000 } = options;
  const buckets = new Map<string, { start: number; count: number }>();
  return {
    isLimited(key: string, now: number = Date.now()): boolean {
      const bucket = buckets.get(key);
      if (!bucket || now - bucket.start > windowMs) {
        buckets.set(key, { start: now, count: 1 });
        if (buckets.size > maxKeys) buckets.clear();
        return false;
      }
      bucket.count++;
      return bucket.count > maxRequests;
    },
  };
}

/**
 * Cloudflare always overwrites `cf-connecting-ip` at the edge. Client-supplied
 * `x-real-ip` / `x-forwarded-for` headers are spoofable and must never be used
 * for rate-limit or lockout keys.
 */
export function clientIp(req: Request): string {
  const connecting = req.headers.get("cf-connecting-ip")?.trim();
  return connecting || "unknown";
}

export interface RateLimitSnapshot {
  count: number;
  resetAt: number;
}

/**
 * Durable fixed-window rate limit. Increments the bucket (resetting it when
 * the previous window expired) and returns the post-increment count and reset
 * time. Uses `INSERT ... ON CONFLICT ... RETURNING` so concurrent isolates
 * serialize on the same row.
 */
export async function d1RateLimitHit(
  db: D1Database,
  key: string,
  windowMs: number,
  nowMs: number = Date.now(),
): Promise<RateLimitSnapshot> {
  const resetAt = nowMs + windowMs;
  const nowIso = new Date(nowMs).toISOString();
  const snapshot = await db
    .prepare(
      `INSERT INTO rate_limits (bucket_key, count, reset_at, updated_at)
       VALUES (?, 1, ?, ?)
       ON CONFLICT(bucket_key) DO UPDATE SET
         count = CASE WHEN rate_limits.reset_at <= ? THEN 1 ELSE rate_limits.count + 1 END,
         reset_at = CASE WHEN rate_limits.reset_at <= ? THEN ? ELSE rate_limits.reset_at END,
         updated_at = ?
       RETURNING count, reset_at`,
    )
    .bind(key, resetAt, nowIso, nowMs, nowMs, resetAt, nowIso)
    .first<{ count: number; reset_at: number }>();
  return {
    count: Number(snapshot?.count ?? 1),
    resetAt: Number(snapshot?.reset_at ?? resetAt),
  };
}

/** Increments a failure counter without enforcing a limit yet. */
export async function d1RateLimitIncrement(
  db: D1Database,
  key: string,
  windowMs: number,
  nowMs: number = Date.now(),
): Promise<RateLimitSnapshot> {
  return d1RateLimitHit(db, key, windowMs, nowMs);
}

/** Reads the active bucket without mutating it (null when missing/expired). */
export async function d1RateLimitPeek(
  db: D1Database,
  key: string,
  nowMs: number = Date.now(),
): Promise<RateLimitSnapshot | null> {
  const row = await db
    .prepare("SELECT count, reset_at FROM rate_limits WHERE bucket_key = ?")
    .bind(key)
    .first<{ count: number; reset_at: number }>();
  if (!row) return null;
  const resetAt = Number(row.reset_at);
  if (!Number.isFinite(resetAt) || resetAt <= nowMs) return null;
  return { count: Number(row.count ?? 0), resetAt };
}

export async function d1RateLimitReset(db: D1Database, key: string): Promise<void> {
  await db.prepare("DELETE FROM rate_limits WHERE bucket_key = ?").bind(key).run();
}

/** Releases a single increment from the active window. */
export async function d1RateLimitRelease(
  db: D1Database,
  key: string,
  nowMs: number = Date.now(),
): Promise<void> {
  const nowIso = new Date(nowMs).toISOString();
  await db
    .prepare(
      `UPDATE rate_limits
       SET count = CASE WHEN count > 0 THEN count - 1 ELSE 0 END, updated_at = ?
       WHERE bucket_key = ? AND reset_at > ?`,
    )
    .bind(nowIso, key, nowMs)
    .run();
}

async function safeD1Hit(
  db: D1Database | undefined,
  key: string,
  windowMs: number,
  nowMs: number,
): Promise<RateLimitSnapshot> {
  if (!db || typeof db.prepare !== "function") return { count: 1, resetAt: nowMs + windowMs };
  try {
    return await d1RateLimitHit(db, key, windowMs, nowMs);
  } catch (err) {
    console.error("rate limit check failed:", err instanceof Error ? err.message : String(err));
    // Fail open on storage errors so a D1 hiccup does not take down reads.
    return { count: 1, resetAt: nowMs + windowMs };
  }
}

/**
 * Enforces a durable fixed-window limit for an arbitrary bucket key. Returns a
 * 429 response when exceeded, otherwise null. Fails open on storage errors.
 */
export async function enforceBucketLimit(
  db: D1Database | undefined,
  bucketKey: string,
  maxRequests: number,
  windowMs: number,
  nowMs: number = Date.now(),
): Promise<Response | null> {
  const snap = await safeD1Hit(db, bucketKey, windowMs, nowMs);
  if (snap.count <= maxRequests) return null;
  const retryAfter = Math.max(1, Math.ceil((snap.resetAt - nowMs) / 1000));
  return jsonResponse({ error: "Rate limit exceeded" }, 429, { "Retry-After": String(retryAfter) });
}

/**
 * Enforces a per-IP durable rate limit for a route. Returns a 429 response when
 * exceeded, otherwise null.
 */
export async function enforceRateLimit(
  db: D1Database | undefined,
  req: Request,
  bucket: string,
  maxRequests: number,
  windowMs: number,
  nowMs: number = Date.now(),
): Promise<Response | null> {
  return enforceBucketLimit(db, `${bucket}:${clientIp(req)}`, maxRequests, windowMs, nowMs);
}

/** Checks the configured app API keys (`apikey` header or bearer token). */
export async function isApiKeyAuthorized(req: Request): Promise<boolean> {
  const keys = runtime().apiKeys;
  if (keys.length === 0) return false;
  const apikey = req.headers.get("apikey") ?? "";
  const auth = req.headers.get("authorization") ?? "";
  const bearer = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
  const candidates = [apikey, bearer].filter((value) => value.length > 0);
  if (candidates.length === 0) return false;
  for (const candidate of candidates) {
    for (const key of keys) {
      if (await timingSafeEqual(candidate, key)) return true;
    }
  }
  return false;
}

/**
 * Reads a fetch Response body as UTF-8 text with a hard byte cap. Cancels the
 * stream as soon as the cap is exceeded so large/malicious upstream payloads
 * are never buffered in memory.
 */
export async function readTextCapped(
  res: Response,
  maxBytes: number,
): Promise<{ ok: true; text: string; bytes: number } | { ok: false; tooLarge: true }> {
  const contentLength = Number(res.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await res.body?.cancel().catch(() => {});
    return { ok: false, tooLarge: true };
  }
  const stream = res.body;
  if (!stream) return { ok: true, text: "", bytes: 0 };
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        void reader.cancel().catch(() => {});
        return { ok: false, tooLarge: true };
      }
      chunks.push(value);
    }
  } catch (err) {
    void reader.cancel().catch(() => {});
    console.error("readTextCapped failed:", err instanceof Error ? err.message : String(err));
    return { ok: false, tooLarge: true };
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Already released/cancelled.
    }
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder().decode(merged), bytes: total };
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Splits an array into chunks of at most `size` items. */
export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  if (size <= 0) return out;
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
