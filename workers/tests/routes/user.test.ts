import { describe, expect, it } from "vitest";
import { handleRegisterPushToken, handleUserPreferences } from "../../src/routes/user.ts";
import type { Env } from "../../src/types.ts";
import { createTestD1, jsonBody, jsonRequest, mockFetch, testContext } from "../helpers/d1.ts";

function envWith(db: ReturnType<typeof createTestD1>["db"]): Env {
  return { DB: db, TOPSCORE_BASE_URL: "https://ts.test" } as unknown as Env;
}

function mockPerson(people: Record<string, { person_id: number }>): void {
  mockFetch((url, init) => {
    if (url === "https://ts.test/api/persons/me") {
      const token = (new Headers(init?.headers).get("authorization") ?? "").replace(/^Bearer\s+/i, "");
      const person = people[token];
      return person ? jsonBody({ result: person }) : jsonBody({ error: "bad" }, 401);
    }
    return jsonBody({ result: [] });
  });
}

function req(path: string, body: unknown): Request {
  return jsonRequest(`https://api.test/v1/${path}`, body);
}

describe("register-push-token", () => {
  it("verifies token ownership, detaches the token from other accounts, and upserts", async () => {
    const { db } = createTestD1();
    const env = envWith(db);
    await db
      .prepare(
        "INSERT INTO user_push_tokens (id, topscore_person_id, push_token, updated_at) VALUES ('old', '99', 'ExponentPushToken[abc]', '2026-01-01T00:00:00Z')",
      )
      .run();
    mockPerson({ tok: { person_id: 7 } });

    const res = await handleRegisterPushToken(
      req("register-push-token", {
        action: "register",
        topscore_person_id: "7",
        topscore_token: "tok",
        push_token: "ExponentPushToken[abc]",
        platform: "ios",
        device_id: "dev-1",
      }),
      env,
      testContext(),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    const rows = await db
      .prepare("SELECT topscore_person_id, push_token, platform FROM user_push_tokens")
      .all<{ topscore_person_id: string; push_token: string; platform: string }>();
    expect(rows.results).toEqual([
      { topscore_person_id: "7", push_token: "ExponentPushToken[abc]", platform: "ios" },
    ]);
  });

  it("rejects mismatched tokens, invalid formats, and bad actions", async () => {
    const { db } = createTestD1();
    const env = envWith(db);
    mockPerson({ tok: { person_id: 7 } });
    const ctx = testContext();

    const mismatch = await handleRegisterPushToken(
      req("register-push-token", {
        action: "register",
        topscore_person_id: "8",
        topscore_token: "tok",
        push_token: "ExponentPushToken[abc]",
      }),
      env,
      ctx,
    );
    expect(mismatch.status).toBe(403);

    const invalidToken = await handleRegisterPushToken(
      req("register-push-token", {
        action: "register",
        topscore_person_id: "7",
        topscore_token: "tok",
        push_token: "bad-token",
      }),
      env,
      ctx,
    );
    expect(invalidToken.status).toBe(400);
    expect((await invalidToken.json()).error).toBe("Invalid push token format");

    const invalidAuth = await handleRegisterPushToken(
      req("register-push-token", {
        action: "register",
        topscore_person_id: "7",
        topscore_token: "bad",
        push_token: "ExponentPushToken[abc]",
      }),
      env,
      ctx,
    );
    expect(invalidAuth.status).toBe(401);

    const badAction = await handleRegisterPushToken(
      req("register-push-token", {
        action: "whatever",
        topscore_person_id: "7",
        topscore_token: "tok",
      }),
      env,
      ctx,
    );
    expect(badAction.status).toBe(400);
  });
});

describe("user-preferences", () => {
  it("upserts and merges preferences, returning booleans and parsed categories", async () => {
    const { db } = createTestD1();
    const env = envWith(db);
    mockPerson({ tok: { person_id: 7 } });
    const ctx = testContext();

    const empty = await handleUserPreferences(
      req("user-preferences", { action: "get", topscore_person_id: "7", topscore_token: "tok" }),
      env,
      ctx,
    );
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual({ data: null });

    const upsert = await handleUserPreferences(
      req("user-preferences", {
        action: "upsert",
        topscore_person_id: "7",
        topscore_token: "tok",
        preferences: { push_enabled: false, announcement_categories: ["league"] },
      }),
      env,
      ctx,
    );
    expect(upsert.status).toBe(200);
    let body = await upsert.json();
    expect(body.data.push_enabled).toBe(false);
    expect(body.data.announcements_enabled).toBe(true);
    expect(body.data.notification_timing).toBe("immediate");
    expect(body.data.announcement_categories).toEqual(["league"]);

    // Second partial upsert must keep previously stored values.
    const merge = await handleUserPreferences(
      req("user-preferences", {
        action: "upsert",
        topscore_person_id: "7",
        topscore_token: "tok",
        preferences: { notification_timing: "digest" },
      }),
      env,
      ctx,
    );
    body = await merge.json();
    expect(body.data.push_enabled).toBe(false);
    expect(body.data.notification_timing).toBe("digest");
    expect(body.data.announcement_categories).toEqual(["league"]);
  });

  it("validates payloads and deletes preferences", async () => {
    const { db } = createTestD1();
    const env = envWith(db);
    mockPerson({ tok: { person_id: 7 } });
    const ctx = testContext();

    const badTiming = await handleUserPreferences(
      req("user-preferences", {
        action: "upsert",
        topscore_person_id: "7",
        topscore_token: "tok",
        preferences: { notification_timing: "never" },
      }),
      env,
      ctx,
    );
    expect(badTiming.status).toBe(400);

    const badBoolean = await handleUserPreferences(
      req("user-preferences", {
        action: "upsert",
        topscore_person_id: "7",
        topscore_token: "tok",
        preferences: { push_enabled: "yes" },
      }),
      env,
      ctx,
    );
    expect(badBoolean.status).toBe(400);

    const badCategories = await handleUserPreferences(
      req("user-preferences", {
        action: "upsert",
        topscore_person_id: "7",
        topscore_token: "tok",
        preferences: { announcement_categories: ["x".repeat(51)] },
      }),
      env,
      ctx,
    );
    expect(badCategories.status).toBe(400);

    const deleted = await handleUserPreferences(
      req("user-preferences", { action: "delete", topscore_person_id: "7", topscore_token: "tok" }),
      env,
      ctx,
    );
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ message: "Preferences deleted" });
  });

  it("rate-limits user-preferences per cf-connecting-ip and ignores x-real-ip", async () => {
    const { db } = createTestD1();
    const env = envWith(db);
    for (let i = 0; i < 60; i++) {
      const res = await handleUserPreferences(
        jsonRequest(
          "https://api.test/v1/user-preferences",
          {},
          { "cf-connecting-ip": "203.0.113.9", "x-real-ip": `198.51.100.${i}` },
        ),
        env,
        testContext(),
      );
      expect(res.status).not.toBe(429);
    }
    const limited = await handleUserPreferences(
      jsonRequest(
        "https://api.test/v1/user-preferences",
        {},
        { "cf-connecting-ip": "203.0.113.9", "x-real-ip": "198.51.100.250" },
      ),
      env,
      testContext(),
    );
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBeTruthy();
  });
});
