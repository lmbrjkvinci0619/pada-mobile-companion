// User data routes: register-push-token and user-preferences (both previously
// service-role-only tables; now only reachable through the Worker).

import type { Env, ExecutionContext } from "../types.ts";
import { isRecord, jsonResponse, optionsResponse } from "../shared/cors.ts";
import { enforceRateLimit, readJsonBody } from "../shared/http.ts";
import { configureRuntime } from "../shared/runtime.ts";
import { tsFetch } from "../shared/topscore.ts";

const EXPO_TOKEN_PATTERN = /^(ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9_\-]+\]$/;

async function verifyTokenOwnership(
  token: string,
): Promise<{ ok: true; personId: string } | { ok: false; response: Response }> {
  const res = await tsFetch("/api/persons/me", { token });
  if (res.status !== 200) {
    return { ok: false, response: jsonResponse({ error: "Invalid TopScore token" }, 401) };
  }
  const result = (res.body as { result?: unknown } | null)?.result;
  const raw = Array.isArray(result) ? result[0] : result;
  const person = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
  const rawId = person?.person_id ?? person?.id;
  if (rawId === undefined || rawId === null || rawId === "") {
    return { ok: false, response: jsonResponse({ error: "Invalid TopScore response" }, 502) };
  }
  return { ok: true, personId: String(rawId) };
}

export async function handleRegisterPushToken(
  req: Request,
  env: Env,
  _ctx: ExecutionContext,
): Promise<Response> {
  configureRuntime(env);
  if (req.method === "OPTIONS") return optionsResponse();
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);
  const limited = await enforceRateLimit(env.DB, req, "register-push-token", 60, 60_000);
  if (limited) return limited;

  try {
    const parsed = await readJsonBody(req);
    if (!parsed.ok) return parsed.response;
    if (!isRecord(parsed.body)) return jsonResponse({ error: "Invalid JSON body" }, 400);
    const payload = parsed.body;

    const action = payload.action;
    const topscorePersonId = payload.topscore_person_id;
    const topscoreToken = payload.topscore_token;
    const pushToken = payload.push_token;
    const deviceId = payload.device_id;
    const platform = payload.platform;

    if (!action || !topscorePersonId || !topscoreToken) {
      return jsonResponse({ error: "Missing action, topscore_person_id or topscore_token" }, 400);
    }
    if (action !== "register" && action !== "unregister" && action !== "unregister_all") {
      return jsonResponse({ error: "Invalid action" }, 400);
    }
    if (action !== "unregister_all" && !pushToken) {
      return jsonResponse({ error: "Missing push_token" }, 400);
    }
    if (pushToken !== undefined && pushToken !== null && pushToken !== "") {
      if (typeof pushToken !== "string" || !EXPO_TOKEN_PATTERN.test(pushToken)) {
        return jsonResponse({ error: "Invalid push token format" }, 400);
      }
    }
    if (deviceId !== undefined && (typeof deviceId !== "string" || deviceId.length > 128)) {
      return jsonResponse({ error: "Invalid device_id" }, 400);
    }
    if (platform !== undefined && (typeof platform !== "string" || platform.length > 32)) {
      return jsonResponse({ error: "Invalid platform" }, 400);
    }
    if (typeof topscorePersonId !== "string" || topscorePersonId.length > 64) {
      return jsonResponse({ error: "Invalid topscore_person_id" }, 400);
    }
    if (typeof topscoreToken !== "string") {
      return jsonResponse({ error: "Invalid TopScore token" }, 401);
    }

    const verified = await verifyTokenOwnership(topscoreToken);
    if (!verified.ok) return verified.response;
    if (verified.personId !== String(topscorePersonId)) {
      return jsonResponse({ error: "Token does not match topscore_person_id" }, 403);
    }

    const db = env.DB;
    const tokenString = typeof pushToken === "string" ? pushToken : "";

    if (action === "register") {
      try {
        // One atomic batch: detach this device from any other account and
        // upsert the verified owner together, so a failure can never leave the
        // token claimed by nobody or by two accounts.
        await db.batch([
          db
            .prepare("DELETE FROM user_push_tokens WHERE push_token = ? AND topscore_person_id <> ?")
            .bind(tokenString, topscorePersonId),
          db
            .prepare(
              `INSERT INTO user_push_tokens
                (id, topscore_person_id, push_token, device_id, platform, updated_at)
               VALUES (?, ?, ?, ?, ?, ?)
               ON CONFLICT(topscore_person_id, push_token) DO UPDATE SET
                 device_id = excluded.device_id,
                 platform = excluded.platform,
                 updated_at = excluded.updated_at`,
            )
            .bind(
              crypto.randomUUID(),
              topscorePersonId,
              tokenString,
              deviceId ?? null,
              platform ?? "expo",
              new Date().toISOString(),
            ),
        ]);
      } catch (err) {
        console.error("register push token failed:", err instanceof Error ? err.message : String(err));
        return jsonResponse({ error: "Failed to register token" }, 500);
      }
      return jsonResponse({ success: true });
    }

    if (action === "unregister") {
      try {
        await db
          .prepare("DELETE FROM user_push_tokens WHERE topscore_person_id = ? AND push_token = ?")
          .bind(topscorePersonId, tokenString)
          .run();
      } catch (err) {
        console.error("unregister push token failed:", err instanceof Error ? err.message : String(err));
        return jsonResponse({ error: "Failed to unregister token" }, 500);
      }
      return jsonResponse({ success: true });
    }

    try {
      await db
        .prepare("DELETE FROM user_push_tokens WHERE topscore_person_id = ?")
        .bind(topscorePersonId)
        .run();
    } catch (err) {
      console.error("unregister all push tokens failed:", err instanceof Error ? err.message : String(err));
      return jsonResponse({ error: "Failed to unregister tokens" }, 500);
    }
    return jsonResponse({ success: true });
  } catch (err) {
    console.error("register-push-token error:", err instanceof Error ? err.message : String(err));
    return jsonResponse({ error: "Internal server error" }, 500);
  }
}

