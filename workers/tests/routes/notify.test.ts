import { beforeEach, describe, expect, it } from "vitest";
import {
  drainPendingPushJobs,
  handleNotifyUrgentAnnouncement,
  notifyUrgent,
  processPushJob,
} from "../../src/routes/notify.ts";
import { configureRuntime } from "../../src/shared/runtime.ts";
import { resetAppTokenForTests } from "../../src/shared/topscore.ts";
import type { Env } from "../../src/types.ts";
import { createTestD1, jsonBody, jsonRequest, mockFetch, testContext } from "../helpers/d1.ts";

function envWith(db: ReturnType<typeof createTestD1>["db"], extra: Partial<Env> = {}): Env {
  return {
    DB: db,
    NOTIFY_FUNCTION_SECRET: "notify-secret",
    SERVICE_SECRET: "svc-secret",
    ...extra,
  } as unknown as Env;
}

function req(body: unknown, headers: Record<string, string> = {}): Request {
  return jsonRequest("https://api.test/v1/notify-urgent-announcement", body, headers);
}

async function seedAnnouncement(
  db: ReturnType<typeof createTestD1>["db"],
  overrides: {
    isUrgent?: number;
    type?: string;
    targetType?: string;
    targetId?: string;
    expiresAt?: string | null;
  } = {},
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO announcements
        (id, author_id, author_name, author_role, announcement_type, target_type, target_id, title, content, is_urgent, expires_at)
       VALUES ('a1', '1', 'Admin', 'admin', ?, ?, ?, 'Title', 'Body', ?, ?)`,
    )
    .bind(
      overrides.type ?? "league_longterm",
      overrides.targetType ?? "league",
      overrides.targetId ?? "league-1",
      overrides.isUrgent ?? 0,
      overrides.expiresAt ?? null,
    )
    .run();
}

async function seedPushToken(
  db: ReturnType<typeof createTestD1>["db"],
  personId: string,
  pushToken: string,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO user_push_tokens (id, topscore_person_id, push_token, platform, updated_at)
       VALUES (?, ?, ?, 'ios', ?)`,
    )
    .bind(`tok-${personId}-${pushToken}`, personId, pushToken, new Date().toISOString())
    .run();
}

