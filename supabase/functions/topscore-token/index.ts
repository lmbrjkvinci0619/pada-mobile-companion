// Token broker for the Pada mobile app.
//
// The TopScore OAuth client_id/client_secret live ONLY here (as Supabase
// function secrets). The mobile app calls this function instead of the
// TopScore OAuth endpoint directly, so the secret never ships in the app
// bundle. Only short-lived access tokens ever leave this function.
//
// Supported grants (mirrors the TopScore API spec):
//   password (username/password)-> { access_token, refresh_token, ... }
//   refresh_token               -> refreshed token set
//
// `client_credentials` is deliberately NOT exposed. That grant returns a token
// that belongs to the OAuth key owner (a PADA administrator), not to the
// device user, and this endpoint is reachable with the public project key.
// Serving it would let anyone act as the key owner in the privileged edge
// functions. The notification function mints its own app token server-side
// directly against TopScore, where no client can reach it.
//
// Auth model: callers must present a Supabase API key for this project in
// the `apikey` header (supabase-js does this automatically). The mobile app
// uses a publishable key (`sb_publishable_…`), while `SUPABASE_ANON_KEY`
// holds the legacy anon JWT (`eyJ…`). Both are public and project-scoped, so
// accept either. This does not authenticate a user — it just binds the
// endpoint to this project. The client secret is never returned; only tokens
// minted by TopScore are.

const TOPSCORE_OAUTH_URL =
  Deno.env.get("TOPSCORE_OAUTH_URL") ?? "https://pada.usetopscore.com/api/oauth/server";
const TOPSCORE_CLIENT_ID = Deno.env.get("TOPSCORE_CLIENT_ID") ?? "";
const TOPSCORE_CLIENT_SECRET = Deno.env.get("TOPSCORE_CLIENT_SECRET") ?? "";
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const SUPABASE_PUBLISHABLE_KEYS = Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") ?? "";
const SUPABASE_PROJECT_REF =
  Deno.env.get("SUPABASE_PROJECT_REF") ??
  (Deno.env.get("SUPABASE_URL") ?? "").match(/https:\/\/([a-z0-9]+)\.supabase\./)?.[1] ??
  "";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

/**
 * Per-instance throttling.
 *
 * This endpoint replays a password grant against TopScore and is reachable with
 * the project's public key, so without a limit it is a credential-stuffing
 * oracle. Edge instances are recycled, so this is not a durable global quota —
 * it raises the cost of a brute-force burst substantially while staying
 * dependency-free.
 *
 * Only rejected credentials are recorded. A successful sign-in or silent
 * renewal must never consume budget: several users can share one NAT address,
 * and a user who signs in normally would otherwise lock themselves out.
 */
interface RateBucket {
  hits: number;
  resetAt: number;
}

const PASSWORD_WINDOW_MS = 10 * 60 * 1000;
const PASSWORD_MAX_PER_ACCOUNT = 10;
const PASSWORD_MAX_PER_CLIENT = 30;
const REFRESH_WINDOW_MS = 5 * 60 * 1000;
const REFRESH_MAX_PER_CLIENT = 60;
const MAX_BUCKETS = 5000;

const buckets = new Map<string, RateBucket>();

