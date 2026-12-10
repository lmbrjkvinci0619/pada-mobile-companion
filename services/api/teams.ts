import { apiClient, buildFieldsParam, MAX_PER_PAGE, unwrapSingle } from "@/lib/apiClient";
import { ensureEndpoint } from "@/lib/endpointGuard";
import { isAbortError, isAuthError } from "@/lib/errors";
import { supabase, isSupabaseConfigured } from "../supabase";
import { normalizeTeamRole } from "@/lib/roles";
import { fetchResolvedTeamRoles } from "@/services/capabilities";
import type { Team, TeamMember, TeamRole } from "@/types";
import type { ApiTeam, ApiRosterMember, ApiPerson } from "@/types/api";
import { mapTeam, mapRoster, mapRosterMember, mapLocation, mapStandingEntry } from "@/lib/mappers/topscore";
import type { PaginatedResponse } from "@/types/api-response";

// ─── Teams ────────────────────────────────────────────────────────────────────
// CONFIRMED WORKING ENDPOINTS:
// - GET  /api/teams?person_id={id}       - Teams for person (REQUIRED: id/event_id/person_id/slug)
// - GET  /api/teams/show?id={id}         - Team details (uses /teams/show endpoint!)
// - GET  /api/teams?event_id=X           - Teams for event
// CONFIRMED BROKEN:
// - GET  /api/teams                      - 400: "Must provide at least one of: id, event_id, person_id, slug"
// - GET  /api/teams/{id}                 - Use /api/teams/show?id={id}
// NOTE: embedded fields use PascalCase names (fields[]=Roster). Team rosters are
// only returned to users with roster permission; everyone else gets a 403.

export interface FetchTeamsOptions {
  personId?: string;
  eventId?: string;
  active?: boolean;
  page?: number;
  perPage?: number;
  organizationId?: number;
}

const EMPTY_TEAMS: PaginatedResponse<Team> = {
  data: [],
  pagination: { page: 1, per_page: 0, total: 0, total_pages: 0 },
};

export async function fetchTeams(
  options: FetchTeamsOptions = {},
  signal?: AbortSignal
): Promise<PaginatedResponse<Team>> {
  const { personId, eventId, active, page = 1, perPage = 100, organizationId } = options;

  if (!personId && !eventId) {
    return EMPTY_TEAMS;
  }

  const safePerPage = Math.min(Math.max(1, perPage), MAX_PER_PAGE);
  const params = new URLSearchParams({
    page: String(page),
    per_page: String(safePerPage),
  });
  if (personId) params.set("person_id", personId);
  if (eventId) params.set("event_id", eventId);
  if (active) params.set("active", "true");
  if (organizationId) {
    params.set("organization_id", String(organizationId));
  }

  const { data: rawData, count } = await apiClient.getWithMeta<ApiTeam[]>(
    `/api/teams?${params}`,
    { signal }
  );

  const teamsData = (Array.isArray(rawData) ? rawData : []) as ApiTeam[];

  return {
    data: teamsData.map(mapTeam),
    pagination: {
      page,
      per_page: safePerPage,
      total: count ?? 0,
      total_pages: count != null && count > 0 ? Math.ceil(count / safePerPage) : 0,
    },
  };
}

/**
 * Team roles for a person, keyed by TopScore team id.
 *
 * TopScore returns no role on `/api/persons/me`, `/api/teams`, or
 * `/api/teams/show`; registration roles are only readable through
 * `/api/registrations`, which is coordinator/admin-only. The app therefore
 * mirrors team membership in Supabase (`team_members`), which is the only
 * role source a regular user can read. Permission checks in the edge
 * functions remain authoritative.
 */
export async function fetchMyTeamRoles(userId: string): Promise<Record<string, TeamRole>> {
  if (!userId || !isSupabaseConfigured()) return {};

  const { data, error } = await supabase
    .from("team_members")
    .select("role, teams!inner(topscore_id)")
    .eq("topscore_person_id", userId);

  if (error || !Array.isArray(data)) return {};

  const roles: Record<string, TeamRole> = {};
  for (const row of data) {
    const related = (row as { teams?: unknown }).teams;
    const team = Array.isArray(related) ? related[0] : related;
    const topscoreId = (team as { topscore_id?: unknown } | null | undefined)?.topscore_id;
    const role = normalizeTeamRole((row as { role?: unknown }).role);
    if (typeof topscoreId === "string" && topscoreId.length > 0 && role) {
      roles[topscoreId] = role;
    }
  }
  if (Object.keys(roles).length > 0) return roles;

  // The mirror is populated by `sync-team-members`. If it is still empty (for
  // example a fresh deployment), ask the edge function, which also lets staff
  // seed it on first use.
  try {
    const resolved = await fetchResolvedTeamRoles();
    for (const [teamId, role] of Object.entries(resolved)) {
      if (teamId && role) roles[teamId] = role;
    }
  } catch {
    // Best-effort; the server remains authoritative for writes.
  }
  return roles;
}

