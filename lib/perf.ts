import { AppState, Platform, type AppStateStatus } from "react-native";
import { APP_VERSION, OBSERVE_ENVIRONMENT } from "@/constants/config";
import { storage } from "@/lib/storage";
import { invokeEdge } from "@/lib/edge";

/**
 * Client performance telemetry.
 *
 * Events are queued in memory and flushed in small batches to the Worker
 * `perf-log` route (D1 `perf_events`). Nothing leaves the device unless
 * `EXPO_PUBLIC_PERF_LOGGING=1`; failures are silent and never affect the app.
 * Telemetry never carries PII: routes are normalized to patterns, and attrs
 * are flat primitives filtered through `sanitizePerfAttrs`.
 *
 * Sampling is decided once per app session (15% of sessions on), so an
 * enabled session either records all of its events or none of them.
 */

export type PerfMetric =
  | "cold_start.phase"
  | "screen.first_content"
  | "screen.fresh"
  | "screen.interactive"
  | "query.fetch"
  | "api.request"
  | "edge.call"
  | "refresh.pull"
  | "app.foreground"
  | "live.poll";

export type PerfAttrValue = string | number | boolean | null;
export type PerfAttrs = Record<string, PerfAttrValue>;

export interface TrackPerfOptions {
  route?: string | null;
  durationMs?: number;
  attrs?: PerfAttrs;
}

export const PERF_SAMPLE_RATE = 0.15;

// Session-level sampling decision: one coin flip per app session, not per event.
let sampledSession: boolean | null = null;

function isSessionSampled(): boolean {
  if (sampledSession === null) {
    sampledSession = PERF_SAMPLE_RATE >= 1 ? true : Math.random() < PERF_SAMPLE_RATE;
  }
  return sampledSession;
}

const FLUSH_INTERVAL_MS = 10_000;
const FLUSH_BATCH_THRESHOLD = 20;
const MAX_BATCH = 50;
const MAX_QUEUE = 200;
const MAX_ATTR_KEYS = 20;
const MAX_ATTR_STRING = 160;
const INSTALL_ID_KEY = "padahub_perf_install_id";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const SECRET_RE = /\b(bearer\s+|token=|access_token=|refresh_token=|password=|secret=)/i;

interface PendingEvent {
  occurredAt: string;
  metric: PerfMetric;
  route: string | null;
  durationMs: number | null;
  attrs: PerfAttrs;
}

const queue: PendingEvent[] = [];
let sessionId: string | null = null;
let installId: string | null = null;
let flushing: Promise<void> | null = null;
let flushTimer: ReturnType<typeof setInterval> | null = null;
let appStateSubscription: { remove: () => void } | null = null;

export function isPerfLoggingEnabled(): boolean {
  return process.env.EXPO_PUBLIC_PERF_LOGGING === "1";
}

function randomUuid(): string {
  const cryptoObj = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (cryptoObj?.randomUUID) {
    try {
      return cryptoObj.randomUUID();
    } catch {
      // Fall through to the Math.random implementation.
    }
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (char) => {
    const random = (Math.random() * 16) | 0;
    const value = char === "x" ? random : (random & 0x3) | 0x8;
    return value.toString(16);
  });
}

async function ensureIds(): Promise<{ installId: string; sessionId: string }> {
  if (!sessionId) sessionId = randomUuid();
  if (!installId) {
    let stored: string | null = null;
    try {
      stored = await storage.getItem(INSTALL_ID_KEY);
    } catch {
      stored = null;
    }
    if (stored && UUID_RE.test(stored)) {
      installId = stored;
    } else {
      installId = randomUuid();
      try {
        await storage.setItem(INSTALL_ID_KEY, installId);
      } catch {
        // Persisting the install id is best effort.
      }
    }
  }
  return { installId, sessionId };
}

function buildVariant(): "dev" | "preview" | "production" {
  const env = OBSERVE_ENVIRONMENT;
  if (env === "development") return "dev";
  if (env === "preview") return "preview";
  return "production";
}

function platformName(): "android" | "ios" {
  return Platform.OS === "ios" ? "ios" : "android";
}

/**
 * Collapses a concrete pathname into a route pattern so ids never reach
 * telemetry: `/games/12345` → `/games/[id]`.
 */
export function normalizeRoutePattern(pathname?: string | null): string | null {
  if (!pathname || typeof pathname !== "string") return null;
  const clean = pathname.split("?")[0].split("#")[0].trim();
  if (!clean) return null;
  const withLeadingSlash = clean.startsWith("/") ? clean : `/${clean}`;
  const pattern = withLeadingSlash
    .split("/")
    .map((segment) => {
      if (!segment) return segment;
      if (/^\d+$/.test(segment) || UUID_RE.test(segment)) return "[id]";
      if (/^\.+$/.test(segment)) return "[id]";
      if (segment.length > 40) return "[id]";
      if (!/^[A-Za-z0-9_\-\[\]\.]+$/.test(segment)) return "[id]";
      return segment;
    })
    .join("/");
  return pattern.slice(0, 120);
}

