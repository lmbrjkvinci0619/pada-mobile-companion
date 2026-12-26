import { useQuery, UseQueryOptions } from "@tanstack/react-query";
import { queryKeys } from "@/lib/queryKeys";
import * as eventsApi from "@/services/api/events";
import { fetchEventDescription } from "@/services/api/eventContent";
import { fetchPadaPage, type PadaPageSnapshot } from "@/services/padaPagesApi";
import type { Event } from "@/types";
import { STALE_TIME } from "@/constants/cache";
import { hasLiveGames, isLiveGame, isPastGame, livePollInterval } from "@/lib/live";

const DEFAULT_RETRY = 2;

export function useEvents(
  options?: eventsApi.FetchEventsOptions,
  queryOptions?: Omit<UseQueryOptions<Event[], Error, Event[]>, "queryKey" | "queryFn">,
) {
  const queryKey = queryKeys.events.listFiltered(options);

  return useQuery({
    queryKey,
    queryFn: ({ signal }) => eventsApi.fetchEvents(options, signal).then(r => r.data),
    retry: DEFAULT_RETRY,
    staleTime: STALE_TIME.events,
    ...queryOptions,
  });
}

export interface PersonGamesRange {
  from?: string;
  to?: string;
}

/**
 * Every event (league, tournament, …) the person is registered for.
 */
export function usePersonEvents(
  personId: string | undefined,
  options?: eventsApi.FetchPersonEventsOptions,
  queryOptions?: Omit<UseQueryOptions<Event[], Error, Event[]>, "queryKey" | "queryFn">,
) {
  const scope = options?.start ?? "current";
  return useQuery({
    queryKey: queryKeys.events.personEvents(personId ?? "", scope, options?.orderBy, options?.perPage, options?.page),
    queryFn: ({ signal }) => eventsApi.fetchPersonEvents(personId as string, options, signal),
    enabled: !!personId,
    retry: DEFAULT_RETRY,
    staleTime: STALE_TIME.events,
    ...queryOptions,
  });
}

/**
 * Canonical "my games" window (plan §6.5, §10.1). Shared by Home and Schedule
 * so both screens read the same cache entry.
 *
 * Live/today policy: if any returned game is in progress or starts today the
 * query is always stale (staleTime 0) and polls while focused.
 */
export function usePersonGames(
  personId: string | undefined,
  range?: PersonGamesRange,
  queryOptions?: Omit<UseQueryOptions<Event[], Error, Event[]>, "queryKey" | "queryFn">,
) {
  return useQuery({
    queryKey: queryKeys.events.personGames(personId ?? "", range?.from, range?.to),
    queryFn: ({ signal, client, queryKey }) => {
      const previous = client.getQueryData<Event[]>(queryKey);
      return eventsApi.fetchPersonGames(
        personId as string,
        { ...range, bypassCache: hasLiveGames(previous) },
        signal,
      );
    },
    enabled: !!personId,
    retry: DEFAULT_RETRY,
    staleTime: (query) => (hasLiveGames(query.state.data) ? 0 : STALE_TIME.personGames),
    refetchInterval: (query) => livePollInterval(hasLiveGames(query.state.data)),
    ...queryOptions,
  });
}

export function useEvent(eventId: string, options?: Partial<UseQueryOptions<Event | undefined, Error>>) {
  return useQuery({
    queryKey: queryKeys.events.byId(eventId),
    queryFn: ({ signal }) => eventsApi.fetchEvent(eventId, signal),
    enabled: !!eventId,
    retry: DEFAULT_RETRY,
    staleTime: STALE_TIME.eventDetail,
    ...options,
  });
}

/**
 * The league description from the event's pada.org page.
 *
 * Served from the server-side `pada-pages` snapshot (up to 14 day server
 * TTL); there is no on-device scrape. Resolves to undefined when there is no
 * prose.
 */
export function useEventDescription(
  slug: string | undefined,
  options?: Partial<UseQueryOptions<string | undefined, Error>>
) {
  return useQuery({
    queryKey: queryKeys.events.description(slug ?? ""),
    queryFn: ({ signal }) => fetchEventDescription(slug as string, signal),
    enabled: !!slug,
    retry: 0,
    staleTime: STALE_TIME.eventProse,
    ...options,
  });
}

