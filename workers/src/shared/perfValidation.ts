// Validation for perf-log batches. Kept separate from the HTTP handler so the
// rules can be unit-tested with `deno test` without starting a server.

export const MAX_BATCH = 50;
export const METRICS = new Set([
  "cold_start.phase",
  "screen.first_content",
  "screen.fresh",
  "screen.interactive",
  "query.fetch",
  "api.request",
  "edge.call",
  "refresh.pull",
  "app.foreground",
  "live.poll",
]);
export const BUILD_VARIANTS = new Set(["dev", "preview", "production"]);
export const PLATFORMS = new Set(["android", "ios"]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROUTE_RE = /^\/[A-Za-z0-9_\-/[\]\.]*$/;
const ATTR_KEY_RE = /^[a-z][a-z0-9_.]{0,39}$/;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const SECRET_RE = /\b(bearer\s+|token=|access_token=|refresh_token=|password=|secret=)/i;
const MAX_ATTR_KEYS = 20;
const MAX_ATTR_STRING = 160;
const MAX_ATTR_BYTES = 1800;
const MAX_CLOCK_SKEW_MS = 7 * 24 * 60 * 60 * 1000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function clampString(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, max);
}

export function sanitizeAttrs(raw: unknown): Record<string, string | number | boolean | null> | null {
  if (raw === undefined || raw === null) return {};
  if (!isRecord(raw)) return null;
  const out: Record<string, string | number | boolean | null> = {};
  let count = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (count >= MAX_ATTR_KEYS) break;
    const name = key.toLowerCase();
    if (!ATTR_KEY_RE.test(name)) continue;
    if (value === null || typeof value === "boolean") {
      out[name] = value;
    } else if (typeof value === "number") {
      if (!Number.isFinite(value)) continue;
      out[name] = value;
    } else if (typeof value === "string") {
      if (value.length > MAX_ATTR_STRING) continue;
      if (EMAIL_RE.test(value) || SECRET_RE.test(value)) continue;
      out[name] = value;
    } else {
      continue;
    }
    count++;
  }
  if (new TextEncoder().encode(JSON.stringify(out)).length > MAX_ATTR_BYTES) return null;
  return out;
}

export interface PerfEventRow {
  occurred_at: string;
  install_id: string;
  session_id: string;
  app_version: string;
  build_variant: string;
  platform: string;
  metric: string;
  route: string | null;
  duration_ms: number | null;
  attrs: Record<string, string | number | boolean | null>;
}

export function validateEvent(raw: unknown, nowMs = Date.now()): PerfEventRow | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.metric !== "string" || !METRICS.has(raw.metric)) return null;
  if (typeof raw.install_id !== "string" || !UUID_RE.test(raw.install_id)) return null;
  if (typeof raw.session_id !== "string" || !UUID_RE.test(raw.session_id)) return null;
  const appVersion = clampString(raw.app_version, 32);
  if (!appVersion) return null;
  if (typeof raw.build_variant !== "string" || !BUILD_VARIANTS.has(raw.build_variant)) return null;
  if (typeof raw.platform !== "string" || !PLATFORMS.has(raw.platform)) return null;

  let occurredAt: string | null = null;
  if (typeof raw.occurred_at === "string") {
    const parsed = Date.parse(raw.occurred_at);
    if (Number.isFinite(parsed) && Math.abs(nowMs - parsed) <= MAX_CLOCK_SKEW_MS) {
      occurredAt = new Date(parsed).toISOString();
    }
  }
  if (!occurredAt) return null;

  let route: string | null = null;
  if (raw.route !== undefined && raw.route !== null) {
    if (typeof raw.route !== "string") return null;
    const trimmed = raw.route.trim();
    if (trimmed.length > 0) {
      if (trimmed.length > 120 || !ROUTE_RE.test(trimmed)) return null;
      route = trimmed;
    }
  }

  let duration: number | null = null;
  if (raw.duration_ms !== undefined && raw.duration_ms !== null) {
    if (typeof raw.duration_ms !== "number" || !Number.isFinite(raw.duration_ms)) return null;
    const rounded = Math.round(raw.duration_ms);
    if (rounded < 0 || rounded > 600000) return null;
    duration = rounded;
  }

  const attrs = sanitizeAttrs(raw.attrs);
  if (attrs === null) return null;

  return {
    occurred_at: occurredAt,
    install_id: raw.install_id.toLowerCase(),
    session_id: raw.session_id.toLowerCase(),
    app_version: appVersion,
    build_variant: raw.build_variant,
    platform: raw.platform,
    metric: raw.metric,
    route,
    duration_ms: duration,
    attrs,
  };
}

export function validateBatch(raw: unknown, nowMs = Date.now()): PerfEventRow[] {
  if (!isRecord(raw) || !Array.isArray(raw.events)) return [];
  const rows: PerfEventRow[] = [];
  for (const item of raw.events.slice(0, MAX_BATCH)) {
    const row = validateEvent(item, nowMs);
    if (row) rows.push(row);
  }
  return rows;
}
