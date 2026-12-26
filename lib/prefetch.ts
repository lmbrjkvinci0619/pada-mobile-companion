import type { QueryClient } from "@tanstack/react-query";
import { queryKeys } from "@/lib/queryKeys";
import { STALE_TIME } from "@/constants/cache";
import { fetchEvent } from "@/services/api/events";
import { fetchGameById } from "@/services/api/events";
import { fetchTeam } from "@/services/api/teams";
import { fetchPadaPage } from "@/services/padaPagesApi";
import { fetchAnnouncementById } from "@/services/announcements";
import { isValidNotificationId, routeFromNotificationData } from "@/lib/notificationRoutes";
import type { DeepLinkTarget } from "@/lib/deepLink";

/**
 * Prefetch-on-intent helpers (plan §9).
 *
 * Only non-live detail queries are prefetched (game detail, event detail, team
 * detail). Live / attendance data is never prefetched eagerly. A key that
 * already has data is left alone so freshness rules stay in charge.
 */

function hasData(queryClient: QueryClient, queryKey: readonly unknown[]): boolean {
  return queryClient.getQueryData(queryKey) !== undefined;
}

export function prefetchGameDetail(queryClient: QueryClient, gameId: string | undefined | null): void {
  if (!gameId) return;
  const queryKey = queryKeys.games.byId(gameId);
  if (hasData(queryClient, queryKey)) return;
  void queryClient.prefetchQuery({
    queryKey,
    queryFn: ({ signal }) => fetchGameById(gameId, signal),
    staleTime: STALE_TIME.game,
  });
}

export function prefetchEventDetail(queryClient: QueryClient, eventId: string | undefined | null): void {
  if (!eventId) return;
  const queryKey = queryKeys.events.byId(eventId);
  if (hasData(queryClient, queryKey)) return;
  void queryClient.prefetchQuery({
    queryKey,
    queryFn: ({ signal }) => fetchEvent(eventId, signal),
    staleTime: STALE_TIME.eventDetail,
  });
}

export function prefetchAnnouncementDetail(
  queryClient: QueryClient,
  announcementId: string | undefined | null,
  userId?: string,
): void {
  if (!announcementId) return;
  const queryKey = [...queryKeys.announcements.byId(announcementId), userId ?? "anonymous"];
  if (hasData(queryClient, queryKey)) return;
  void queryClient.prefetchQuery({
    queryKey,
    queryFn: () => fetchAnnouncementById(announcementId, userId),
    staleTime: STALE_TIME.announcements,
  });
}

/**
 * Foreground/background push fast path (plan §8.6): prefetch the primary
 * query for the target route before navigating.
 */
export function prefetchNotificationTarget(
  queryClient: QueryClient,
  data: Record<string, unknown> | undefined,
  userId?: string,
): void {
  const route = routeFromNotificationData(data);
  if (!route.href || route.target === "none") return;
  if (route.target === "game" && isValidNotificationId(data?.gameId)) {
    prefetchGameDetail(queryClient, data.gameId);
  } else if (route.target === "event" && isValidNotificationId(data?.eventId)) {
    prefetchEventDetail(queryClient, data.eventId);
  } else if (route.target === "announcement" && isValidNotificationId(data?.announcementId)) {
    prefetchAnnouncementDetail(queryClient, data.announcementId, userId);
  }
}

/** Cold-start deep-link fast path (plan §8.6): warm the target query while auth resolves. */
export function prefetchDeepLinkTarget(
  queryClient: QueryClient,
  target: DeepLinkTarget | null | undefined,
  userId?: string,
): void {
  if (!target) return;
  if (target.target === "game") prefetchGameDetail(queryClient, target.id);
  else if (target.target === "event") prefetchEventDetail(queryClient, target.id);
  else if (target.target === "team") prefetchTeamDetail(queryClient, target.id);
  else if (target.target === "announcement") prefetchAnnouncementDetail(queryClient, target.id, userId);
}

export function prefetchPadaPage(queryClient: QueryClient, slug: string | undefined | null): void {
  if (!slug) return;
  const queryKey = queryKeys.padaPage(slug);
  if (hasData(queryClient, queryKey)) return;
  void queryClient.prefetchQuery({
    queryKey,
    queryFn: ({ signal }) => fetchPadaPage(slug, signal),
    staleTime: STALE_TIME.padaPage,
  });
}

export function prefetchTeamDetail(queryClient: QueryClient, teamId: string | undefined | null): void {
  if (!teamId) return;
  const queryKey = queryKeys.teams.byId(teamId);
  if (hasData(queryClient, queryKey)) return;
  void queryClient.prefetchQuery({
    queryKey,
    queryFn: ({ signal }) => fetchTeam(teamId, signal),
    staleTime: STALE_TIME.teamDetail,
  });
}
