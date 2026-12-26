// Announcement routes: create-announcement, manage-announcement,
// list-announcements, announcement-reads, announcement-signals, plus the
// feedback intake that previously wrote the `feedback` table directly.

import type { Env, ExecutionContext } from "../types.ts";
import { asBool, isRecord, jsonResponse, optionsResponse } from "../shared/cors.ts";
import { enforceRateLimit, readJsonBody } from "../shared/http.ts";
import { configureRuntime } from "../shared/runtime.ts";
import { tsFetch } from "../shared/topscore.ts";
import {
  getAudienceAnnouncement,
  listAudienceAnnouncements,
  resolveAudienceKeys,
} from "../shared/announcements.ts";
import { notifyUrgent } from "./notify.ts";

export const ANNOUNCEMENT_TARGET_TYPES = ["league", "division", "team"] as const;
export const ANNOUNCEMENT_TYPES = ["pada_org", "league_longterm", "game"] as const;
const TEAM_ADMIN_ROLES = new Set(["captain", "coach", "assistant_coach", "admin"]);
const ALLOWED_CONTENT_TAGS = new Set(["b", "i", "u", "em", "strong", "br", "p"]);
const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const MAX_SIGNAL_ROWS = 100;

function normalizeTeamRole(raw: unknown): string {
  const token = String(raw ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  switch (token) {
    case "":
      return "";
    case "team_admin":
    case "administrator":
      return "admin";
    case "team_captain":
      return "captain";
    case "asst_coach":
      return "assistant_coach";
    default:
      return token;
  }
}

export function sanitizeAnnouncementContent(input: unknown): string {
  if (typeof input !== "string") return "";
  return input
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, "")
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, "")
    .replace(/<\/?([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>/g, (match, rawName: string) => {
      const name = rawName.toLowerCase();
      if (!ALLOWED_CONTENT_TAGS.has(name)) return "";
      return match.startsWith("</") ? `</${name}>` : `<${name}>`;
    })
    .replace(/javascript:/gi, "")
    .replace(/vbscript:/gi, "")
    .replace(/data:text\/html/gi, "")
    .trim();
}

export function isSafeTargetId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 200 &&
    !/["(),\\\r\n]/.test(value)
  );
}

interface TopScorePerson {
  personId: string;
  personName: string;
}

async function audienceKeysFor(db: Env["DB"], announcementId: string): Promise<string[]> {
  try {
    const { results } = await db
      .prepare("SELECT audience_key FROM announcement_audiences WHERE announcement_id = ?")
      .bind(announcementId)
      .all<{ audience_key: string }>();
    return (results ?? [])
      .map((row) => row.audience_key)
      .filter((key): key is string => typeof key === "string" && key.length > 0);
  } catch (err) {
    console.error("audience lookup failed:", err instanceof Error ? err.message : String(err));
    return [];
  }
}

function signalStatement(
  db: Env["DB"],
  announcementId: string,
  kind: "created" | "updated" | "deleted",
  authorId: string | null,
  audienceKeys: string[],
) {
  return db
    .prepare(
      `INSERT INTO announcement_signals (announcement_id, kind, author_id, audience_json)
       VALUES (?, ?, ?, ?)`,
    )
    .bind(announcementId, kind, authorId, JSON.stringify(audienceKeys));
}

async function verifyTopScorePerson(
  token: string,
): Promise<{ ok: true; person: TopScorePerson } | { ok: false; response: Response }> {
  const res = await tsFetch("/api/persons/me", { token });
  if (res.status !== 200) {
    return { ok: false, response: jsonResponse({ error: "Invalid TopScore token" }, 401) };
  }
  const result = (res.body as { result?: unknown } | null)?.result;
  const raw = Array.isArray(result) ? result[0] : result;
  const person = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
  const rawId = person?.person_id ?? person?.id;
  if (!person || rawId === undefined || rawId === null || rawId === "") {
    return { ok: false, response: jsonResponse({ error: "Invalid TopScore response" }, 502) };
  }
  const first = typeof person.first_name === "string" ? person.first_name : "";
  const last = typeof person.last_name === "string" ? person.last_name : "";
  return {
    ok: true,
    person: { personId: String(rawId), personName: `${first} ${last}`.trim() },
  };
}

