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
import { unregisterAllPushTokensForUser } from "@/services/announcements";
import { PageHeader, SectionLabel, IconChip } from "@/components/ui/Page";
import { Card } from "@/components/ui/Card";
import { LoaderBar } from "@/components/ui/LoaderBar";
import { Body, EyebrowTight, Subtitle, TileTitle } from "@/components/ui";
import type { NotificationPreferences } from "@/types";
import { DEFAULT_NOTIFICATION_PREFERENCES } from "@/services/preferences";

function categoriesEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((value, index) => value === b[index]);
}

function preferencesEqual(a: NotificationPreferences, b: NotificationPreferences): boolean {
  return (
    a.pushEnabled === b.pushEnabled &&
    a.announcementsEnabled === b.announcementsEnabled &&
    a.leagueAnnouncementsEnabled === b.leagueAnnouncementsEnabled &&
    a.gameAnnouncementsEnabled === b.gameAnnouncementsEnabled &&
    a.padaOrgAnnouncementsEnabled === b.padaOrgAnnouncementsEnabled &&
    a.scoreNotificationsEnabled === b.scoreNotificationsEnabled &&
    a.scheduleRemindersEnabled === b.scheduleRemindersEnabled &&
    a.notificationTiming === b.notificationTiming &&
    categoriesEqual(a.announcementCategories, b.announcementCategories)
  );
}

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
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [permissionStatus, setPermissionStatus] = useState<NotificationPermissionStatus | null>(null);
  const lastLoadedUserIdRef = useRef<string | null>(null);
  const dirtyRef = useRef(false);

  useEffect(() => {
    if (user?.id && user.id !== lastLoadedUserIdRef.current) {
      lastLoadedUserIdRef.current = user.id;
      void loadPreferences(user.id);
    }
  }, [user?.id, loadPreferences]);

  // Skip store updates while the user has unsaved edits so a background sync
  // cannot silently discard them.
  useEffect(() => {
    if (dirtyRef.current) return;
    setLocalNotifications(notifications);
  }, [notifications]);

  const updateLocal = useCallback((patch: Partial<NotificationPreferences>) => {
    dirtyRef.current = true;
    setLocalNotifications((prev) => ({ ...prev, ...patch }));
  }, []);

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

  const hasChanges = !preferencesEqual(localNotifications, notifications);

  // Toggling every switch back to its stored value is not an edit; stop
  // protecting the screen from store updates once nothing is unsaved.
  useEffect(() => {
    if (!hasChanges) dirtyRef.current = false;
  }, [hasChanges]);

  const handleSave = async () => {
    if (!user?.id) {
      Alert.alert("Error", "You must be logged in to save settings");
      return;
    }

    const next = localNotifications;
    const previous = useSettingsStore.getState().notifications;
    setNotifications(next);
    const success = await savePreferences(user.id);
    if (!success) {
      // Keep the user's edits on screen, but do not let the store pretend they
      // were saved. The screen stays marked dirty so they can retry.
      dirtyRef.current = true;
      setNotifications(previous);
      Alert.alert("Error", "Failed to save settings. Please try again.");
      return;
    }

    if (!next.pushEnabled) {
      // Stop pushes server-side immediately instead of waiting for the next
      // registration pass to notice the switch is off.
      await unregisterAllPushTokensForUser(user.id);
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
              ...DEFAULT_NOTIFICATION_PREFERENCES,
              announcementCategories: [...DEFAULT_NOTIFICATION_PREFERENCES.announcementCategories],
            };
            setLocalNotifications(defaults);
            dirtyRef.current = true;
            if (!user?.id) return;

            const previous = useSettingsStore.getState().notifications;
            setNotifications(defaults);
            const success = await savePreferences(user.id);
            if (!success) {
              dirtyRef.current = true;
              setNotifications(previous);
              Alert.alert("Error", "Failed to reset settings. Please try again.");
              return;
            }

            const pushState = await registerForPushNotificationsAsync(user.id);
            await refreshPermissionStatus();
            if (!pushState.isRegistered && pushState.permissionStatus === "denied") {
              Alert.alert(
                "Notifications blocked",
                "Settings were reset, but notifications are blocked in your device settings. Enable them to receive push notifications.",
              );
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
              onValueChange={(val) => updateLocal({ pushEnabled: val })}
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
              onValueChange={(val) => updateLocal({ announcementsEnabled: val })}
              iconName="megaphone"
              iconColor={colors.warning}
              iconBackground={colors.surfaceOverlay}
              disabled={!localNotifications.pushEnabled}
            />
            <ToggleRow
              title="League Announcements"
              subtitle="Urgent long-term league updates"
              value={localNotifications.leagueAnnouncementsEnabled}
              onValueChange={(val) => updateLocal({ leagueAnnouncementsEnabled: val })}
              iconName="trophy"
              iconColor={colors.secondary}
              iconBackground={colors.surfaceOverlay}
              disabled={!localNotifications.pushEnabled || !localNotifications.announcementsEnabled}
            />
            <ToggleRow
              title="Game Announcements"
              subtitle="Urgent game updates (weather, cancellations)"
              value={localNotifications.gameAnnouncementsEnabled}
              onValueChange={(val) => updateLocal({ gameAnnouncementsEnabled: val })}
              iconName="calendar"
              iconColor={colors.warning}
              iconBackground={colors.surfaceOverlay}
              disabled={!localNotifications.pushEnabled || !localNotifications.announcementsEnabled}
            />
            <ToggleRow
              title="PADA Organization"
              subtitle="Urgent organization-wide announcements"
              value={localNotifications.padaOrgAnnouncementsEnabled}
              onValueChange={(val) => updateLocal({ padaOrgAnnouncementsEnabled: val })}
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
              onValueChange={(val) => updateLocal({ scoreNotificationsEnabled: val })}
              iconName="ribbon"
              iconColor={colors.success}
              iconBackground={colors.surfaceOverlay}
            />
            <ToggleRow
              title="Schedule Reminders"
              subtitle="Upcoming game and practice reminders"
              value={localNotifications.scheduleRemindersEnabled}
              onValueChange={(val) => updateLocal({ scheduleRemindersEnabled: val })}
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
