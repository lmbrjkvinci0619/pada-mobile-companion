import { useEffect } from "react";
import { useQuery, useInfiniteQuery, useQueryClient, UseQueryOptions } from "@tanstack/react-query";
import { queryKeys } from "@/lib/queryKeys";
import * as announcementsApi from "@/services/announcements";
import type { Announcement } from "@/types";
import { STALE_TIME } from "@/constants/cache";

const DEFAULT_RETRY = 2;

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
    // The tab badge counts unread items from this list. 20 was too small once a
    // person had more than a page of history, so use the server's maximum.
    queryFn: () => announcementsApi.fetchAnnouncements(userId, { limit: 100 }).then((r) => r.data),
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

export function useAnnouncement(
  announcementId: string,
  userId?: string,
  options?: UseQueryOptions<Announcement | null, Error>,
) {
  return useQuery({
    // Read state is per-user local storage, so the user id belongs in the key.
    queryKey: [...queryKeys.announcements.byId(announcementId), userId ?? "anonymous"],
    queryFn: () => announcementsApi.fetchAnnouncementById(announcementId, userId),
    enabled: !!announcementId && announcementId.length > 0,
    retry: DEFAULT_RETRY,
    staleTime: STALE_TIME.announcements,
    ...options,
  });
}