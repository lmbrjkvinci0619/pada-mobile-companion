import React, { useEffect, useMemo, useState } from "react";
import { View, ScrollView, Alert } from "react-native";
import { useLocalSearchParams, router } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { format, formatDistanceToNow, isPast } from "date-fns";
import { useQueryClient } from "@tanstack/react-query";
import { useColors } from "@/lib/tokens";
import { useMarkInteractive } from "@/lib/observability";
import { useAuthStore } from "@/store/authStore";
import { useAuthRedirect } from "@/hooks/useAuthRedirect";
import { useTeams, useAnnouncement, useMarkAnnouncementRead, useMyTeamRoles } from "@/hooks/useApi";
import { canManageAnnouncement } from "@/lib/permissions";
import { withTeamRoles } from "@/lib/roles";
import { formatPlayerName } from "@/lib/roster";
import { manageAnnouncement } from "@/services/announcements";
import { queryKeys } from "@/lib/queryKeys";
import { PageHeader, SectionLabel } from "@/components/ui/Page";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { LoaderBar } from "@/components/ui/LoaderBar";
import { Title, EyebrowTight, Body, MetaSentence, TileTitle } from "@/components/ui";
import type { AnnouncementType } from "@/types";

const TYPE_LABEL: Record<AnnouncementType, string> = {
  pada_org: "PADA Organization",
  league_longterm: "League",
  game: "Game",
};

function accentFor(type: AnnouncementType, colors: ReturnType<typeof useColors>) {
  switch (type) {
    case "pada_org":       return colors.purple;
    case "game":           return colors.warning;
    case "league_longterm":
    default:               return colors.secondary;
  }
}

