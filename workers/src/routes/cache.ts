// Read-through stale-while-revalidate cache for allowlisted TopScore GETs.
// Never a free-form proxy: `{ resource, params }` must match the allowlist in
// `shared/topscore.ts`, which also owns the TTL table.
//
// `bypassCache: true` skips the cache entirely (live/today games, attendance).
// Live-sensitive resources never serve from or write to cache when the body
// contains a game in the live window. If the shared app token is rejected the
// request falls back to the caller token without writing to the shared key.

import type { Env, ExecutionContext } from "../types.ts";
import { isRecord, jsonResponse, optionsResponse } from "../shared/cors.ts";
import { enforceRateLimit, readJsonBody } from "../shared/http.ts";
import { configureRuntime } from "../shared/runtime.ts";
import {
  bodyContainsLiveWindowGame,
  cacheKeyFor,
  callerFailureResponse,
  canonicalParamsHash,
  getAppToken,
  hashToken,
  resolveCaller,
  resolveResource,
  tsFetch,
} from "../shared/topscore.ts";
import {
  createD1CacheStore,
  getOrFetch,
  UpstreamError,
  type CacheResult,
  type FetchOutcome,
} from "../shared/cache.ts";

const MAX_UPSTREAM_CONCURRENCY = 4;
let activeUpstream = 0;
const waiters: Array<() => void> = [];

async function withUpstreamSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (activeUpstream >= MAX_UPSTREAM_CONCURRENCY) {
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

const singleFlight = new Map<string, Promise<CacheResult>>();

export async function handleTopScoreCache(
  req: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  configureRuntime(env);
  if (req.method === "OPTIONS") return optionsResponse();
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);

  const limited = await enforceRateLimit(env.DB, req, "topscore-cache", 120, 60_000);
  if (limited) return limited;

  try {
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

    if (resolved.params.person_id === "me") {
      if (!callerToken) return jsonResponse({ error: "Missing topscoreToken" }, 401);
      const caller = await resolveCaller(callerToken);
      if (!caller.ok) return callerFailureResponse(caller);
      const rebuilt = resolveResource(body.resource, {
        ...(isRecord(body.params) ? body.params : {}),
        person_id: caller.person.personId,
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
        }),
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

    const store = createD1CacheStore(env.DB);
    const cacheKey = cacheKeyFor(resolved, cacheScopeSuffix);
    const liveSensitive =
      resource === "person.games" || resource === "games.list" || resource === "game.show";

    const fetcher = async (etag: string | null): Promise<FetchOutcome> => {
      const outcome = await runUpstream(tokenForCache as string, etag, 2);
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
        waitUntil: (promise) => ctx.waitUntil(promise),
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
        if (appTokenUsed && (err.status === 401 || err.status === 403) && callerToken) {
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
}
