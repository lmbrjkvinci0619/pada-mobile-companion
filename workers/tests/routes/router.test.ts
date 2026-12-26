import { describe, expect, it } from "vitest";
import { handleFetch } from "../../src/index.ts";
import type { Env } from "../../src/types.ts";
import { createTestD1, jsonRequest, testContext } from "../helpers/d1.ts";

const API_KEY = "test-api-key";

function env(): Env {
  const { db } = createTestD1();
  return { DB: db, API_KEYS: JSON.stringify([API_KEY]) } as unknown as Env;
}

function apiRequest(url: string, body: unknown, headers: Record<string, string> = {}): Request {
  return jsonRequest(url, body, { apikey: API_KEY, ...headers });
}

describe("Worker router", () => {
  it("serves health checks and CORS preflight without an API key", async () => {
    const res = await handleFetch(new Request("https://api.test/health"), env(), testContext());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, service: "pada-api" });

    const root = await handleFetch(new Request("https://api.test/"), env(), testContext());
    expect(root.status).toBe(200);

    const options = await handleFetch(
      new Request("https://api.test/v1/home-bootstrap", { method: "OPTIONS" }),
      env(),
      testContext(),
    );
    expect(options.status).toBe(200);
    expect(options.headers.get("Access-Control-Allow-Origin")).toBeTruthy();

    const healthPost = await handleFetch(
      new Request("https://api.test/health", { method: "POST" }),
      env(),
      testContext(),
    );
    expect(healthPost.status).toBe(405);
  });

  it("requires a valid API key for /v1 routes and fails closed when none are configured", async () => {
    const missing = await handleFetch(
      jsonRequest("https://api.test/v1/feedback", { category: "other" }),
      env(),
      testContext(),
    );
    expect(missing.status).toBe(401);

    const wrong = await handleFetch(
      jsonRequest("https://api.test/v1/feedback", { category: "other" }, { apikey: "wrong" }),
      env(),
      testContext(),
    );
    expect(wrong.status).toBe(401);

    const unconfigured = await handleFetch(
      jsonRequest("https://api.test/v1/feedback", { category: "other" }, { apikey: API_KEY }),
      { DB: env().DB } as unknown as Env,
      testContext(),
    );
    expect(unconfigured.status).toBe(401);

    const bearer = await handleFetch(
      jsonRequest(
        "https://api.test/v1/feedback",
        { category: "other", subject: "s", description: "d" },
        { apikey: "", authorization: `Bearer ${API_KEY}` },
      ),
      env(),
      testContext(),
    );
    expect(bearer.status).toBe(400);
  });

  it("lets self-authenticated routes enforce their own credentials", async () => {
    // sync-team-members bypasses the central API-key gate and reaches its own
    // handler validation (400 Missing topscoreToken) instead of a 401.
    const res = await handleFetch(
      jsonRequest("https://api.test/v1/sync-team-members", { topscoreToken: "" }),
      env(),
      testContext(),
    );
    expect(res.status).toBe(400);
  });

  it("returns JSON 404 for unknown routes", async () => {
    const res = await handleFetch(
      new Request("https://api.test/v1/nope", {
        method: "POST",
        headers: { apikey: API_KEY },
      }),
      env(),
      testContext(),
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Not found" });

    const proto = await handleFetch(
      new Request("https://api.test/v1/__proto__", {
        method: "POST",
        headers: { apikey: API_KEY },
      }),
      env(),
      testContext(),
    );
    expect(proto.status).toBe(404);

    const outside = await handleFetch(new Request("https://api.test/other"), env(), testContext());
    expect(outside.status).toBe(404);
  });

  it("converts handler exceptions into a 500 JSON error", async () => {
    const { ROUTES } = await import("../../src/index.ts");
    ROUTES["test-throw"] = async () => {
      throw new Error("boom");
    };
    try {
      const res = await handleFetch(
        apiRequest("https://api.test/v1/test-throw", {}),
        env(),
        testContext(),
      );
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: "Internal server error" });
    } finally {
      delete ROUTES["test-throw"];
    }
  });

  it("dispatches routes with handler-level validation", async () => {
    const res = await handleFetch(
      apiRequest("https://api.test/v1/feedback", { category: "other", subject: "s", description: "d" }),
      env(),
      testContext(),
    );
    expect(res.status).toBe(400);
  });
});
