const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const SEVEN_DAYS_MS = 7 * DAY;

export const CACHE_CONFIG = {
  defaultStaleTime: 60 * 1000,
  // Persisted queries must survive at least as long as the persisted snapshot.
  defaultGcTime: SEVEN_DAYS_MS,
  persistedMaxAge: SEVEN_DAYS_MS,
  maxCacheEntries: 50,
  cacheEvictionThreshold: 0.8,
} as const;

/**
 * Client freshness policy (plan §10.1). This table is the single source of
 * truth for React Query staleTime values; live/today overrides are applied by
 * the hooks using `lib/live.ts` (live data is always stale, i.e. staleTime 0).
 */
export const STALE_TIME = {
  // Auth & User
  user: DAY,
  auth: 15 * MINUTE,
  capabilities: 12 * HOUR,

  // Events & Schedule
  events: 10 * MINUTE,              // current / future events list
  schedule: HOUR,
  upcomingEvents: 10 * MINUTE,
  pastEvents: HOUR,
  eventDetail: 30 * MINUTE,
  eventFields: DAY,
  eventProse: 7 * DAY,
  game: 15 * MINUTE,                // future games; past games use gamePast below
  gamePast: HOUR,
  standings: 5 * MINUTE,
  bracket: 5 * MINUTE,
  personGames: 5 * MINUTE,          // canonical my-games; live override → 0

  // Teams & Rosters
  teams: 6 * HOUR,
  roster: 12 * HOUR,
  teamDetail: 12 * HOUR,
  teamStats: 6 * HOUR,
  scheduleExport: 6 * HOUR,

  // Announcements & Articles
  announcements: 15 * MINUTE,
  articles: 15 * MINUTE,

  // Attendance & Practices
  attendance: 0,
  attendanceSurvey: 15 * MINUTE,
  practices: 6 * HOUR,

  // Locations
  locations: DAY,

  // Dashboard
  dashboard: 2 * MINUTE,

  // PADA.org snapshots
  padaPage: 7 * DAY,
} as const;

export const REQUEST_CONFIG = {
  pendingRequestTTL: 30_000,
  requestCleanupInterval: 10_000,
  maxRetries: 2,
  retryDelayBase: 1000,
  maxRetryDelay: 30_000,
} as const;
