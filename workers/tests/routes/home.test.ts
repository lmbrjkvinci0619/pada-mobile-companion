import { describe, expect, it } from "vitest";
import { handleHomeBootstrap, parseRange } from "../../src/routes/home.ts";
import { resetAppTokenForTests } from "../../src/shared/topscore.ts";
import type { Env } from "../../src/types.ts";
import { createTestD1, jsonBody, jsonRequest, mockFetch, testContext } from "../helpers/d1.ts";

let ipCounter = 0;
function req(body: unknown): Request {
  ipCounter++;
  return jsonRequest("https://api.test/v1/home-bootstrap", body, { "cf-connecting-ip": `10.3.0.${ipCounter}` });
}

function envWith(db: ReturnType<typeof createTestD1>["db"]): Env {
  return {
    DB: db,
    TOPSCORE_CLIENT_ID: "cid",
    TOPSCORE_CLIENT_SECRET: "csecret",
    TOPSCORE_BASE_URL: "https://ts.test",
    TOPSCORE_OAUTH_URL: "https://ts.test/oauth",
  } as unknown as Env;
}

describe("parseRange", () => {
  it("accepts real calendar ranges and rejects malformed or reversed ones", () => {
    expect(parseRange({ from: "2026-01-01", to: "2026-06-01" })).toEqual({ from: "2026-01-01", to: "2026-06-01" });
    expect(parseRange({ from: "2026-02-30", to: "2026-03-01" })).toBeNull();
    expect(parseRange({ from: "2026-06-01", to: "2026-01-01" })).toBeNull();
    expect(parseRange({ from: "2024-01-01", to: "2026-01-01" })).toBeNull();
    expect(parseRange({ from: "2026-1-1", to: "2026-02-01" })).toBeNull();
    expect(parseRange(null)).toBeNull();
  });
});

