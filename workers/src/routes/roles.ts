// Role/capability routes: me-bootstrap, sync-my-roles, user-capabilities,
// sync-team-members.

import type { D1Database, D1PreparedStatement, Env, ExecutionContext } from "../types.ts";
import { asBool, isRecord, jsonResponse, optionsResponse, timingSafeEqual } from "../shared/cors.ts";
import { enforceRateLimit, readJsonBody } from "../shared/http.ts";
import {
  callerFailureResponse,
  hashToken,
  resolveCaller,
  type ResolvedCaller,
  type ResolvedPerson,
} from "../shared/topscore.ts";
import { MANAGED_MEMBER_ROLES, normalizeTeamRole, runRoleSync } from "../shared/roles.ts";
import { inputChunks } from "../shared/sql.ts";
import { runtime } from "../shared/runtime.ts";
import { configureRuntime } from "../shared/runtime.ts";
import { tsGetSequential } from "../shared/tsSequential.ts";
import { getAppToken } from "../shared/topscore.ts";

const ROLE_SYNC_TTL_MS = 24 * 60 * 60 * 1000;
const PERSON_CACHE_TTL_MS = 60 * 1000;
const MAX_PERSON_CACHE = 500;

interface CachedPerson {
  person: ResolvedPerson;
  expiresAt: number;
}

const personCache = new Map<string, CachedPerson>();
const syncInFlight = new Map<string, Promise<RoleSyncOutcome>>();
const ROLE_RATE_WINDOW_MS = 60_000;

interface RoleSyncOutcome {
  ok: boolean;
  syncedAt: string | null;
  error?: string;
}

export function resetRoleRouteStateForTests(): void {
  personCache.clear();
  syncInFlight.clear();
}

async function recordRoleSyncSuccess(db: D1Database, personId: string, nowIso: string): Promise<void> {
  try {
    await db
      .prepare(
        `INSERT INTO role_sync_state (topscore_person_id, synced_at, last_error)
         VALUES (?, ?, NULL)
         ON CONFLICT(topscore_person_id) DO UPDATE SET
           synced_at = excluded.synced_at,
           last_error = NULL`,
      )
      .bind(personId, nowIso)
      .run();
  } catch (err) {
    console.error("role_sync_state upsert error:", err instanceof Error ? err.message : String(err));
  }
}

async function recordRoleSyncFailure(db: D1Database, personId: string, message: string): Promise<void> {
  try {
    await db
      .prepare(
        `INSERT INTO role_sync_state (topscore_person_id, synced_at, last_error)
         VALUES (?, NULL, ?)
         ON CONFLICT(topscore_person_id) DO UPDATE SET last_error = excluded.last_error`,
      )
      .bind(personId, message.slice(0, 500))
      .run();
  } catch (err) {
    console.error("role_sync_state error update failed:", err instanceof Error ? err.message : String(err));
  }
}

async function cachedResolveCaller(token: string): Promise<ResolvedCaller> {
  const key = await hashToken(token);
  const now = Date.now();
  const cached = personCache.get(key);
  if (cached && cached.expiresAt > now) return { ok: true, person: cached.person };
  const resolved = await resolveCaller(token, 1);
  if (!resolved.ok) return resolved;
  const person = resolved.person;
  if (personCache.size >= MAX_PERSON_CACHE) {
    for (const [k, v] of personCache) {
      if (v.expiresAt <= now) personCache.delete(k);
    }
    while (personCache.size >= MAX_PERSON_CACHE) {
      const oldest = personCache.keys().next().value;
      if (oldest === undefined) break;
      personCache.delete(oldest);
    }
  }
  personCache.set(key, { person, expiresAt: now + PERSON_CACHE_TTL_MS });
  return { ok: true, person };
}

async function syncRolesOnce(
  db: D1Database,
  personId: string,
  token: string,
): Promise<RoleSyncOutcome> {
  const existing = syncInFlight.get(personId);
  if (existing) return existing;
  const work = (async (): Promise<RoleSyncOutcome> => {
    const nowIso = new Date().toISOString();
    try {
      await runRoleSync(db, personId, token);
      await recordRoleSyncSuccess(db, personId, nowIso);
      return { ok: true, syncedAt: nowIso };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error("me-bootstrap role sync failed:", message);
      await recordRoleSyncFailure(db, personId, message);
      return { ok: false, syncedAt: null, error: "Role sync failed" };
    }
  })();
  syncInFlight.set(personId, work);
  try {
    return await work;
  } finally {
    syncInFlight.delete(personId);
  }
}