async function memberAdminRoleOnTeam(
  db: Env["DB"],
  personId: string,
  topscoreTeamId: string,
): Promise<string | null> {
  const row = await db
    .prepare(
      `SELECT tm.role AS role
       FROM team_members tm
       JOIN teams t ON t.id = tm.team_id
       WHERE tm.topscore_person_id = ? AND t.topscore_id = ?
       LIMIT 1`,
    )
    .bind(personId, topscoreTeamId)
    .first<{ role: string | null }>();
  if (!row) return null;
  const role = normalizeTeamRole(row.role);
  return TEAM_ADMIN_ROLES.has(role) ? role : null;
}

export async function handleCreateAnnouncement(
  req: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  configureRuntime(env);
  if (req.method === "OPTIONS") return optionsResponse();
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);
  const limited = await enforceRateLimit(env.DB, req, "create-announcement", 60, 60_000);
  if (limited) return limited;

  try {
    const parsed = await readJsonBody(req);
    if (!parsed.ok) return parsed.response;
    if (!isRecord(parsed.body)) return jsonResponse({ error: "Invalid JSON body" }, 400);

    const body = parsed.body;
    const token = typeof body.topscoreToken === "string" ? body.topscoreToken : "";
    const targetType = typeof body.targetType === "string" ? body.targetType : "";
    const targetId = body.targetId;
    const titleStr = typeof body.title === "string" ? body.title : body.title != null ? String(body.title) : "";
    const contentStr = typeof body.content === "string" ? body.content : body.content != null ? String(body.content) : "";

    if (!token || !targetType || !targetId || !titleStr || !contentStr) {
      return jsonResponse({ error: "Missing required fields" }, 400);
    }

    const trimmedTitle = titleStr.trim();
    const trimmedContent = sanitizeAnnouncementContent(contentStr);
    if (trimmedTitle.length === 0 || trimmedContent.length === 0) {
      return jsonResponse({ error: "Title and content must not be empty" }, 400);
    }
    if (trimmedTitle.length > 100 || trimmedContent.length > 2000) {
      return jsonResponse({ error: "Title or content exceeds maximum length" }, 400);
    }
    if (!isSafeTargetId(targetId)) {
      return jsonResponse({ error: "Invalid target_id" }, 400);
    }

    const expiresAtRaw = body.expiresAt;
    let expiresAtIso: string | null = null;
    if (expiresAtRaw !== undefined && expiresAtRaw !== null && expiresAtRaw !== "") {
      const parsedExpiry =
        typeof expiresAtRaw === "string" || typeof expiresAtRaw === "number"
          ? Date.parse(String(expiresAtRaw))
          : NaN;
      if (!Number.isFinite(parsedExpiry)) {
        return jsonResponse({ error: "Invalid expiresAt timestamp" }, 400);
      }
      expiresAtIso = new Date(parsedExpiry).toISOString();
    }

    const finalAnnouncementType =
      typeof body.announcementType === "string" && body.announcementType
        ? body.announcementType
        : "league_longterm";
    if (!(ANNOUNCEMENT_TYPES as readonly string[]).includes(finalAnnouncementType)) {
      return jsonResponse(
        { error: `Invalid announcement_type. Must be one of: ${ANNOUNCEMENT_TYPES.join(", ")}` },
        400,
      );
    }
    if (!(ANNOUNCEMENT_TARGET_TYPES as readonly string[]).includes(targetType)) {
      return jsonResponse(
        { error: `Invalid target_type. Must be one of: ${ANNOUNCEMENT_TARGET_TYPES.join(", ")}` },
        400,
      );
    }

    const verified = await verifyTopScorePerson(token);
    if (!verified.ok) return verified.response;
    const { personId, personName } = verified.person;

    const db = env.DB;
    const roleRow = await db
      .prepare("SELECT is_org_admin, is_coordinator FROM app_roles WHERE topscore_person_id = ?")
      .bind(personId)
      .first<{ is_org_admin: number; is_coordinator: number }>();
    const isOrgAdmin = asBool(roleRow?.is_org_admin);
    const isCoordinator = asBool(roleRow?.is_coordinator);

    let finalTargetType: string = targetType;
    let finalTargetId: string = targetId;
    if (finalAnnouncementType === "pada_org") {
      if (!isOrgAdmin) {
        return jsonResponse(
          { error: "Only league admins can create PADA organization announcements" },
          403,
        );
      }
      finalTargetType = "league";
      finalTargetId = "pada-global";
    }

    let canCreate = false;
    let authorRole = "member";
    if (isOrgAdmin || isCoordinator) {
      canCreate = true;
      authorRole = "league_admin";
    } else if (finalTargetType === "team") {
      const adminRole = await memberAdminRoleOnTeam(db, personId, finalTargetId);
      if (adminRole) {
        canCreate = true;
        authorRole = "team_captain";
      }
    }
    if (!canCreate) {
      return jsonResponse({ error: "Unauthorized to create this announcement" }, 403);
    }

    const nowIso = new Date().toISOString();
    const id = crypto.randomUUID();
    const urgent = body.isUrgent === true || body.isUrgent === "true";

    // Announcement row, audience index, and creation signal commit atomically.
    try {
      await db.batch([
        db
          .prepare(
            `INSERT INTO announcements
              (id, author_id, author_name, author_role, announcement_type, target_type,
               target_id, title, content, is_urgent, created_at, expires_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            id,
            personId,
            personName,
            authorRole,
            finalAnnouncementType,
            finalTargetType,
            finalTargetId,
            trimmedTitle,
            trimmedContent,
            urgent ? 1 : 0,
            nowIso,
            expiresAtIso,
          ),
        db
          .prepare("INSERT INTO announcement_audiences (announcement_id, audience_key) VALUES (?, ?)")
          .bind(id, finalTargetId),
        signalStatement(db, id, "created", personId, [finalTargetId]),
      ]);
    } catch (err) {
      console.error("create-announcement insert failed:", err instanceof Error ? err.message : String(err));
      return jsonResponse({ error: "Internal server error" }, 500);
    }

    const announcement = {
      id,
      author_id: personId,
      author_name: personName,
      author_role: authorRole,
      announcement_type: finalAnnouncementType,
      target_type: finalTargetType,
      target_id: finalTargetId,
      title: trimmedTitle,
      content: trimmedContent,
      is_urgent: urgent,
      created_at: nowIso,
      expires_at: expiresAtIso,
    };

    if (urgent) {
      const work = notifyUrgent(
        db,
        { record: { id }, topscoreToken: token },
        { waitUntil: (p) => ctx.waitUntil(p) },
      ).catch((err) => {
        console.error("In-process urgent notify failed:", err instanceof Error ? err.message : String(err));
      });
      ctx.waitUntil(work);
    }

    return jsonResponse(announcement, 201);
  } catch (err) {
    console.error("create-announcement error:", err instanceof Error ? err.message : String(err));
    return jsonResponse({ error: "Internal server error" }, 500);
  }
}

export async function handleManageAnnouncement(
  req: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  configureRuntime(env);
  if (req.method === "OPTIONS") return optionsResponse();
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);
  const limited = await enforceRateLimit(env.DB, req, "manage-announcement", 60, 60_000);
  if (limited) return limited;

  try {
    const parsed = await readJsonBody(req);
    if (!parsed.ok) return parsed.response;
    if (!isRecord(parsed.body)) return jsonResponse({ error: "Invalid JSON body" }, 400);
    const body = parsed.body;

    const token = typeof body.topscoreToken === "string" ? body.topscoreToken : "";
    const announcementId = body.announcementId;
    const action = body.action;
    if (!token || !announcementId || !action) {
      return jsonResponse({ error: "Missing required fields" }, 400);
    }
    if (typeof announcementId !== "string" || !UUID_RE.test(announcementId)) {
      return jsonResponse({ error: "Invalid announcementId" }, 400);
    }
    if (typeof action !== "string" || !["delete", "expire", "toggle_urgent"].includes(action)) {
      return jsonResponse({ error: "Invalid action" }, 400);
    }

    const verified = await verifyTopScorePerson(token);
    if (!verified.ok) return verified.response;
    const { personId } = verified.person;

    const db = env.DB;
    const roleRow = await db
      .prepare("SELECT is_org_admin, is_coordinator FROM app_roles WHERE topscore_person_id = ?")
      .bind(personId)
      .first<{ is_org_admin: number; is_coordinator: number }>();
    const isOrgAdmin = asBool(roleRow?.is_org_admin);
    const isCoordinator = asBool(roleRow?.is_coordinator);

    const announcement = await db
      .prepare(
        `SELECT id, author_id, announcement_type, target_type, target_id, is_urgent, expires_at
         FROM announcements WHERE id = ?`,
      )
      .bind(announcementId)
      .first<{
        id: string;
        author_id: string;
        announcement_type: string;
        target_type: string;
        target_id: string;
        is_urgent: number;
        expires_at: string | null;
      }>();
    if (!announcement) {
      return jsonResponse({ error: "Announcement not found" }, 404);
    }

    let canManage =
      isOrgAdmin ||
      announcement.author_id === personId ||
      (isCoordinator && announcement.announcement_type !== "pada_org");

    if (!canManage && announcement.target_type === "team") {
      const adminRole = await memberAdminRoleOnTeam(db, personId, announcement.target_id);
      if (adminRole) canManage = true;
    }
    if (!canManage) {
      return jsonResponse({ error: "Unauthorized to manage this announcement" }, 403);
    }

    const audienceKeys = await audienceKeysFor(db, announcementId);
    if (audienceKeys.length === 0 && announcement.target_id) {
      audienceKeys.push(announcement.target_id);
    }

    if (action === "delete") {
      // Signal snapshot and deletion commit together; the signal survives the
      // announcement row because announcement_signals no longer uses an FK.
      try {
        await db.batch([
          signalStatement(db, announcementId, "deleted", announcement.author_id, audienceKeys),
          db.prepare("DELETE FROM announcements WHERE id = ?").bind(announcementId),
        ]);
      } catch (err) {
        console.error("Failed to delete announcement:", err instanceof Error ? err.message : String(err));
        return jsonResponse({ error: "Internal server error" }, 500);
      }
    } else if (action === "expire") {
      await db.batch([
        db
          .prepare("UPDATE announcements SET expires_at = ? WHERE id = ?")
          .bind(new Date().toISOString(), announcementId),
        signalStatement(db, announcementId, "updated", announcement.author_id, audienceKeys),
      ]);
    } else {
      const becomesUrgent = body.isUrgent === true || body.isUrgent === "true";
      await db.batch([
        db
          .prepare("UPDATE announcements SET is_urgent = ? WHERE id = ?")
          .bind(becomesUrgent ? 1 : 0, announcementId),
        signalStatement(db, announcementId, "updated", announcement.author_id, audienceKeys),
      ]);

      const isExpired = announcement.expires_at
        ? Date.parse(announcement.expires_at) <= Date.now()
        : false;
      if (becomesUrgent && !asBool(announcement.is_urgent) && !isExpired) {
        const work = notifyUrgent(
          db,
          { announcement_id: announcementId, topscoreToken: token },
          { waitUntil: (p) => ctx.waitUntil(p) },
        ).catch(
          (err) => {
            console.error("In-process toggle notify failed:", err instanceof Error ? err.message : String(err));
          },
        );
        ctx.waitUntil(work);
      }
    }

    return jsonResponse({ success: true });
  } catch (err) {
    console.error("manage-announcement error:", err instanceof Error ? err.message : String(err));
    return jsonResponse({ error: "Internal server error" }, 500);
  }
}

export async function handleListAnnouncements(
  req: Request,
  env: Env,
  _ctx: ExecutionContext,
): Promise<Response> {
  configureRuntime(env);
  if (req.method === "OPTIONS") return optionsResponse();
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);
  const limited = await enforceRateLimit(env.DB, req, "list-announcements", 120, 60_000);
  if (limited) return limited;

  try {
    const parsed = await readJsonBody(req);
    if (!parsed.ok) return parsed.response;
    if (!isRecord(parsed.body)) return jsonResponse({ error: "Invalid JSON body" }, 400);
    const body = parsed.body;

    const token = typeof body.topscoreToken === "string" ? body.topscoreToken : "";
    if (!token) return jsonResponse({ error: "Missing topscoreToken" }, 400);

    const meRes = await tsFetch("/api/persons/me", { token });
    if (meRes.status !== 200) return jsonResponse({ error: "Invalid TopScore token" }, 401);
    const rawResult = (meRes.body as { result?: unknown } | null)?.result;
    const rawPerson = Array.isArray(rawResult) ? rawResult[0] : rawResult;
    const person = rawPerson && typeof rawPerson === "object" ? (rawPerson as Record<string, unknown>) : null;
    const rawId = person?.person_id ?? person?.id;
    if (rawId === undefined || rawId === null || rawId === "") {
      return jsonResponse({ error: "Invalid TopScore token" }, 401);
    }
    const personId = String(rawId);

    const db = env.DB;
    const audienceKeys = await resolveAudienceKeys(db, personId, token);
    const action = body.action === "get" ? "get" : "list";

    if (action === "get") {
      const id = typeof body.id === "string" ? body.id : "";
      if (!UUID_RE.test(id)) return jsonResponse({ error: "Invalid announcement id" }, 400);
      const row = await getAudienceAnnouncement(db, personId, token, id, audienceKeys);
      return jsonResponse({ data: row ?? null });
    }

    const requestedLimit = Number(body.limit ?? 50);
    const limit = Math.min(
      Math.max(Number.isFinite(requestedLimit) ? Math.floor(requestedLimit) : 50, 1),
      100,
    );
    const requestedOffset = Number(body.offset ?? 0);
    const offset = Math.max(Number.isFinite(requestedOffset) ? Math.floor(requestedOffset) : 0, 0);

    const result = await listAudienceAnnouncements(db, personId, token, { limit, offset, audienceKeys });
    return jsonResponse({ data: result.rows, pagination: result.pagination });
  } catch (err) {
    console.error("list-announcements error:", err instanceof Error ? err.message : String(err));
    return jsonResponse({ error: "Internal server error" }, 500);
  }
}

export async function handleAnnouncementReads(
  req: Request,
  env: Env,
  _ctx: ExecutionContext,
): Promise<Response> {
  configureRuntime(env);
  if (req.method === "OPTIONS") return optionsResponse();
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);
  const limited = await enforceRateLimit(env.DB, req, "announcement-reads", 120, 60_000);
  if (limited) return limited;

  try {
    const parsed = await readJsonBody(req);
    if (!parsed.ok) return parsed.response;
    if (!isRecord(parsed.body)) return jsonResponse({ error: "Invalid JSON body" }, 400);
    const body = parsed.body;

    const token = typeof body.topscoreToken === "string" ? body.topscoreToken : "";
    if (!token) return jsonResponse({ error: "Missing topscoreToken" }, 400);
    const announcementId = typeof body.announcementId === "string" ? body.announcementId : "";
    if (!UUID_RE.test(announcementId)) return jsonResponse({ error: "Invalid announcement id" }, 400);

    const verified = await verifyTopScorePerson(token);
    if (!verified.ok) return verified.response;
    const personId = verified.person.personId;

    // Only audience members (or the author) may record a read receipt. Use the
    // same audience-scoped lookup as list/get so existence is not leaked.
    const audienceKeys = await resolveAudienceKeys(env.DB, personId, token);
    const visible = await getAudienceAnnouncement(env.DB, personId, token, announcementId, audienceKeys);
    if (!visible) return jsonResponse({ error: "Announcement not found" }, 404);

    await env.DB
      .prepare(
        `INSERT OR IGNORE INTO announcement_reads (id, announcement_id, user_id, read_at)
         VALUES (?, ?, ?, ?)`,
      )
      .bind(crypto.randomUUID(), announcementId, personId, new Date().toISOString())
      .run();

    return jsonResponse({ success: true });
  } catch (err) {
    console.error("announcement-reads error:", err instanceof Error ? err.message : String(err));
    return jsonResponse({ error: "Internal server error" }, 500);
  }
}

export async function handleAnnouncementSignals(
  req: Request,
  env: Env,
  _ctx: ExecutionContext,
): Promise<Response> {
  configureRuntime(env);
  if (req.method === "OPTIONS") return optionsResponse();
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);
  const limited = await enforceRateLimit(env.DB, req, "announcement-signals", 240, 60_000);
  if (limited) return limited;

  try {
    const parsed = await readJsonBody(req);
    if (!parsed.ok) return parsed.response;
    if (!isRecord(parsed.body)) return jsonResponse({ error: "Invalid JSON body" }, 400);
    const body = parsed.body;

    const token = typeof body.topscoreToken === "string" ? body.topscoreToken : "";
    if (!token) return jsonResponse({ error: "Missing topscoreToken" }, 400);

    const verified = await verifyTopScorePerson(token);
    if (!verified.ok) return verified.response;
    const personId = verified.person.personId;

    const db = env.DB;
    if (body.afterId === undefined || body.afterId === null) {
      const row = await db
        .prepare("SELECT COALESCE(MAX(id), 0) AS max_id FROM announcement_signals")
        .first<{ max_id: number }>();
      return jsonResponse({ data: [], latestId: Number(row?.max_id ?? 0) });
    }

    const afterId = Number(body.afterId);
    if (!Number.isFinite(afterId) || afterId < 0) {
      return jsonResponse({ error: "Invalid afterId" }, 400);
    }
    const requestedLimit = Number(body.limit ?? MAX_SIGNAL_ROWS);
    const limit = Math.min(
      Math.max(Number.isFinite(requestedLimit) ? Math.floor(requestedLimit) : MAX_SIGNAL_ROWS, 1),
      MAX_SIGNAL_ROWS,
    );

    // Fetch at most MAX_SIGNAL_ROWS new rows so the cursor always advances,
    // then keep only signals the caller is allowed to see: either the
    // announcement author or a member of the snapshotted audience.
    const { results } = await db
      .prepare(
        `SELECT id, announcement_id, kind, author_id, audience_json, created_at
         FROM announcement_signals
         WHERE id > ?
         ORDER BY id ASC
         LIMIT ?`,
      )
      .bind(Math.floor(afterId), limit)
      .all<{
        id: number;
        announcement_id: string | null;
        kind: string;
        author_id: string | null;
        audience_json: string | null;
        created_at: string;
      }>();
    const candidates = results ?? [];
    const latestId = candidates.length > 0 ? Number(candidates[candidates.length - 1].id) : Math.floor(afterId);
    if (candidates.length === 0) return jsonResponse({ data: [], latestId });

    let audienceSet: Set<string> | null = null;
    const visible: Array<{ id: number; announcement_id: string | null; kind: string; created_at: string }> = [];
    for (const row of candidates) {
      let allowed = row.author_id === personId;
      if (!allowed) {
        let keys: unknown = [];
        try {
          keys = JSON.parse(row.audience_json ?? "[]");
        } catch {
          keys = [];
        }
        if (Array.isArray(keys) && keys.length > 0) {
          if (!audienceSet) {
            audienceSet = new Set(await resolveAudienceKeys(db, personId, token));
          }
          allowed = keys.some((key) => typeof key === "string" && audienceSet!.has(key));
        }
      }
      if (allowed) {
        visible.push({
          id: Number(row.id),
          announcement_id: row.announcement_id,
          kind: row.kind,
          created_at: row.created_at,
        });
      }
    }
    return jsonResponse({ data: visible, latestId });
  } catch (err) {
    console.error("announcement-signals error:", err instanceof Error ? err.message : String(err));
    return jsonResponse({ error: "Internal server error" }, 500);
  }
}

// ─── feedback (new route replacing the direct Supabase insert) ───────────────

export async function handleFeedback(
  req: Request,
  env: Env,
  _ctx: ExecutionContext,
): Promise<Response> {
  configureRuntime(env);
  if (req.method === "OPTIONS") return optionsResponse();
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);
  const limited = await enforceRateLimit(env.DB, req, "feedback", 20, 60_000);
  if (limited) return limited;

  try {
    const parsed = await readJsonBody(req);
    if (!parsed.ok) return parsed.response;
    if (!isRecord(parsed.body)) return jsonResponse({ error: "Invalid JSON body" }, 400);
    const body = parsed.body;

    const category = typeof body.category === "string" ? body.category : "";
    if (category !== "bug" && category !== "feature") {
      return jsonResponse({ error: "Invalid feedback category" }, 400);
    }
    const subject = typeof body.subject === "string" ? body.subject.trim() : "";
    const description = typeof body.description === "string" ? body.description.trim() : "";
    if (!subject || !description) {
      return jsonResponse({ error: "Subject and description are required" }, 400);
    }
    if (subject.length > 200 || description.length > 5000) {
      return jsonResponse({ error: "Subject or description is too long" }, 400);
    }

    const pickOptional = (value: unknown, max: number): string | null =>
      typeof value === "string" && value.trim().length > 0 ? value.trim().slice(0, max) : null;

    const appVersion = pickOptional(body.appVersion ?? body.app_version, 32);
    const platform = pickOptional(body.platform, 32);
    const osVersion = pickOptional(body.osVersion ?? body.os_version, 128);

    // Attribution comes only from a verified TopScore token. Client-supplied
    // user ids are ignored so feedback cannot be forged against another user.
    const feedbackToken =
      typeof body.topscoreToken === "string"
        ? body.topscoreToken
        : typeof body.topscore_token === "string"
          ? body.topscore_token
          : "";
    let personId: string | null = null;
    if (feedbackToken) {
      const verified = await verifyTopScorePerson(feedbackToken);
      if (!verified.ok) return verified.response;
      personId = verified.person.personId;
    }

    await env.DB
      .prepare(
        `INSERT INTO feedback
          (id, category, subject, description, app_version, platform, os_version, topscore_person_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        crypto.randomUUID(),
        category,
        subject,
        description,
        appVersion,
        platform,
        osVersion,
        personId,
        new Date().toISOString(),
      )
      .run();

    return jsonResponse({ success: true }, 201);
  } catch (err) {
    console.error("feedback error:", err instanceof Error ? err.message : String(err));
    return jsonResponse({ error: "Internal server error" }, 500);
  }
}