export function useUpcomingEvents(teamId?: string, limit: number = 10, options?: Partial<UseQueryOptions<Event[], Error, Event[]>>) {
  return useQuery({
    queryKey: queryKeys.events.byTeam(teamId ?? "", "upcoming"),
    queryFn: ({ signal }) => eventsApi.fetchUpcomingEvents(teamId, limit, signal),
    retry: DEFAULT_RETRY,
    staleTime: STALE_TIME.upcomingEvents,
    ...options,
  });
}

export function usePastEvents(teamId?: string, limit: number = 10, options?: Partial<UseQueryOptions<Event[], Error, Event[]>>) {
  return useQuery({
    queryKey: queryKeys.events.byTeam(teamId ?? "", "past"),
    queryFn: ({ signal }) => eventsApi.fetchPastEvents(teamId, limit, signal),
    retry: DEFAULT_RETRY,
    staleTime: STALE_TIME.pastEvents,
    ...options,
  });
}

export function useScheduleExport(teamId: string, options?: Partial<UseQueryOptions<import("@/types").ScheduleExport, Error>>) {
  return useQuery({
    queryKey: queryKeys.teams.scheduleExport(teamId),
    queryFn: ({ signal }) => eventsApi.fetchScheduleExport(teamId, signal),
    enabled: !!teamId,
    retry: DEFAULT_RETRY,
    staleTime: STALE_TIME.scheduleExport,
    ...options,
  });
}

export function useGames(
  eventId: string,
  options?: eventsApi.FetchGamesOptions,
  queryOptions?: Omit<UseQueryOptions<Event[], Error, Event[]>, "queryKey" | "queryFn">,
) {
  return useQuery({
    queryKey: [...queryKeys.games.all(eventId), options?.page ?? 1, options?.perPage ?? 20],
    queryFn: ({ signal, client, queryKey }) => {
      const previous = client.getQueryData<Event[]>(queryKey);
      return eventsApi
        .fetchGames({ ...options, eventId, bypassCache: hasLiveGames(previous) }, signal)
        .then(r => r.data);
    },
    enabled: !!eventId,
    retry: DEFAULT_RETRY,
    staleTime: (query) => (hasLiveGames(query.state.data) ? 0 : STALE_TIME.game),
    refetchInterval: (query) => livePollInterval(hasLiveGames(query.state.data)),
    ...queryOptions,
  });
}

export function useTeamGames(
  teamId: string | undefined,
  queryOptions?: Omit<UseQueryOptions<Event[], Error, Event[]>, "queryKey" | "queryFn">,
) {
  return useQuery({
    queryKey: queryKeys.games.team(teamId ?? ""),
    queryFn: ({ signal, client, queryKey }) => {
      const previous = client.getQueryData<Event[]>(queryKey);
      return eventsApi.fetchTeamGames(teamId as string, signal, { bypassCache: hasLiveGames(previous) });
    },
    enabled: !!teamId,
    retry: DEFAULT_RETRY,
    staleTime: (query) => (hasLiveGames(query.state.data) ? 0 : STALE_TIME.game),
    refetchInterval: (query) => livePollInterval(hasLiveGames(query.state.data)),
    ...queryOptions,
  });
}

export function useGameById(gameId: string, options?: Partial<UseQueryOptions<Event | null, Error>>) {
  return useQuery({
    queryKey: queryKeys.games.byId(gameId),
    queryFn: ({ signal, client, queryKey }) => {
      const previous = client.getQueryData<Event | null>(queryKey);
      return eventsApi.fetchGameById(gameId, signal, { bypassCache: isLiveGame(previous) });
    },
    enabled: !!gameId,
    retry: DEFAULT_RETRY,
    staleTime: (query) => {
      const game = query.state.data;
      if (isLiveGame(game)) return 0;
      if (isPastGame(game)) return STALE_TIME.gamePast;
      return STALE_TIME.game;
    },
    refetchInterval: (query) => livePollInterval(isLiveGame(query.state.data)),
    ...options,
  });
}

/**
 * Game attendance (`game_appearances`). Always fresh when fetched: callers
 * pass `enabled` so nothing is requested until the attendance panel expands
 * (plan §6.7), and the query is stale immediately + refetched on mount.
 */
export function useGameAppearances(
  gameId: string | undefined,
  options?: Omit<UseQueryOptions<import("@/types").GameAppearance[], Error>, "queryKey" | "queryFn">,
) {
  return useQuery({
    queryKey: queryKeys.games.appearances(gameId ?? ""),
    queryFn: ({ signal }) => eventsApi.fetchGameAppearances(gameId as string, signal),
    enabled: !!gameId,
    retry: DEFAULT_RETRY,
    staleTime: STALE_TIME.attendance,
    // Attendance is live-ish data: the only place outside lib/live policy
    // allowed to force a mount refetch.
    refetchOnMount: "always",
    gcTime: 5 * 60 * 1000,
    ...options,
  });
}

