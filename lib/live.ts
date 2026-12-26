import type { Event } from "@/types";

/**
 * Live/today game policy (plan §10.3).
 *
 * A game is "live" when it is in progress or starts today (local timezone)
 * while still scheduled. Live data is never treated as fresh: queries use
 * staleTime 0, refetch on mount/focus, and poll while focused.
 */

export const LIVE_POLL_INTERVAL_MS = 25_000;

export function isSameLocalDay(date: Date, now: Date = new Date()): boolean {
  return (
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  );
}

export function isLiveGame(game: Event | null | undefined, now: Date = new Date()): boolean {
  if (!game) return false;
  if (game.status === "in_progress") return true;
  if (game.status !== "scheduled") return false;
  if (!game.startDate) return false;
  const start = new Date(game.startDate);
  if (Number.isNaN(start.getTime())) return false;
  return isSameLocalDay(start, now);
}

export function hasLiveGames(games: ReadonlyArray<Event | null | undefined> | undefined, now: Date = new Date()): boolean {
  if (!games || games.length === 0) return false;
  return games.some((game) => isLiveGame(game, now));
}

/** True when the game has already started in the past (used for past-game TTLs). */
export function isPastGame(game: Event | null | undefined, now: Date = new Date()): boolean {
  if (!game) return false;
  if (game.status === "completed" || game.status === "cancelled" || game.status === "postponed") return true;
  if (!game.startDate) return false;
  const start = new Date(game.startDate);
  if (Number.isNaN(start.getTime())) return false;
  return start.getTime() < now.getTime() && !isSameLocalDay(start, now);
}

export function liveStaleTime(isLive: boolean, scheduleStaleTime: number): number {
  return isLive ? 0 : scheduleStaleTime;
}

/**
 * Polling interval for a query that contains live games, or `false` when the
 * data has no live games. React Query only runs the interval while the query
 * is active (screen focused/mounted with a listener).
 */
export function livePollInterval(hasLive: boolean, base?: number): number | false {
  if (hasLive) return LIVE_POLL_INTERVAL_MS;
  return base ?? false;
}