export async function handleMeBootstrap(
  req: Request,
  env: Env,
  _ctx: ExecutionContext,
): Promise<Response> {
  configureRuntime(env);
  if (req.method === "OPTIONS") return optionsResponse();
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);
  const limited = await enforceRateLimit(env.DB, req, "me-bootstrap", 60, ROLE_RATE_WINDOW_MS);
  if (limited) return limited;
  try {
    const parsed = await readJsonBody(req);
    if (!parsed.ok) return parsed.response;
    if (!isRecord(parsed.body)) return jsonResponse({ error: "Expected a JSON object" }, 400);
    const body = parsed.body;

    const token = typeof body.topscoreToken === "string" ? body.topscoreToken : "";
    if (!token) return jsonResponse({ error: "Missing topscoreToken" }, 400);

    const caller = await cachedResolveCaller(token);
    if (!caller.ok) return callerFailureResponse(caller);

    const db = env.DB;
    const personId = caller.person.personId;
    const now = Date.now();

    const syncRow = await db
      .prepare("SELECT synced_at, last_error FROM role_sync_state WHERE topscore_person_id = ?")
      .bind(personId)
      .first<{ synced_at: string | null; last_error: string | null }>();

    let syncedAtIso: string | null =
      typeof syncRow?.synced_at === "string" ? syncRow.synced_at : null;
    const syncedAtMs = syncedAtIso ? Date.parse(syncedAtIso) : NaN;
    const force = body.forceRoleSync === true;
    let roleSyncFresh = Number.isFinite(syncedAtMs) && now - syncedAtMs < ROLE_SYNC_TTL_MS;
    let roleSyncError: string | undefined;

    if (force || !roleSyncFresh) {
      const outcome = await syncRolesOnce(db, personId, token);
      if (outcome.ok && outcome.syncedAt) {
        syncedAtIso = outcome.syncedAt;
        roleSyncFresh = true;
      } else {
        roleSyncError = outcome.error;
        roleSyncFresh = Number.isFinite(syncedAtMs) && now - syncedAtMs < ROLE_SYNC_TTL_MS;
      }
    }

    const [roleRow, membershipsResult] = await Promise.all([
      db
        .prepare("SELECT is_org_admin, is_coordinator FROM app_roles WHERE topscore_person_id = ?")
        .bind(personId)
        .first<{ is_org_admin: number; is_coordinator: number }>(),
      db
        .prepare(
          `SELECT tm.role AS role, t.topscore_id AS topscore_id
           FROM team_members tm
           JOIN teams t ON t.id = tm.team_id
           WHERE tm.topscore_person_id = ?`,
        )
        .bind(personId)
        .all<{ role: string | null; topscore_id: string | null }>(),
    ]);

    const teamRoles: Record<string, string> = {};
    for (const row of membershipsResult.results ?? []) {
      const role = normalizeTeamRole(row.role);
      if (typeof row.topscore_id === "string" && row.topscore_id.length > 0 && role) {
        teamRoles[row.topscore_id] = role;
      }
    }

    const response: Record<string, unknown> = {
      personId,
      person: caller.person.raw,
      capabilities: {
        is_org_admin: asBool(roleRow?.is_org_admin),
        is_coordinator: asBool(roleRow?.is_coordinator),
        can_edit_site: caller.person.canEditSite,
        team_roles: teamRoles,
      },
      rolesSyncedAt: syncedAtIso,
      roleSyncFresh,
    };
    if (roleSyncError) response.roleSyncError = roleSyncError;
    return jsonResponse(response);
  } catch (err) {
    console.error("me-bootstrap error:", err instanceof Error ? err.message : String(err));
    return jsonResponse({ error: "Internal server error" }, 500);
  }
}

