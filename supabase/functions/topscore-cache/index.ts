import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { isRecord, jsonResponse, optionsResponse } from "../_shared/cors.ts";
import { clientIp, createRateLimiter, readJsonBody } from "../_shared/http.ts";
import {
  bodyContainsLiveWindowGame,
  cacheKeyFor,
  canonicalParamsHash,
  getAppToken,
  hashToken,
  resolveCaller,
  resolveResource,
  tsFetch,
  type ResourceName,
} from "../_shared/topscore.ts";
import {
  createSupabaseCacheStore,
  getOrFetch,
  UpstreamError,
  type CacheResult,
  type FetchOutcome,
} from "../_shared/cache.ts";

// Read-through stale-while-revalidate cache for allowlisted TopScore GETs
// (plan §7.3). Never a free-form proxy: `{ resource, params }` must match the
// allowlist in `_shared/topscore.ts`, which also owns the TTL table.
//
// Token strategy:
//   * shared reads use a server-minted client-credentials token cached in the
//     isolate and keyed globally; it never leaves this function.
//   * user-scoped reads (person_id, roster, registration_role) require the
//     caller's TopScore token and are keyed by a SHA-256 prefix of that token
//     so users can never read each other's cached rows.
//   * if the app token is rejected for a shared read, the request falls back
//     to the caller token without writing to the shared cache key.
//
// `bypassCache: true` skips the cache entirely (live/today games, attendance).

const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

// Global upstream concurrency guard (bounded parallel refreshes).
const MAX_UPSTREAM_CONCURRENCY = 4;
let activeUpstream = 0;
const waiters: Array<() => void> = [];

async function withUpstreamSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (activeUpstream >= MAX_UPSTREAM_CONCURRENCY) {
    // Slot is transferred directly by the releasing caller; activeUpstream
    // already accounts for us.
    await new Promise<void>((resolve) => waiters.push(resolve));
  } else {
    activeUpstream++;
  }
  try {
    return await fn();
  } finally {
    const next = waiters.shift();
    if (next) {
      next();
    } else {
      activeUpstream--;
    }
  }
}

const rateLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 120 });

const singleFlight = new Map<string, Promise<CacheResult>>();

