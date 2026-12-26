import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { corsHeaders, isRecord, jsonResponse, noContent, optionsResponse } from "../_shared/cors.ts";
import { clientIp, createRateLimiter, readJsonBody } from "../_shared/http.ts";
import { MAX_BATCH, validateBatch } from "../_shared/perfValidation.ts";

// Batched performance telemetry ingest.
//
// The app sends small batches (<= 50) of timing events from `lib/perf.ts`.
// Everything is validated in `_shared/perfValidation.ts` before it reaches
// Postgres: metric whitelist, duration bounds, uuid ids, route-pattern shape,
// and a small flat attrs bag with no emails/tokens. Unknown fields are dropped.

const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

// In-memory per-IP rate limit (best effort per isolate), matching the style
// used by topscore-token. Batches of 50 events with bounded attrs can be
// larger than ordinary JSON requests, so allow up to 128 KB per body.
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_REQUESTS = 120;
const MAX_BODY_BYTES = 128 * 1024;
const rateLimiter = createRateLimiter({
  windowMs: RATE_WINDOW_MS,
  maxRequests: RATE_MAX_REQUESTS,
});

serve(async (req) => {
  if (req.method === "OPTIONS") return optionsResponse();
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);

  try {
    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      return jsonResponse({ error: "Function is not configured" }, 500);
    }

    if (rateLimiter.isLimited(clientIp(req))) {
      return jsonResponse({ error: "Rate limit exceeded" }, 429);
    }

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

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
    const { error } = await supabase.from("perf_events").insert(rows);
    if (error) {
      console.error("perf-log insert error:", error.message);
      return jsonResponse({ error: "Unable to store events" }, 500);
    }
    return noContent();
  } catch (err) {
    console.error("perf-log error:", err instanceof Error ? err.message : String(err));
    return jsonResponse({ error: "Internal server error" }, 500);
  }
});
