// Cron handler for pada-api.
//
// Triggers (see wrangler.jsonc):
//   "*/5 * * * *"  resume any queued urgent push delivery jobs
//   "23 * * * *"   hourly cache/rate-limit/lock/feedback cleanup + signal cleanup + push resume
//   "17 3 * * *"   nightly telemetry purge (30-day retention)
//
// Every step is best-effort and isolated so one failed delete does not block
// the others.

import type { Env } from "./types.ts";
import { drainPendingPushJobs } from "./routes/notify.ts";

export const SIGNAL_RETENTION_DAYS = 7;
export const PERF_RETENTION_DAYS = 30;
export const FEEDBACK_RETENTION_DAYS = 90;
export const PUSH_JOB_RETENTION_DAYS = 7;

export interface ScheduledControllerLike {
  cron?: string;
  scheduledTime?: number;
}

async function runDelete(env: Env, label: string, sql: string, ...binds: unknown[]): Promise<void> {
  try {
    const stmt = env.DB.prepare(sql);
    if (binds.length > 0) {
      await stmt.bind(...binds).run();
    } else {
      await stmt.run();
    }
  } catch (err) {
    console.error(`scheduled ${label} failed:`, err instanceof Error ? err.message : String(err));
  }
}

export async function cleanupCachesAndSignals(env: Env, nowMs = Date.now()): Promise<void> {
  const nowIso = new Date(nowMs).toISOString();
  const signalCutoffIso = new Date(nowMs - SIGNAL_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const feedbackCutoffIso = new Date(
    nowMs - FEEDBACK_RETENTION_DAYS * 24 * 60 * 60 * 1000,
  ).toISOString();
  const pushJobCutoffIso = new Date(
    nowMs - PUSH_JOB_RETENTION_DAYS * 24 * 60 * 60 * 1000,
  ).toISOString();
  await runDelete(env, "topscore_cache cleanup", "DELETE FROM topscore_cache WHERE stale_until < ?", nowIso);
  await runDelete(env, "pada_org_pages cleanup", "DELETE FROM pada_org_pages WHERE stale_until < ?", nowIso);
  await runDelete(
    env,
    "announcement_signals cleanup",
    "DELETE FROM announcement_signals WHERE created_at < ?",
    signalCutoffIso,
  );
  await runDelete(
    env,
    "feedback retention cleanup",
    "DELETE FROM feedback WHERE created_at < ?",
    feedbackCutoffIso,
  );
  await runDelete(env, "rate_limits cleanup", "DELETE FROM rate_limits WHERE reset_at < ?", nowMs);
  await runDelete(
    env,
    "audience_cache cleanup",
    "DELETE FROM audience_cache WHERE stale_until < ?",
    nowIso,
  );
  await runDelete(env, "runtime_locks cleanup", "DELETE FROM runtime_locks WHERE expires_at < ?", nowMs);
  await runDelete(
    env,
    "push_delivery_jobs cleanup",
    "DELETE FROM push_delivery_jobs WHERE status IN ('done', 'failed') AND updated_at < ?",
    pushJobCutoffIso,
  );
}

export async function purgePerfEvents(env: Env, nowMs = Date.now()): Promise<void> {
  const cutoffIso = new Date(nowMs - PERF_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  await runDelete(env, "perf_events purge", "DELETE FROM perf_events WHERE occurred_at < ?", cutoffIso);
}

export async function resumePushJobs(env: Env): Promise<void> {
  try {
    await drainPendingPushJobs(env.DB, { maxDurationMs: 20_000, limit: 20 });
  } catch (err) {
    console.error("scheduled push job resume failed:", err instanceof Error ? err.message : String(err));
  }
}

export async function runScheduled(controller: ScheduledControllerLike, env: Env): Promise<void> {
  const cron = controller?.cron ?? "";
  if (cron === "*/5 * * * *") {
    await resumePushJobs(env);
    return;
  }
  if (cron === "23 * * * *") {
    await cleanupCachesAndSignals(env);
    await resumePushJobs(env);
    return;
  }
  if (cron === "17 3 * * *") {
    await purgePerfEvents(env);
    return;
  }
  // Unknown/manual invocation: run all sweeps.
  await cleanupCachesAndSignals(env);
  await purgePerfEvents(env);
  await resumePushJobs(env);
}