// ─── user-preferences ────────────────────────────────────────────────────────

const VALID_TIMING = new Set(["immediate", "batched", "digest"]);
const MAX_CATEGORIES = 20;
const MAX_CATEGORY_LENGTH = 50;

const BOOLEAN_KEYS = [
  "push_enabled",
  "announcements_enabled",
  "score_notifications_enabled",
  "league_announcements_enabled",
  "game_announcements_enabled",
  "pada_org_announcements_enabled",
  "schedule_reminders_enabled",
] as const;

interface UserPreferencesRow {
  topscore_person_id: string;
  push_enabled: number | boolean;
  announcements_enabled: number | boolean;
  notification_timing: string;
  announcement_categories: string | string[];
  score_notifications_enabled: number | boolean;
  league_announcements_enabled: number | boolean;
  game_announcements_enabled: number | boolean;
  pada_org_announcements_enabled: number | boolean;
  schedule_reminders_enabled: number | boolean;
  created_at: string;
  updated_at: string;
}

function normalizePreferencesRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...row };
  for (const key of BOOLEAN_KEYS) {
    out[key] = row[key] === true || row[key] === 1 || row[key] === "1";
  }
  const rawCategories = row.announcement_categories;
  if (typeof rawCategories === "string") {
    try {
      const parsed = JSON.parse(rawCategories);
      out.announcement_categories = Array.isArray(parsed) ? parsed : [];
    } catch {
      out.announcement_categories = [];
    }
  } else if (!Array.isArray(rawCategories)) {
    out.announcement_categories = [];
  }
  return out;
}

function sanitizePreferences(
  raw: Record<string, unknown> | undefined,
): { ok: true; prefs: Record<string, unknown> } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object") return { ok: false, error: "Missing preferences data" };
  const prefs: Record<string, unknown> = {};

  for (const key of BOOLEAN_KEYS) {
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

  if (raw.announcement_categories !== undefined) {
    if (
      !Array.isArray(raw.announcement_categories) ||
      raw.announcement_categories.length > MAX_CATEGORIES ||
      raw.announcement_categories.some(
        (c) => typeof c !== "string" || c.length === 0 || c.length > MAX_CATEGORY_LENGTH,
      )
    ) {
      return { ok: false, error: "announcement_categories must be an array of short strings" };
    }
    prefs.announcement_categories = raw.announcement_categories;
  }

  return { ok: true, prefs };
}