export function sanitizePerfAttrs(attrs?: PerfAttrs | null): PerfAttrs {
  if (!attrs) return {};
  const out: PerfAttrs = {};
  let count = 0;
  for (const [key, value] of Object.entries(attrs)) {
    if (count >= MAX_ATTR_KEYS) break;
    const name = key.toLowerCase();
    if (!/^[a-z][a-z0-9_.]{0,39}$/.test(name)) continue;
    if (value === null || typeof value === "boolean") {
      out[name] = value;
    } else if (typeof value === "number") {
      if (!Number.isFinite(value)) continue;
      out[name] = Math.round(value * 100) / 100;
    } else if (typeof value === "string") {
      if (value.length > MAX_ATTR_STRING) continue;
      if (EMAIL_RE.test(value) || SECRET_RE.test(value)) continue;
      out[name] = value;
    } else {
      continue;
    }
    count++;
  }
  return out;
}

function clampDuration(durationMs?: number): number | null {
  if (durationMs === undefined || durationMs === null || !Number.isFinite(durationMs)) return null;
  return Math.max(0, Math.min(600_000, Math.round(durationMs)));
}

export function trackPerf(metric: PerfMetric, options: TrackPerfOptions = {}): void {
  if (!isPerfLoggingEnabled()) return;
  if (!isSessionSampled()) return;

  const route = normalizeRoutePattern(options.route ?? null);
  const durationMs = clampDuration(options.durationMs);
  const attrs = sanitizePerfAttrs(options.attrs);

  queue.push({
    occurredAt: new Date().toISOString(),
    metric,
    route,
    durationMs,
    attrs,
  });
  if (queue.length > MAX_QUEUE) queue.splice(0, queue.length - MAX_QUEUE);

  if (__DEV__) {
    console.log(
      `[perf] ${metric}${route ? ` ${route}` : ""}${durationMs !== null ? ` ${durationMs}ms` : ""}`,
      attrs,
    );
  }

  if (queue.length >= FLUSH_BATCH_THRESHOLD) void flushPerf();
}

export function pendingPerfCount(): number {
  return queue.length;
}

export function resetPerfForTests(): void {
  stopPerf();
  queue.length = 0;
  sessionId = null;
  installId = null;
  flushing = null;
  sampledSession = null;
}

export async function flushPerf(): Promise<void> {
  if (!isPerfLoggingEnabled() || queue.length === 0) return;
  if (flushing) return flushing;

  flushing = (async () => {
    try {
      const ids = await ensureIds();
      const variant = buildVariant();
      const platform = platformName();
      while (queue.length > 0) {
        const batch = queue.splice(0, MAX_BATCH);
        const events = batch.map((event) => ({
          occurred_at: event.occurredAt,
          install_id: ids.installId,
          session_id: ids.sessionId,
          app_version: APP_VERSION,
          build_variant: variant,
          platform,
          metric: event.metric,
          route: event.route,
          duration_ms: event.durationMs,
          attrs: event.attrs,
        }));
        try {
          const { error } = await invokeEdge("perf-log", { events });
          if (error) {
            // Fire-and-forget: drop the batch instead of retrying forever.
          }
        } catch {
          // Fire-and-forget: drop the batch instead of retrying forever.
        }
      }
    } catch {
      // Telemetry must never break the app.
    } finally {
      flushing = null;
    }
  })();

  return flushing;
}

function handleAppStateChange(status: AppStateStatus): void {
  if (status === "background" || status === "inactive") void flushPerf();
}

/**
 * Starts the periodic flush and the background flush hook. Called once from
 * the root layout; safe to call repeatedly.
 */
export function initPerf(): void {
  if (!isPerfLoggingEnabled()) return;
  if (!flushTimer) {
    flushTimer = setInterval(() => {
      void flushPerf();
    }, FLUSH_INTERVAL_MS);
  }
  if (!appStateSubscription) {
    appStateSubscription = AppState.addEventListener("change", handleAppStateChange);
  }
}

export function stopPerf(): void {
  if (flushTimer) {
    clearInterval(flushTimer);
    flushTimer = null;
  }
  if (appStateSubscription) {
    appStateSubscription.remove();
    appStateSubscription = null;
  }
}

/** Time a synchronous or async phase and emit `cold_start.phase`. */
export async function measurePhase<T>(
  phase: string,
  fn: () => Promise<T>,
): Promise<T> {
  const startedAt = Date.now();
  try {
    return await fn();
  } finally {
    trackPerf("cold_start.phase", { durationMs: Date.now() - startedAt, attrs: { phase } });
  }
}
