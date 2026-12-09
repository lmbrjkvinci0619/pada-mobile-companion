import { useMutation, useQueryClient } from "@tanstack/react-query";
import * as announcementsService from "@/services/announcements";
import * as feedbackService from "@/services/feedback";
import { queryKeys } from "@/lib/queryKeys";
import type { Announcement, AnnouncementTargetType } from "@/types";

interface CreateAnnouncementPayload {
  authorId: string;
  authorName: string;
  authorRole: string;
  targetType: AnnouncementTargetType;
  targetId: string;
  title: string;
  content: string;
  isUrgent: boolean;
}

export function useCreateAnnouncement(userId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (payload: CreateAnnouncementPayload) =>
      announcementsService.createAnnouncement(payload),

    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: ["announcements"],
      });
    },
  });
}

export function useSubmitFeedback() {
  return useMutation({
    mutationFn: (payload: feedbackService.FeedbackPayload) =>
      feedbackService.submitFeedback(payload),
  });
}

export function useMarkAnnouncementRead(userId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ announcementId }: { announcementId: string }) =>
      announcementsService.markAnnouncementAsRead(announcementId, userId),

    onMutate: async ({ announcementId }) => {
      // Cancel and snapshot both cache shapes (flat list + infinite list).
      await queryClient.cancelQueries({ queryKey: ["announcements"] });

      const flatKey = queryKeys.announcements.all(userId || "none");
      const infiniteKey = queryKeys.announcementsInfinite(userId || "none");
      const previousFlat = queryClient.getQueryData<Announcement[]>(flatKey);
      const previousInfinite = queryClient.getQueryData<{ pages: { data: Announcement[] }[]; pageParams: unknown[] }>(infiniteKey);

      const mark = (list: Announcement[] | undefined) =>
        list?.map((ann) => (ann.id === announcementId ? { ...ann, isRead: true } : ann));

      if (previousFlat) {
        queryClient.setQueryData<Announcement[]>(flatKey, (old) => mark(old));
      }
      if (previousInfinite) {
        queryClient.setQueryData(infiniteKey, {
          ...previousInfinite,
          pages: previousInfinite.pages.map((page) => ({
            ...page,
            data: mark(page.data) ?? [],
          })),
        });
      }

      return { previousFlat, previousInfinite, flatKey, infiniteKey };
    },

    onError: (_err, _variables, context) => {
      if (context?.previousFlat) {
        queryClient.setQueryData(context.flatKey, context.previousFlat);
      }
      if (context?.previousInfinite) {
        queryClient.setQueryData(context.infiniteKey, context.previousInfinite);
      }
    },

    onSettled: () => {
      queryClient.invalidateQueries({
        queryKey: ["announcements"],
      });
    },
  });
}