describe("notify-urgent-announcement", () => {
  beforeEach(() => {
    resetAppTokenForTests();
  });

  it("requires the notify secret or service bearer token", async () => {
    const { db } = createTestD1();
    const env = envWith(db);

    const anonymous = await handleNotifyUrgentAnnouncement(req({ announcement_id: "a1" }), env, testContext());
    expect(anonymous.status).toBe(401);
    expect(await anonymous.json()).toEqual({ error: "Unauthorized" });

    const wrong = await handleNotifyUrgentAnnouncement(
      req({ announcement_id: "a1" }, { "x-notify-secret": "nope" }),
      env,
      testContext(),
    );
    expect(wrong.status).toBe(401);
  });

  it("validates the payload and missing announcements", async () => {
    const { db } = createTestD1();
    const env = envWith(db);

    const noId = await handleNotifyUrgentAnnouncement(
      req({}, { "x-notify-secret": "notify-secret" }),
      env,
      testContext(),
    );
    expect(noId.status).toBe(400);
    expect(await noId.json()).toEqual({ error: "No announcement id found in payload" });

    const notFound = await handleNotifyUrgentAnnouncement(
      req({ announcement_id: "missing" }, { authorization: "Bearer svc-secret" }),
      env,
      testContext(),
    );
    expect(notFound.status).toBe(404);
    expect(await notFound.json()).toEqual({ error: "Announcement not found" });
  });

  it("sends nothing for non-urgent announcements", async () => {
    const { db } = createTestD1();
    const env = envWith(db);
    await seedAnnouncement(db);

    const res = await handleNotifyUrgentAnnouncement(
      req({ record: { id: "a1" } }, { "x-notify-secret": "notify-secret" }),
      env,
      testContext(),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ message: "Not urgent, no push sent", notified: 0 });
  });

  it("sends nothing for expired urgent announcements", async () => {
    const { db } = createTestD1();
    const env = envWith(db, { EXPO_ACCESS_TOKEN: "expo-token" });
    configureRuntime(env);
    await seedAnnouncement(db, {
      isUrgent: 1,
      targetType: "league",
      targetId: "pada-global",
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    });
    await seedPushToken(db, "8", "ExponentPushToken[abc]");
    let expoRequests = 0;
    mockFetch(async () => {
      expoRequests++;
      return jsonBody({ data: [{ status: "ok" }] });
    });

    const res = await handleNotifyUrgentAnnouncement(
      req({ announcement_id: "a1" }, { "x-notify-secret": "notify-secret" }),
      env,
      testContext(),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ message: "Announcement expired, no push sent", notified: 0 });
    expect(expoRequests).toBe(0);
    const job = await db
      .prepare("SELECT id FROM push_delivery_jobs WHERE id = 'a1'")
      .first<{ id: string }>();
    expect(job).toBeNull();
  });

  it("stops a pending job when the announcement expires or is no longer urgent", async () => {
    const { db } = createTestD1();
    const env = envWith(db, { EXPO_ACCESS_TOKEN: "expo-token" });
    configureRuntime(env);
    await seedAnnouncement(db, { isUrgent: 1, targetType: "league", targetId: "pada-global" });
    await seedPushToken(db, "8", "ExponentPushToken[abc]");
    await db
      .prepare(
        `INSERT INTO push_delivery_jobs (id, announcement_id, status, recipient_ids_json)
         VALUES ('a1', 'a1', 'pending', '["8"]')`,
      )
      .run();
    await db
      .prepare("UPDATE announcements SET is_urgent = 0 WHERE id = 'a1'")
      .run();
    let expoRequests = 0;
    mockFetch(async () => {
      expoRequests++;
      return jsonBody({ data: [{ status: "ok" }] });
    });

    const result = await processPushJob(db, "a1", { maxDurationMs: 5_000 });
    expect(result).toMatchObject({ claimed: true, done: true, notified: 0, jobStatus: "done" });
    expect(expoRequests).toBe(0);
    const job = await db
      .prepare("SELECT status, notified FROM push_delivery_jobs WHERE id = 'a1'")
      .first<{ status: string; notified: number }>();
    expect(job).toEqual({ status: "done", notified: 0 });
  });

  it("resolves division recipients with embedded Divisions and sends Expo pushes", async () => {
    const { db } = createTestD1();
    const env = envWith(db, {
      EXPO_ACCESS_TOKEN: "expo-token",
      TOPSCORE_CLIENT_ID: "cid",
      TOPSCORE_CLIENT_SECRET: "csecret",
      TOPSCORE_BASE_URL: "https://ts.test",
      TOPSCORE_OAUTH_URL: "https://ts.test/oauth",
    });
    await seedAnnouncement(db, { isUrgent: 1, targetType: "division", targetId: "Open" });
    await seedPushToken(db, "7", "ExponentPushToken[abc]");

    const seenUrls: string[] = [];
    const expoBodies: Array<Array<Record<string, unknown>>> = [];
    mockFetch(async (url, init) => {
      const parsed = new URL(url);
      seenUrls.push(url);
      if (url === "https://ts.test/oauth") return jsonBody({ access_token: "app-token" });
      if (parsed.pathname === "/api/events") {
        return jsonBody({ result: [{ id: 55, Divisions: [{ name: "Open" }] }] });
      }
      if (parsed.pathname === "/api/registrations") {
        if (parsed.searchParams.get("page") === "1") {
          return jsonBody({ result: [{ person_id: 7 }] });
        }
        return jsonBody({ result: [] });
      }
      if (parsed.hostname === "exp.host") {
        expoBodies.push(JSON.parse(String(init?.body ?? "[]")));
        return jsonBody({ data: expoBodies[expoBodies.length - 1].map(() => ({ status: "ok" })) });
      }
      return jsonBody({}, 404);
    });

    const res = await handleNotifyUrgentAnnouncement(
      req({ announcement_id: "a1" }, { "x-notify-secret": "notify-secret" }),
      env,
      testContext(),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      message: "Push notifications sent",
      notified: 1,
      staleTokensRemoved: 0,
    });

    // Regression: TopScore omits embedded Divisions unless the query asks for
    // them via fields[]=Divisions.
    const eventsUrl = seenUrls.find((url) => url.includes("/api/events"));
    expect(eventsUrl).toContain("fields%5B%5D=Divisions");
    expect(expoBodies).toHaveLength(1);
    expect(expoBodies[0][0]).toMatchObject({
      to: "ExponentPushToken[abc]",
      title: "🚨 Title",
      body: "Body",
      data: { announcementId: "a1", type: "league_longterm" },
      channelId: "urgent",
      priority: "high",
    });

    const job = await db
      .prepare("SELECT status, notified, delivered_count FROM push_delivery_jobs WHERE id = 'a1'")
      .first<{ status: string; notified: number; delivered_count: number }>();
    expect(job).toEqual({ status: "done", notified: 1, delivered_count: 1 });
  });

  it("persists delivery progress and resumes pending jobs from cron without duplicates", async () => {
    const { db } = createTestD1();
    const env = envWith(db, { EXPO_ACCESS_TOKEN: "expo-token" });
    configureRuntime(env);
    await seedAnnouncement(db, { isUrgent: 1, targetType: "league", targetId: "pada-global" });

    const total = 250;
    const statements = [];
    for (let i = 1; i <= total; i++) {
      statements.push(
        db
          .prepare(
            `INSERT INTO user_push_tokens (id, topscore_person_id, push_token, platform, updated_at)
             VALUES (?, ?, ?, 'ios', ?)`,
          )
          .bind(`t-${i}`, `user-${i}`, `ExponentPushToken[t${i}]`, new Date().toISOString()),
      );
    }
    await db.batch(statements);

    const sentTokens: string[] = [];
    let expoRequests = 0;
    mockFetch(async (_url, init) => {
      expoRequests++;
      const messages = JSON.parse(String(init?.body ?? "[]")) as Array<{ to: string }>;
      expect(messages.length).toBeLessThanOrEqual(100);
      for (const message of messages) sentTokens.push(message.to);
      return jsonBody({ data: messages.map(() => ({ status: "ok" })) });
    });

    // Deterministic clock: the first pass exhausts its 90ms budget after the
    // first 100-recipient chunk and leaves the job pending.
    let tick = 0;
    const now = () => {
      tick += 25;
      return tick;
    };
    const first = await notifyUrgent(db, { announcement_id: "a1" }, { maxDurationMs: 90, now });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({
      message: "Push notifications queued",
      notified: 100,
      queued: true,
      jobStatus: "pending",
    });
    expect(sentTokens).toHaveLength(100);
    const pending = await db
      .prepare("SELECT status, delivered_count, notified FROM push_delivery_jobs WHERE id = 'a1'")
      .first<{ status: string; delivered_count: number; notified: number }>();
    expect(pending).toEqual({ status: "pending", delivered_count: 100, notified: 100 });

    // Cron resumes the same job and finishes the remaining 150 recipients.
    const drain = await drainPendingPushJobs(db, { maxDurationMs: 5_000 });
    expect(drain.processed).toBe(1);
    expect(drain.remaining).toBe(0);
    expect(expoRequests).toBe(3);
    expect(sentTokens).toHaveLength(total);
    expect(new Set(sentTokens).size).toBe(total);

    const done = await db
      .prepare("SELECT status, delivered_count, notified FROM push_delivery_jobs WHERE id = 'a1'")
      .first<{ status: string; delivered_count: number; notified: number }>();
    expect(done).toEqual({ status: "done", delivered_count: total, notified: total });

    // Duplicate notify calls are idempotent and send nothing more.
    const duplicate = await notifyUrgent(db, { announcement_id: "a1" });
    expect(duplicate.body).toMatchObject({
      message: "Push notifications sent",
      notified: total,
      alreadySent: true,
    });
    expect(expoRequests).toBe(3);
  });

  it("falls back to mirrored team membership and removes unregistered Expo tokens", async () => {
    const { db } = createTestD1();
    // No TopScore app credentials: resolution must fall back to the D1 mirror.
    const env = envWith(db, { EXPO_ACCESS_TOKEN: "expo-token" });
    configureRuntime(env);
    await seedAnnouncement(db, { isUrgent: 1, targetType: "team", targetId: "55" });
    await db
      .prepare("INSERT INTO teams (id, topscore_id, name, division) VALUES ('t1', '55', 'Fireflies', 'Open')")
      .run();
    await db
      .prepare(
        "INSERT INTO team_members (id, team_id, topscore_person_id, role) VALUES ('m1', 't1', '8', 'captain'), ('m2', 't1', '9', 'player')",
      )
      .run();
    await seedPushToken(db, "8", "ExponentPushToken[stale]");
    await seedPushToken(db, "9", "ExponentPushToken[optedout]");
    await db
      .prepare(
        `INSERT INTO user_preferences (topscore_person_id, push_enabled, announcements_enabled, league_announcements_enabled, game_announcements_enabled, pada_org_announcements_enabled)
         VALUES ('9', 0, 1, 1, 1, 1)`,
      )
      .run();

    const sentTokens: string[] = [];
    mockFetch(async (_url, init) => {
      const messages = JSON.parse(String(init?.body ?? "[]")) as Array<{ to: string }>;
      for (const message of messages) sentTokens.push(message.to);
      return jsonBody({
        data: messages.map((message) => ({
          status: "error",
          message: "Device not registered",
          details: { error: message.to === "ExponentPushToken[stale]" ? "DeviceNotRegistered" : "Other" },
        })),
      });
    });

    const outcome = await notifyUrgent(db, { announcement_id: "a1" });
    expect(outcome.body).toEqual({
      message: "Push notifications sent",
      notified: 1,
      staleTokensRemoved: 1,
    });
    expect(sentTokens).toEqual(["ExponentPushToken[stale]"]);

    const remaining = await db
      .prepare("SELECT push_token FROM user_push_tokens ORDER BY push_token")
      .all<{ push_token: string }>();
    expect(remaining.results.map((row) => row.push_token)).toEqual(["ExponentPushToken[optedout]"]);
  });

  it("queues failed Expo passes for retry and completes them on a later pass", async () => {
    const { db } = createTestD1();
    const env = envWith(db, { EXPO_ACCESS_TOKEN: "expo-token" });
    configureRuntime(env);
    await seedAnnouncement(db, { isUrgent: 1, targetType: "league", targetId: "pada-global" });
    await seedPushToken(db, "8", "ExponentPushToken[retry]");

    let expoCalls = 0;
    mockFetch(async () => {
      expoCalls++;
      if (expoCalls === 1) return jsonBody({ error: "upstream down" }, 503);
      return jsonBody({ data: [{ status: "ok" }] });
    });

    const first = await notifyUrgent(db, { announcement_id: "a1" });
    expect(first.body).toMatchObject({
      message: "Push delivery queued for retry",
      queued: true,
      jobStatus: "pending",
    });
    const queued = await db
      .prepare("SELECT status, attempts, locked_until FROM push_delivery_jobs WHERE id = 'a1'")
      .first<{ status: string; attempts: number; locked_until: string | null }>();
    expect(queued?.status).toBe("pending");
    expect(queued?.attempts).toBe(1);
    expect(queued?.locked_until).toBeTruthy();

    // Not yet due: the cron sweep must not pick up the locked retry.
    const early = await drainPendingPushJobs(db, { maxDurationMs: 5_000 });
    expect(early.processed).toBe(0);

    // Once the lock expires a later pass succeeds and marks the job done.
    const later = await processPushJob(db, "a1", {
      maxDurationMs: 5_000,
      now: () => Date.now() + 120_000,
    });
    expect(later).toMatchObject({ claimed: true, done: true, notified: 1, jobStatus: "done" });
    expect(expoCalls).toBe(2);
  });
});