serve(async (req) => {
  if (req.method === "OPTIONS") return optionsResponse();
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);

  try {
    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      return jsonResponse({ error: "Function is not configured" }, 500);
    }
    if (rateLimiter.isLimited(clientIp(req))) {
      return jsonResponse({ error: "Rate limit exceeded" }, 429);
    }

    const parsed = await readJsonBody(req);
    if (!parsed.ok) return parsed.response;
    const body = parsed.body;
    if (!isRecord(body)) return jsonResponse({ error: "Expected a JSON object" }, 400);

    const callerToken =
      typeof body.topscoreToken === "string" && body.topscoreToken.trim().length > 0
        ? body.topscoreToken.trim()
        : null;
    const bypassCache = body.bypassCache === true;

    let resolved = resolveResource(body.resource, body.params);
    if ("error" in resolved) return jsonResponse({ error: resolved.error }, 400);

    // Resolve `person_id: "me"` for user-scoped reads before building keys.
    if (resolved.params.person_id === "me") {
      if (!callerToken) return jsonResponse({ error: "Missing topscoreToken" }, 401);
      const caller = await resolveCaller(callerToken);
      if (!caller) return jsonResponse({ error: "Invalid TopScore token" }, 401);
      const rebuilt = resolveResource(body.resource, {
        ...(isRecord(body.params) ? body.params : {}),
        person_id: caller.personId,
      });
      if ("error" in rebuilt) return jsonResponse({ error: rebuilt.error }, 400);
      resolved = rebuilt;
    }

    const resource = resolved.resource;
    const paramsHash = canonicalParamsHash(resource, resolved.params);

    const runUpstream = async (
      token: string,
      etag: string | null,
      retries: number,
    ): Promise<FetchOutcome> => {
      const res = await withUpstreamSlot(() =>
        tsFetch(resolved.path, {
          token,
          etag,
          retries,
          timeoutMs: 8000,
          maxRetryWaitMs: 2500,
        })
      );
      if (res.status === 304) return { kind: "not_modified" };
      if (res.status === 200) {
        return { kind: "body", status: 200, body: res.body, etag: res.etag };
      }
      const upstreamStatus = res.status >= 400 ? res.status : 502;
      return {
        kind: "error",
        status: upstreamStatus,
        message: res.error ?? `Upstream returned ${res.status}`,
      };
    };

    // Live/today bypass: no cache read or write.
    if (bypassCache) {
      const token = callerToken ?? (resolved.userScoped ? null : await getAppToken());
      if (!token) {
        return jsonResponse(
          { error: resolved.userScoped ? "Missing topscoreToken" : "Upstream token unavailable" },
          401,
        );
      }
      const outcome = await runUpstream(token, null, 1);
      if (outcome.kind === "body") {
        return jsonResponse({
          status: outcome.status,
          body: outcome.body,
          source: "bypass",
          stale: false,
          fetchedAt: new Date().toISOString(),
        });
      }
      const status = outcome.kind === "error" ? outcome.status : 502;
      const message = outcome.kind === "error" ? outcome.message : "Empty upstream response";
      return jsonResponse({ error: message }, status >= 400 && status < 600 ? status : 502);
    }

    if (resolved.userScoped && !callerToken) {
      return jsonResponse({ error: "Missing topscoreToken" }, 401);
    }

    let tokenForCache: string | null = null;
    let cacheScopeSuffix = "";
    let appTokenUsed = false;

    if (resolved.userScoped) {
      tokenForCache = callerToken;
      cacheScopeSuffix = `:u:${await hashToken(callerToken as string)}`;
    } else {
      const appToken = await getAppToken();
      if (appToken) {
        tokenForCache = appToken;
        appTokenUsed = true;
      } else if (callerToken) {
        tokenForCache = callerToken;
        cacheScopeSuffix = `:u:${await hashToken(callerToken)}`;
      }
    }
    if (!tokenForCache) {
      return jsonResponse({ error: "Upstream token unavailable" }, 503);
    }

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
    const store = createSupabaseCacheStore(supabase);
    const cacheKey = cacheKeyFor(resolved, cacheScopeSuffix);

    const liveSensitive =
      resource === "person.games" || resource === "games.list" || resource === "game.show";

    // Single-flight work stays scoped to the cache key's token (the shared app
    // token, or the caller token for user-scoped reads). Caller-token fallback
    // happens outside the shared single-flight so one caller's fallback
    // response can never be handed to another caller waiting on the same key.
    const fetcher = async (etag: string | null): Promise<FetchOutcome> => {
      const outcome = await runUpstream(tokenForCache as string, etag, 2);
      // Live/today game data must never be served from or written to cache.
      if (liveSensitive && outcome.kind === "body" && bodyContainsLiveWindowGame(outcome.body)) {
        return { ...outcome, cacheable: false };
      }
      return outcome;
    };

    try {
      const result = await getOrFetch({
        key: cacheKey,
        resource,
        paramsHash,
        ttlMs: resolved.ttl.freshMs,
        staleMs: resolved.ttl.staleMs,
        store,
        fetcher,
        singleFlight,
        isRowUsable: liveSensitive
          ? (row) => !bodyContainsLiveWindowGame(row.body)
          : undefined,
      });
      return jsonResponse({
        status: result.status,
        body: result.body,
        source: result.source,
        stale: result.stale,
        fetchedAt: result.fetchedAt,
      });
    } catch (err) {
      if (err instanceof UpstreamError) {
        if (
          appTokenUsed &&
          (err.status === 401 || err.status === 403) &&
          callerToken
        ) {
          const fallback = await runUpstream(callerToken, null, 1);
          if (fallback.kind === "body") {
            return jsonResponse({
              status: fallback.status,
              body: fallback.body,
              source: "upstream",
              stale: false,
              fetchedAt: new Date().toISOString(),
            });
          }
          const fallbackStatus = fallback.kind === "error" ? fallback.status : 502;
          const message = fallback.kind === "error" ? fallback.message : "Empty upstream response";
          const mapped = fallbackStatus === 401 || fallbackStatus === 403 ? 502 : fallbackStatus;
          return jsonResponse({ error: message }, mapped >= 400 && mapped < 600 ? mapped : 502);
        }
        const status = err.status === 401 || err.status === 403 ? 502 : err.status;
        return jsonResponse({ error: err.message }, status >= 400 && status < 600 ? status : 502);
      }
      throw err;
    }
  } catch (err) {
    console.error("topscore-cache error:", err instanceof Error ? err.message : String(err));
    return jsonResponse({ error: "Internal server error" }, 500);
  }
});

export type { ResourceName };