export async function fetchTeam(teamId: string, signal?: AbortSignal): Promise<Team | undefined> {
  try {
    const data = await apiClient.get<ApiTeam | ApiTeam[]>(
      `/api/teams/show?id=${teamId}`,
      { signal }
    );
    const team = unwrapSingle(data);
    return team ? mapTeam(team) : undefined;
  } catch (err) {
    if (isAbortError(err)) throw err;
    if (isAuthError(err)) throw err;
    if (__DEV__) console.warn("fetchTeam failed:", err instanceof Error ? err.message : err);
    return undefined;
  }
}

export interface FetchTeamRosterOptions {
  /**
   * Roster lookups are event-scoped: `/api/persons?team_id=X` returns 403
   * unless an `event_id` is supplied alongside it.
   */
  eventId?: string;
  /** Narrow the roster to a single role (`captain`, `player`, …). */
  role?: TeamRole;
}

/**
 * The roster for a team inside an event.
 *
 * `fields[]=Roster` on `/api/teams/show` is forbidden for regular members
 * ("Roster may not be requested."), so the roster comes from
 * `/api/persons?team_id={id}&event_id={id}` instead.
 */
export async function fetchTeamRoster(
  teamId: string,
  options: FetchTeamRosterOptions = {},
  signal?: AbortSignal
): Promise<TeamMember[]> {
  const { eventId, role } = options;
  if (!eventId) {
    return [];
  }

  const params = new URLSearchParams({
    team_id: teamId,
    event_id: eventId,
    per_page: String(MAX_PER_PAGE),
  });
  if (role) params.set("role", role);

  try {
    const { data } = await apiClient.getWithMeta<ApiPerson[]>(
      `/api/persons?${params}`,
      { signal }
    );
    const people = Array.isArray(data) ? data : [];
    return people.map((person) => {
      const member = mapRosterMember(person);
      return role ? { ...member, role } : member;
    });
  } catch (err) {
    if (isAbortError(err)) throw err;
    if (isAuthError(err)) throw err;
    if (__DEV__) console.warn("fetchTeamRoster failed:", err instanceof Error ? err.message : err);
    return [];
  }
}

/**
 * The captains of a team inside an event. Scoping by `team_id` matters:
 * `role=captain` without it returns every captain in the event.
 */
export async function fetchTeamCaptains(
  teamId: string,
  eventId?: string,
  signal?: AbortSignal
): Promise<TeamMember[]> {
  return fetchTeamRoster(teamId, { eventId, role: "captain" }, signal);
}

export async function fetchStandingRoster(
  teamId: string,
  signal?: AbortSignal
): Promise<TeamMember[]> {
  try {
    const fieldsPart = buildFieldsParam("StandingRoster");
    const { data } = await apiClient.getWithMeta<ApiTeam | ApiTeam[]>(
      `/api/teams/show?id=${teamId}&${fieldsPart}`,
      { signal }
    );
    const team = unwrapSingle(data);
    return team ? (mapTeam(team).standingRoster ?? []) : [];
  } catch (err) {
    if (isAbortError(err)) throw err;
    if (isAuthError(err)) throw err;
    if (__DEV__) console.warn("fetchStandingRoster failed:", err instanceof Error ? err.message : err);
    return [];
  }
}

export async function fetchActiveRoster(
  teamId: string,
  signal?: AbortSignal
): Promise<TeamMember[]> {
  try {
    const fieldsPart = buildFieldsParam("ActiveRoster");
    const { data } = await apiClient.getWithMeta<ApiTeam | ApiTeam[]>(
      `/api/teams/show?id=${teamId}&${fieldsPart}`,
      { signal }
    );
    const team = unwrapSingle(data);
    return team ? (mapTeam(team).activeRoster ?? []) : [];
  } catch (err) {
    if (isAbortError(err)) throw err;
    if (isAuthError(err)) throw err;
    if (__DEV__) console.warn("fetchActiveRoster failed:", err instanceof Error ? err.message : err);
    return [];
  }
}

