import React, { useEffect, useRef } from "react";
import { View, ScrollView, TouchableOpacity } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter, Redirect, type Href } from "expo-router";
import { useAuthStore } from "@/store/authStore";
import { useSettingsStore } from "@/store/settingsStore";
import { useTeams, useUser } from "@/hooks/useApi";
import { getUserPermissionLabel } from "@/lib/permissions";
import { formatPlayerName } from "@/lib/roster";
import { useColors } from "@/lib/tokens";
import { useMarkInteractive } from "@/lib/observability";
import { Avatar } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { ListRow } from "@/components/ui/ListRow";
import { Tile } from "@/components/ui/Tile";
import { IconChip, SectionLabel } from "@/components/ui/Page";
import { DonateFooter } from "@/components/ui/DonateFooter";
import { TeamName, Body, Eyebrow } from "@/components/ui";
import { Ionicons } from "@expo/vector-icons";
import { EXTERNAL_URLS, openUrl } from "@/lib/urlUtils";

export default function ProfileScreen() {
  const { user, logout, isAuthenticated } = useAuthStore();
  const { data: liveUser } = useUser({
    queryKey: ["auth", "user"],
    enabled: isAuthenticated,
  });
  const activeUser = liveUser ?? user;
  const { notifications, loadPreferences } = useSettingsStore();
  const { data: myTeams = [] } = useTeams({ personId: activeUser?.id, active: true, perPage: 100 });
  const router = useRouter();
  const lastLoadedUserId = useRef<string | null>(null);
  const colors = useColors();

  useMarkInteractive();

  useEffect(() => {
    const userId = activeUser?.id;
    if (userId && userId !== lastLoadedUserId.current) {
      lastLoadedUserId.current = userId;
      loadPreferences(userId);
    }
  }, [activeUser?.id, loadPreferences]);

  if (!isAuthenticated) {
    return <Redirect href="/(auth)/login" />;
  }

  const getNotificationStatus = () => {
    if (!notifications.pushEnabled) return "Disabled";
    const enabled: string[] = [];
    if (notifications.leagueAnnouncementsEnabled) enabled.push("League");
    if (notifications.gameAnnouncementsEnabled) enabled.push("Game");
    if (notifications.padaOrgAnnouncementsEnabled) enabled.push("PADA");
    if (notifications.scoreNotificationsEnabled) enabled.push("Scores");
    if (notifications.scheduleRemindersEnabled) enabled.push("Reminders");
    return enabled.length > 0 ? enabled.join(", ") : "All disabled";
  };

  const fullName =
    formatPlayerName(`${activeUser?.firstName ?? ""} ${activeUser?.lastName ?? ""}`.trim()) || "Player";

  return (
    <SafeAreaView className="flex-1 bg-bg" edges={["top"]}>
      <ScrollView className="flex-1" showsVerticalScrollIndicator={false}>
        <View className="px-5 pt-6 pb-6 items-center bg-surface border-b border-surface-border">
          <TouchableOpacity onPress={() => router.push("/settings/profile")} activeOpacity={0.85} accessibilityRole="button" accessibilityLabel="view profile details">
            <Avatar
              name={fullName}
              uri={activeUser?.avatarUrl}
              size="xl"
            />
          </TouchableOpacity>

          <TouchableOpacity onPress={() => router.push("/settings/profile")} className="mt-4 items-center" accessibilityRole="button" accessibilityLabel="view profile details">
            <TeamName numberOfLines={1} style={{ textTransform: "none" }}>
              {fullName}
            </TeamName>
            <Body tone="secondary" className="text-sm mt-1">{activeUser?.email}</Body>
          </TouchableOpacity>

          {activeUser && (
            <View className="bg-surface-overlay px-4 py-1 mt-3">
              <Eyebrow tone="primaryAccent" className="text-[10px] tracking-[0.2em]">
                {getUserPermissionLabel(activeUser, myTeams)}
              </Eyebrow>
            </View>
          )}
        </View>

        <View className="px-5 pt-5">
          <TouchableOpacity
            onPress={() => openUrl(EXTERNAL_URLS.donate)}
            activeOpacity={0.85}
            accessibilityRole="link"
            accessibilityLabel="donate to PADA"
          >
            <Tile
                size="wide"
                accent="magenta"
                eyebrow="support"
                title="Donate to PADA"
                subtitle="keep the spirit of the game alive"
                icon={<Ionicons name="heart" size={28} color={colors.txtInverse} />}
              />
          </TouchableOpacity>
        </View>

        <View className="px-5 mt-6">
          <SectionLabel>quick links</SectionLabel>
          <View className="bg-surface border border-surface-border">
            <ListRow
              icon={<IconChip name="rocket" color={colors.secondary} />}
              title="New to PADA?"
              onPress={() => openUrl(EXTERNAL_URLS.newToPada)}
              external
            />
            <ListRow
              icon={<IconChip name="happy" color={colors.warning} />}
              title="Youth Programs"
              onPress={() => openUrl(EXTERNAL_URLS.youth)}
              external
              last
            />
          </View>
        </View>

        <View className="px-5 mt-6">
          <SectionLabel>settings</SectionLabel>
          <View className="bg-surface border border-surface-border">
            <ListRow
              icon={<IconChip name="person" color={colors.primary} />}
              title="Profile"
              subtitle="Manage your account"
              onPress={() => router.push("/settings/profile")}
            />
            <ListRow
              icon={
                <IconChip
                  name="notifications"
                  color={notifications.pushEnabled ? colors.warning : colors.txtMuted}
                />
              }
              title="Notifications"
              subtitle={getNotificationStatus()}
              onPress={() => router.push("/settings/notifications")}
            />
            <ListRow
              icon={<IconChip name="shield-checkmark" color={colors.success} />}
              title="Privacy"
              subtitle="Data and security"
              onPress={() => router.push("/settings/privacy" as Href)}
            />
            <ListRow
              icon={<IconChip name="bug" color={colors.danger} />}
              title="Report a Bug & Request a Feature"
              subtitle="Report a bug or request a feature"
              onPress={() => router.push("/settings/feedback" as Href)}
              last
            />
          </View>
        </View>

        {__DEV__ && (
          <View className="px-5 mt-6 mb-10">
            <SectionLabel>developer</SectionLabel>
            <View className="bg-surface border border-surface-border">
              <ListRow
                icon={<IconChip name="color-palette" color={colors.purple} />}
                title="UI Gallery"
                subtitle="Design system preview"
                onPress={() => router.push("/debug/ui-gallery")}
                last
              />
            </View>
          </View>
        )}

        <View className="px-5 pb-12">
          <Button variant="ghost" label="Log Out" onPress={logout} className="border-danger" />
        </View>
      </ScrollView>
      <DonateFooter />
    </SafeAreaView>
  );
}