describe("home-bootstrap route", () => {
  it("aggregates announcements, teams, events and games and caches the payload", async () => {
    resetAppTokenForTests();
    const { db } = createTestD1();
    const env = envWith(db);
    const appToken = `x.${btoa(JSON.stringify({ exp: 4_000_000_000 })).replace(/=+$/, "")}.y`;

    let eventFetches = 0;
    let teamFetches = 0;
    let gameFetches = 0;
    mockFetch(async (url) => {
      const parsed = new URL(url);
      if (url === "https://ts.test/oauth") return jsonBody({ access_token: appToken });
      if (parsed.pathname === "/api/persons/me") return jsonBody({ result: [{ person_id: 42 }] });
      if (parsed.pathname === "/api/events") {
        eventFetches++;
        if (parsed.searchParams.get("start") === "current") {
          return jsonBody({
            result: [{ id: 100, name: "Spring League", start_date: "2026-03-01", status: "scheduled" }],
            count: 1,
          });
        }
        return jsonBody({ result: [], count: 0 });
      }
      if (parsed.pathname === "/api/teams") {
        teamFetches++;
        if (parsed.searchParams.get("person_id") === "42" && parsed.searchParams.get("per_page") === "100") {
          // Both audience resolution and the home teams section call this URL.
          return jsonBody({ result: [{ id: 5, name: "Fireflies", topscore_id: "5" }], count: 1 });
        }
        return jsonBody({ result: [], count: 0 });
      }
      if (parsed.pathname === "/api/games") {
        gameFetches++;
        return jsonBody({
          result: [
            {
              id: 900,
              status: "scheduled",
              start_date: "2025-01-01T12:00:00Z",
              startDate: "2025-01-01T12:00:00Z",
              home_team_name: "A",
              away_team_name: "B",
            },
          ],
          count: 1,
        });
      }
      return jsonBody({ result: [] });
    });

    const range = { from: "2025-01-01", to: "2025-12-31" };
    const res = await handleHomeBootstrap(
      req({ topscoreToken: "user-token", range }),
      env,
      testContext(),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.personId).toBe("42");
    expect(body.range).toEqual(range);
    expect(body.announcements.data).toEqual([]);
    expect(body.teams.data).toHaveLength(1);
    expect(body.events.data).toHaveLength(1);
    expect(body.games).toHaveLength(1);
    expect(body.live).toBe(false);
    expect(body.partialErrors).toBeUndefined();
    expect("nextGame" in body).toBe(false);
    expect("upcomingGames" in body).toBe(false);
    expect("recentGames" in body).toBe(false);
    expect(body.source).toBe("upstream");

    const cached = await db
      .prepare("SELECT cache_key, resource FROM topscore_cache WHERE cache_key LIKE 'home.bootstrap:%'")
      .all<{ cache_key: string; resource: string }>();
    expect(cached.results).toEqual([
      { cache_key: "home.bootstrap:42:2025-01-01:2025-12-31", resource: "home.bootstrap" },
    ]);

    const countsBefore = { eventFetches, teamFetches, gameFetches };
    const second = await handleHomeBootstrap(
      req({ topscoreToken: "user-token", range }),
      env,
      testContext(),
    );
    const secondBody = await second.json();
    expect(secondBody.source).toBe("fresh");
    expect(secondBody.stale).toBe(false);
    expect(eventFetches).toBe(countsBefore.eventFetches);
    expect(teamFetches).toBe(countsBefore.teamFetches);
    expect(gameFetches).toBe(countsBefore.gameFetches);
  });

  it("does not cache payloads containing live-window games", async () => {
    resetAppTokenForTests();
    const { db } = createTestD1();
    const env = envWith(db);
    mockFetch(async (url) => {
      const parsed = new URL(url);
      if (url === "https://ts.test/oauth") return jsonBody({ access_token: "x.e30.y" });
      if (parsed.pathname === "/api/persons/me") return jsonBody({ result: { person_id: 42 } });
      if (parsed.pathname === "/api/events") return jsonBody({ result: [], count: 0 });
      if (parsed.pathname === "/api/teams") return jsonBody({ result: [], count: 0 });
      if (parsed.pathname === "/api/games") {
        return jsonBody({
          result: [
            {
              id: 901,
              status: "in_progress",
              start_date: new Date().toISOString(),
              startDate: new Date().toISOString(),
            },
          ],
          count: 1,
        });
      }
      return jsonBody({ result: [] });
    });

    const res = await handleHomeBootstrap(
      req({ topscoreToken: "user-token" }),
      env,
      testContext(),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.live).toBe(true);
    const rows = await db
      .prepare("SELECT COUNT(*) AS n FROM topscore_cache WHERE cache_key LIKE 'home.bootstrap:%'")
      .first<{ n: number }>();
    expect(rows?.n).toBe(0);
  });

  it("maps upstream outages to retryable statuses instead of invalid token", async () => {
    const { db } = createTestD1();
    const env = envWith(db);
    mockFetch(async () => jsonBody({ error: "down" }, 500));
    const outage = await handleHomeBootstrap(
      req({ topscoreToken: "user-token" }),
      env,
      testContext(),
    );
    expect(outage.status).toBe(502);
    expect((await outage.json()).error).not.toBe("Invalid TopScore token");

    mockFetch(async () => jsonBody({ error: "slow down" }, 429));
    const limited = await handleHomeBootstrap(
      req({ topscoreToken: "user-token" }),
      env,
      testContext(),
    );
    expect(limited.status).toBe(503);

    mockFetch(async () => {
      throw new Error("network down");
    });
    const network = await handleHomeBootstrap(
      req({ topscoreToken: "user-token" }),
      env,
      testContext(),
    );
    expect(network.status).toBe(504);
  });

  it("reports incomplete game fetches as partial and does not cache them", async () => {
    resetAppTokenForTests();
    const { db } = createTestD1();
    const env = envWith(db);
    mockFetch(async (url) => {
      const parsed = new URL(url);
      if (url === "https://ts.test/oauth") return jsonBody({ access_token: "x.e30.y" });
      if (parsed.pathname === "/api/persons/me") return jsonBody({ result: { person_id: 42 } });
      if (parsed.pathname === "/api/events") return jsonBody({ result: [], count: 0 });
      if (parsed.pathname === "/api/teams") return jsonBody({ result: [], count: 0 });
      if (parsed.pathname === "/api/games") return jsonBody({ error: "down" }, 503);
      return jsonBody({ result: [] });
    });

    const res = await handleHomeBootstrap(
      req({ topscoreToken: "user-token" }),
      env,
      testContext(),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.games).toBeNull();
    expect(body.partialErrors).toEqual(["games"]);
    const row = await db
      .prepare("SELECT COUNT(*) AS n FROM topscore_cache WHERE cache_key LIKE 'home.bootstrap:%'")
      .first<{ n: number }>();
    expect(row?.n).toBe(0);
  });

  it("sets stale_until to fetched_at plus fresh and stale windows", async () => {
    resetAppTokenForTests();
    const { db } = createTestD1();
    const env = envWith(db);
    mockFetch(async (url) => {
      const parsed = new URL(url);
      if (url === "https://ts.test/oauth") return jsonBody({ access_token: "x.e30.y" });
      if (parsed.pathname === "/api/persons/me") return jsonBody({ result: { person_id: 42 } });
      if (parsed.pathname === "/api/events") return jsonBody({ result: [], count: 0 });
      if (parsed.pathname === "/api/teams") return jsonBody({ result: [], count: 0 });
      if (parsed.pathname === "/api/games") return jsonBody({ result: [], count: 0 });
      return jsonBody({ result: [] });
    });

    const res = await handleHomeBootstrap(
      req({ topscoreToken: "user-token" }),
      env,
      testContext(),
    );
    expect(res.status).toBe(200);
    const row = await db
      .prepare(
        "SELECT fetched_at, fresh_until, stale_until FROM topscore_cache WHERE cache_key LIKE 'home.bootstrap:%'",
      )
      .first<{ fetched_at: string; fresh_until: string; stale_until: string }>();
    const fetched = Date.parse(row!.fetched_at);
    expect(Date.parse(row!.fresh_until) - fetched).toBe(45_000);
    expect(Date.parse(row!.stale_until) - fetched).toBe(45_000 + 10 * 60_000);
  });

  it("validates the token and range", async () => {
    const { db } = createTestD1();
    const env = envWith(db);
    mockFetch(async (url) => {
      if (url === "https://ts.test/api/persons/me") return jsonBody({ error: "bad" }, 401);
      return jsonBody({ result: [] });
    });

    const missing = await handleHomeBootstrap(req({}), env, testContext());
    expect(missing.status).toBe(400);
    expect(await missing.json()).toEqual({ error: "Missing topscoreToken" });

    const invalid = await handleHomeBootstrap(req({ topscoreToken: "bad" }), env, testContext());
    expect(invalid.status).toBe(401);
    expect(await invalid.json()).toEqual({ error: "Invalid TopScore token" });

    mockFetch(async (url) => {
      if (url === "https://ts.test/api/persons/me") return jsonBody({ result: { person_id: 42 } });
      return jsonBody({ result: [] });
    });
    const badRange = await handleHomeBootstrap(
      req({ topscoreToken: "tok", range: { from: "2026-02-30", to: "2026-03-01" } }),
      env,
      testContext(),
    );
    expect(badRange.status).toBe(400);
    expect(await badRange.json()).toEqual({ error: "Invalid range" });
  });
});
