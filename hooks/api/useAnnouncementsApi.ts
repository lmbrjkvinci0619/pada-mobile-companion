import { useEffect } from "react";
import { useQuery, useInfiniteQuery, useQueryClient, UseQueryOptions } from "@tanstack/react-query";
import { queryKeys } from "@/lib/queryKeys";
import * as announcementsApi from "@/services/announcements";
import type { Announcement } from "@/types";
import { STALE_TIME } from "@/constants/cache";

const DEFAULT_RETRY = 2;

/**
 * Team roles from the Supabase `team_members` mirror. TopScore exposes no
 * user role, so this is what lets captains/coaches manage team announcements.
 */
export function useMyTeamRoles(userId: string | undefined) {
  return useQuery({
    queryKey: queryKeys.teams.myRoles(userId ?? "none"),
    queryFn: () => announcementsApi.fetchMyTeamRoles(userId!),
    enabled: !!userId,
    retry: DEFAULT_RETRY,
    staleTime: STALE_TIME.teams,
  });
}

/** Subscribe to realtime announcement changes. Mount ONCE (tabs layout). */
export function useAnnouncementSubscription(userId: string | undefined) {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!userId) return;
    return announcementsApi.subscribeToAnnouncements(() => {
      // Prefix match: hits both the flat list and the infinite list.
      void queryClient.invalidateQueries({ queryKey: ["announcements"] });
    });
  }, [userId, queryClient]);
}

export function useAnnouncements(userId: string, options?: UseQueryOptions<Announcement[], Error>) {
  return useQuery({
    queryKey: queryKeys.announcements.all(userId || "none"),
    queryFn: () => announcementsApi.fetchAnnouncements(userId, { limit: 20 }).then((r) => r.data),
    enabled: !!userId,
    retry: DEFAULT_RETRY,
    staleTime: STALE_TIME.announcements,
    ...options,
  });
}

export function useAnnouncementsInfinite(userId: string | undefined, pageSize = 20) {
  return useInfiniteQuery({
    queryKey: queryKeys.announcementsInfinite(userId ?? "none"),
    queryFn: ({ pageParam }) =>
      announcementsApi.fetchAnnouncements(userId!, { limit: pageSize, offset: pageParam }),
    initialPageParam: 0,
    getNextPageParam: (lastPage) =>
      lastPage.pagination?.hasMore ? lastPage.pagination.nextOffset : undefined,
    enabled: !!userId,
    retry: DEFAULT_RETRY,
    staleTime: STALE_TIME.announcements,
  });
}

export function useAnnouncement(announcementId: string, options?: UseQueryOptions<Announcement | null, Error>) {
  return useQuery({
    queryKey: queryKeys.announcements.byId(announcementId),
    queryFn: () => announcementsApi.fetchAnnouncementById(announcementId),
    enabled: !!announcementId && announcementId.length > 0,
    retry: DEFAULT_RETRY,
    staleTime: STALE_TIME.announcements,
    ...options,
  });
}