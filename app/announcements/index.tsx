import React, { useMemo, useState } from "react";
import { View, FlatList, TouchableOpacity, RefreshControl, Alert } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { router } from "expo-router";
import { format, formatDistanceToNow, isPast } from "date-fns";
import { useQueryClient } from "@tanstack/react-query";
import { Ionicons } from "@expo/vector-icons";
import { useColors } from "@/lib/tokens";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { LoaderBar } from "@/components/ui/LoaderBar";
import { Body, EyebrowTight, Label, TileTitle } from "@/components/ui";
import { useAuthStore } from "@/store/authStore";
import { useSettingsStore } from "@/store/settingsStore";
import { useAuthRedirect } from "@/hooks/useAuthRedirect";
import { useTeams, useAnnouncementsInfinite, useMyTeamRoles } from "@/hooks/useApi";
import { filterAnnouncementsByPreferences } from "@/lib/alerts";
import { canCreateAnnouncement } from "@/lib/permissions";
import { hideAnnouncement } from "@/services/announcements";
import { withTeamRoles } from "@/lib/roles";
import { PageHeader } from "@/components/ui/Page";
import { Announcement, AnnouncementType } from "@/types";

const keyExtractor = (item: Announcement) => item.id;

type AccentKey = "pada_org" | "league_longterm" | "game";

const TYPE_ACCENT_KEYS: Record<AnnouncementType, AccentKey> = {
  pada_org: "pada_org",
  league_longterm: "league_longterm",
  game: "game",
};

const TYPE_LABEL: Record<AnnouncementType, string> = {
  pada_org: "PADA Org",
  league_longterm: "League",
  game: "Game",
};

function accentFor(type: AnnouncementType, colors: ReturnType<typeof useColors>) {
  switch (TYPE_ACCENT_KEYS[type]) {
    case "pada_org":       return colors.purple;
    case "game":           return colors.warning;
    case "league_longterm":
    default:               return colors.secondary;
  }
}

const AnnouncementItem = React.memo(function AnnouncementItem({
  item,
  onDismiss,
}: {
  item: Announcement;
  onDismiss: (id: string) => void;
}) {
  const colors = useColors();
  const accent = accentFor(item.announcementType, colors);
  const label = TYPE_LABEL[item.announcementType] ?? "League";
  const isExpired = item.expiresAt && isPast(new Date(item.expiresAt));
  const [showDismiss, setShowDismiss] = useState(false);

  const handleLongPress = () => setShowDismiss(true);

  const handleDismiss = () => {
    Alert.alert(
      "Hide Announcement",
      "This announcement will be hidden from your feed. You can unhide it from settings.",
      [
        { text: "Cancel", style: "cancel", onPress: () => setShowDismiss(false) },
        {
          text: "Hide",
          style: "destructive",
          onPress: () => {
            onDismiss(item.id);
            setShowDismiss(false);
          },
        },
      ],
    );
  };

  return (
    <TouchableOpacity
      onLongPress={handleLongPress}
      onPress={() => {
        if (showDismiss) setShowDismiss(false);
        else router.push(`/announcements/${item.id}`);
      }}
      delayLongPress={300}
      activeOpacity={0.85}
      className={isExpired ? "opacity-50" : undefined}
    >
      <Card variant="raised">
        <View className="p-4 gap-2">
          <View className="flex-row items-center justify-between">
            <View className="flex-row items-center gap-2 flex-1">
              {!item.isRead && (
                <View
                  className="w-2 h-2"
                  style={{ backgroundColor: colors.primary }}
                  accessibilityLabel="unread"
                />
              )}
              <Badge label={label} accent={accent} />
              {item.isUrgent && <Badge label="Urgent" variant="danger" />}
              <EyebrowTight tone="secondary">
                {format(new Date(item.createdAt), "MMM d, yyyy").toLowerCase()}
              </EyebrowTight>
            </View>
            <View className="flex-row items-center gap-2">
              {item.expiresAt && (
                <View className="flex-row items-center gap-1">
                  <Ionicons name="time-outline" size={12} color={colors.txtSecondary} />
                  <EyebrowTight tone="secondary">
                    {isExpired ? "Expired" : `Expires ${formatDistanceToNow(new Date(item.expiresAt), { addSuffix: true })}`}
                  </EyebrowTight>
                </View>
              )}
              {showDismiss && (
                <TouchableOpacity
                  onPress={handleDismiss}
                  className="w-7 h-7 items-center justify-center"
                  style={{ backgroundColor: colors.danger }}
                  accessibilityRole="button"
                  accessibilityLabel="hide announcement"
                  hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                >
                  <Ionicons name="close" size={14} color={colors.txtInverse} />
                </TouchableOpacity>
              )}
            </View>
          </View>
          <TileTitle tone="primary">
            {item.title}
          </TileTitle>
          <Body tone="secondary" className="text-sm" numberOfLines={2}>
            {item.content}
          </Body>
        </View>
      </Card>
    </TouchableOpacity>
  );
});

