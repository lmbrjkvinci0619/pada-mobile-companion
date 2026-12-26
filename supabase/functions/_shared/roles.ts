// Role self-seeding shared by `me-bootstrap` (and callable from tests).
//
// Same write policy as the original `sync-my-roles` function, which stays
// deployed unchanged for old clients:
//   * team_members: only THIS caller's rows; managed roles are upserted from
//     the registration-role probes and stale managed rows are pruned only when
//     every probe succeeded.
//   * app_roles: api-seed rows are refreshed from the probes; manual rows are
//     never modified.
//   * coordinator: coordinator probe OR admin probe OR /api/registrations
//     returning 200. org admin: admin probe only.
//
// Performance: instead of the old sequential 150 ms-spaced probe loop, the
// base team list + four role probes + registrations oracle run concurrently
// with a concurrency cap of 4.

import { tsFetch } from "./topscore.ts";

/* deno-lint-ignore no-explicit-any */
export type SupabaseLike = any;

const MAX_PAGES = 5;
const MAX_CONCURRENCY = 4;

export const TEAM_ROLE_PROBES: Array<{ filter: string; stored: string }> = [
  { filter: "captain", stored: "captain" },
  { filter: "coach", stored: "coach" },
  { filter: "assistant coach", stored: "assistant_coach" },
  { filter: "admin", stored: "admin" },
];
const MANAGED_MEMBER_ROLES = new Set(TEAM_ROLE_PROBES.map((r) => r.stored));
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

async function fetchAllPages(path: string, token: string): Promise<{ ok: boolean; rows: Array<Record<string, unknown>> }> {
  const rows: Array<Record<string, unknown>> = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const sep = path.includes("?") ? "&" : "?";
    const res = await tsGet(`${path}${sep}per_page=100&page=${page}`, token);
    if (res.status !== 200) return { ok: false, rows };
    const batch = rowsOf(res);
    rows.push(...batch);
    if (batch.length < 100) return { ok: true, rows };
  }
  return { ok: true, rows };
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
}

export async function runRoleSync(
  supabase: SupabaseLike,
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

  const base = results[0] as { ok: boolean; rows: Array<Record<string, unknown>> };
  if (!base.ok) {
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
    const res = results[1 + i] as { ok: boolean; rows: Array<Record<string, unknown>> };
    if (!res.ok) {
      probesOk = false;
      roleTeamIds[stored] = new Set();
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
    const { error: teamsError } = await supabase.from("teams").upsert(
      topscoreIds.map((topscoreId) => ({
        topscore_id: topscoreId,
        name: teamsByTopscoreId.get(topscoreId)?.name ?? `Team ${topscoreId}`,
        division: teamsByTopscoreId.get(topscoreId)?.division ?? null,
      })),
      { onConflict: "topscore_id" },
    );
    if (teamsError) throw new Error(`Failed to upsert teams: ${teamsError.message}`);

    const { data: savedTeams, error: readError } = await supabase
      .from("teams")
      .select("id, topscore_id")
      .in("topscore_id", topscoreIds);
    if (readError) throw new Error(`Failed to read teams: ${readError.message}`);
    for (const team of savedTeams ?? []) {
      teamIdByTopscoreId.set(String(team.topscore_id), String(team.id));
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
  if (desired.size > 0) {
    const rows = [...desired.entries()].map(([team_id, role]) => ({
      team_id,
      topscore_person_id: personId,
      role,
    }));
    const { error: upsertError } = await supabase
      .from("team_members")
      .upsert(rows, { onConflict: "team_id,topscore_person_id" });
    if (upsertError) throw new Error(`Failed to upsert team members: ${upsertError.message}`);
    membersUpserted = rows.length;
  }

  let membersRemoved = 0;
  if (probesOk) {
    const { data: existingRows, error: readError } = await supabase
      .from("team_members")
      .select("id, role, teams!inner(topscore_id)")
      .eq("topscore_person_id", personId);
    if (readError) throw new Error(`Failed to read team members: ${readError.message}`);
    const staleIds = (existingRows ?? [])
      .filter((row: { role?: unknown }) => MANAGED_MEMBER_ROLES.has(String(row.role ?? "")))
      .filter((row: { teams?: unknown }) => {
        const related = row.teams;
        const team = Array.isArray(related) ? related[0] : related;
        const topscoreId = String((team as { topscore_id?: unknown } | undefined)?.topscore_id ?? "");
        return !desired.has(teamIdByTopscoreId.get(topscoreId) ?? "");
      })
      .map((row: { id: string }) => row.id);
    if (staleIds.length > 0) {
      const { error: deleteError } = await supabase.from("team_members").delete().in("id", staleIds);
      if (deleteError) throw new Error(`Failed to prune stale memberships: ${deleteError.message}`);
      membersRemoved = staleIds.length;
    }
  }

  const adminCount = roleTeamIds[ADMIN_PROBE]?.size ?? 0;
  const coordinatorCount = roleTeamIds[COORDINATOR_PROBE]?.size ?? 0;
  const wantCoordinator = coordinatorCount > 0 || adminCount > 0 || registrationsProbe === "granted";
  const wantOrgAdmin = adminCount > 0;

  const { data: existingRole, error: roleReadError } = await supabase
    .from("app_roles")
    .select("topscore_person_id, is_org_admin, is_coordinator, source")
    .eq("topscore_person_id", personId)
    .maybeSingle();
  if (roleReadError) throw new Error(`Failed to read app_roles: ${roleReadError.message}`);

  let appRolesAction: "unchanged" | "seeded" | "refreshed" | "manual-kept" | "skipped-probe-failure" = "unchanged";
  const source = (existingRole as { source?: string } | null)?.source ?? (existingRole ? "manual" : undefined);

  if (existingRole && source !== "api-seed") {
    appRolesAction = "manual-kept";
  } else if (!probesOk) {
    appRolesAction = "skipped-probe-failure";
  } else if (!existingRole) {
    if (wantCoordinator || wantOrgAdmin) {
      const { error } = await supabase.from("app_roles").upsert({
        topscore_person_id: personId,
        is_coordinator: wantCoordinator,
        is_org_admin: wantOrgAdmin,
        source: "api-seed",
        updated_at: new Date().toISOString(),
      });
      if (error) throw new Error(`Failed to seed app_roles: ${error.message}`);
      appRolesAction = "seeded";
    }
  } else {
    const { error } = await supabase
      .from("app_roles")
      .update({
        is_coordinator: wantCoordinator,
        is_org_admin: wantOrgAdmin,
        updated_at: new Date().toISOString(),
      })
      .eq("topscore_person_id", personId)
      .eq("source", "api-seed");
    if (error) throw new Error(`Failed to refresh app_roles: ${error.message}`);
    appRolesAction = "refreshed";
  }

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
  };
}
