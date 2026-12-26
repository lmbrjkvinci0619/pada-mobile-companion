import { describe, expect, it } from "vitest";
import { cleanupCachesAndSignals, purgePerfEvents, runScheduled } from "../../src/scheduled.ts";
import { configureRuntime } from "../../src/shared/runtime.ts";
import type { Env } from "../../src/types.ts";
import { createTestD1, jsonBody, mockFetch } from "../helpers/d1.ts";

const DAY = 24 * 60 * 60 * 1000;

describe("scheduled maintenance", () => {
  it("cleans stale cache rows, old signals, and 30-day-old perf events", async () => {
    const { db } = createTestD1();
    const env = { DB: db } as unknown as Env;
    const now = Date.now();
    const old = new Date(now - 40 * DAY).toISOString();
    const recent = new Date(now - DAY).toISOString();
    const future = new Date(now + DAY).toISOString();

    await db
      .prepare(
        `INSERT INTO topscore_cache (cache_key, resource, params_hash, body, upstream_status, fetched_at, fresh_until, stale_until, last_access_at)
         VALUES ('old', 'events.list', 'h', '{}', 200, ?, ?, ?, ?), ('fresh', 'events.list', 'h2', '{}', 200, ?, ?, ?, ?)`,
      )
      .bind(old, old, old, old, recent, future, future, recent)
      .run();
    await db
      .prepare(
        `INSERT INTO pada_org_pages (page_key, url, content_html, fetched_at, fresh_until, stale_until)
         VALUES ('page:old', 'https://pada.org/x', 'x', ?, ?, ?), ('page:fresh', 'https://pada.org/y', 'y', ?, ?, ?)`,
      )
      .bind(old, old, old, recent, future, future)
      .run();
    await db
      .prepare(
        `INSERT INTO announcement_signals (kind, created_at)
         VALUES ('created', ?), ('created', ?)`,
      )
      .bind(new Date(now - 8 * DAY).toISOString(), recent)
      .run();
    await db
      .prepare(
        `INSERT INTO perf_events (occurred_at, install_id, session_id, app_version, build_variant, platform, metric)
         VALUES (?, 'i', 's', '1', 'production', 'ios', 'app.foreground'),
                (?, 'i', 's', '1', 'production', 'ios', 'app.foreground')`,
      )
      .bind(new Date(now - 31 * DAY).toISOString(), recent)
      .run();

    await runScheduled({ cron: "23 * * * *" }, env);
    const caches = await db.prepare("SELECT cache_key FROM topscore_cache").all<{ cache_key: string }>();
    expect(caches.results.map((r) => r.cache_key)).toEqual(["fresh"]);
    const pages = await db.prepare("SELECT page_key FROM pada_org_pages").all<{ page_key: string }>();
    expect(pages.results.map((r) => r.page_key)).toEqual(["page:fresh"]);
    const signals = await db
      .prepare("SELECT created_at FROM announcement_signals")
      .all<{ created_at: string }>();
    expect(signals.results.map((r) => r.created_at)).toEqual([recent]);
    const perfBefore = await db.prepare("SELECT COUNT(*) AS n FROM perf_events").first<{ n: number }>();
    expect(perfBefore?.n).toBe(2);

    await runScheduled({ cron: "17 3 * * *" }, env);
    const perfAfter = await db
      .prepare("SELECT occurred_at FROM perf_events")
      .all<{ occurred_at: string }>();
    expect(perfAfter.results.map((r) => r.occurred_at)).toEqual([recent]);
  });

  it("unknown cron runs both sweeps and individual helpers are isolated", async () => {
    const { db } = createTestD1();
    const env = { DB: db } as unknown as Env;
    const old = new Date(Date.now() - 31 * DAY).toISOString();
    await db
      .prepare(
        `INSERT INTO perf_events (occurred_at, install_id, session_id, app_version, build_variant, platform, metric)
         VALUES (?, 'i', 's', '1', 'production', 'ios', 'app.foreground')`,
      )
      .bind(old)
      .run();

    await purgePerfEvents(env);
    const n = await db.prepare("SELECT COUNT(*) AS n FROM perf_events").first<{ n: number }>();
    expect(n?.n).toBe(0);

    await cleanupCachesAndSignals(env);
    await runScheduled({}, env);
  });

  it("cleans rate limits, audience cache, locks, feedback and finished push jobs", async () => {
    const { db } = createTestD1();
    const env = { DB: db } as unknown as Env;
    const now = Date.now();
    const old = new Date(now - 40 * DAY).toISOString();
    const olderThanRetention = new Date(now - 100 * DAY).toISOString();
    const recent = new Date(now - DAY).toISOString();
    await db
      .prepare("INSERT INTO rate_limits (bucket_key, count, reset_at) VALUES ('expired', 1, ?), ('live', 1, ?)")
      .bind(now - 1000, now + 60_000)
      .run();
    await db
      .prepare(
        `INSERT INTO audience_cache (topscore_person_id, keys_json, degraded, refreshed_at, fresh_until, stale_until)
         VALUES ('old', '[]', 0, ?, ?, ?), ('fresh', '[]', 0, ?, ?, ?)`,
      )
      .bind(old, old, old, recent, new Date(now + DAY).toISOString(), new Date(now + DAY).toISOString())
      .run();
    await db
      .prepare("INSERT INTO runtime_locks (lock_key, expires_at) VALUES ('expired', ?), ('live', ?)")
      .bind(now - 1000, now + 60_000)
      .run();
    await db
      .prepare(
        `INSERT INTO feedback (id, category, subject, description, created_at)
         VALUES ('old', 'bug', 's', 'd', ?), ('fresh', 'bug', 's', 'd', ?)`,
      )
      .bind(olderThanRetention, recent)
      .run();
    await db
      .prepare(
        `INSERT INTO push_delivery_jobs (id, announcement_id, status, updated_at)
         VALUES ('done-old', 'a1', 'done', ?), ('pending-old', 'a2', 'pending', ?), ('done-fresh', 'a3', 'done', ?)`,
      )
      .bind(old, old, recent)
      .run();

    await cleanupCachesAndSignals(env, now);

    const limits = await db.prepare("SELECT bucket_key FROM rate_limits").all<{ bucket_key: string }>();
    expect(limits.results.map((r) => r.bucket_key)).toEqual(["live"]);
    const audience = await db
      .prepare("SELECT topscore_person_id FROM audience_cache")
      .all<{ topscore_person_id: string }>();
    expect(audience.results.map((r) => r.topscore_person_id)).toEqual(["fresh"]);
    const locks = await db.prepare("SELECT lock_key FROM runtime_locks").all<{ lock_key: string }>();
    expect(locks.results.map((r) => r.lock_key)).toEqual(["live"]);
    const feedback = await db.prepare("SELECT id FROM feedback").all<{ id: string }>();
    expect(feedback.results.map((r) => r.id)).toEqual(["fresh"]);
    const jobs = await db.prepare("SELECT id FROM push_delivery_jobs ORDER BY id").all<{ id: string }>();
    expect(jobs.results.map((r) => r.id)).toEqual(["done-fresh", "pending-old"]);
  });

  it("resumes due push delivery jobs on the every-5-minutes cron", async () => {
    const { db } = createTestD1();
    const env = {
      DB: db,
      EXPO_ACCESS_TOKEN: "expo-token",
    } as unknown as Env;
    configureRuntime(env);
    await db
      .prepare(
        `INSERT INTO announcements (id, author_id, author_name, author_role, title, content, announcement_type, target_type, target_id, is_urgent)
         VALUES ('a1', 'admin', 'Admin', 'admin', 'Urgent', 'Body', 'league_longterm', 'league', 'pada-global', 1)`,
      )
      .run();
    await db
      .prepare(
        `INSERT INTO user_push_tokens (id, topscore_person_id, push_token, platform, updated_at)
         VALUES ('t1', '42', 'ExponentPushToken[alive]', 'ios', ?)`,
      )
      .bind(new Date().toISOString())
      .run();
    await db
      .prepare(
        `INSERT INTO push_delivery_jobs (id, announcement_id, status, recipient_ids_json, attempts, updated_at)
         VALUES ('a1', 'a1', 'pending', '["42"]', 1, ?)`,
      )
      .bind(new Date().toISOString())
      .run();

    const sent: string[] = [];
    mockFetch(async (_url, init) => {
      const messages = JSON.parse(String(init?.body ?? "[]")) as Array<{ to: string }>;
      for (const message of messages) sent.push(message.to);
      return jsonBody({ data: messages.map(() => ({ status: "ok" })) });
    });

    await runScheduled({ cron: "*/5 * * * *" }, env);

    expect(sent).toEqual(["ExponentPushToken[alive]"]);
    const job = await db
      .prepare("SELECT status, delivered_count, notified FROM push_delivery_jobs WHERE id = 'a1'")
      .first<{ status: string; delivered_count: number; notified: number }>();
    expect(job).toEqual({ status: "done", delivered_count: 1, notified: 1 });
  });
});
