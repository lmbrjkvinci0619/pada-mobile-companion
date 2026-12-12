import React, { useState, useEffect, useCallback, useRef } from "react";
import { View, ScrollView, Switch, TouchableOpacity, Alert, RefreshControl, AppState, Linking, Platform } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { router } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useAuthStore } from "@/store/authStore";
import { useAuthRedirect } from "@/hooks/useAuthRedirect";
import { useSettingsStore } from "@/store/settingsStore";
import { useColors } from "@/lib/tokens";
import {
  getNotificationPermissionStatus,
  registerForPushNotificationsAsync,
  type NotificationPermissionStatus,
} from "@/services/notifications";
import { PageHeader, SectionLabel, IconChip } from "@/components/ui/Page";
import { Card } from "@/components/ui/Card";
import { LoaderBar } from "@/components/ui/LoaderBar";
import { Body, EyebrowTight, Subtitle, TileTitle } from "@/components/ui";
import type { NotificationPreferences } from "@/types";

const ToggleRow = ({
  title,
  subtitle,
  value,
  onValueChange,
  iconName,
  iconColor,
  iconBackground,
  disabled = false,
}: {
  title: string;
  subtitle?: string;
  value: boolean;
  onValueChange: (val: boolean) => void;
  iconName: keyof typeof Ionicons.glyphMap;
  iconColor: string;
  iconBackground: string;
  disabled?: boolean;
}) => {
  const colors = useColors();
  return (
    <View className={`flex-row items-center justify-between px-4 py-4 border-b border-surface-border ${disabled ? "opacity-50" : ""}`}>
      <View className="flex-row items-center gap-3 flex-1">
        <IconChip name={iconName} color={iconColor} background={iconBackground} />
        <View className="flex-1">
          <TileTitle tone={disabled ? "muted" : "primary"} className="text-sm">
            {title}
          </TileTitle>
          {subtitle && <Subtitle tone="secondary" className="mt-0.5">{subtitle}</Subtitle>}
        </View>
      </View>
      <Switch
        value={value}
        onValueChange={onValueChange}
        trackColor={{ false: colors.surfaceBorder, true: colors.primary }}
        thumbColor={colors.surfaceRaised}
        disabled={disabled}
        accessibilityLabel={title}
      />
    </View>
  );
};