function pruneExpired(now: number): void {
  if (buckets.size < MAX_BUCKETS) return;
  for (const [bucketKey, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(bucketKey);
  }
  // Never drop the whole map: an attacker could flood it with unique usernames
  // to reset every counter. Evict the oldest buckets instead (Map preserves
  // insertion order).
  while (buckets.size >= MAX_BUCKETS) {
    const oldest = buckets.keys().next().value;
    if (oldest === undefined) break;
    buckets.delete(oldest);
  }
}

/** Read-only check; never grants budget, so successful calls stay free. */
function checkLimit(key: string, max: number): { allowed: boolean; retryAfter: number } {
  const now = Date.now();
  const existing = buckets.get(key);
  if (!existing) return { allowed: true, retryAfter: 0 };
  if (existing.resetAt <= now) {
    buckets.delete(key);
    return { allowed: true, retryAfter: 0 };
  }
  if (existing.hits < max) return { allowed: true, retryAfter: 0 };
  return { allowed: false, retryAfter: Math.ceil((existing.resetAt - now) / 1000) };
}

/** Records one rejected attempt for `key`. */
function recordFailure(key: string, windowMs: number): void {
  const now = Date.now();
  pruneExpired(now);
  const existing = buckets.get(key);
  if (!existing || existing.resetAt <= now) {
    buckets.set(key, { hits: 1, resetAt: now + windowMs });
    return;
  }
  existing.hits += 1;
}

/** Burst limiter for refresh grants, where every call counts. */
function hit(key: string, max: number, windowMs: number): { allowed: boolean; retryAfter: number } {
  const check = checkLimit(key, max);
  if (!check.allowed) return check;
  const now = Date.now();
  pruneExpired(now);
  const existing = buckets.get(key);
  if (!existing || existing.resetAt <= now) {
    buckets.set(key, { hits: 1, resetAt: now + windowMs });
    return check;
  }
  existing.hits += 1;
  return check;
}

function clientIdentifier(req: Request): string {
  // Prefer headers the platform sets itself. `x-forwarded-for` is append-only:
  // the value the caller sent stays on the left and the proxy appends the real
  // address on the right, so only the rightmost entry is trustworthy.
  const connecting = req.headers.get("cf-connecting-ip")?.trim();
  if (connecting) return connecting;

  const realIp = req.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;

  const forwarded = req.headers.get("x-forwarded-for");
  const nearest = forwarded
    ?.split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .pop();
  return nearest || "unknown";
}

function tooManyRequests(retryAfter: number): Response {
  return new Response(
    JSON.stringify({ error: "Too many attempts. Please wait and try again." }),
    {
      status: 429,
      headers: {
        ...corsHeaders,
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        "Retry-After": String(Math.max(retryAfter, 1)),
      },
    },
  );
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

/**
 * The public API keys that may call this function. `SUPABASE_PUBLISHABLE_KEYS`
 * is a JSON array of publishable keys; `SUPABASE_ANON_KEY` is the legacy anon
 * JWT. Publishable keys are opaque, so they can only be matched exactly.
 */
function projectApiKeys(): string[] {
  const publishable = SUPABASE_PUBLISHABLE_KEYS
    .trim()
    .replace(/^\[/, "")
    .replace(/\]$/, "")
    .split(",")
    .map((key) => key.trim().replace(/^["']|["']$/g, ""))
    .filter((key) => key.length > 0);
  return SUPABASE_ANON_KEY ? [SUPABASE_ANON_KEY, ...publishable] : publishable;
}

/** Decodes a base64url-encoded JWT payload. Returns null when it is not a JWT. */
function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const normalized = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized.padEnd(
      normalized.length + ((4 - (normalized.length % 4)) % 4),
      "=",
    );
    const parsed = JSON.parse(atob(padded));
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Legacy anon keys are JWTs carrying the project ref and role. The platform
 * still accepts them, so accept a JWT that is an anon key for this project.
 */
function isProjectAnonKey(key: string): boolean {
  if (!SUPABASE_PROJECT_REF) return false;
  const payload = decodeJwtPayload(key);
  return (
    payload !== null &&
    payload.iss === "supabase" &&
    payload.role === "anon" &&
    payload.ref === SUPABASE_PROJECT_REF
  );
}

function isAuthorized(req: Request): boolean {
  const keys = projectApiKeys();
  // Fail closed: without a configured key the function cannot tell a PADA
  // client from anyone else, and it speaks to the credential endpoint.
  if (keys.length === 0) return false;
  const apikey = req.headers.get("apikey") ?? "";
  const auth = req.headers.get("authorization") ?? "";
  const bearer = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
  return [apikey, bearer].some(
    (value) => value.length > 0 && (keys.includes(value) || isProjectAnonKey(value)),
  );
}

async function requestTopScoreToken(params: URLSearchParams): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    return await fetch(TOPSCORE_OAUTH_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": "Pada.org Mobile App/1.0",
      },
      body: params.toString(),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }
  if (!isAuthorized(req)) {
    return jsonResponse({ error: "Unauthorized" }, 401);
  }
  if (!TOPSCORE_CLIENT_ID || !TOPSCORE_CLIENT_SECRET) {
    console.error("topscore-token: TOPSCORE_CLIENT_ID/TOPSCORE_CLIENT_SECRET secrets are not set");
    return jsonResponse({ error: "Token service is not configured" }, 500);
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON body" }, 400);
  }

  const grantType = typeof body.grant_type === "string" ? body.grant_type : "";
  const clientId = clientIdentifier(req);
  const params = new URLSearchParams({
    grant_type: grantType,
    client_id: TOPSCORE_CLIENT_ID,
    client_secret: TOPSCORE_CLIENT_SECRET,
  });

  let accountBucketKey: string | null = null;
  let clientBucketKey: string | null = null;

  if (grantType === "password") {
    const username = typeof body.username === "string" ? body.username.trim() : "";
    const password = typeof body.password === "string" ? body.password : "";
    if (!username || username.length > 254 || !password || password.length > 256) {
      return jsonResponse({ error: "Invalid credentials payload" }, 400);
    }

    // Check only; failures are recorded after TopScore answers, so a correct
    // password (or a silent renewal) never consumes budget.
    accountBucketKey = `account:${username.toLowerCase()}`;
    const account = checkLimit(accountBucketKey, PASSWORD_MAX_PER_ACCOUNT);
    if (!account.allowed) return tooManyRequests(account.retryAfter);
    clientBucketKey = `password:${clientId}`;
    const client = checkLimit(clientBucketKey, PASSWORD_MAX_PER_CLIENT);
    if (!client.allowed) return tooManyRequests(client.retryAfter);

    params.set("username", username);
    params.set("password", password);
  } else if (grantType === "refresh_token") {
    const refreshToken = typeof body.refresh_token === "string" ? body.refresh_token : "";
    if (!refreshToken || refreshToken.length > 4096) {
      return jsonResponse({ error: "Invalid refresh token" }, 400);
    }
    const client = hit(`refresh:${clientId}`, REFRESH_MAX_PER_CLIENT, REFRESH_WINDOW_MS);
    if (!client.allowed) return tooManyRequests(client.retryAfter);
    params.set("refresh_token", refreshToken);
  } else {
    return jsonResponse({ error: "Unsupported grant_type" }, 400);
  }

  let upstream: Response;
  try {
    upstream = await requestTopScoreToken(params);
  } catch (err) {
    console.error("topscore-token: upstream request failed:", err instanceof Error ? err.message : err);
    return jsonResponse({ error: "Token service unavailable" }, 502);
  }

  const rawText = await upstream.text();
  let data: unknown = {};
  try {
    data = rawText ? JSON.parse(rawText) : {};
  } catch {
    return jsonResponse({ error: "Invalid response from identity provider" }, 502);
  }

  // TopScore answers 400/401 for rejected credentials. Those, and only those,
  // are counted against the password buckets. A later success clears the
  // account's earlier typos; the shared per-client bucket is left alone so a
  // valid account cannot be used to reset it for a brute-force run.
  if (accountBucketKey && clientBucketKey) {
    if (upstream.status === 400 || upstream.status === 401) {
      recordFailure(accountBucketKey, PASSWORD_WINDOW_MS);
      recordFailure(clientBucketKey, PASSWORD_WINDOW_MS);
    } else if (upstream.ok) {
      buckets.delete(accountBucketKey);
    }
  }

  return jsonResponse(data, upstream.status);
});