export default function AnnouncementDetail() {
  useAuthRedirect();
  const colors = useColors();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { user } = useAuthStore();
  const queryClient = useQueryClient();
  const { data: myTeams = [] } = useTeams({ personId: user?.id, perPage: 100, active: true });
  const { data: teamRoles = {} } = useMyTeamRoles(user?.id);
  // Team authority comes from the Supabase mirror, not from TopScore.
  const teamsWithRoles = useMemo(() => withTeamRoles(myTeams, teamRoles), [myTeams, teamRoles]);
  const { data: announcement, isLoading, isError } = useAnnouncement(id ?? "", user?.id);
  useMarkInteractive(!isLoading);
  const markRead = useMarkAnnouncementRead(user?.id ?? "");
  const [isManaging, setIsManaging] = useState(false);

  // Mark as read once on mount/id change; the mutation updates the caches.
  useEffect(() => {
    if (!id || !user?.id || !announcement || announcement.isRead) return;
    markRead.mutate({ announcementId: id });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, user?.id, announcement?.id]);

  if (isLoading) {
    return (
      <SafeAreaView className="flex-1 bg-bg">
        <PageHeader title="announcement" back />
        <LoaderBar visible />
      </SafeAreaView>
    );
  }

  if (isError || !announcement) {
    return (
      <SafeAreaView className="flex-1 bg-bg">
        <PageHeader title="announcement" back />
        <View className="flex-1 items-center justify-center px-8">
          <Ionicons name="alert-circle" size={48} color={colors.danger} />
          <Body tone="danger" className="mt-2 text-center">
            This announcement could not be loaded. It may have been removed or you may not have access.
          </Body>
        </View>
      </SafeAreaView>
    );
  }

  const accent = accentFor(announcement.announcementType, colors);
  const typeLabel = TYPE_LABEL[announcement.announcementType] ?? "League";
  const isExpired = announcement.expiresAt && isPast(new Date(announcement.expiresAt));
  const canManage = canManageAnnouncement(announcement, user, teamsWithRoles);

  const handleToggleUrgent = async () => {
    if (!user?.id) return;
    setIsManaging(true);
    const nextUrgent = !announcement.isUrgent;
    const ok = await manageAnnouncement(announcement.id, "toggle_urgent", nextUrgent);
    setIsManaging(false);
    if (ok) {
      queryClient.setQueryData(
        [...queryKeys.announcements.byId(announcement.id), user.id],
        { ...announcement, isUrgent: nextUrgent },
      );
      void queryClient.invalidateQueries({ queryKey: ["announcements"] });
    } else {
      Alert.alert("Error", "Unable to update announcement urgency.");
    }
  };

  const handleExpireNow = () => {
    Alert.alert("Expire Announcement", "Mark this announcement as expired now?", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Expire",
        onPress: async () => {
          if (!user?.id) return;
          setIsManaging(true);
          const ok = await manageAnnouncement(announcement.id, "expire");
          setIsManaging(false);
          if (ok) {
            void queryClient.invalidateQueries({ queryKey: ["announcements"] });
            router.back();
          } else {
            Alert.alert("Error", "Unable to expire announcement.");
          }
        },
      },
    ]);
  };

  const handleDelete = () => {
    Alert.alert("Delete Announcement", "Permanently delete this announcement for all recipients?", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: async () => {
          if (!user?.id) return;
          setIsManaging(true);
          const ok = await manageAnnouncement(announcement.id, "delete");
          setIsManaging(false);
          if (ok) {
            void queryClient.invalidateQueries({ queryKey: ["announcements"] });
            router.back();
          } else {
            Alert.alert("Error", "Unable to delete announcement.");
          }
        },
      },
    ]);
  };

  return (
    <SafeAreaView className="flex-1 bg-bg">
      <PageHeader title="announcement" subtitle={typeLabel.toLowerCase()} back />
      <ScrollView className="flex-1" contentContainerClassName="px-5 pt-4 pb-8" showsVerticalScrollIndicator={false}>
        <View className="mb-4">
          <View className="flex-row items-center gap-2 mb-3">
            <Badge label={typeLabel} accent={accent} />
            {announcement.isUrgent && <Badge label="Urgent" variant="danger" />}
          </View>
          <Title tone="primary" size="md" className="mb-2">
            {announcement.title.toLowerCase()}
          </Title>
          <MetaSentence tone="secondary">
            By {formatPlayerName(announcement.authorName ?? "")} · {format(new Date(announcement.createdAt), "MMM d, yyyy 'at' h:mm a")}
          </MetaSentence>
        </View>

        {isExpired && (
          <View
            className="border border-danger px-4 py-3 mb-4 flex-row items-center gap-2"
            style={{ backgroundColor: colors.surface }}
            accessibilityRole="alert"
          >
            <Ionicons name="alert-circle" size={18} color={colors.danger} />
            <EyebrowTight style={{ color: colors.danger }}>this announcement has expired</EyebrowTight>
          </View>
        )}

        <Body tone="primary" className="text-sm leading-6 mb-6">
          {announcement.content}
        </Body>

        <SectionLabel>details</SectionLabel>
        <Card variant="raised">
          <DetailRow label="Type" value={typeLabel} accent={accent} />
          <DetailRow
            label="Audience"
            value={
              announcement.targetType === "league"
                ? "League-wide"
                : announcement.targetType === "division"
                  ? "Division"
                  : "Team"
            }
          />
          {announcement.expiresAt && (
            <DetailRow
              label="Expires"
              value={
                isExpired
                  ? "Expired"
                  : formatDistanceToNow(new Date(announcement.expiresAt), { addSuffix: true })
              }
              last
            />
          )}
        </Card>

        {canManage && (
          <View className="mt-6 gap-3">
            <SectionLabel>manage alert</SectionLabel>
            <Button
              label={announcement.isUrgent ? "Remove Urgent Flag" : "Mark as Urgent"}
              variant="outline"
              onPress={handleToggleUrgent}
              disabled={isManaging}
            />
            {!isExpired && (
              <Button
                label="Expire Now"
                variant="outline"
                onPress={handleExpireNow}
                disabled={isManaging}
              />
            )}
            <Button
              label="Delete Announcement"
              variant="ghost"
              onPress={handleDelete}
              disabled={isManaging}
              className="border-danger"
            />
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

function DetailRow({
  label,
  value,
  accent,
  last,
}: {
  label: string;
  value: string;
  accent?: string;
  last?: boolean;
}) {
  return (
    <View className={`flex-row items-center justify-between px-4 py-3 ${last ? "" : "border-b border-surface-border"}`}>
      <EyebrowTight tone="secondary">{label}</EyebrowTight>
      <TileTitle
        tone="primary"
        style={accent ? { color: accent } : undefined}
      >
        {value}
      </TileTitle>
    </View>
  );
}