export function useEventStandings(
  eventId: string,
  options?: Partial<UseQueryOptions<import("@/types").EventStandings, Error>>,
  live = false,
) {
  return useQuery({
    queryKey: queryKeys.events.standings(eventId),
    queryFn: ({ signal }) => eventsApi.fetchEventStandings(eventId, signal),
    enabled: !!eventId,
    retry: DEFAULT_RETRY,
    staleTime: live ? 0 : STALE_TIME.standings,
    refetchInterval: live ? livePollInterval(true) : false,
    ...options,
  });
}

export function useEventAttendance(eventId: string, options?: Partial<UseQueryOptions<import("@/types").EventAttendance | null, Error>>) {
  return useQuery({
    queryKey: queryKeys.events.attendance(eventId),
    queryFn: ({ signal }) => eventsApi.fetchEventAttendance(eventId, signal),
    enabled: !!eventId,
    retry: DEFAULT_RETRY,
    staleTime: STALE_TIME.attendance,
    ...options,
  });
}

export function useEventAttendanceSurvey(eventId: string, options?: Partial<UseQueryOptions<import("@/types").AttendanceSurvey | null, Error>>) {
  return useQuery({
    queryKey: queryKeys.events.attendanceSurvey(eventId),
    queryFn: ({ signal }) => eventsApi.fetchEventAttendanceSurvey(eventId, signal),
    enabled: !!eventId,
    retry: DEFAULT_RETRY,
    staleTime: STALE_TIME.attendanceSurvey,
    ...options,
  });
}

export function useEventRoster(eventId: string, options?: Partial<UseQueryOptions<import("@/types").TeamMember[], Error>>) {
  return useQuery({
    queryKey: queryKeys.events.roster(eventId),
    queryFn: ({ signal }) => eventsApi.fetchEventRoster(eventId, signal),
    enabled: !!eventId,
    retry: DEFAULT_RETRY,
    staleTime: STALE_TIME.roster,
    ...options,
  });
}

export function useEventBracket(
  eventId: string,
  options?: Partial<UseQueryOptions<import("@/types").Bracket | null, Error>>,
  live = false,
) {
  return useQuery({
    queryKey: queryKeys.events.bracket(eventId),
    queryFn: ({ signal }) => eventsApi.fetchEventBracket(eventId, signal),
    enabled: !!eventId,
    retry: DEFAULT_RETRY,
    staleTime: live ? 0 : STALE_TIME.bracket,
    refetchInterval: live ? livePollInterval(true) : false,
    ...options,
  });
}

export function useEventFields(
  eventId: string | undefined,
  options?: Omit<UseQueryOptions<import("@/types").Location[], Error>, "queryKey" | "queryFn">,
) {
  return useQuery({
    queryKey: queryKeys.events.fields(eventId ?? ""),
    queryFn: ({ signal }) => eventsApi.fetchEventFields(eventId as string, signal),
    enabled: !!eventId,
    retry: DEFAULT_RETRY,
    staleTime: STALE_TIME.eventFields,
    ...options,
  });
}

/**
 * PADA.org static page snapshot (plan §7.4 / §8.5).
 *
 * Served sanitized from the \`pada-pages\` edge function and cached for 7
 * days (persisted, so the last snapshot renders offline).
 */
export function usePadaPage(
  slug: string | undefined,
  options?: Omit<UseQueryOptions<PadaPageSnapshot | null, Error>, "queryKey" | "queryFn">,
) {
  return useQuery({
    queryKey: queryKeys.padaPage(slug ?? ""),
    queryFn: ({ signal }) => fetchPadaPage(slug as string, signal),
    enabled: !!slug,
    retry: 1,
    staleTime: STALE_TIME.padaPage,
    ...options,
  });
}

export function useLocations(organizationId?: number, options?: Partial<UseQueryOptions<import("@/types").Location[], Error>>) {
  return useQuery({
    queryKey: queryKeys.locations.all(organizationId),
    queryFn: ({ signal }) => eventsApi.fetchLocations(organizationId, signal),
    retry: DEFAULT_RETRY,
    staleTime: STALE_TIME.locations,
    ...options,
  });
}
