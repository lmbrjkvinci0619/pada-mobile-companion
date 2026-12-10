import { apiClient, buildFieldsParam, MAX_PER_PAGE, unwrapSingle } from "@/lib/apiClient";
import { ensureEndpoint } from "@/lib/endpointGuard";
import { isAbortError, isAuthError } from "@/lib/errors";
import type { Event, EventStatus } from "@/types";
import type { ApiEvent, ApiGame, ApiGameAppearance, ApiSchedule, ApiStandings, ApiPoolStandings, ApiEventBracket, ApiLocation, ApiField, ApiEventRosterSettings, ApiAttendanceSurvey } from "@/types/api";
import { mapEvent, mapGame, mapGameAppearance, mapScheduleExport, mapStandings, mapStandingEntry, mapEventAttendance, mapLocation, mapFieldLocation, mapBracket, mapRosterMember } from "@/lib/mappers/topscore";
import type { PaginatedResponse } from "@/types/api-response";

// ─── Events / Schedule ────────────────────────────────────────────────────────
// CONFIRMED WORKING ENDPOINTS:
// - GET  /api/events                      - List events (paginated)
// - GET  /api/events?id={id}             - Event details (uses query param!)
// - GET  /api/games?event_id=X           - Games/schedule for event
// CONFIRMED BROKEN:
// - GET  /api/events/{id}                - Use /api/events?id={id}
// - GET  /api/schedule                   - Use /api/games?event_id=X
// FIELD NOTES:
// - `fields[]=Division` is rejected with 403 ("Division may not be requested").
//   The readable spelling is the plural `fields[]=Divisions`, which returns an
//   array of division objects.
// - `fields[]=Tags` returns an array of `{ id, name }` tag objects.
// - `fields[]=Location` is accepted on `/api/events` and `/api/games` but is
//   REJECTED with 403 on `/api/games/show`, so single games are fetched via
//   `/api/games?id=` instead of the `/games/show` path.

export interface FetchEventsOptions {
  teamId?: string;
  personId?: string;
  start?: "all" | "current" | "future" | "ongoing";
  orderBy?: "date_desc" | "date_asc" | "name_asc" | "start_date_asc";
  page?: number;
  perPage?: number;
}

const EVENT_FIELDS = ["Location", "Divisions", "Tags"];

export async function fetchEvents(
  options: FetchEventsOptions = {},
  signal?: AbortSignal
): Promise<PaginatedResponse<Event>> {
  const { teamId, personId, start, orderBy, page = 1, perPage = 20 } = options;
  const safePerPage = Math.min(Math.max(1, perPage), MAX_PER_PAGE);
  const fieldsPart = buildFieldsParam(EVENT_FIELDS);
  const params = new URLSearchParams({
    page: String(page),
    per_page: String(safePerPage),
  });
  if (teamId) params.set("team_id", teamId);
  if (personId) params.set("person_id", personId);
  if (start) params.set("start", start);
  if (orderBy) params.set("order_by", orderBy);

  const { data: rawData, count } = await apiClient.getWithMeta<ApiEvent[]>(
    `/api/events?${params}&${fieldsPart}`,
    { signal }
  );

  const eventsData = (Array.isArray(rawData) ? rawData : []) as ApiEvent[];

  return {
    data: eventsData.map(mapEvent),
    pagination: {
      page,
      per_page: safePerPage,
      total: count ?? 0,
      total_pages: count != null && count > 0 ? Math.ceil(count / safePerPage) : 0,
    },
  };
}

export async function fetchEvent(eventId: string, signal?: AbortSignal): Promise<Event | undefined> {
  try {
    const fieldsPart = buildFieldsParam(EVENT_FIELDS);
    const data = await apiClient.get<ApiEvent | ApiEvent[]>(
      `/api/events?id=${eventId}&${fieldsPart}`,
      { signal }
    );
    const event = unwrapSingle(data);
    return event ? mapEvent(event) : undefined;
  } catch (err) {
    if (isAbortError(err)) throw err;
    if (isAuthError(err)) throw err;
    if (__DEV__) console.warn("fetchEvent failed:", err instanceof Error ? err.message : err);
    return undefined;
  }
}

