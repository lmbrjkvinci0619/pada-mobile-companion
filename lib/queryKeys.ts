export const queryKeys = {
  auth: {
    user: ["auth", "user"] as const,
  },
  events: {
    all: ["events", "all"] as const,
    byTeam: (teamId: string, filter?: "upcoming" | "past") => ["events", "team", teamId, ...(filter ? [filter] : [])] as const,
    list: (scope: string, personId?: string) => ["events", "list", scope, personId ?? "none"] as const,
    listFiltered: (options?: { teamId?: string; personId?: string; start?: string; orderBy?: string; page?: number; perPage?: number }) =>
      ["events", "list", options?.teamId ?? "", options?.personId ?? "", options?.start ?? "all", options?.orderBy ?? "", options?.page ?? 1, options?.perPage ?? 20] as const,
    personEvents: (personId: string, scope: string, orderBy?: string, perPage?: number, page?: number) =>
      ["events", "person", personId, scope, orderBy ?? "", perPage ?? 50, page ?? 1] as const,
    fields: (eventId: string) => ["events", eventId, "fields"] as const,
    personGames: (personId: string, from?: string, to?: string) => ["events", "person-games", personId, from ?? "", to ?? ""] as const,
    personGamesPrefix: (personId?: string) => (personId ? ["events", "person-games", personId] as const : ["events", "person-games"] as const),
    byId: (id: string) => ["events", "id", id] as const,
    description: (slug: string) => ["events", "page-description", slug] as const,
    standings: (eventId: string) => ["events", eventId, "standings"] as const,
    attendance: (eventId: string) => ["events", eventId, "attendance"] as const,
    attendanceSurvey: (eventId: string) => ["events", eventId, "attendance_survey"] as const,
    roster: (eventId: string) => ["events", eventId, "roster"] as const,
    bracket: (eventId: string) => ["events", eventId, "bracket"] as const,
  },
  teams: {
    all: ["teams", "all"] as const,
    byPerson: (personId: string, active: boolean) => ["teams", "person", personId, active ? "active" : "all"] as const,
    byId: (id: string) => ["teams", "id", id] as const,
    myRoles: (personId: string) => ["teams", "roles", personId] as const,
    roster: (teamId: string, eventId?: string) => ["teams", teamId, "roster", eventId ?? "none"] as const,
    captains: (teamId: string, eventId?: string) => ["teams", teamId, "captains", eventId ?? "none"] as const,
    standingRoster: (teamId: string) => ["teams", teamId, "standing_roster"] as const,
    activeRoster: (teamId: string) => ["teams", teamId, "active_roster"] as const,
    stats: (teamId: string) => ["teams", teamId, "stats"] as const,
    standings: (teamId: string) => ["teams", teamId, "standings"] as const,
    scheduleExport: (teamId: string) => ["teams", teamId, "schedule_export"] as const,
  },
  announcements: {
    all: (userId: string) => ["announcements", "all", userId] as const,
    byId: (id: string) => ["announcements", "id", id] as const,
  },
  announcementsInfinite: (userId: string) => ["announcements", "infinite", userId] as const,
  games: {
    all: (eventId: string) => ["games", "event", eventId] as const,
    team: (teamId: string) => ["games", "team", teamId] as const,
    byId: (gameId: string) => ["games", "by-id", gameId] as const,
    appearances: (gameId: string) => ["games", "appearances", gameId] as const,
  },
  locations: {
    all: (organizationId?: number) => ["locations", organizationId ?? "all"] as const,
  },
  dashboard: {
    all: ["dashboard"] as const,
    teamDetail: (teamId: string) => ["team", teamId, "detail"] as const,
    eventDetail: (eventId: string) => ["event", eventId, "detail"] as const,
  },
  padaPage: (slug: string) => ["pada-pages", "page", slug] as const,
  home: {
    bootstrap: (personId: string, from: string, to: string) =>
      ["home-bootstrap", personId, from, to] as const,
  },
} as const;

export type QueryKey = typeof queryKeys;

/**
 * Prefixes used by pull-to-refresh (`lib/refresh.ts`) and targeted
 * invalidations. Kept next to the key builders so renaming a key is a
 * single-file change.
 */
export const queryPrefixes = {
  announcements: ["announcements"] as const,
  events: ["events"] as const,
  personGames: ["events", "person-games"] as const,
  games: ["games"] as const,
  teams: ["teams"] as const,
  eventFields: (eventId: string) => ["events", eventId, "fields"] as const,
  eventStandings: (eventId: string) => ["events", eventId, "standings"] as const,
  eventBracket: (eventId: string) => ["events", eventId, "bracket"] as const,
  homeBootstrap: ["home-bootstrap"] as const,
} as const;