export default function NotificationSettingsScreen() {
  useAuthRedirect();
  const colors = useColors();
  const { user } = useAuthStore();
  const {
    notifications,
    isLoadingPreferences,
    isSyncing,
    loadPreferences,
    savePreferences,
    lastSyncTimestamp,
    setNotifications,
  } = useSettingsStore();

  const [localNotifications, setLocalNotifications] = useState<NotificationPreferences>(notifications);
  const [hasChanges, setHasChanges] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [permissionStatus, setPermissionStatus] = useState<NotificationPermissionStatus | null>(null);
  const lastLoadedUserIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (user?.id && user.id !== lastLoadedUserIdRef.current) {
      lastLoadedUserIdRef.current = user.id;
      void loadPreferences(user.id);
    }
  }, [user?.id, loadPreferences]);

  useEffect(() => setLocalNotifications(notifications), [notifications]);

  const refreshPermissionStatus = useCallback(async () => {
    if (Platform.OS === "web") {
      setPermissionStatus("denied");
      return;
    }
    setPermissionStatus(await getNotificationPermissionStatus());
  }, []);

  useEffect(() => {
    void refreshPermissionStatus();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void refreshPermissionStatus();
    });
    return () => subscription.remove();
  }, [refreshPermissionStatus]);

  useEffect(() => {
    const changed =
      localNotifications.pushEnabled !== notifications.pushEnabled ||
      localNotifications.announcementsEnabled !== notifications.announcementsEnabled ||
      localNotifications.leagueAnnouncementsEnabled !== notifications.leagueAnnouncementsEnabled ||
      localNotifications.gameAnnouncementsEnabled !== notifications.gameAnnouncementsEnabled ||
      localNotifications.padaOrgAnnouncementsEnabled !== notifications.padaOrgAnnouncementsEnabled ||
      localNotifications.scoreNotificationsEnabled !== notifications.scoreNotificationsEnabled ||
      localNotifications.scheduleRemindersEnabled !== notifications.scheduleRemindersEnabled;
    setHasChanges(changed);
  }, [localNotifications, notifications]);

  const handleSave = async () => {
    if (!user?.id) {
      Alert.alert("Error", "You must be logged in to save settings");
      return;
    }

    const previous = useSettingsStore.getState().notifications;
    setNotifications(localNotifications);
    const success = await savePreferences(user.id);
    if (!success) {
      // Keep the user's edits on screen, but do not let the store pretend they
      // were saved. The screen stays marked dirty so they can retry.
      setNotifications(previous);
      Alert.alert("Error", "Failed to save settings. Please try again.");
      return;
    }

    if (!localNotifications.pushEnabled) {
      Alert.alert("Success", "Notification settings saved");
      return;
    }

    const pushState = await registerForPushNotificationsAsync(user.id);
    await refreshPermissionStatus();

    if (pushState.isRegistered) {
      Alert.alert("Success", "Notification settings saved");
    } else if (pushState.permissionStatus === "denied") {
      Alert.alert(
        "Notifications blocked",
        "Your settings were saved, but notifications are blocked in your device settings. Enable them to receive push notifications.",
      );
    } else {
      Alert.alert(
        "Saved with a warning",
        "Your settings were saved, but this device could not be registered for push notifications. Please try again later.",
      );
    }
  };

  const handleRefresh = useCallback(async () => {
    if (!user?.id) return;
    if (hasChanges) {
      // Silently doing nothing on pull-to-refresh reads as a broken gesture — explain instead.
      Alert.alert(
        "Unsaved changes",
        "Save or reset your changes before refreshing.",
        [{ text: "OK", style: "cancel" }],
      );
      return;
    }
    setIsRefreshing(true);
    await loadPreferences(user.id);
    setIsRefreshing(false);
  }, [user?.id, hasChanges, loadPreferences]);

  const handleReset = () => {
    Alert.alert(
      "Reset Settings",
      "Are you sure you want to reset all notification settings to defaults?",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Reset",
          style: "destructive",
          onPress: async () => {
            const defaults: NotificationPreferences = {
              pushEnabled: true,
              announcementsEnabled: true,
              leagueAnnouncementsEnabled: true,
              gameAnnouncementsEnabled: true,
              padaOrgAnnouncementsEnabled: true,
              scoreNotificationsEnabled: true,
              scheduleRemindersEnabled: true,
            };
            setLocalNotifications(defaults);
            if (!user?.id) return;

            const previous = useSettingsStore.getState().notifications;
            setNotifications(defaults);
            const success = await savePreferences(user.id);
            if (!success) {
              setNotifications(previous);
              Alert.alert("Error", "Failed to reset settings. Please try again.");
            }
          },
        },
      ],
    );
  };

  if (isLoadingPreferences && lastSyncTimestamp === null) {
    return (
      <SafeAreaView className="flex-1 bg-bg" edges={["top", "bottom"]}>
        <PageHeader title="notifications" subtitle="preferences" back={() => router.back()} />
        <LoaderBar visible />
      </SafeAreaView>
    );
  }

  const showPermissionWarning =
    Platform.OS !== "web" && localNotifications.pushEnabled && permissionStatus === "denied";

  return (
    <SafeAreaView className="flex-1 bg-bg" edges={["top", "bottom"]}>
      <PageHeader
        title="notifications"
        subtitle="preferences"
        back={() => router.back()}
        right={
          <View className="flex-row items-center gap-3">
            {hasChanges && (
              <TouchableOpacity onPress={handleReset} accessibilityRole="button" accessibilityLabel="reset notification settings">
                <EyebrowTight tone="secondary">reset</EyebrowTight>
              </TouchableOpacity>
            )}
            {isSyncing ? (
              <EyebrowTight tone="primaryAccent" className="tracking-[0.18em]">saving…</EyebrowTight>
            ) : (
              <TouchableOpacity onPress={handleSave} disabled={!hasChanges} accessibilityRole="button" accessibilityLabel="save notification settings">
                <EyebrowTight tone={hasChanges ? "primaryAccent" : "muted"}>save</EyebrowTight>
              </TouchableOpacity>
            )}
          </View>
        }
      />

      <ScrollView
        className="flex-1"
        refreshControl={<RefreshControl refreshing={isRefreshing} onRefresh={handleRefresh} tintColor={colors.primary} />}
      >
        <View className="px-5 py-4">
          <SectionLabel>general</SectionLabel>
          <Card variant="default">
            <ToggleRow
              title="Push Notifications"
              subtitle="Receive notifications on your device"
              value={localNotifications.pushEnabled}
              onValueChange={(val) => setLocalNotifications((prev) => ({ ...prev, pushEnabled: val }))}
              iconName="notifications"
              iconColor={colors.primary}
              iconBackground={colors.surfaceOverlay}
            />
            {showPermissionWarning && (
              <View className="p-4 gap-3">
                <View className="flex-row items-center gap-3">
                  <IconChip name="alert-circle" color={colors.danger} />
                  <View className="flex-1">
                    <TileTitle tone="danger" className="text-sm">
                      Notifications are blocked
                    </TileTitle>
                    <Subtitle tone="secondary" className="mt-0.5">
                      Enable notifications for PADA Buddy in your device settings.
                    </Subtitle>
                  </View>
                </View>
                <TouchableOpacity
                  className="items-center py-3 border-t border-surface-border"
                  onPress={() => void Linking.openSettings()}
                  accessibilityRole="button"
                  accessibilityLabel="open system notification settings"
                  activeOpacity={0.85}
                >
                  <EyebrowTight tone="primaryAccent">open system settings</EyebrowTight>
                </TouchableOpacity>
              </View>
            )}
          </Card>
        </View>

        <View className="px-5 pb-4">
          <SectionLabel>announcement pushes</SectionLabel>
          <Body tone="muted" className="text-xs mb-3">
            Push notifications are sent for urgent announcements only. Regular announcements
            always appear in the app feed for the people they target.
          </Body>
          <Card variant="default">
            <ToggleRow
              title="All Announcement Types"
              subtitle="Urgent pushes for every announcement type"
              value={localNotifications.announcementsEnabled}
              onValueChange={(val) => setLocalNotifications((prev) => ({ ...prev, announcementsEnabled: val }))}
              iconName="megaphone"
              iconColor={colors.warning}
              iconBackground={colors.surfaceOverlay}
              disabled={!localNotifications.pushEnabled}
            />
            <ToggleRow
              title="League Announcements"
              subtitle="Urgent long-term league updates"
              value={localNotifications.leagueAnnouncementsEnabled}
              onValueChange={(val) => setLocalNotifications((prev) => ({ ...prev, leagueAnnouncementsEnabled: val }))}
              iconName="trophy"
              iconColor={colors.secondary}
              iconBackground={colors.surfaceOverlay}
              disabled={!localNotifications.pushEnabled || !localNotifications.announcementsEnabled}
            />
            <ToggleRow
              title="Game Announcements"
              subtitle="Urgent game updates (weather, cancellations)"
              value={localNotifications.gameAnnouncementsEnabled}
              onValueChange={(val) => setLocalNotifications((prev) => ({ ...prev, gameAnnouncementsEnabled: val }))}
              iconName="calendar"
              iconColor={colors.warning}
              iconBackground={colors.surfaceOverlay}
              disabled={!localNotifications.pushEnabled || !localNotifications.announcementsEnabled}
            />
            <ToggleRow
              title="PADA Organization"
              subtitle="Urgent organization-wide announcements"
              value={localNotifications.padaOrgAnnouncementsEnabled}
              onValueChange={(val) => setLocalNotifications((prev) => ({ ...prev, padaOrgAnnouncementsEnabled: val }))}
              iconName="business"
              iconColor={colors.purple}
              iconBackground={colors.surfaceOverlay}
              disabled={!localNotifications.pushEnabled || !localNotifications.announcementsEnabled}
            />
          </Card>
        </View>

        <View className="px-5 pb-4">
          <SectionLabel>games & scheduling</SectionLabel>
          <Body tone="muted" className="text-xs mb-3">
            These switches control the in-app alerts on your home screen.
          </Body>
          <Card variant="default">
            <ToggleRow
              title="Score Notifications"
              subtitle="Game score updates and results"
              value={localNotifications.scoreNotificationsEnabled}
              onValueChange={(val) => setLocalNotifications((prev) => ({ ...prev, scoreNotificationsEnabled: val }))}
              iconName="ribbon"
              iconColor={colors.success}
              iconBackground={colors.surfaceOverlay}
            />
            <ToggleRow
              title="Schedule Reminders"
              subtitle="Upcoming game and practice reminders"
              value={localNotifications.scheduleRemindersEnabled}
              onValueChange={(val) => setLocalNotifications((prev) => ({ ...prev, scheduleRemindersEnabled: val }))}
              iconName="alarm"
              iconColor={colors.warning}
              iconBackground={colors.surfaceOverlay}
            />
          </Card>
        </View>

        {lastSyncTimestamp && (
          <View className="px-5 pb-4">
            <EyebrowTight tone="muted" className="text-center">
              Last synced: {new Date(lastSyncTimestamp).toLocaleString()}
            </EyebrowTight>
          </View>
        )}

        <View className="h-8" />
      </ScrollView>
    </SafeAreaView>
  );
}
