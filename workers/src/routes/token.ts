// Token broker for the Pada mobile app.
//
// Supported grants: password and refresh_token. `client_credentials` is
// deliberately NOT exposed. Callers must present a configured API key in
// `apikey` or `Authorization: Bearer`; unconfigured keys fail closed.
// Only rejected credentials (upstream 400/401) consume password budget.
// Rate-limit buckets live in D1 (`rate_limits`) so limits are shared across
// isolates instead of being per-isolate in-memory maps.

import type { D1Database, Env, ExecutionContext } from "../types.ts";
import { corsHeaders, isRecord, jsonResponse, optionsResponse, timingSafeEqual } from "../shared/cors.ts";
import {
  clientIp,
  d1RateLimitHit,
  d1RateLimitIncrement,
  d1RateLimitPeek,
  d1RateLimitReset,
  readJsonBody,
  readTextCapped,
} from "../shared/http.ts";
import { runtime } from "../shared/runtime.ts";
import { configureRuntime } from "../shared/runtime.ts";

const PASSWORD_WINDOW_MS = 10 * 60 * 1000;
const PASSWORD_MAX_PER_ACCOUNT = 10;
const PASSWORD_MAX_PER_CLIENT = 30;
const REFRESH_WINDOW_MS = 5 * 60 * 1000;
const REFRESH_MAX_PER_CLIENT = 60;
const MAX_OAUTH_RESPONSE_BYTES = 64 * 1024;

// Identity-provider response fields the app is allowed to receive. Anything
// else upstream might return (profile blobs, id_token, internal ids) is dropped.
const OAUTH_RESPONSE_FIELDS = new Set([
  "access_token",
  "refresh_token",
  "token_type",
  "expires_in",
  "scope",
  "error",
  "error_description",
  "message",
  "hint",
]);

interface LimitDecision {
  allowed: boolean;
  retryAfter: number;
}

function retryAfterFor(resetAt: number, nowMs: number): number {
  return Math.max(1, Math.ceil((resetAt - nowMs) / 1000));
}

/** Reads the current window without incrementing; fail-open on storage errors. */
async function peekLimit(
  db: D1Database | undefined,
  key: string,
  max: number,
  nowMs: number,
): Promise<LimitDecision> {
  if (!db || typeof db.prepare !== "function") return { allowed: true, retryAfter: 0 };
  try {
    const snap = await d1RateLimitPeek(db, key, nowMs);
    if (snap && snap.count >= max) {
      return { allowed: false, retryAfter: retryAfterFor(snap.resetAt, nowMs) };
    }
    return { allowed: true, retryAfter: 0 };
  } catch (err) {
    console.error("topscore-token rate limit peek failed:", err instanceof Error ? err.message : String(err));
    return { allowed: true, retryAfter: 0 };
  }
}

/** Increments and checks a window; fail-open on storage errors. */
async function hitLimit(
  db: D1Database | undefined,
  key: string,
  max: number,
  windowMs: number,
  nowMs: number,
): Promise<LimitDecision> {
  if (!db || typeof db.prepare !== "function") return { allowed: true, retryAfter: 0 };
  try {
    const snap = await d1RateLimitHit(db, key, windowMs, nowMs);
    if (snap.count > max) {
      return { allowed: false, retryAfter: retryAfterFor(snap.resetAt, nowMs) };
    }
    return { allowed: true, retryAfter: 0 };
  } catch (err) {
    console.error("topscore-token rate limit hit failed:", err instanceof Error ? err.message : String(err));
    return { allowed: true, retryAfter: 0 };
  }
}

async function recordFailure(
  db: D1Database | undefined,
  key: string,
  windowMs: number,
): Promise<void> {
  if (!db || typeof db.prepare !== "function") return;
  try {
    await d1RateLimitIncrement(db, key, windowMs);
  } catch (err) {
    console.error("topscore-token rate limit increment failed:", err instanceof Error ? err.message : String(err));
  }
}

async function clearBucket(db: D1Database | undefined, key: string): Promise<void> {
  if (!db || typeof db.prepare !== "function") return;
  try {
    await d1RateLimitReset(db, key);
  } catch (err) {
    console.error("topscore-token rate limit reset failed:", err instanceof Error ? err.message : String(err));
  }
}

function noStoreResponse(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

function tooManyRequests(retryAfter: number): Response {
  return noStoreResponse(
    { error: "Too many attempts. Please wait and try again." },
    429,
    { "Retry-After": String(Math.max(retryAfter, 1)) },
  );
}

function whitelistOAuthResponse(data: unknown): Record<string, unknown> {
  if (!isRecord(data)) return {};
  const out: Record<string, unknown> = {};
  for (const key of OAUTH_RESPONSE_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(data, key)) continue;
    const value = data[key];
    if (
      typeof value === "string" ||
      (typeof value === "number" && Number.isFinite(value))
    ) {
      out[key] = value;
    }
  }
  return out;
}

