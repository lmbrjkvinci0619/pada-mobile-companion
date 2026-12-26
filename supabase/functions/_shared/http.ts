// Shared request guards for edge functions: bounded JSON body reads and
// best-effort in-memory per-IP rate limiting (matching the style used by
// `perf-log` and `topscore-token`).

import { jsonResponse } from "./cors.ts";

export const MAX_JSON_BODY_BYTES = 16 * 1024;

export type JsonBodyResult =
  | { ok: true; body: unknown }
  | { ok: false; response: Response };

/**
 * Reads a JSON request body while enforcing a byte cap. The stream is consumed
 * incrementally so an oversized body is rejected without buffering all of it.
 * Never throws; errors are returned as JSON responses.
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

export function clientIp(req: Request): string {
  return (
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("cf-connecting-ip") ||
    "unknown"
  );
}