export async function handleSyncMyRoles(
  req: Request,
  env: Env,
  _ctx: ExecutionContext,
): Promise<Response> {
  configureRuntime(env);
  if (req.method === "OPTIONS") return optionsResponse();
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);
  const limited = await enforceRateLimit(env.DB, req, "sync-my-roles", 20, ROLE_RATE_WINDOW_MS);
  if (limited) return limited;
  let personId: string | null = null;
  try {
    const parsed = await readJsonBody(req);
    if (!parsed.ok) return parsed.response;
    if (!isRecord(parsed.body)) return jsonResponse({ error: "Invalid JSON body" }, 400);
    const body = parsed.body;

    const token = typeof body.topscoreToken === "string" ? body.topscoreToken : "";
    if (!token) return jsonResponse({ error: "Missing topscoreToken" }, 400);

    const caller = await resolveCaller(token);
    if (!caller.ok) return callerFailureResponse(caller);
    personId = caller.person.personId;

    const result = await runRoleSync(env.DB, caller.person.personId, token);
    await recordRoleSyncSuccess(env.DB, caller.person.personId, new Date().toISOString());
    return jsonResponse({
      ok: true,
      teams: result.teams,
      teamMembersUpserted: result.teamMembersUpserted,
      teamMembersRemoved: result.teamMembersRemoved,
      coordinatorTeams: result.coordinatorTeams,
      adminTeams: result.adminTeams,
      registrationsProbe: result.registrationsProbe,
      probesOk: result.probesOk,
      is_coordinator: result.isCoordinator,
      is_org_admin: result.isOrgAdmin,
      appRolesAction: result.appRolesAction,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (personId) await recordRoleSyncFailure(env.DB, personId, message);
    if (message.includes("TopScore teams lookup failed")) {
      return jsonResponse({ error: "TopScore teams lookup failed; nothing was changed" }, 502);
    }
    console.error("sync-my-roles error:", err);
    return jsonResponse({ error: "Internal server error" }, 500);
  }
}

export async function handleUserCapabilities(
  req: Request,
  env: Env,
  _ctx: ExecutionContext,
): Promise<Response> {
  configureRuntime(env);
  if (req.method === "OPTIONS") return optionsResponse();
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);
  const limited = await enforceRateLimit(env.DB, req, "user-capabilities", 60, ROLE_RATE_WINDOW_MS);
  if (limited) return limited;
  try {
    const parsed = await readJsonBody(req);
    if (!parsed.ok) return parsed.response;
    if (!isRecord(parsed.body)) return jsonResponse({ error: "Invalid JSON body" }, 400);
    const body = parsed.body;

    const token = typeof body.topscoreToken === "string" ? body.topscoreToken : "";
    if (!token) return jsonResponse({ error: "Missing topscoreToken" }, 400);

    const caller = await resolveCaller(token);
    if (!caller.ok) return callerFailureResponse(caller);

    const db = env.DB;
    const roleRow = await db
      .prepare("SELECT is_org_admin, is_coordinator FROM app_roles WHERE topscore_person_id = ?")
      .bind(caller.person.personId)
      .first<{ is_org_admin: number; is_coordinator: number }>();

    const result: {
      is_org_admin: boolean;
      is_coordinator: boolean;
      can_edit_site: boolean;
      team_roles?: Record<string, string>;
    } = {
      is_org_admin: asBool(roleRow?.is_org_admin),
      is_coordinator: asBool(roleRow?.is_coordinator),
      can_edit_site: caller.person.canEditSite,
    };

    if (body.includeTeamRoles === true) {
      const { results } = await db
        .prepare(
          `SELECT tm.role AS role, t.topscore_id AS topscore_id
           FROM team_members tm
           JOIN teams t ON t.id = tm.team_id
           WHERE tm.topscore_person_id = ?`,
        )
        .bind(caller.person.personId)
        .all<{ role: string | null; topscore_id: string | null }>();
      const teamRoles: Record<string, string> = {};
      for (const row of results ?? []) {
        const role = normalizeTeamRole(row.role);
        if (typeof row.topscore_id === "string" && row.topscore_id.length > 0 && role) {
          teamRoles[row.topscore_id] = role;
        }
      }
      result.team_roles = teamRoles;
    }

    return jsonResponse(result);
  } catch (err) {
    console.error("user-capabilities error:", err);
    return jsonResponse({ error: "Internal server error" }, 500);
  }
}

// ─── sync-team-members ───────────────────────────────────────────────────────

const MAX_PAGES = 10;
const DEFAULT_MAX_EVENTS = 5;
const HARD_MAX_EVENTS = 20;