async function isAuthorized(req: Request): Promise<boolean> {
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

async function requestTopScoreToken(params: URLSearchParams): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    return await fetch(runtime().topscoreOauthUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": "Pada.org Mobile App/1.0",
      },
      body: params.toString(),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function handleTopScoreToken(
  req: Request,
  env: Env,
  _ctx: ExecutionContext,
): Promise<Response> {
  configureRuntime(env);
  if (req.method === "OPTIONS") return optionsResponse();
  if (req.method !== "POST") return noStoreResponse({ error: "Method not allowed" }, 405);

  if (!(await isAuthorized(req))) {
    return noStoreResponse({ error: "Unauthorized" }, 401);
  }

  const config = runtime();
  if (!config.clientId || !config.clientSecret) {
    console.error("topscore-token: TOPSCORE_CLIENT_ID/TOPSCORE_CLIENT_SECRET secrets are not set");
    return noStoreResponse({ error: "Token service is not configured" }, 500);
  }

  const parsed = await readJsonBody(req);
  if (!parsed.ok) {
    // readJsonBody returns its own JSON response without no-store.
    return noStoreResponse({ error: "Invalid JSON body" }, parsed.response.status);
  }
  const body = parsed.body;
  if (!isRecord(body)) return noStoreResponse({ error: "Invalid JSON body" }, 400);

  const db = env.DB;
  const grantType = typeof body.grant_type === "string" ? body.grant_type : "";
  const clientId = clientIp(req);
  const nowMs = Date.now();
  const params = new URLSearchParams({
    grant_type: grantType,
    client_id: config.clientId,
    client_secret: config.clientSecret,
  });

  let accountBucketKey: string | null = null;
  let clientBucketKey: string | null = null;

  if (grantType === "password") {
    const username = typeof body.username === "string" ? body.username.trim() : "";
    const password = typeof body.password === "string" ? body.password : "";
    if (!username || username.length > 254 || !password || password.length > 256) {
      return noStoreResponse({ error: "Invalid credentials payload" }, 400);
    }

    accountBucketKey = `account:${username.toLowerCase()}`;
    const account = await peekLimit(db, accountBucketKey, PASSWORD_MAX_PER_ACCOUNT, nowMs);
    if (!account.allowed) return tooManyRequests(account.retryAfter);
    clientBucketKey = `token-password:${clientId}`;
    const client = await peekLimit(db, clientBucketKey, PASSWORD_MAX_PER_CLIENT, nowMs);
    if (!client.allowed) return tooManyRequests(client.retryAfter);

    params.set("username", username);
    params.set("password", password);
  } else if (grantType === "refresh_token") {
    const refreshToken = typeof body.refresh_token === "string" ? body.refresh_token : "";
    if (!refreshToken || refreshToken.length > 4096) {
      return noStoreResponse({ error: "Invalid refresh token" }, 400);
    }
    const client = await hitLimit(
      db,
      `token-refresh:${clientId}`,
      REFRESH_MAX_PER_CLIENT,
      REFRESH_WINDOW_MS,
      nowMs,
    );
    if (!client.allowed) return tooManyRequests(client.retryAfter);
    params.set("refresh_token", refreshToken);
  } else {
    return noStoreResponse({ error: "Unsupported grant_type" }, 400);
  }

  let upstream: Response;
  try {
    upstream = await requestTopScoreToken(params);
  } catch (err) {
    console.error("topscore-token: upstream request failed:", err instanceof Error ? err.message : err);
    return noStoreResponse({ error: "Token service unavailable" }, 502);
  }

  const textResult = await readTextCapped(upstream, MAX_OAUTH_RESPONSE_BYTES);
  if (!textResult.ok) {
    return noStoreResponse({ error: "Invalid response from identity provider" }, 502);
  }
  let data: unknown = {};
  if (textResult.text.length > 0) {
    try {
      data = JSON.parse(textResult.text);
    } catch {
      return noStoreResponse({ error: "Invalid response from identity provider" }, 502);
    }
  }

  if (accountBucketKey && clientBucketKey) {
    if (upstream.status === 400 || upstream.status === 401) {
      await recordFailure(db, accountBucketKey, PASSWORD_WINDOW_MS);
      await recordFailure(db, clientBucketKey, PASSWORD_WINDOW_MS);
    } else if (upstream.ok) {
      await clearBucket(db, accountBucketKey);
    }
  }

  return noStoreResponse(whitelistOAuthResponse(data), upstream.status);
}

export { jsonResponse };
