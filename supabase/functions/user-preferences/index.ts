import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const TOPSCORE_BASE_URL = Deno.env.get("EXPO_PUBLIC_TOPSCORE_BASE_URL") ?? "https://pada.usetopscore.com";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const VALID_TIMING = new Set(["immediate", "batched", "digest"]);
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_CATEGORIES = 20;
const MAX_CATEGORY_LENGTH = 50;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function isTimeOrNull(value: unknown): value is string | null {
  if (value === null || value === undefined) return true;
  return typeof value === "string" && TIME_RE.test(value);
}

function isValidTimezone(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

interface PreferencesPayload {
  topscore_person_id: string;
  topscore_token: string;
  action: "get" | "upsert" | "delete";
  preferences?: Record<string, unknown>;
}

function sanitizePreferences(raw: Record<string, unknown> | undefined): { ok: true; prefs: Record<string, unknown> } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object") return { ok: false, error: "Missing preferences data" };
  const prefs: Record<string, unknown> = {};

  for (const key of [
    "push_enabled",
    "announcements_enabled",
    "score_notifications_enabled",
    "league_announcements_enabled",
    "game_announcements_enabled",
    "pada_org_announcements_enabled",
    "schedule_reminders_enabled",
  ] as const) {
    if (raw[key] !== undefined) {
      if (typeof raw[key] !== "boolean") return { ok: false, error: `${key} must be a boolean` };
      prefs[key] = raw[key];
    }
  }

  if (raw.notification_timing !== undefined) {
    if (typeof raw.notification_timing !== "string" || !VALID_TIMING.has(raw.notification_timing)) {
      return { ok: false, error: "notification_timing must be one of immediate|batched|digest" };
    }
    prefs.notification_timing = raw.notification_timing;
  }

  for (const key of ["quiet_hours_start", "quiet_hours_end"] as const) {
    if (raw[key] !== undefined) {
      if (!isTimeOrNull(raw[key])) return { ok: false, error: `${key} must be HH:MM or null` };
      prefs[key] = raw[key] ?? null;
    }
  }

  if (raw.quiet_hours_timezone !== undefined) {
    if (raw.quiet_hours_timezone === null) {
      prefs.quiet_hours_timezone = null;
    } else if (!isValidTimezone(raw.quiet_hours_timezone)) {
      return { ok: false, error: "quiet_hours_timezone must be a valid IANA timezone" };
    } else {
      prefs.quiet_hours_timezone = raw.quiet_hours_timezone;
    }
  }

  if (raw.announcement_categories !== undefined) {
    if (
      !Array.isArray(raw.announcement_categories) ||
      raw.announcement_categories.length > MAX_CATEGORIES ||
      raw.announcement_categories.some((c) => typeof c !== "string" || c.length === 0 || c.length > MAX_CATEGORY_LENGTH)
    ) {
      return { ok: false, error: "announcement_categories must be an array of short strings" };
    }
    prefs.announcement_categories = raw.announcement_categories;
  }

  return { ok: true, prefs };
}

/**
 * Resolves the signed-in person's TopScore id.
 *
 * `/api/persons/me` returns the id in `id`; other person payloads use
 * `person_id`. Accept either so a valid token is never rejected.
 */
function resolvePersonId(person: { id?: number | string; person_id?: number | string } | undefined): string | null {
  const value = person?.person_id ?? person?.id;
  if (value === undefined || value === null || value === "") return null;
  return String(value);
}

async function validateTopScoreToken(token: string): Promise<{ personId: string; role: string } | null> {
  try {
    const tsRes = await fetch(`${TOPSCORE_BASE_URL}/api/persons/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!tsRes.ok) return null;
    const tsData = await tsRes.json() as { result?: { id?: number | string; person_id?: number | string; role?: string } | Array<{ id?: number | string; person_id?: number | string; role?: string }>; status?: string | number };
    const raw = tsData.result;
    const person = Array.isArray(raw) ? raw[0] : raw;
    const personId = resolvePersonId(person);
    if (!personId) return null;
    return { personId, role: person?.role ?? "" };
  } catch {
    return null;
  }
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  try {
    let payload: PreferencesPayload;
    try {
      payload = await req.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON body" }, 400);
    }
    const { topscore_person_id, topscore_token, action, preferences } = payload;

    if (!topscore_person_id || typeof topscore_person_id !== "string" || topscore_person_id.length > 64) {
      return jsonResponse({ error: "Missing or invalid topscore_person_id" }, 400);
    }
    if (!topscore_token || typeof topscore_token !== "string") {
      return jsonResponse({ error: "Missing topscore_token" }, 400);
    }
    if (action !== "get" && action !== "upsert" && action !== "delete") {
      return jsonResponse({ error: "Invalid action" }, 400);
    }

    const validatedUser = await validateTopScoreToken(topscore_token);
    if (!validatedUser) {
      return jsonResponse({ error: "Invalid TopScore token" }, 401);
    }

    if (validatedUser.personId !== topscore_person_id) {
      return jsonResponse({ error: "Token does not match topscore_person_id" }, 403);
    }

    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      console.error("user-preferences: missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY");
      return jsonResponse({ error: "Function is not configured" }, 500);
    }
    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

    if (action === "get") {
      const { data, error } = await supabase
        .from("user_preferences")
        .select("*")
        .eq("topscore_person_id", topscore_person_id)
        .maybeSingle();

      if (error) {
        console.error("user-preferences get failed:", error.message);
        return jsonResponse({ error: "Failed to load preferences" }, 500);
      }

      return jsonResponse({ data: data ?? null });
    }

    if (action === "upsert") {
      const parsed = sanitizePreferences(preferences);
      if (!parsed.ok) {
        return jsonResponse({ error: parsed.error }, 400);
      }

      // A PostgREST upsert writes every column it receives and fills the rest
      // with column defaults, so a partial update would silently reset the
      // preferences the caller did not touch. Merge onto the stored row first.
      const { data: existing, error: readError } = await supabase
        .from("user_preferences")
        .select("*")
        .eq("topscore_person_id", topscore_person_id)
        .maybeSingle();
      if (readError) {
        console.error("user-preferences read failed:", readError.message);
        return jsonResponse({ error: "Failed to save preferences" }, 500);
      }

      const upsertData = {
        ...(existing ?? {}),
        ...parsed.prefs,
        topscore_person_id,
        updated_at: new Date().toISOString(),
      };

      const { data, error } = await supabase
        .from("user_preferences")
        .upsert(upsertData, { onConflict: "topscore_person_id" })
        .select()
        .single();

      if (error) {
        console.error("user-preferences upsert failed:", error.message);
        return jsonResponse({ error: "Failed to save preferences" }, 500);
      }

      return jsonResponse({ data });
    }

    // action === "delete"
    const { error } = await supabase
      .from("user_preferences")
      .delete()
      .eq("topscore_person_id", topscore_person_id);

    if (error) {
      console.error("user-preferences delete failed:", error.message);
      return jsonResponse({ error: "Failed to delete preferences" }, 500);
    }

    return jsonResponse({ message: "Preferences deleted" });
  } catch (err) {
    console.error("user-preferences error:", err);
    return jsonResponse({ error: "Internal server error" }, 500);
  }
});
