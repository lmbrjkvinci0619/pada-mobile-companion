// Batched performance telemetry ingest (D1 `perf_events`).
//
// The app sends small batches (<= 50) of timing events from `lib/perf.ts`.
// Everything is validated in `shared/perfValidation.ts` before it reaches D1:
// metric whitelist, duration bounds, uuid ids, route-pattern shape, and a small
// flat attrs bag with no emails/tokens. Unknown fields are dropped.

import type { Env, ExecutionContext } from "../types.ts";
import { isRecord, jsonResponse, noContent, optionsResponse } from "../shared/cors.ts";
import { enforceRateLimit, readJsonBody } from "../shared/http.ts";
import { configureRuntime } from "../shared/runtime.ts";
import { MAX_BATCH, validateBatch } from "../shared/perfValidation.ts";

const RATE_WINDOW_MS = 60_000;
const RATE_MAX_REQUESTS = 120;
const MAX_BODY_BYTES = 128 * 1024;

export async function handlePerfLog(
  req: Request,
  env: Env,
  _ctx: ExecutionContext,
): Promise<Response> {
  configureRuntime(env);
  if (req.method === "OPTIONS") return optionsResponse();
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);
  const limited = await enforceRateLimit(env.DB, req, "perf-log", RATE_MAX_REQUESTS, RATE_WINDOW_MS);
  if (limited) return limited;

  try {
    const parsed = await readJsonBody(req, MAX_BODY_BYTES);
    if (!parsed.ok) return parsed.response;
    const body = parsed.body;

    if (!isRecord(body) || !Array.isArray(body.events)) {
      return jsonResponse({ error: "Expected { events: [...] }" }, 400);
    }
    if (body.events.length > MAX_BATCH) {
      return jsonResponse({ error: `Batch exceeds ${MAX_BATCH} events` }, 413);
    }

    const rows = validateBatch(body);
    if (rows.length === 0) return noContent();

    try {
      const statements = rows.map((row) =>
        env.DB
          .prepare(
            `INSERT INTO perf_events
              (occurred_at, install_id, session_id, app_version, build_variant, platform, metric, route, duration_ms, attrs)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            row.occurred_at,
            row.install_id,
            row.session_id,
            row.app_version,
            row.build_variant,
            row.platform,
            row.metric,
            row.route,
            row.duration_ms,
            JSON.stringify(row.attrs),
          ),
      );
      await env.DB.batch(statements);
    } catch (err) {
      console.error("perf-log insert error:", err instanceof Error ? err.message : String(err));
      return jsonResponse({ error: "Unable to store events" }, 500);
    }

    return noContent();
  } catch (err) {
    console.error("perf-log error:", err instanceof Error ? err.message : String(err));
    return jsonResponse({ error: "Internal server error" }, 500);
  }
}
