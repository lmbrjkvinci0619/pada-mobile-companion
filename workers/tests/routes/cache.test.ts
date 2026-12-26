import { beforeEach, describe, expect, it } from "vitest";
import { handleTopScoreCache } from "../../src/routes/cache.ts";
import { resetAppTokenForTests } from "../../src/shared/topscore.ts";
import type { Env } from "../../src/types.ts";
import { createTestD1, jsonBody, jsonRequest, mockFetch, testContext } from "../helpers/d1.ts";

let ipCounter = 0;
function req(body: unknown): Request {
  ipCounter++;
  return jsonRequest("https://api.test/v1/topscore-cache", body, { "cf-connecting-ip": `10.2.0.${ipCounter}` });
}

const APP_TOKEN = `x.${btoa(JSON.stringify({ exp: 4_000_000_000 })).replace(/=+$/, "")}.y`;

function envWith(db: ReturnType<typeof createTestD1>["db"]): Env {
  return {
    DB: db,
    TOPSCORE_CLIENT_ID: "cid",
    TOPSCORE_CLIENT_SECRET: "csecret",
    TOPSCORE_BASE_URL: "https://ts.test",
    TOPSCORE_OAUTH_URL: "https://ts.test/oauth",
  } as unknown as Env;
}

describe("topscore-cache route", () => {
  beforeEach(() => {
    resetAppTokenForTests();
    ipCounter = 0;
  });

  it("rejects unknown resources, unknown params and unsupported params", async () => {
    const { db } = createTestD1();
    const env = envWith(db);
    const ctx = testContext();

    const unknown = await handleTopScoreCache(req({ resource: "free.proxy", params: {} }), env, ctx);
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toEqual({ error: "Unknown resource" });

    const extra = await handleTopScoreCache(req({ resource: "events.list", params: { evil: "1" } }), env, ctx);
    expect(extra.status).toBe(400);
    expect(await extra.json()).toEqual({ error: "Unknown param: evil" });

    const home = await handleTopScoreCache(req({ resource: "home.bootstrap", params: {} }), env, ctx);
    expect(home.status).toBe(400);
  });

  it("requires a caller token for user-scoped resources and resolves person_id=me", async () => {
    const { db } = createTestD1();
    const env = envWith(db);
    const ctx = testContext();

    const missing = await handleTopScoreCache(
      req({ resource: "teams.list", params: { person_id: "42" } }),
      env,
      ctx,
    );
    expect(missing.status).toBe(401);
    expect(await missing.json()).toEqual({ error: "Missing topscoreToken" });

    const seen: string[] = [];
    mockFetch((url) => {
      seen.push(url);
      if (url.includes("/api/persons/me")) return jsonBody({ result: { person_id: 42 } });
      if (url.includes("/api/teams")) return jsonBody({ result: [{ id: 7 }] });
      return jsonBody({}, 404);
    });
    const me = await handleTopScoreCache(
      req({ resource: "teams.list", params: { person_id: "me" }, topscoreToken: "caller-token" }),
      env,
      ctx,
    );
    expect(me.status).toBe(200);
    const body = await me.json();
    expect(body.source).toBe("upstream");
    expect(body.body.result).toEqual([{ id: 7 }]);
    expect(seen.some((u) => u.includes("/api/teams?") && u.includes("person_id=42"))).toBe(true);
  });

  it("caches shared resources with the app token and serves fresh hits", async () => {
    const { db } = createTestD1();
    const env = envWith(db);
    let upstreamCalls = 0;
    let oauthCalls = 0;
    mockFetch(async (url, init) => {
      if (url === "https://ts.test/oauth") {
        oauthCalls++;
        return jsonBody({ access_token: APP_TOKEN });
      }
      if (url.startsWith("https://ts.test/api/events")) {
        upstreamCalls++;
        expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${APP_TOKEN}`);
        return new Response(JSON.stringify({ result: [{ id: 1 }] }), {
          status: 200,
          headers: { "Content-Type": "application/json", ETag: '"e1"' },
        });
      }
      return jsonBody({}, 404);
    });

    const first = await handleTopScoreCache(
      req({ resource: "events.list", params: { page: 1, per_page: 20 } }),
      env,
      testContext(),
    );
    expect(first.status).toBe(200);
    const firstBody = await first.json();
    expect(firstBody.source).toBe("upstream");
    expect(firstBody.stale).toBe(false);

    const second = await handleTopScoreCache(
      req({ resource: "events.list", params: { page: 1, per_page: 20 } }),
      env,
      testContext(),
    );
    const secondBody = await second.json();
    expect(secondBody.source).toBe("fresh");
    expect(secondBody.body).toEqual({ result: [{ id: 1 }] });
    expect(upstreamCalls).toBe(1);
    expect(oauthCalls).toBe(1);
  });

  it("bypasses the cache when requested and returns source=bypass", async () => {
    const { db } = createTestD1();
    mockFetch(async (url) => {
      if (url === "https://ts.test/oauth") return jsonBody({ access_token: APP_TOKEN });
      return jsonBody({ result: [{ id: 9 }] });
    });
    const env = envWith(db);
    const res = await handleTopScoreCache(
      req({ resource: "events.list", params: {}, bypassCache: true }),
      env,
      testContext(),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.source).toBe("bypass");
    const rows = await db.prepare("SELECT COUNT(*) AS n FROM topscore_cache").first<{ n: number }>();
    expect(rows?.n).toBe(0);
  });

  it("never caches live-window game responses", async () => {
    const { db } = createTestD1();
    const env = envWith(db);
    let calls = 0;
    const liveGame = {
      id: 5,
      status: "in_progress",
      start_date: new Date().toISOString(),
    };
    mockFetch(async (url) => {
      if (url === "https://ts.test/oauth") return jsonBody({ access_token: APP_TOKEN });
      calls++;
      return jsonBody({ result: [liveGame] });
    });

    const first = await handleTopScoreCache(
      req({ resource: "games.list", params: { person_id: "42" }, topscoreToken: "user-token" }),
      env,
      testContext(),
    );
    expect(first.status).toBe(200);
    expect((await first.json()).source).toBe("upstream");

    const second = await handleTopScoreCache(
      req({ resource: "games.list", params: { person_id: "42" }, topscoreToken: "user-token" }),
      env,
      testContext(),
    );
    expect((await second.json()).source).toBe("upstream");
    expect(calls).toBe(2);
    const rows = await db.prepare("SELECT COUNT(*) AS n FROM topscore_cache").first<{ n: number }>();
    expect(rows?.n).toBe(0);
  });

  it("falls back to the caller token when the app token is rejected", async () => {
    const { db } = createTestD1();
    const env = envWith(db);
    mockFetch(async (url, init) => {
      if (url === "https://ts.test/oauth") return jsonBody({ access_token: APP_TOKEN });
      const auth = new Headers(init?.headers).get("authorization");
      if (auth === `Bearer ${APP_TOKEN}`) return jsonBody({ error: "nope" }, 401);
      return jsonBody({ result: [{ id: 3 }] });
    });

    const res = await handleTopScoreCache(
      req({ resource: "events.list", params: {}, topscoreToken: "caller-token" }),
      env,
      testContext(),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.source).toBe("upstream");
    expect(body.body.result).toEqual([{ id: 3 }]);
    const rows = await db.prepare("SELECT COUNT(*) AS n FROM topscore_cache").first<{ n: number }>();
    expect(rows?.n).toBe(0);
  });
});