export async function fetchUpcomingEvents(
  teamId?: string,
  limit: number = 10,
  signal?: AbortSignal
): Promise<Event[]> {
  const { data } = await fetchEvents(
    { teamId, start: "future", orderBy: "start_date_asc", perPage: 100 },
    signal
  );
  return data.slice(0, limit);
}

export async function fetchPastEvents(
  teamId?: string,
  limit: number = 10,
  signal?: AbortSignal
): Promise<Event[]> {
  const { data } = await fetchEvents(
    { teamId, start: "all", orderBy: "date_desc", perPage: 100 },
    signal
  );
  const today = new Date().toISOString().slice(0, 10);
  return data
    .filter((e) => (e.endDate ?? e.startDate ?? "").slice(0, 10) < today)
    .sort((a, b) => (b.startDate ?? "").localeCompare(a.startDate ?? ""))
    .slice(0, limit);
}

// ─── Schedule Export / Calendar Sync ─────────────────────────────────────────

export async function fetchScheduleExport(
  teamId: string,
  signal?: AbortSignal
): Promise<import("@/types").ScheduleExport> {
  try {
    await ensureEndpoint(`/api/teams/${teamId}/schedule/export`, "GET");
    const { data } = await apiClient.getWithMeta<ApiSchedule>(
      `/api/teams/${teamId}/schedule/export`,
      { signal }
    );
    return mapScheduleExport(data);
  } catch (error) {
    if (isAbortError(error)) throw error;
    if (isAuthError(error)) throw error;
    if (__DEV__) console.warn("fetchScheduleExport: Team schedule export endpoint unavailable or returned error.", error instanceof Error ? error.message : "Unknown error");
    return {
      teamId: teamId,
      icsUrl: "",
      htmlUrl: "",
      googleCalendarUrl: undefined,
      outlookCalendarUrl: undefined,
    };
  }
}

export async function generateCalendarUrl(
  teamId: string,
  type: "google" | "outlook" | "ics",
  signal?: AbortSignal
): Promise<string> {
  await ensureEndpoint(`/api/teams/${teamId}/schedule/url`, "GET");
  const data = await apiClient.get<{ url: string }>(
    `/api/teams/${teamId}/schedule/url?type=${type}`,
    { signal }
  );
  return data.url;
}

// ─── Games / Schedule ────────────────────────────────────────────────────────

export interface FetchGamesOptions {
  eventId: string;
  page?: number;
  perPage?: number;
}

export async function fetchGames(
  options: FetchGamesOptions,
  signal?: AbortSignal
): Promise<PaginatedResponse<Event>> {
  const { eventId, page = 1, perPage = 20 } = options;
  const safePerPage = Math.min(Math.max(1, perPage), MAX_PER_PAGE);
  const params = new URLSearchParams({
    event_id: eventId,
    page: String(page),
    per_page: String(safePerPage),
  });

  const fieldsPart = buildFieldsParam(["Location"]);
  const { data: rawData, count } = await apiClient.getWithMeta<ApiGame[]>(
    `/api/games?${params}&${fieldsPart}`,
    { signal }
  );

  const gamesData = (Array.isArray(rawData) ? rawData : []) as ApiGame[];

  return {
    data: gamesData.map(mapGame),
    pagination: {
      page,
      per_page: safePerPage,
      total: count ?? 0,
      total_pages: count != null && count > 0 ? Math.ceil(count / safePerPage) : 0,
    },
  };
}