export async function updateTeamMemberRole(
  teamId: string,
  personId: string,
  role: string,
  signal?: AbortSignal
): Promise<{ success: boolean }> {
  await ensureEndpoint(`/api/teams/${teamId}/roster/${personId}`, "POST");
  // TopScore has no PUT verb, so the update is expressed as a POST carrying
  // the documented `_method: "PUT"` override.
  return apiClient.post<{ success: boolean }>(
    `/api/teams/${teamId}/roster/${personId}`,
    { role, _method: "PUT" },
    { signal }
  );
}

export async function removeTeamMember(
  teamId: string,
  personId: string,
  signal?: AbortSignal
): Promise<{ success: boolean }> {
  await ensureEndpoint(`/api/teams/${teamId}/roster/${personId}`, "POST");
  return apiClient.delete<{ success: boolean }>(
    `/api/teams/${teamId}/roster/${personId}`,
    { signal }
  );
}

export async function inviteRosterMember(
  teamId: string,
  email: string,
  role: TeamRole,
  signal?: AbortSignal
): Promise<{ success: boolean; invitation_id?: string }> {
  await ensureEndpoint(`/api/teams/${teamId}/roster/invite`, "POST");
  return apiClient.post<{ success: boolean; invitation_id?: string }>(
    `/api/teams/${teamId}/roster/invite`,
    { person_email: email, role },
    { signal }
  );
}

export async function respondToRosterInvitation(
  invitationId: string,
  response: "accepted" | "declined",
  signal?: AbortSignal
): Promise<{ success: boolean }> {
  await ensureEndpoint(`/api/roster-invitations/${invitationId}/respond`, "POST");
  return apiClient.post<{ success: boolean }>(
    `/api/roster-invitations/${invitationId}/respond`,
    { response },
    { signal }
  );
}

export async function fetchRosterInvitations(
  teamId: string,
  signal?: AbortSignal
): Promise<import("@/types/api").ApiRosterInvitation[]> {
  await ensureEndpoint(`/api/teams/${teamId}/roster/invitations`, "GET");
  return apiClient.get<import("@/types/api").ApiRosterInvitation[]>(
    `/api/teams/${teamId}/roster/invitations`,
    { signal }
  );
}

export async function cancelRosterInvitation(
  teamId: string,
  invitationId: string,
  signal?: AbortSignal
): Promise<{ success: boolean }> {
  await ensureEndpoint(`/api/teams/${teamId}/roster/invitations/${invitationId}`, "POST");
  return apiClient.post<{ success: boolean }>(
    `/api/teams/${teamId}/roster/invitations/${invitationId}`,
    { _method: "DELETE" },
    { signal }
  );
}

export async function fetchTeamStats(
  teamId: string,
  signal?: AbortSignal
): Promise<import("@/types").TeamStats | null> {
  try {
    await ensureEndpoint(`/api/teams/${teamId}/stats`, "GET");
    const data = await apiClient.get<import("@/types/api").ApiTeamStats>(
      `/api/teams/${teamId}/stats`,
      { signal }
    );
    return {
      teamId: String(data.team_id),
      eventsPlayed: data.events_played,
      totalWins: data.total_wins,
      totalLosses: data.total_losses,
      totalTies: data.total_ties,
      pointsFor: data.points_for,
      pointsAgainst: data.points_against,
      pointDifferential: data.point_differential,
      trueskillRating: data.trueskill_rating,
      trueskillDeviation: data.trueskill_deviation,
    };
  } catch (err) {
    if (isAbortError(err)) throw err;
    if (isAuthError(err)) throw err;
    if (__DEV__) console.warn("fetchTeamStats failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

export async function fetchTeamStandings(
  teamId: string,
  signal?: AbortSignal
): Promise<import("@/types").TeamStanding[]> {
  await ensureEndpoint(`/api/teams/${teamId}/standings`, "GET");
  const data = await apiClient.get<import("@/types/api").ApiStandings>(
    `/api/teams/${teamId}/standings`,
    { signal }
  );
  return data.standings?.map(mapStandingEntry) ?? [];
}

// Re-export for mappers
export { mapStandingEntry } from "@/lib/mappers/topscore";