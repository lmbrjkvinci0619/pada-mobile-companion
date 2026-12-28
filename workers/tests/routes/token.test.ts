import { beforeEach, describe, expect, it } from "vitest";
import { handleTopScoreToken } from "../../src/routes/token.ts";
import type { Env } from "../../src/types.ts";
import { createTestD1, jsonBody, mockFetch, testContext } from "../helpers/d1.ts";

const API_KEY = "test-api-key";

function env(db: Env["DB"], extra: Partial<Env> = {}): Env {
  return {
    DB: db,
    TOPSCORE_CLIENT_ID: "client-id",
    TOPSCORE_CLIENT_SECRET: "client-secret",
    TOPSCORE_OAUTH_URL: "https://ts.test/oauth",
    API_KEYS: JSON.stringify([API_KEY]),
    ...extra,
  } as unknown as Env;
}

let ipCounter = 0;
function req(body: unknown, headers: Record<string, string> = {}): Request {
  ipCounter++;
  return new Request("https://api.test/v1/topscore-token", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: API_KEY,
      "cf-connecting-ip": `10.4.0.${ipCounter}`,
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

describe("topscore-token broker", () => {
  let db: Env["DB"];

  beforeEach(() => {
    db = createTestD1().db;
    ipCounter = 0;
  });

  it("rejects missing or invalid API keys", async () => {
    const noKey = await handleTopScoreToken(
      req({ grant_type: "password", username: "u", password: "p" }, { apikey: "" }),
      env(db),
      testContext(),
    );
    expect(noKey.status).toBe(401);
    expect(await noKey.json()).toEqual({ error: "Unauthorized" });

    const wrongKey = await handleTopScoreToken(
      req({ grant_type: "password", username: "u", password: "p" }, { apikey: "nope" }),
      env(db),
      testContext(),
    );
    expect(wrongKey.status).toBe(401);

    const noKeysConfigured = await handleTopScoreToken(
      req({ grant_type: "password", username: "u", password: "p" }),
      env(db, { API_KEYS: "" }),
      testContext(),
    );
    expect(noKeysConfigured.status).toBe(401);
  });

  it("accepts the key via Authorization bearer and rejects the client_credentials grant", async () => {
    const res = await handleTopScoreToken(
      req(
        { grant_type: "client_credentials" },
        { apikey: "", authorization: `Bearer ${API_KEY}` },
      ),
      env(db),
      testContext(),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Unsupported grant_type" });
  });

  it("brokers password and refresh_token grants to the identity provider", async () => {
    const seen: Array<{ url: string; body: string }> = [];
    mockFetch(async (url, init) => {
      seen.push({ url, body: String(init?.body ?? "") });
      return jsonBody({ access_token: "at", refresh_token: "rt", expires_in: 3600 });
    });

    const password = await handleTopScoreToken(
      req({ grant_type: "password", username: "user@example.com", password: "pw" }),
      env(db),
      testContext(),
    );
    expect(password.status).toBe(200);
    expect(await password.json()).toEqual({ access_token: "at", refresh_token: "rt", expires_in: 3600 });
    expect(seen[0].url).toBe("https://ts.test/oauth");
    expect(seen[0].body).toContain("grant_type=password");
    expect(seen[0].body).toContain("client_id=client-id");
    expect(seen[0].body).toContain("username=user%40example.com");

    const refresh = await handleTopScoreToken(
      req({ grant_type: "refresh_token", refresh_token: "rt-1" }),
      env(db),
      testContext(),
    );
    expect(refresh.status).toBe(200);
    expect(seen[1].body).toContain("grant_type=refresh_token");
    expect(seen[1].body).toContain("refresh_token=rt-1");
  });

  it("whitelists OAuth response fields and drops internal blobs", async () => {
    mockFetch(async () =>
      jsonBody({
        access_token: "at",
        refresh_token: "rt",
        token_type: "Bearer",
        expires_in: 3600,
        scope: "read",
        id_token: "secret-id-token",
        profile: { email: "user@example.com", internal_id: "p-1" },
        user: { id: 42 },
      }),
    );

    const res = await handleTopScoreToken(
      req({ grant_type: "password", username: "user@example.com", password: "pw" }),
      env(db),
      testContext(),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      access_token: "at",
      refresh_token: "rt",
      token_type: "Bearer",
      expires_in: 3600,
      scope: "read",
    });
  });

  it("rejects oversized or invalid upstream bodies without leaking them", async () => {
    mockFetch(async () =>
      new Response(JSON.stringify({ access_token: "at", padding: "x".repeat(70 * 1024) }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const tooLarge = await handleTopScoreToken(
      req({ grant_type: "password", username: "big@example.com", password: "pw" }),
      env(db),
      testContext(),
    );
    expect(tooLarge.status).toBe(502);
    expect(await tooLarge.json()).toEqual({ error: "Invalid response from identity provider" });

    mockFetch(async () => new Response("<html>gateway</html>", { status: 200 }));
    const notJson = await handleTopScoreToken(
      req({ grant_type: "password", username: "html@example.com", password: "pw" }),
      env(db),
      testContext(),
    );
    expect(notJson.status).toBe(502);
  });

  it("validates payloads and missing provider configuration", async () => {
    const badPassword = await handleTopScoreToken(
      req({ grant_type: "password", username: "", password: "pw" }),
      env(db),
      testContext(),
    );
    expect(badPassword.status).toBe(400);

    const badRefresh = await handleTopScoreToken(
      req({ grant_type: "refresh_token" }),
      env(db),
      testContext(),
    );
    expect(badRefresh.status).toBe(400);

    const unconfigured = await handleTopScoreToken(
      req({ grant_type: "password", username: "u", password: "p" }),
      env(db, { TOPSCORE_CLIENT_ID: "", TOPSCORE_CLIENT_SECRET: "" }),
      testContext(),
    );
    expect(unconfigured.status).toBe(500);
    expect(unconfigured.headers.get("Cache-Control")).toBe("no-store");
  });

  it("returns upstream error responses and rate-limits repeated password failures per account", async () => {
    mockFetch(async () => jsonBody({ error: "invalid_grant", error_description: "bad" }, 400));
    const first = await handleTopScoreToken(
      req({ grant_type: "password", username: "u", password: "bad" }),
      env(db),
      testContext(),
    );
    expect(first.status).toBe(400);
    expect(await first.json()).toEqual({ error: "invalid_grant", error_description: "bad" });

    // Failures accumulate in D1, so rotating the source IP cannot reset the
    // per-account lockout, and a fresh Worker environment on the same DB sees it.
    let last: Response | null = null;
    for (let i = 0; i < 10; i++) {
      last = await handleTopScoreToken(
        req(
          { grant_type: "password", username: "u", password: "bad" },
          { "cf-connecting-ip": `10.9.0.${i}` },
        ),
        env(db),
        testContext(),
      );
    }
    expect(last?.status).toBe(429);
    expect(last?.headers.get("Retry-After")).toBeTruthy();
  });

  it("ignores spoofable x-real-ip headers and clears the account bucket on success", async () => {
    mockFetch(async () => jsonBody({ error: "invalid_grant" }, 400));
    for (let i = 0; i < 10; i++) {
      await handleTopScoreToken(
        req(
          { grant_type: "password", username: "spoof@example.com", password: "bad" },
          { "cf-connecting-ip": "203.0.113.10", "x-real-ip": `198.51.100.${i}` },
        ),
        env(db),
        testContext(),
      );
    }
    const limited = await handleTopScoreToken(
      req(
        { grant_type: "password", username: "spoof@example.com", password: "bad" },
        { "cf-connecting-ip": "203.0.113.10", "x-real-ip": "198.51.100.250" },
      ),
      env(db),
      testContext(),
    );
    expect(limited.status).toBe(429);

    // A successful login resets that account's failure counter. Use a fresh
    // account since the first one is now locked until its window expires.
    mockFetch(async () => jsonBody({ error: "invalid_grant" }, 400));
    for (let i = 0; i < 5; i++) {
      const failed = await handleTopScoreToken(
        req(
          { grant_type: "password", username: "reset@example.com", password: "bad" },
          { "cf-connecting-ip": "203.0.113.11" },
        ),
        env(db),
        testContext(),
      );
      expect(failed.status).toBe(400);
    }
    mockFetch(async () => jsonBody({ access_token: "fresh" }));
    const ok = await handleTopScoreToken(
      req(
        { grant_type: "password", username: "reset@example.com", password: "good" },
        { "cf-connecting-ip": "203.0.113.11" },
      ),
      env(db),
      testContext(),
    );
    expect(ok.status).toBe(200);
    expect(ok.headers.get("Cache-Control")).toBe("no-store");

    // Five more failures would have hit the cap of 10 if the success had not
    // cleared the account bucket.
    mockFetch(async () => jsonBody({ error: "invalid_grant" }, 400));
    let afterReset: Response | null = null;
    for (let i = 0; i < 5; i++) {
      afterReset = await handleTopScoreToken(
        req(
          { grant_type: "password", username: "reset@example.com", password: "bad" },
          { "cf-connecting-ip": "203.0.113.12" },
        ),
        env(db),
        testContext(),
      );
    }
    expect(afterReset?.status).toBe(400);
  });

  it("atomically caps concurrent password attempts per account", async () => {
    let upstreamCalls = 0;
    mockFetch(async () => {
      upstreamCalls++;
      return jsonBody({ error: "invalid_grant" }, 400);
    });

    const responses = await Promise.all(
      Array.from({ length: 15 }, (_, i) =>
        handleTopScoreToken(
          req(
            { grant_type: "password", username: "race@example.com", password: "bad" },
            { "cf-connecting-ip": `10.9.1.${i}` },
          ),
          env(db),
          testContext(),
        ),
      ),
    );
    const statuses = responses.map((response) => response.status);
    expect(upstreamCalls).toBe(10);
    expect(statuses.filter((status) => status === 400)).toHaveLength(10);
    expect(statuses.filter((status) => status === 429)).toHaveLength(5);
  });

  it("releases rate-limit increments on neutral outcomes and successful logins", async () => {
    mockFetch(async () => jsonBody({ error: "upstream unavailable" }, 503));
    for (let i = 0; i < 35; i++) {
      const res = await handleTopScoreToken(
        req(
          { grant_type: "password", username: "neutral@example.com", password: "pw" },
          { "cf-connecting-ip": "203.0.113.70" },
        ),
        env(db),
        testContext(),
      );
      expect(res.status).toBe(503);
    }
    const afterNeutral = await db
      .prepare(
        "SELECT bucket_key, count FROM rate_limits WHERE bucket_key IN ('account:neutral@example.com', 'token-password:203.0.113.70')",
      )
      .all<{ bucket_key: string; count: number }>();
    expect(afterNeutral.results.every((row) => row.count === 0)).toBe(true);

    mockFetch(async () => jsonBody({ access_token: "fresh" }));
    for (let i = 0; i < 35; i++) {
      const res = await handleTopScoreToken(
        req(
          { grant_type: "password", username: "success@example.com", password: "pw" },
          { "cf-connecting-ip": "203.0.113.71" },
        ),
        env(db),
        testContext(),
      );
      expect(res.status).toBe(200);
    }
    const afterSuccess = await db
      .prepare(
        "SELECT bucket_key, count FROM rate_limits WHERE bucket_key IN ('account:success@example.com', 'token-password:203.0.113.71')",
      )
      .all<{ bucket_key: string; count: number }>();
    expect(afterSuccess.results.every((row) => row.count === 0)).toBe(true);
  });

  it("limits refresh-token calls per client IP across environments", async () => {
    mockFetch(async () => jsonBody({ access_token: "at" }));
    let last: Response | null = null;
    for (let i = 0; i < 61; i++) {
      last = await handleTopScoreToken(
        req(
          { grant_type: "refresh_token", refresh_token: "rt" },
          { "cf-connecting-ip": "203.0.113.50" },
        ),
        env(db),
        testContext(),
      );
    }
    expect(last?.status).toBe(429);
  });
});
