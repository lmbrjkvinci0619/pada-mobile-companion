// Role self-seeding shared by `me-bootstrap` and `sync-my-roles`.
//
// Write policy:
//   * team_members: only THIS caller's rows; managed roles are upserted from
//     the registration-role probes and stale managed rows are pruned only when
//     every probe succeeded.
//   * app_roles: api-seed rows are refreshed from the probes; manual rows are
//     never modified.
//   * coordinator: coordinator probe OR admin probe OR /api/registrations
//     returning 200. org admin: admin probe only.
//
// Base team list + four role probes + registrations oracle run concurrently
// with a concurrency cap of 4.

import type { D1Database, D1PreparedStatement } from "../types.ts";
import { tsFetch } from "./topscore.ts";
import { inputChunks } from "./sql.ts";

const MAX_PAGES = 5;
const MAX_CONCURRENCY = 4;

export const TEAM_ROLE_PROBES: Array<{ filter: string; stored: string }> = [
  { filter: "captain", stored: "captain" },
  { filter: "coach", stored: "coach" },
  { filter: "assistant coach", stored: "assistant_coach" },
  { filter: "admin", stored: "admin" },
];
export const MANAGED_MEMBER_ROLES = new Set(TEAM_ROLE_PROBES.map((r) => r.stored));
const ROLE_PRIORITY: Record<string, number> = { captain: 0, admin: 1, coach: 2, assistant_coach: 3 };
const COORDINATOR_PROBE = "coordinator";
const ADMIN_PROBE = "admin";