export default function AnnouncementsListScreen() {
  useAuthRedirect();
  const { user } = useAuthStore();
  const { notifications } = useSettingsStore();
  const queryClient = useQueryClient();
  const colors = useColors();
  const { data: myTeams = [] } = useTeams({ personId: user?.id, active: true, perPage: 100 });
  const { data: teamRoles = {} } = useMyTeamRoles(user?.id);
  const teamsWithRoles = useMemo(() => withTeamRoles(myTeams, teamRoles), [myTeams, teamRoles]);
  const canPost = canCreateAnnouncement(user, teamsWithRoles);
  const [refreshing, setRefreshing] = useState(false);

  const {
    data,
    isLoading,
    isError,
    refetch,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
  } = useAnnouncementsInfinite(user?.id);

  const announcements = useMemo(
    () => (data?.pages ?? []).flatMap((page) => page.data),
    [data],
  );

  const onRefresh = async () => {
    setRefreshing(true);
    await refetch();
    setRefreshing(false);
  };

  const loadMore = () => {
    if (isFetchingNextPage || !hasNextPage) return;
    void fetchNextPage();
  };

  const renderFooter = () => {
    if (!isFetchingNextPage) return null;

    return (
      <View className="py-4 items-center flex-row justify-center gap-3">
        <View className="h-px w-8 bg-primary" />
        <EyebrowTight tone="secondary" className="tracking-[0.2em]">loading more</EyebrowTight>
        <View className="h-px w-8 bg-primary" />
      </View>
    );
  };

  const handleDismiss = async (id: string) => {
    await hideAnnouncement(id);
    await queryClient.invalidateQueries({ queryKey: ["announcements"] });
  };

  const visibleAnnouncements = useMemo(
    () => filterAnnouncementsByPreferences(announcements, notifications),
    [announcements, notifications],
  );

  return (
    <SafeAreaView className="flex-1 bg-bg" edges={["top"]}>
      <PageHeader
        title="announcements"
        subtitle="alerts & updates"
        back={() => router.back()}
        right={canPost ? (
          <TouchableOpacity
            onPress={() => router.push("/announcements/create")}
            className="w-10 h-10 items-center justify-center"
            style={{ backgroundColor: colors.primary }}
            accessibilityRole="button"
            accessibilityLabel="new announcement"
          >
            <Ionicons name="add" size={24} color={colors.txtInverse} />
          </TouchableOpacity>
        ) : undefined}
      />

      {isLoading ? (
        <LoaderBar visible />
      ) : isError ? (
        <View className="flex-1 justify-center items-center px-5">
          <Ionicons name="alert-circle-outline" size={48} color={colors.danger} />
          <Body tone="primary" className="text-center mt-2">
            Failed to load announcements
          </Body>
          <TouchableOpacity
            className="mt-4 px-5 py-3"
            style={{ backgroundColor: colors.primary }}
            onPress={onRefresh}
            accessibilityRole="button"
            accessibilityLabel="retry loading announcements"
            activeOpacity={0.85}
          >
            <Label style={{ color: colors.txtInverse }} className="text-xs">retry</Label>
          </TouchableOpacity>
        </View>
      ) : (
        <FlatList
          data={visibleAnnouncements}
          contentContainerClassName="px-5 py-4 gap-3"
          keyExtractor={keyExtractor}
          renderItem={({ item }) => <AnnouncementItem item={item} onDismiss={handleDismiss} />}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />}
          onEndReached={loadMore}
          onEndReachedThreshold={0.5}
          ListFooterComponent={renderFooter}
          ListHeaderComponent={refreshing ? <LoaderBar visible /> : undefined}
          ListEmptyComponent={
            <View className="mt-8 px-5">
              <EmptyState
                icon="megaphone-outline"
                title="no announcements yet"
                subtitle="PADA posts league, game, and org news here when there's something to share."
                accent="muted"
              />
            </View>
          }
          initialNumToRender={8}
          maxToRenderPerBatch={8}
          windowSize={5}
          removeClippedSubviews
        />
      )}
    </SafeAreaView>
  );
}