function normalizeRegistrationRole(raw: unknown): string {
  const token = String(raw ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  switch (token) {
    case "":
      return "player";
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

function pickPersonId(row: Record<string, unknown>): string | null {
  const person = row.Person as Record<string, unknown> | undefined;
  const nested = row.person as Record<string, unknown> | undefined;
  const value = row.person_id ?? person?.id ?? nested?.id ?? nested?.person_id;
  if (value === undefined || value === null || value === "") return null;
  return String(value);
}

function pickTeam(row: Record<string, unknown>): { id: string; name?: string; division?: string } | null {
  const team = (row.Team ?? row.team) as Record<string, unknown> | undefined;
  const rawId = row.team_id ?? team?.id;
  if (rawId === undefined || rawId === null || rawId === "") return null;
  const name =
    typeof team?.name === "string"
      ? team.name
      : typeof row.team_name === "string"
        ? row.team_name
        : undefined;
  const division =
    typeof row.division_name === "string"
      ? row.division_name
      : typeof team?.division_name === "string"
        ? team.division_name
        : typeof team?.division === "string"
          ? team.division
          : undefined;
  return { id: String(rawId), name, division };
}

function pickRole(row: Record<string, unknown>): string {
  const person = row.Person as Record<string, unknown> | undefined;
  return normalizeRegistrationRole(row.role ?? row.registration_role ?? person?.role);
}

async function runStatements(db: D1Database, statements: D1PreparedStatement[]): Promise<void> {
  for (const group of inputChunks(statements, 20)) {
    await db.batch(group);
  }
}

async function tsGetStaff(path: string, token: string): Promise<unknown | null> {
  return tsGetSequential(path, token, { attempts: 3, delayMs: 400, timeoutMs: 8000 });
}

interface StaffPagesResult {
  ok: boolean;
  rows: Array<Record<string, unknown>>;
  complete: boolean;
}

function envelopeTotalPages(payload: unknown): number | null {
  if (!payload || typeof payload !== "object") return null;
  const record = payload as Record<string, unknown>;
  const raw = record.total_pages ?? record.totalPages;
  if (raw === undefined || raw === null || raw === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;
}

function envelopeCount(payload: unknown): number | null {
  if (!payload || typeof payload !== "object") return null;
  const record = payload as Record<string, unknown>;
  const raw = record.count ?? record.total;
  if (raw === undefined || raw === null || raw === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;
}

async function tsGetAllStaffPages(
  path: string,
  token: string,
  maxPages: number,
): Promise<StaffPagesResult> {
  const rows: Array<Record<string, unknown>> = [];
  const sep = path.includes("?") ? "&" : "?";
  for (let page = 1; page <= maxPages; page++) {
    const payload = await tsGetStaff(`${path}${sep}per_page=100&page=${page}`, token);
    if (payload === null) return { ok: false, rows, complete: false };
    const result = (payload as { result?: unknown } | null)?.result;
    if (!Array.isArray(result)) return { ok: false, rows, complete: false };
    const batch = result as Array<Record<string, unknown>>;
    rows.push(...batch);

    const totalPages = envelopeTotalPages(payload);
    if (totalPages !== null) {
      if (page >= totalPages) return { ok: true, rows, complete: true };
      if (batch.length === 0) return { ok: true, rows, complete: false };
      continue;
    }
    const count = envelopeCount(payload);
    if (count !== null) {
      if (rows.length >= count) return { ok: true, rows, complete: true };
      if (batch.length === 0) return { ok: true, rows, complete: false };
      continue;
    }
    if (batch.length < 100) return { ok: true, rows, complete: true };
  }
  return { ok: true, rows, complete: false };
}

export async function handleSyncTeamMembers(
  req: Request,
  env: Env,
  _ctx: ExecutionContext,
): Promise<Response> {
  configureRuntime(env);
  if (req.method === "OPTIONS") return optionsResponse();
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);
  const limited = await enforceRateLimit(env.DB, req, "sync-team-members", 10, ROLE_RATE_WINDOW_MS);
  if (limited) return limited;
  try {
    const parsed = await readJsonBody(req);
    if (!parsed.ok) return parsed.response;
    if (!isRecord(parsed.body)) return jsonResponse({ error: "Invalid JSON body" }, 400);
    const body = parsed.body;

    const db = env.DB;
    const config = runtime();
    const token = typeof body.topscoreToken === "string" ? body.topscoreToken : "";

    let serviceAuthorized = false;
    if (config.serviceSecret && typeof body.serviceToken === "string") {
      serviceAuthorized = await timingSafeEqual(body.serviceToken, config.serviceSecret);
    }
    let serviceHeader = false;
    if (config.serviceSecret) {
      const authHeader = req.headers.get("authorization") ?? "";
      const bearer = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
      if (bearer.length > 0) serviceHeader = await timingSafeEqual(bearer, config.serviceSecret);
    }

    const isServiceCaller = serviceAuthorized || serviceHeader;
    let effectiveToken = token;
    if (!effectiveToken && isServiceCaller) {
      effectiveToken = (await getAppToken()) ?? "";
    }
    if (!effectiveToken) return jsonResponse({ error: "Missing topscoreToken" }, 400);

    let callerPersonId: string | null = null;
    if (!isServiceCaller) {
      const caller = await resolveCaller(effectiveToken);
      if (!caller.ok) return callerFailureResponse(caller);
      callerPersonId = caller.person.personId;
      const roleRow = await db
        .prepare("SELECT is_org_admin, is_coordinator FROM app_roles WHERE topscore_person_id = ?")
        .bind(callerPersonId)
        .first<{ is_org_admin: number; is_coordinator: number }>();
      if (!roleRow || (!asBool(roleRow.is_org_admin) && !asBool(roleRow.is_coordinator))) {
        return jsonResponse({ error: "Coordinator or admin role required" }, 403);
      }
    }

    const requested = Number(body.maxEvents ?? DEFAULT_MAX_EVENTS);
    const maxEvents = Math.min(
      Math.max(Number.isFinite(requested) ? Math.floor(requested) : DEFAULT_MAX_EVENTS, 1),
      HARD_MAX_EVENTS,
    );

    const eventsFetch = await tsGetAllStaffPages(
      `/api/events?start=current&fields%5B%5D=Divisions`,
      effectiveToken,
      5,
    );
    if (!eventsFetch.ok) {
      // Never treat an upstream failure as "zero events": that would look like
      // a successful empty sync and could later drive pruning.
      return jsonResponse({ error: "TopScore events lookup failed; nothing was changed" }, 502);
    }
    const events = eventsFetch.rows;
    const allEventIds = events
      .map((event) => event?.id)
      .filter((id): id is string | number => id !== undefined && id !== null)
      .map(String);
    let scanComplete =
      eventsFetch.complete && events.length <= maxEvents && allEventIds.length === events.length;
    const eventIds = allEventIds.slice(0, maxEvents);

    let registrations = 0;
    let teamRows = 0;
    let memberRows = 0;
    let membersRemoved = 0;
    const teamCache = new Map<string, { name?: string; division?: string }>();
    const registrationsByEvent = new Map<string, Array<Record<string, unknown>>>();

    for (const eventId of eventIds) {
      const registrationsFetch = await tsGetAllStaffPages(
        `/api/registrations?event_id=${encodeURIComponent(eventId)}`,
        effectiveToken,
        MAX_PAGES,
      );
      if (!registrationsFetch.ok) {
        return jsonResponse(
          { error: "TopScore registrations lookup failed; nothing was changed" },
          502,
        );
      }
      if (!registrationsFetch.complete) scanComplete = false;
      const rows = registrationsFetch.rows;
      registrationsByEvent.set(eventId, rows);
      registrations += rows.length;

      for (const row of rows) {
        const team = pickTeam(row);
        if (!team) continue;
        const cached = teamCache.get(team.id) ?? {};
        teamCache.set(team.id, {
          name: cached.name ?? team.name,
          division: cached.division ?? team.division,
        });
      }
    }

    const topscoreIds = [...teamCache.keys()];
    if (topscoreIds.length > 0) {
      const nowIso = new Date().toISOString();
      const statements = topscoreIds.map((topscoreId) =>
        db
          .prepare(
            `INSERT INTO teams (id, topscore_id, name, division, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(topscore_id) DO UPDATE SET
               name = excluded.name,
               division = excluded.division,
               updated_at = excluded.updated_at`,
          )
          .bind(
            crypto.randomUUID(),
            topscoreId,
            teamCache.get(topscoreId)?.name ?? `Team ${topscoreId}`,
            teamCache.get(topscoreId)?.division ?? null,
            nowIso,
            nowIso,
          ),
      );
      await runStatements(db, statements);

      const teamIdByTopscoreId = new Map<string, string>();
      for (const chunk of inputChunks(topscoreIds, 80)) {
        const placeholders = chunk.map(() => "?").join(", ");
        const { results } = await db
          .prepare(`SELECT id, topscore_id FROM teams WHERE topscore_id IN (${placeholders})`)
          .bind(...chunk)
          .all<{ id: string; topscore_id: string }>();
        for (const team of results ?? []) {
          teamIdByTopscoreId.set(String(team.topscore_id), String(team.id));
        }
      }
      // Report the number of teams actually upserted (distinct TopScore ids).
      teamRows = teamIdByTopscoreId.size;

      const memberships: Array<{ team_id: string; topscore_person_id: string; role: string }> = [];
      for (const rows of registrationsByEvent.values()) {
        for (const row of rows) {
          const personId = pickPersonId(row);
          const team = pickTeam(row);
          if (!personId || !team) continue;
          const teamId = teamIdByTopscoreId.get(team.id);
          if (!teamId) continue;
          memberships.push({
            team_id: teamId,
            topscore_person_id: personId,
            role: pickRole(row),
          });
        }
      }

      const unique = new Map<string, { team_id: string; topscore_person_id: string; role: string }>();
      for (const m of memberships) unique.set(`${m.team_id}:${m.topscore_person_id}`, m);
      if (unique.size > 0) {
        const memberStatements = [...unique.values()].map((m) =>
          db
            .prepare(
              scanComplete
                ? `INSERT INTO team_members (id, team_id, topscore_person_id, role, joined_at)
                   VALUES (?, ?, ?, ?, ?)
                   ON CONFLICT(team_id, topscore_person_id) DO UPDATE SET
                     role = CASE
                       WHEN team_members.role IN ('captain', 'coach', 'assistant_coach', 'admin')
                         THEN team_members.role
                       ELSE excluded.role
                     END`
                : `INSERT INTO team_members (id, team_id, topscore_person_id, role, joined_at)
                   VALUES (?, ?, ?, ?, ?)
                   ON CONFLICT(team_id, topscore_person_id) DO NOTHING`,
            )
            .bind(crypto.randomUUID(), m.team_id, m.topscore_person_id, m.role, nowIso),
        );
        await runStatements(db, memberStatements);
        memberRows = unique.size;
      }

      // Prune members of the synced teams who are no longer registered. Only
      // reached after every event and upstream page was scanned completely, and
      // role-sync-managed memberships are left for runRoleSync to prune.
      if (scanComplete) {
        const syncedTeamIds = [...teamIdByTopscoreId.values()];
        for (const chunk of inputChunks(syncedTeamIds, 60)) {
          const placeholders = chunk.map(() => "?").join(", ");
          const { results: existing } = await db
            .prepare(
              `SELECT id, team_id, topscore_person_id, role FROM team_members WHERE team_id IN (${placeholders})`,
            )
            .bind(...chunk)
            .all<{
              id: string;
              team_id: string;
              topscore_person_id: string;
              role: string | null;
            }>();
          const staleIds = (existing ?? [])
            .filter((row) => !unique.has(`${row.team_id}:${row.topscore_person_id}`))
            .filter((row) => !MANAGED_MEMBER_ROLES.has(normalizeTeamRole(row.role)))
            .map((row) => String(row.id));
          if (staleIds.length > 0) {
            await runStatements(
              db,
              staleIds.map((id) => db.prepare("DELETE FROM team_members WHERE id = ?").bind(id)),
            );
            membersRemoved += staleIds.length;
          }
        }
      }
    }

    return jsonResponse({
      eventsScanned: eventIds.length,
      registrations,
      teams: teamRows,
      members: memberRows,
      membersRemoved,
      partial: !scanComplete,
      service: isServiceCaller,
      callerPersonId,
    });
  } catch (err) {
    console.error("sync-team-members error:", err);
    return jsonResponse({ error: "Internal server error" }, 500);
  }
}

export { optionsResponse };
