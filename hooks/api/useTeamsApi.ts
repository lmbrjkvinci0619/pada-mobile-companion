import { useMemo } from "react";
import { useQuery, UseQueryOptions } from "@tanstack/react-query";
import { useAuthStore } from "@/store/authStore";
import { queryKeys } from "@/lib/queryKeys";
import * as teamsApi from "@/services/api/teams";
import type { Team, TeamMember, TeamRole } from "@/types";
import { STALE_TIME } from "@/constants/cache";

const DEFAULT_RETRY = 2;

export function useTeams(
  options?: teamsApi.FetchTeamsOptions,
  queryOptions?: Omit<UseQueryOptions<Team[], Error, Team[]>, "queryKey" | "queryFn">,
) {
  const queryKey = options?.eventId
    ? (["teams", "event", options.eventId, options.personId ?? "", options?.active ? "active" : "all"] as const)
    : queryKeys.teams.byPerson(options?.personId ?? "", options?.active ?? false);
  return useQuery({
    queryKey,
    queryFn: ({ signal }) => teamsApi.fetchTeams(options, signal).then(r => r.data),
    enabled: !!options?.personId || !!options?.eventId,
    retry: DEFAULT_RETRY,
    staleTime: STALE_TIME.teams,
    ...queryOptions,
  });
}

export function useTeam(teamId: string, options?: UseQueryOptions<Team | undefined, Error>) {
  return useQuery({
    queryKey: queryKeys.teams.byId(teamId),
    queryFn: ({ signal }) => teamsApi.fetchTeam(teamId, signal),
    enabled: !!teamId,
    retry: DEFAULT_RETRY,
    staleTime: STALE_TIME.teamDetail,
    ...options,
  });
}

export function useTeamRoster(
  teamId: string,
  options?: teamsApi.FetchTeamRosterOptions,
  queryOptions?: Omit<UseQueryOptions<TeamMember[], Error>, "queryKey" | "queryFn">
) {
  return useQuery({
    queryKey: queryKeys.teams.roster(teamId, options?.eventId),
    queryFn: ({ signal }) => teamsApi.fetchTeamRoster(teamId, options ?? {}, signal),
    enabled: !!teamId && !!options?.eventId,
    retry: DEFAULT_RETRY,
    staleTime: STALE_TIME.roster,
    ...queryOptions,
  });
}

export function useTeamCaptains(
  teamId: string,
  eventId?: string,
  options?: UseQueryOptions<TeamMember[], Error>
) {
  return useQuery({
    queryKey: queryKeys.teams.captains(teamId, eventId),
    queryFn: ({ signal }) => teamsApi.fetchTeamCaptains(teamId, eventId, signal),
    enabled: !!teamId && !!eventId,
    retry: DEFAULT_RETRY,
    staleTime: STALE_TIME.roster,
    ...options,
  });
}

export function useStandingRoster(teamId: string, options?: UseQueryOptions<TeamMember[], Error>) {
  return useQuery({
    queryKey: queryKeys.teams.standingRoster(teamId),
    queryFn: ({ signal }) => teamsApi.fetchStandingRoster(teamId, signal),
    enabled: !!teamId,
    retry: DEFAULT_RETRY,
    staleTime: STALE_TIME.roster,
    ...options,
  });
}

export function useActiveRoster(teamId: string, options?: UseQueryOptions<TeamMember[], Error>) {
  return useQuery({
    queryKey: queryKeys.teams.activeRoster(teamId),
    queryFn: ({ signal }) => teamsApi.fetchActiveRoster(teamId, signal),
    enabled: !!teamId,
    retry: DEFAULT_RETRY,
    staleTime: STALE_TIME.roster,
    ...options,
  });
}

export function useTeamStats(teamId: string, options?: UseQueryOptions<import("@/types").TeamStats | null, Error>) {
  return useQuery({
    queryKey: queryKeys.teams.stats(teamId),
    queryFn: ({ signal }) => teamsApi.fetchTeamStats(teamId, signal),
    enabled: !!teamId,
    retry: DEFAULT_RETRY,
    staleTime: STALE_TIME.teamStats,
    ...options,
  });
}

export function useTeamStandings(teamId: string, options?: UseQueryOptions<import("@/types").TeamStanding[], Error>) {
  return useQuery({
    queryKey: queryKeys.teams.standings(teamId),
    queryFn: ({ signal }) => teamsApi.fetchTeamStandings(teamId, signal),
    enabled: !!teamId,
    retry: DEFAULT_RETRY,
    staleTime: STALE_TIME.standings,
    ...options,
  });
}

export function useUserTeamIds(): ReadonlySet<string> {
  const { user } = useAuthStore();
  const { data: teams = [] } = useTeams({ personId: user?.id, perPage: 100 });
  return useMemo(() => new Set(teams.map((t) => t.id)), [teams]);
}

/**
 * TopScore event ids the person is provably registered for.
 *
 * `/api/events?person_id=` is not a reliable registration signal (it has been
 * observed returning the full event catalog, which made every event look
 * "registered"). Teams from `/api/teams?person_id=` only exist when the person
 * actually joined, and each carries its `event_id`, so registration is derived
 * from those instead. Team-less signups (e.g. pickup lists) are not covered.
 */
export function useRegisteredEventIds(personId: string | undefined): ReadonlySet<string> {
  const { data: teams = [] } = useTeams({ personId, perPage: 100 });
  return useMemo(
    () =>
      new Set(
        teams
          .map((team) => team.eventId)
          .filter((eventId): eventId is string => !!eventId),
      ),
    [teams],
  );
}

/**
 * Team roles from the Supabase `team_members` mirror, keyed by TopScore team id.
 *
 * TopScore exposes no user role, so this is what lets captains/coaches manage
 * their team — announcements, score reporting, roster edits.
 */
export function useMyTeamRoles(userId: string | undefined) {
  return useQuery({
    queryKey: queryKeys.teams.myRoles(userId ?? "none"),
    queryFn: () => teamsApi.fetchMyTeamRoles(userId!),
    enabled: !!userId,
    retry: DEFAULT_RETRY,
    staleTime: STALE_TIME.teams,
  });
}

/** The signed-in user's role on one team, or `undefined`. */
export function useMyTeamRole(teamId: string | undefined): TeamRole | undefined {
  const { user } = useAuthStore();
  const { data: roles } = useMyTeamRoles(user?.id);
  return teamId ? roles?.[teamId] : undefined;
}
