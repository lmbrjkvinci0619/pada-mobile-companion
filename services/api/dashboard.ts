import { fetchCurrentUser } from "./user";
import { fetchTeams } from "./teams";
import { fetchUpcomingEvents, fetchPastEvents } from "./events";
import type { Team, Event, User } from "@/types";
import type { PaginatedResponse } from "@/types/api-response";
import { isTeamAdminRole } from "@/lib/roles";

// ─── Parallel Fetching Helpers ──────────────────────────────────────────

export interface DashboardData {
  user: User;
  teams: Team[];
  events: Event[];
  partialErrors: string[];
}

function extractResult<T>(result: PromiseSettledResult<T>): T | null {
  return result.status === "fulfilled" ? result.value : null;
}

function extractError(result: PromiseSettledResult<unknown>): string | null {
  if (result.status === "rejected") {
    return result.reason instanceof Error ? result.reason.message : String(result.reason);
  }
  return null;
}

export async function fetchDashboardData(
  signal?: AbortSignal
): Promise<DashboardData> {
  // The user record is required and also unlocks the teams query — fetch it first.
  const user = await fetchCurrentUser(signal);

  const [teamsResult, upcomingResult, pastResult] = await Promise.allSettled([
    fetchTeams({ personId: user.id }, signal),
    fetchUpcomingEvents(undefined, 10, signal),
    fetchPastEvents(undefined, 10, signal),
  ]);

  const errors = [
    extractError(teamsResult),
    extractError(upcomingResult),
    extractError(pastResult),
  ].filter((e): e is string => e !== null);

  const teams = extractResult(teamsResult)?.data ?? [];
  const upcoming = extractResult(upcomingResult) ?? [];
  const past = extractResult(pastResult) ?? [];

  return {
    user,
    teams,
    events: [...upcoming, ...past],
    partialErrors: errors,
  };
}

export interface TeamDetailData {
  team: Team;
  roster: import("@/types").TeamMember[];
  upcomingEvents: Event[];
  pastEvents: Event[];
  partialErrors: string[];
}

export async function fetchTeamDetailData(
  teamId: string,
  signal?: AbortSignal
): Promise<TeamDetailData> {
  const { fetchTeam, fetchTeamRoster } = await import("./teams");
  const { fetchTeamGames } = await import("./events");

  const games = await fetchTeamGames(teamId, signal);
  // Roster should reflect the soonest upcoming game, else the most recent past one.
  const today = new Date().toISOString().slice(0, 10);
  const withEvents = (games ?? []).filter((g) => g.eventId);
  const upcomingGames = withEvents
    .filter((g) => (g.startDate ?? '') >= today)
    .sort((a, b) => (a.startDate ?? '').localeCompare(b.startDate ?? ''));
  const eventId = upcomingGames[0]?.eventId ?? withEvents[0]?.eventId;

  const results = await Promise.allSettled([
    fetchTeam(teamId, signal),
    fetchTeamRoster(teamId, { eventId }, signal),
    fetchUpcomingEvents(teamId, 10, signal),
    fetchPastEvents(teamId, 10, signal),
  ]);

  const [teamResult, rosterResult, upcomingResult, pastResult] = results;

  const errors = [
    extractError(teamResult),
    extractError(rosterResult),
    extractError(upcomingResult),
    extractError(pastResult),
  ].filter((e): e is string => e !== null);

  const team = extractResult(teamResult);
  const roster = extractResult(rosterResult) ?? [];
  const upcomingEvents = extractResult(upcomingResult) ?? [];
  const pastEvents = extractResult(pastResult) ?? [];

  if (!team) {
    throw new Error(`Team not found: ${teamId}`);
  }

  return {
    team,
    roster,
    upcomingEvents,
    pastEvents,
    partialErrors: errors,
  };
}

export interface EventDetailData {
  event: Event;
  attendance: import("@/types").EventAttendance | null;
  bracket: import("@/types").Bracket | null;
  partialErrors: string[];
}

export async function fetchEventDetailData(
  eventId: string,
  signal?: AbortSignal
): Promise<EventDetailData> {
  const { fetchEvent } = await import("./events");
  const { fetchEventAttendance } = await import("./events");
  const { fetchEventBracket } = await import("./events");

  const results = await Promise.allSettled([
    fetchEvent(eventId, signal),
    fetchEventAttendance(eventId, signal),
    fetchEventBracket(eventId, signal),
  ]);

  const [eventResult, attendanceResult, bracketResult] = results;

  const errors = [
    extractError(eventResult),
    extractError(attendanceResult),
    extractError(bracketResult),
  ].filter((e): e is string => e !== null);

  const event = extractResult(eventResult);
  const attendance = extractResult(attendanceResult);
  const bracket = extractResult(bracketResult);

  if (!event) {
    throw new Error(`Event not found: ${eventId}`);
  }

  return {
    event,
    attendance,
    bracket,
    partialErrors: errors,
  };
}

const SCORE_REPORTING_ROLES: import("@/types").TeamRole[] = ["captain"];

/**
 * Score-report permission from a bare role (Supabase `team_members` mirror),
 * for when no full Team object is at hand — e.g. the two teams on a game.
 */
export function canUserReportScoresWithRole(
  role: import("@/types").TeamRole | undefined,
  user?: import("@/types").User | null
): boolean {
  if (user?.isScoreReporter || user?.isCoordinator || user?.isTrustedAdmin) {
    return true;
  }
  return !!role && SCORE_REPORTING_ROLES.includes(role);
}

export function canUserCreateTeamAnnouncement(team: Team | undefined, user?: User | null): boolean {
  if (user?.isTrustedAdmin || user?.isLiteAdmin || user?.isCoordinator) {
    return true;
  }
  if (!team?.myMembership) {
    return false;
  }
  return isTeamAdminRole(team.myMembership.role);
}

export function canUserReportTeamScores(team: Team | undefined, user?: User | null): boolean {
  if (user?.isScoreReporter || user?.isCoordinator || user?.isTrustedAdmin) {
    return true;
  }
  if (!team?.myMembership) {
    return false;
  }
  return SCORE_REPORTING_ROLES.includes(team.myMembership.role);
}

export function getUserTeamRole(team: Team | undefined): import("@/types").TeamRole | null {
  return team?.myMembership?.role ?? null;
}

export function isUserTeamAdmin(team: Team | undefined): boolean {
  if (!team?.myMembership) {
    return false;
  }
  return isTeamAdminRole(team.myMembership.role);
}