export function normalizeTeamRole(raw: unknown): string {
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

export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await fn(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

interface TsResult {
  status: number;
  body: Record<string, unknown> | null;
}

async function tsGet(path: string, token: string): Promise<TsResult> {
  const res = await tsFetch(path, { token, retries: 1, maxRetryWaitMs: 2000 });
  const body = res.body && typeof res.body === "object" && !Array.isArray(res.body)
    ? (res.body as Record<string, unknown>)
    : null;
  return { status: res.status, body };
}

function rowsOf(res: TsResult): Array<Record<string, unknown>> {
  const result = res.body?.result;
  return Array.isArray(result) ? (result as Array<Record<string, unknown>>) : [];
}

const PAGE_SIZE = 100;

function envelopeTotalPages(body: Record<string, unknown> | null): number | null {
  if (!body) return null;
  const raw = body.total_pages ?? body.totalPages;
  if (raw === undefined || raw === null || raw === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;
}

function envelopeCount(body: Record<string, unknown> | null): number | null {
  if (!body) return null;
  const raw = body.count ?? body.total;
  if (raw === undefined || raw === null || raw === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;
}

interface PagesResult {
  ok: boolean;
  rows: Array<Record<string, unknown>>;
  complete: boolean;
}

async function fetchAllPages(path: string, token: string): Promise<PagesResult> {
  const rows: Array<Record<string, unknown>> = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const sep = path.includes("?") ? "&" : "?";
    const res = await tsGet(`${path}${sep}per_page=${PAGE_SIZE}&page=${page}`, token);
    if (res.status !== 200) return { ok: false, rows, complete: false };
    const result = res.body?.result;
    if (!Array.isArray(result)) return { ok: false, rows, complete: false };
    const batch = result as Array<Record<string, unknown>>;
    rows.push(...batch);

    const totalPages = envelopeTotalPages(res.body);
    if (totalPages !== null) {
      if (page >= totalPages) return { ok: true, rows, complete: true };
      if (batch.length === 0) return { ok: true, rows, complete: false };
      continue;
    }
    const count = envelopeCount(res.body);
    if (count !== null) {
      if (rows.length >= count) return { ok: true, rows, complete: true };
      if (batch.length === 0) return { ok: true, rows, complete: false };
      continue;
    }
    if (batch.length < PAGE_SIZE) return { ok: true, rows, complete: true };
  }
  return { ok: true, rows, complete: false };
}

export interface RoleSyncResult {
  ok: boolean;
  probesOk: boolean;
  teams: number;
  teamMembersUpserted: number;
  teamMembersRemoved: number;
  coordinatorTeams: number;
  adminTeams: number;
  registrationsProbe: "granted" | "denied" | "unknown";
  appRolesAction: string;
  isCoordinator: boolean;
  isOrgAdmin: boolean;
}

async function runBatch(db: D1Database, statements: D1PreparedStatement[]): Promise<void> {
  for (const group of inputChunks(statements, 20)) {
    await db.batch(group);
  }
}

export async function runRoleSync(
  db: D1Database,
  personId: string,
  token: string,
): Promise<RoleSyncResult> {
  const basePath = `/api/teams?person_id=${encodeURIComponent(personId)}`;
  const probeTasks = [...TEAM_ROLE_PROBES, { filter: COORDINATOR_PROBE, stored: COORDINATOR_PROBE }].map(({ filter, stored }) => ({
    stored,
    run: () =>
      fetchAllPages(
        `/api/teams?person_id=${encodeURIComponent(personId)}&registration_role=${encodeURIComponent(filter)}`,
        token,
      ),
  }));

  // Independent oracle chain: latest game's event id -> /api/registrations.
  const oracleTask = async (): Promise<"granted" | "denied" | "unknown"> => {
    const gamesRes = await tsGet(`/api/games?person_id=${encodeURIComponent(personId)}&per_page=1`, token);
    const firstGame = rowsOf(gamesRes)[0];
    const probeEventId = firstGame?.event_id;
    if (probeEventId === undefined || probeEventId === null) return "unknown";
    const regRes = await tsGet(
      `/api/registrations?event_id=${encodeURIComponent(String(probeEventId))}&per_page=1`,
      token,
    );
    if (regRes.status === 200) return "granted";
    if (regRes.status === 403) return "denied";
    return "unknown";
  };

  const allTasks: Array<{ kind: "base" | "probe" | "oracle"; stored?: string; run: () => Promise<unknown> }> = [
    { kind: "base", run: () => fetchAllPages(basePath, token) },
    ...probeTasks.map((p) => ({ kind: "probe" as const, stored: p.stored, run: p.run })),
    { kind: "oracle", run: oracleTask },
  ];

  const results = await mapLimit(allTasks, MAX_CONCURRENCY, (task) => task.run());

  const base = results[0] as PagesResult;
  if (!base.ok || !base.complete) {
    throw new Error("TopScore teams lookup failed; nothing was changed");
  }

  const teamsByTopscoreId = new Map<string, { name: string; division: string | null }>();
  for (const row of base.rows) {
    if (row.id === undefined || row.id === null) continue;
    const id = String(row.id);
    teamsByTopscoreId.set(id, {
      name: typeof row.name === "string" && row.name.trim() ? row.name : `Team ${id}`,
      division: typeof row.division_name === "string" ? row.division_name : null,
    });
  }

  let probesOk = true;
  const roleTeamIds: Record<string, Set<string>> = {};
  for (let i = 0; i < probeTasks.length; i++) {
    const { stored } = probeTasks[i];
    const res = results[1 + i] as PagesResult;
    if (!res.ok || !res.complete) {
      probesOk = false;
      roleTeamIds[stored] = res.ok
        ? new Set(
            res.rows
              .map((row) => (row.id === undefined || row.id === null ? null : String(row.id)))
              .filter((id): id is string => id !== null),
          )
        : new Set();
      continue;
    }
    roleTeamIds[stored] = new Set(
      res.rows
        .map((row) => (row.id === undefined || row.id === null ? null : String(row.id)))
        .filter((id): id is string => id !== null),
    );
  }
  const registrationsProbe = results[1 + probeTasks.length] as "granted" | "denied" | "unknown";

  // Upsert teams + this caller's team_members rows.
  const topscoreIds = [...teamsByTopscoreId.keys()];
  const teamIdByTopscoreId = new Map<string, string>();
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
          teamsByTopscoreId.get(topscoreId)?.name ?? `Team ${topscoreId}`,
          teamsByTopscoreId.get(topscoreId)?.division ?? null,
          nowIso,
          nowIso,
        ),
    );
    await runBatch(db, statements);

    for (const chunk of inputChunks(topscoreIds, 90)) {
      const placeholders = chunk.map(() => "?").join(", ");
      const { results: saved } = await db
        .prepare(`SELECT id, topscore_id FROM teams WHERE topscore_id IN (${placeholders})`)
        .bind(...chunk)
        .all<{ id: string; topscore_id: string }>();
      for (const team of saved ?? []) {
        teamIdByTopscoreId.set(String(team.topscore_id), String(team.id));
      }
    }
  }

  const desired = new Map<string, string>();
  const desiredPriority = new Map<string, number>();
  for (const { stored } of TEAM_ROLE_PROBES) {
    for (const topscoreId of roleTeamIds[stored] ?? []) {
      const internalId = teamIdByTopscoreId.get(topscoreId);
      if (!internalId) continue;
      const priority = ROLE_PRIORITY[stored] ?? 99;
      if (priority < (desiredPriority.get(internalId) ?? 99)) {
        desired.set(internalId, stored);
        desiredPriority.set(internalId, priority);
      }
    }
  }

  let membersUpserted = 0;
  // A failed or truncated probe set can omit a caller's role on a team; never
  // apply role changes until every probe completed.
  if (probesOk && desired.size > 0) {
    const nowIso = new Date().toISOString();
    const rows = [...desired.entries()].map(([team_id, role]) => ({ team_id, role }));
    const statements = rows.map((row) =>
      db
        .prepare(
          `INSERT INTO team_members (id, team_id, topscore_person_id, role, joined_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(team_id, topscore_person_id) DO UPDATE SET role = excluded.role`,
        )
        .bind(crypto.randomUUID(), row.team_id, personId, row.role, nowIso),
    );
    await runBatch(db, statements);
    membersUpserted = rows.length;
  }

  let membersRemoved = 0;
  if (probesOk) {
    const { results: existingRows } = await db
      .prepare(
        `SELECT tm.id AS id, tm.role AS role, t.topscore_id AS topscore_id
         FROM team_members tm
         LEFT JOIN teams t ON t.id = tm.team_id
         WHERE tm.topscore_person_id = ?`,
      )
      .bind(personId)
      .all<{ id: string; role: string | null; topscore_id: string | null }>();
    const staleIds = (existingRows ?? [])
      .filter((row) => MANAGED_MEMBER_ROLES.has(String(row.role ?? "")))
      .filter((row) => {
        const topscoreId = String(row.topscore_id ?? "");
        return !desired.has(teamIdByTopscoreId.get(topscoreId) ?? "");
      })
      .map((row) => row.id);
    if (staleIds.length > 0) {
      const statements = staleIds.map((id) => db.prepare("DELETE FROM team_members WHERE id = ?").bind(id));
      await runBatch(db, statements);
      membersRemoved = staleIds.length;
    }
  }

  const adminCount = roleTeamIds[ADMIN_PROBE]?.size ?? 0;
  const coordinatorCount = roleTeamIds[COORDINATOR_PROBE]?.size ?? 0;
  const wantCoordinator = coordinatorCount > 0 || adminCount > 0 || registrationsProbe === "granted";
  const wantOrgAdmin = adminCount > 0;

  const existingRole = await db
    .prepare("SELECT topscore_person_id, is_org_admin, is_coordinator, source FROM app_roles WHERE topscore_person_id = ?")
    .bind(personId)
    .first<{ topscore_person_id: string; is_org_admin: number; is_coordinator: number; source: string | null }>();

  let appRolesAction: "unchanged" | "seeded" | "refreshed" | "manual-kept" | "skipped-probe-failure" = "unchanged";
  const source = existingRole?.source ?? (existingRole ? "manual" : undefined);

  if (existingRole && source !== "api-seed") {
    appRolesAction = "manual-kept";
  } else if (!probesOk) {
    appRolesAction = "skipped-probe-failure";
  } else if (!existingRole) {
    if (wantCoordinator || wantOrgAdmin) {
      await db
        .prepare(
          `INSERT INTO app_roles (topscore_person_id, is_org_admin, is_coordinator, source, updated_at)
           VALUES (?, ?, ?, 'api-seed', ?)
           ON CONFLICT(topscore_person_id) DO UPDATE SET
             is_org_admin = excluded.is_org_admin,
             is_coordinator = excluded.is_coordinator,
             source = CASE WHEN app_roles.source = 'manual' THEN 'manual' ELSE excluded.source END,
             updated_at = excluded.updated_at`,
        )
        .bind(personId, wantOrgAdmin ? 1 : 0, wantCoordinator ? 1 : 0, new Date().toISOString())
        .run();
      appRolesAction = "seeded";
    }
  } else {
    await db
      .prepare(
        `UPDATE app_roles SET is_coordinator = ?, is_org_admin = ?, updated_at = ?
         WHERE topscore_person_id = ? AND source = 'api-seed'`,
      )
      .bind(wantCoordinator ? 1 : 0, wantOrgAdmin ? 1 : 0, new Date().toISOString(), personId)
      .run();
    appRolesAction = "refreshed";
  }

  const persistedRole = await db
    .prepare("SELECT is_org_admin, is_coordinator FROM app_roles WHERE topscore_person_id = ?")
    .bind(personId)
    .first<{ is_org_admin: number; is_coordinator: number }>();
  return {
    ok: true,
    probesOk,
    teams: teamsByTopscoreId.size,
    teamMembersUpserted: membersUpserted,
    teamMembersRemoved: membersRemoved,
    coordinatorTeams: coordinatorCount,
    adminTeams: adminCount,
    registrationsProbe,
    appRolesAction,
    isCoordinator: persistedRole?.is_coordinator === 1,
    isOrgAdmin: persistedRole?.is_org_admin === 1,
  };
}
