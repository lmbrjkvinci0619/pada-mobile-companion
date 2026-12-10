import { useQuery, UseQueryOptions } from "@tanstack/react-query";
import { queryKeys } from "@/lib/queryKeys";
import * as eventsApi from "@/services/api/events";
import { fetchEventDescription } from "@/services/api/eventContent";
import type { Event } from "@/types";
import { STALE_TIME } from "@/constants/cache";

const DEFAULT_RETRY = 2;

export function useEvents(options?: eventsApi.FetchEventsOptions, queryOptions?: UseQueryOptions<Event[], Error, Event[]>) {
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
  queryOptions?: UseQueryOptions<Event[], Error, Event[]>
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

export function usePersonGames(personId: string | undefined, range?: PersonGamesRange, queryOptions?: UseQueryOptions<Event[], Error, Event[]>) {
  return useQuery({
    queryKey: queryKeys.events.personGames(personId ?? "", range?.from, range?.to),
    queryFn: ({ signal }) => eventsApi.fetchPersonGames(personId as string, range, signal),
    enabled: !!personId,
    retry: DEFAULT_RETRY,
    staleTime: STALE_TIME.events,
    ...queryOptions,
  });
}

export function useEvent(eventId: string, options?: UseQueryOptions<Event | undefined, Error>) {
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
 * The TopScore API does not carry event prose, so this scrapes the public page
 * best-effort and resolves to undefined whenever the page is unavailable.
 */
export function useEventDescription(
  slug: string | undefined,
  options?: UseQueryOptions<string | undefined, Error>
) {
  return useQuery({
    queryKey: queryKeys.events.description(slug ?? ""),
    queryFn: ({ signal }) => fetchEventDescription(slug as string, signal),
    enabled: !!slug,
    retry: 0,
    staleTime: 24 * 60 * 60 * 1000,
    ...options,
  });
}

export function useUpcomingEvents(teamId?: string, limit: number = 10, options?: UseQueryOptions<Event[], Error, Event[]>) {
  return useQuery({
    queryKey: queryKeys.events.byTeam(teamId ?? "", "upcoming"),
    queryFn: ({ signal }) => eventsApi.fetchUpcomingEvents(teamId, limit, signal),
    retry: DEFAULT_RETRY,
    staleTime: STALE_TIME.upcomingEvents,
    ...options,
  });
}

export function usePastEvents(teamId?: string, limit: number = 10, options?: UseQueryOptions<Event[], Error, Event[]>) {
  return useQuery({
    queryKey: queryKeys.events.byTeam(teamId ?? "", "past"),
    queryFn: ({ signal }) => eventsApi.fetchPastEvents(teamId, limit, signal),
    retry: DEFAULT_RETRY,
    staleTime: STALE_TIME.pastEvents,
    ...options,
  });
}

export function useScheduleExport(teamId: string, options?: UseQueryOptions<import("@/types").ScheduleExport, Error>) {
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
    queryFn: ({ signal }) => eventsApi.fetchGames({ ...options, eventId }, signal).then(r => r.data),
    enabled: !!eventId,
    retry: DEFAULT_RETRY,
    staleTime: STALE_TIME.game,
    ...queryOptions,
  });
}

export function useTeamGames(teamId: string | undefined, queryOptions?: UseQueryOptions<Event[], Error, Event[]>) {
  return useQuery({
    queryKey: queryKeys.games.team(teamId ?? ""),
    queryFn: ({ signal }) => eventsApi.fetchTeamGames(teamId as string, signal),
    enabled: !!teamId,
    retry: DEFAULT_RETRY,
    staleTime: STALE_TIME.game,
    ...queryOptions,
  });
}

export function useGameById(gameId: string, options?: UseQueryOptions<Event | null, Error>) {
  return useQuery({
    queryKey: queryKeys.games.byId(gameId),
    queryFn: ({ signal }) => eventsApi.fetchGameById(gameId, signal),
    enabled: !!gameId,
    retry: DEFAULT_RETRY,
    staleTime: STALE_TIME.game,
    ...options,
  });
}

export function useGameAppearances(
  gameId: string | undefined,
  options?: UseQueryOptions<import("@/types").GameAppearance[], Error>
) {
  return useQuery({
    queryKey: queryKeys.games.appearances(gameId ?? ""),
    queryFn: ({ signal }) => eventsApi.fetchGameAppearances(gameId as string, signal),
    enabled: !!gameId,
    retry: DEFAULT_RETRY,
    staleTime: STALE_TIME.attendance,
    ...options,
  });
}

export function useEventStandings(eventId: string, options?: UseQueryOptions<import("@/types").EventStandings, Error>) {
  return useQuery({
    queryKey: queryKeys.events.standings(eventId),
    queryFn: ({ signal }) => eventsApi.fetchEventStandings(eventId, signal),
    enabled: !!eventId,
    retry: DEFAULT_RETRY,
    staleTime: STALE_TIME.standings,
    ...options,
  });
}

export function useEventAttendance(eventId: string, options?: UseQueryOptions<import("@/types").EventAttendance | null, Error>) {
  return useQuery({
    queryKey: queryKeys.events.attendance(eventId),
    queryFn: ({ signal }) => eventsApi.fetchEventAttendance(eventId, signal),
    enabled: !!eventId,
    retry: DEFAULT_RETRY,
    staleTime: STALE_TIME.attendance,
    ...options,
  });
}

export function useEventAttendanceSurvey(eventId: string, options?: UseQueryOptions<import("@/types").AttendanceSurvey | null, Error>) {
  return useQuery({
    queryKey: queryKeys.events.attendanceSurvey(eventId),
    queryFn: ({ signal }) => eventsApi.fetchEventAttendanceSurvey(eventId, signal),
    enabled: !!eventId,
    retry: DEFAULT_RETRY,
    staleTime: STALE_TIME.attendanceSurvey,
    ...options,
  });
}

export function useEventRoster(eventId: string, options?: UseQueryOptions<import("@/types").TeamMember[], Error>) {
  return useQuery({
    queryKey: queryKeys.events.roster(eventId),
    queryFn: ({ signal }) => eventsApi.fetchEventRoster(eventId, signal),
    enabled: !!eventId,
    retry: DEFAULT_RETRY,
    staleTime: STALE_TIME.roster,
    ...options,
  });
}

export function useEventBracket(eventId: string, options?: UseQueryOptions<import("@/types").Bracket | null, Error>) {
  return useQuery({
    queryKey: queryKeys.events.bracket(eventId),
    queryFn: ({ signal }) => eventsApi.fetchEventBracket(eventId, signal),
    enabled: !!eventId,
    retry: DEFAULT_RETRY,
    staleTime: STALE_TIME.bracket,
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
    staleTime: STALE_TIME.eventDetail,
    ...options,
  });
}

export function useLocations(organizationId?: number, options?: UseQueryOptions<import("@/types").Location[], Error>) {
  return useQuery({
    queryKey: queryKeys.locations.all(organizationId),
    queryFn: ({ signal }) => eventsApi.fetchLocations(organizationId, signal),
    retry: DEFAULT_RETRY,
    staleTime: STALE_TIME.locations,
    ...options,
  });
}