export async function fetchGameById(
  gameId: string,
  signal?: AbortSignal
): Promise<Event | null> {
  try {
    const fieldsPart = buildFieldsParam(["Location"]);
    const data = await apiClient.get<ApiGame | ApiGame[]>(
      `/api/games?id=${gameId}&${fieldsPart}`,
      { signal }
    );
    const game = unwrapSingle(data);
    return game ? mapGame(game) : null;
  } catch (err) {
    if (isAbortError(err)) throw err;
    if (isAuthError(err)) throw err;
    if (__DEV__) console.warn("fetchGameById failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

export interface FetchPersonGamesOptions {
  /** Inclusive lower bound, YYYY-MM-DD. */
  from?: string;
  /** Inclusive upper bound, YYYY-MM-DD. */
  to?: string;
  maxPages?: number;
}

/**
 * Every game a team has played or is scheduled to play, newest first.
 */
export async function fetchTeamGames(
  teamId: string,
  signal?: AbortSignal
): Promise<Event[]> {
  const params = new URLSearchParams({
    team_id: teamId,
    page: "1",
    per_page: String(MAX_PER_PAGE),
    order_by: "start_date desc",
  });

  const fieldsPart = buildFieldsParam(["Location"]);
  const { data: rawData } = await apiClient.getWithMeta<ApiGame[]>(
    `/api/games?${params}&${fieldsPart}`,
    { signal }
  );
  const games = Array.isArray(rawData) ? rawData : [];
  return games.map(mapGame);
}

/**
 * Every game the given person appears in, ordered by date ascending.
 * `/api/games?person_id=` is the only endpoint that returns a player's own
 * fixtures (past and future) — `/api/events` returns the leagues they belong to.
 */
export async function fetchPersonGames(
  personId: string,
  options: FetchPersonGamesOptions = {},
  signal?: AbortSignal
): Promise<Event[]> {
  const { from, to, maxPages = 5 } = options;
  const games: ApiGame[] = [];

  for (let page = 1; page <= maxPages; page++) {
    const params = new URLSearchParams({
      person_id: personId,
      page: String(page),
      per_page: String(MAX_PER_PAGE),
      order_by: "start_date asc",
    });
    if (from) params.set("min_date", from);
    if (to) params.set("max_date", to);

    const fieldsPart = buildFieldsParam(["Location"]);
    const { data: rawData, count } = await apiClient.getWithMeta<ApiGame[]>(
      `/api/games?${params}&${fieldsPart}`,
      { signal }
    );
    const batch = Array.isArray(rawData) ? rawData : [];
    games.push(...batch);

    if (batch.length === 0) break;
    if (count != null && games.length >= count) break;
  }

  return games.map(mapGame);
}

export interface FetchPersonEventsOptions {
  /** `current` spans leagues running now, `future` starts after today, `all` includes past. */
  start?: "all" | "current" | "future";
  orderBy?: "start_date_asc" | "date_desc";
  perPage?: number;
  page?: number;
}

/**
 * Every event (league, tournament, clinic, …) a person is registered for.
 *
 * `/api/events?person_id=` is the only way to get a player's own events —
 * the unfiltered event list is public and includes leagues they never joined.
 */
export async function fetchPersonEvents(
  personId: string,
  options: FetchPersonEventsOptions = {},
  signal?: AbortSignal
): Promise<Event[]> {
  const { data } = await fetchEvents(
    {
      personId,
      start: options.start ?? "current",
      orderBy: options.orderBy ?? "start_date_asc",
      page: options.page ?? 1,
      perPage: options.perPage ?? 50,
    },
    signal
  );
  return data;
}

/**
 * Who signed up for a game, and whether they are attending.
 *
 * `/api/game_appearances?game_id=` returns one row per player with
 * `is_attending` (1 = attending, 0 = not attending). Names come from the two
 * team rosters, which the caller joins onto these rows.
 */
export async function fetchGameAppearances(
  gameId: string,
  signal?: AbortSignal
): Promise<import("@/types").GameAppearance[]> {
  const params = new URLSearchParams({
    game_id: gameId,
    per_page: String(MAX_PER_PAGE),
  });

  const { data } = await apiClient.getWithMeta<ApiGameAppearance[]>(
    `/api/game_appearances?${params}`,
    { signal }
  );
  const rows = Array.isArray(data) ? data : [];
  return rows.map(mapGameAppearance);
}

// ─── Standings / Rankings ────────────────────────────────────────────────────

export async function fetchEventStandings(
  eventId: string,
  signal?: AbortSignal
): Promise<import("@/types").EventStandings> {
  await ensureEndpoint(`/api/events/${eventId}/standings`, "GET");
  const data = await apiClient.get<ApiStandings>(
    `/api/events/${eventId}/standings`,
    { signal }
  );
  return mapStandings(data);
}

export async function fetchPoolStandings(
  eventId: string,
  poolName: string,
  signal?: AbortSignal
): Promise<import("@/types").TeamStanding[]> {
  await ensureEndpoint(`/api/events/${eventId}/pools/${poolName}/standings`, "GET");
  const data = await apiClient.get<ApiPoolStandings>(
    `/api/events/${eventId}/pools/${poolName}/standings`,
    { signal }
  );
  return data.standings?.map(mapStandingEntry) ?? [];
}

// ─── Attendance ────────────────────────────────────────────────────────────────

export async function fetchEventAttendance(
  eventId: string,
  signal?: AbortSignal
): Promise<import("@/types").EventAttendance | null> {
  try {
    await ensureEndpoint(`/api/events/${eventId}/attendance`, "GET");
    const data = await apiClient.get<import("@/types/api").ApiAttendance>(
      `/api/events/${eventId}/attendance`,
      { signal }
    );
    return mapEventAttendance(data);
  } catch (e) {
    if (isAbortError(e)) throw e;
    if (isAuthError(e)) throw e;
    if (__DEV__) console.warn("fetchEventAttendance failed:", e instanceof Error ? e.message : e);
    return null;
  }
}

export async function updateAttendance(
  eventId: string,
  status: "attending" | "declined" | "maybe",
  notes?: string,
  signal?: AbortSignal
): Promise<{ success: boolean }> {
  await ensureEndpoint(`/api/events/${eventId}/attendance`, "POST");
  return apiClient.post<{ success: boolean }>(
    `/api/events/${eventId}/attendance`,
    { status, notes, _method: "PUT" },
    { signal }
  );
}

export async function fetchTeamAttendance(
  teamId: string,
  startDate?: string,
  endDate?: string,
  signal?: AbortSignal
): Promise<import("@/types").EventAttendance[]> {
  const params = new URLSearchParams();
  if (startDate) params.set("start_date", startDate);
  if (endDate) params.set("end_date", endDate);
  const query = params.toString();
  const path = `/api/teams/${teamId}/attendance${query ? `?${query}` : ""}`;

  await ensureEndpoint(path, "GET");
  const data = await apiClient.get<import("@/types/api").ApiAttendance[]>(path, { signal });
  return data.map(mapEventAttendance);
}

// ─── Event Attendance Survey ──────────────────────────────────────────────────

export async function fetchEventAttendanceSurvey(
  eventId: string,
  signal?: AbortSignal
): Promise<import("@/types").AttendanceSurvey | null> {
  try {
    await ensureEndpoint(`/api/events/${eventId}/attendance/survey`, "GET");
    const data = await apiClient.get<ApiAttendanceSurvey>(
      `/api/events/${eventId}/attendance/survey`,
      { signal }
    );
    return {
      id: String(data.id),
      name: data.name,
      questions: data.questions.map((q) => ({
        id: String(q.id),
        text: q.text,
        type: q.type as "yes_no" | "multiple_choice" | "text",
        options: q.options,
        pointValue: q.point_value,
        required: q.required,
      })),
      hoursAvailable: data.hours_available,
      isDefault: data.is_default,
    };
  } catch (err) {
    if (isAbortError(err)) throw err;
    if (isAuthError(err)) throw err;
    if (__DEV__) console.warn("fetchEventAttendanceSurvey failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

export async function submitAttendanceSurveyResponse(
  eventId: string,
  responses: Array<{ question_id: number; answer: string | boolean }>,
  signal?: AbortSignal
): Promise<{ success: boolean }> {
  await ensureEndpoint(`/api/events/${eventId}/attendance/survey`, "POST");
  return apiClient.post<{ success: boolean }>(
    `/api/events/${eventId}/attendance/survey`,
    { responses },
    { signal }
  );
}

export async function fetchEventRosterSettings(
  eventId: string,
  signal?: AbortSignal
): Promise<import("@/types").EventRosterSettings | null> {
  try {
    await ensureEndpoint(`/api/events/${eventId}/roster/settings`, "GET");
    const data = await apiClient.get<ApiEventRosterSettings>(
      `/api/events/${eventId}/roster/settings`,
      { signal }
    );
    return {
      eventId: String(data.event_id),
      minPlayers: data.min_players,
      maxPlayers: data.max_players,
      allowWaitlist: data.allow_waitlist,
      rosterDeadline: data.roster_deadline,
      canAddPlayers: data.can_add_players,
      canRemovePlayers: data.can_remove_players,
      canChangeRoles: data.can_change_roles,
    };
  } catch (err) {
    if (isAbortError(err)) throw err;
    if (isAuthError(err)) throw err;
    if (__DEV__) console.warn("fetchEventRosterSettings failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

// ─── Event Roster ────────────────────────────────────────────────────────────

export async function fetchEventRoster(
  eventId: string,
  signal?: AbortSignal
): Promise<import("@/types").TeamMember[]> {
  await ensureEndpoint(`/api/events/${eventId}/roster`, "GET");
  const { data: rawData } = await apiClient.getWithMeta<import("@/types/api").ApiRosterMember[]>(
    `/api/events/${eventId}/roster`,
    { signal }
  );

  const members = Array.isArray(rawData) ? rawData : [];
  return members.map(mapRosterMember);
}

// ─── Brackets / Tournaments ───────────────────────────────────────────────────

export async function fetchEventBracket(
  eventId: string,
  signal?: AbortSignal
): Promise<import("@/types").Bracket | null> {
  try {
    await ensureEndpoint(`/api/events/${eventId}/bracket`, "GET");
    const data = await apiClient.get<ApiEventBracket>(
      `/api/events/${eventId}/bracket`,
      { signal }
    );
    return mapBracket(data);
  } catch (err) {
    if (isAbortError(err)) throw err;
    if (isAuthError(err)) throw err;
    if (__DEV__) console.warn("fetchEventBracket failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

// ─── Locations ────────────────────────────────────────────────────────────────

export async function fetchEventFields(
  eventId: string,
  signal?: AbortSignal
): Promise<import("@/types").Location[]> {
  if (!eventId) return [];
  try {
    const fieldsPart = buildFieldsParam(["Location"]);
    const params = new URLSearchParams({
      event_id: eventId,
      per_page: String(MAX_PER_PAGE),
    });
    const { data: rawData } = await apiClient.getWithMeta<ApiField[]>(
      `/api/fields?${params}&${fieldsPart}`,
      { signal }
    );
    const fieldsData = Array.isArray(rawData) ? rawData : [];
    return fieldsData
      .map((field) => mapFieldLocation(field))
      .filter((loc): loc is import("@/types").Location => loc !== undefined);
  } catch (err) {
    if (isAbortError(err)) throw err;
    if (isAuthError(err)) throw err;
    if (__DEV__) console.warn("fetchEventFields failed:", err instanceof Error ? err.message : err);
    return [];
  }
}

export async function fetchLocations(
  organizationId?: number,
  signal?: AbortSignal
): Promise<import("@/types").Location[]> {
  const path = organizationId
    ? `/api/locations?organization_id=${organizationId}`
    : "/api/locations";
  const { data: rawData } = await apiClient.getWithMeta<ApiLocation[]>(path, { signal });
  const locationsData = Array.isArray(rawData) ? rawData : [];
  return locationsData
    .map((loc) => mapLocation(loc))
    .filter((loc): loc is import("@/types").Location => loc !== undefined);
}