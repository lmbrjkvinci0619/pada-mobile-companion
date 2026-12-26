import { useEffect } from "react";
import NetInfo from "@react-native-community/netinfo";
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
    const invalidate = () => {
      // Prefix match: hits both the flat list and the infinite list.
      void queryClient.invalidateQueries({ queryKey: ["announcements"] });
    };
    let dropped = false;
    const unsubscribe = announcementsApi.subscribeToAnnouncements(
      invalidate,
      (status) => {
        if (status === "SUBSCRIBED") {
          // Channel recovered after a drop: catch up on anything we missed.
          if (dropped) {
            dropped = false;
            invalidate();
          }
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
          dropped = true;
        }
      },
      userId,
    );
    // Reconnect: regardless of channel state, refresh stale announcements.
    const unsubscribeNet = NetInfo.addEventListener((state) => {
      if (state.isConnected) invalidate();
    });
    return () => {
      unsubscribe();
      unsubscribeNet();
    };
  }, [userId, queryClient]);
}

export function useAnnouncements(
  userId: string,
  options?: Omit<UseQueryOptions<Announcement[], Error>, "queryKey" | "queryFn">,
) {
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
  options?: Partial<UseQueryOptions<Announcement | null, Error>>,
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