export async function handleUserPreferences(
  req: Request,
  env: Env,
  _ctx: ExecutionContext,
): Promise<Response> {
  configureRuntime(env);
  if (req.method === "OPTIONS") return optionsResponse();
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);
  const limited = await enforceRateLimit(env.DB, req, "user-preferences", 60, 60_000);
  if (limited) return limited;

  try {
    const parsed = await readJsonBody(req);
    if (!parsed.ok) return parsed.response;
    if (!isRecord(parsed.body)) return jsonResponse({ error: "Invalid JSON body" }, 400);
    const payload = parsed.body;

    const topscorePersonId = payload.topscore_person_id;
    const topscoreToken = payload.topscore_token;
    const action = payload.action;
    const preferences = payload.preferences;

    if (!topscorePersonId || typeof topscorePersonId !== "string" || topscorePersonId.length > 64) {
      return jsonResponse({ error: "Missing or invalid topscore_person_id" }, 400);
    }
    if (!topscoreToken || typeof topscoreToken !== "string") {
      return jsonResponse({ error: "Missing topscore_token" }, 400);
    }
    if (action !== "get" && action !== "upsert" && action !== "delete") {
      return jsonResponse({ error: "Invalid action" }, 400);
    }

    const verified = await verifyTokenOwnership(topscoreToken);
    if (!verified.ok) return verified.response;
    if (verified.personId !== topscorePersonId) {
      return jsonResponse({ error: "Token does not match topscore_person_id" }, 403);
    }

    const db = env.DB;

    if (action === "get") {
      try {
        const row = await db
          .prepare("SELECT * FROM user_preferences WHERE topscore_person_id = ?")
          .bind(topscorePersonId)
          .first<Record<string, unknown>>();
        return jsonResponse({ data: row ? normalizePreferencesRow(row) : null });
      } catch (err) {
        console.error("user-preferences get failed:", err instanceof Error ? err.message : String(err));
        return jsonResponse({ error: "Failed to load preferences" }, 500);
      }
    }

    if (action === "upsert") {
      const sanitized = sanitizePreferences(
        isRecord(preferences) ? preferences : undefined,
      );
      if (!sanitized.ok) {
        return jsonResponse({ error: sanitized.error }, 400);
      }

      let existing: UserPreferencesRow | null = null;
      try {
        existing = await db
          .prepare("SELECT * FROM user_preferences WHERE topscore_person_id = ?")
          .bind(topscorePersonId)
          .first<UserPreferencesRow>();
      } catch (err) {
        console.error("user-preferences read failed:", err instanceof Error ? err.message : String(err));
        return jsonResponse({ error: "Failed to save preferences" }, 500);
      }

      const prefs = sanitized.prefs;
      const nowIso = new Date().toISOString();

      const boolValue = (key: (typeof BOOLEAN_KEYS)[number]): number => {
        if (key in prefs) return prefs[key] ? 1 : 0;
        if (existing) return existing[key] === true || Number(existing[key]) === 1 ? 1 : 0;
        return 1;
      };
      const timing =
        typeof prefs.notification_timing === "string"
          ? prefs.notification_timing
          : existing?.notification_timing ?? "immediate";
      const categories = Array.isArray(prefs.announcement_categories)
        ? JSON.stringify(prefs.announcement_categories)
        : existing
          ? typeof existing.announcement_categories === "string"
            ? existing.announcement_categories
            : JSON.stringify(existing.announcement_categories ?? ["all"])
          : JSON.stringify(["all"]);

      try {
        await db
          .prepare(
            `INSERT INTO user_preferences
              (topscore_person_id, push_enabled, announcements_enabled, notification_timing,
               announcement_categories, score_notifications_enabled, league_announcements_enabled,
               game_announcements_enabled, pada_org_announcements_enabled, schedule_reminders_enabled,
               created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(topscore_person_id) DO UPDATE SET
               push_enabled = excluded.push_enabled,
               announcements_enabled = excluded.announcements_enabled,
               notification_timing = excluded.notification_timing,
               announcement_categories = excluded.announcement_categories,
               score_notifications_enabled = excluded.score_notifications_enabled,
               league_announcements_enabled = excluded.league_announcements_enabled,
               game_announcements_enabled = excluded.game_announcements_enabled,
               pada_org_announcements_enabled = excluded.pada_org_announcements_enabled,
               schedule_reminders_enabled = excluded.schedule_reminders_enabled,
               updated_at = excluded.updated_at`,
          )
          .bind(
            topscorePersonId,
            boolValue("push_enabled"),
            boolValue("announcements_enabled"),
            timing,
            categories,
            boolValue("score_notifications_enabled"),
            boolValue("league_announcements_enabled"),
            boolValue("game_announcements_enabled"),
            boolValue("pada_org_announcements_enabled"),
            boolValue("schedule_reminders_enabled"),
            existing?.created_at ?? nowIso,
            nowIso,
          )
          .run();

        const saved = await db
          .prepare("SELECT * FROM user_preferences WHERE topscore_person_id = ?")
          .bind(topscorePersonId)
          .first<Record<string, unknown>>();
        return jsonResponse({ data: saved ? normalizePreferencesRow(saved) : null });
      } catch (err) {
        console.error("user-preferences upsert failed:", err instanceof Error ? err.message : String(err));
        return jsonResponse({ error: "Failed to save preferences" }, 500);
      }
    }

    try {
      await db
        .prepare("DELETE FROM user_preferences WHERE topscore_person_id = ?")
        .bind(topscorePersonId)
        .run();
    } catch (err) {
      console.error("user-preferences delete failed:", err instanceof Error ? err.message : String(err));
      return jsonResponse({ error: "Failed to delete preferences" }, 500);
    }
    return jsonResponse({ message: "Preferences deleted" });
  } catch (err) {
    console.error("user-preferences error:", err instanceof Error ? err.message : String(err));
    return jsonResponse({ error: "Internal server error" }, 500);
  }
}
