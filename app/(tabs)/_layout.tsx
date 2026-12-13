import React, { useCallback, useEffect, useMemo, useRef } from "react";
import { Tabs, Redirect, router } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { AppState, View, type ColorValue, type NativeColorValue } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useQueryClient } from "@tanstack/react-query";
import { useAuthStore } from "@/store/authStore";
import { useSettingsStore } from "@/store/settingsStore";
import { useAnnouncements, useAnnouncementSubscription } from "@/hooks/useApi";
import { useSessionRefresh } from "@/hooks/useSessionRefresh";
import {
  addPushTokenRefreshListener,
  registerForPushNotificationsAsync,
  setupNotificationListeners,
} from "@/services/notifications";
import { useColors } from "@/lib/tokens";
import { logObserveEvent } from "@/lib/observability";
import { LoaderBar } from "@/components/ui/LoaderBar";
import { EyebrowTight } from "@/components/ui";

const TabBarBadge = React.memo(function TabBarBadge({ count }: { count: number }) {
  const colors = useColors();
  if (count === 0) return null;
  return (
    <View
      className="absolute -top-1 -right-1 min-w-4 h-4 items-center justify-center px-1"
      style={{ backgroundColor: colors.danger }}
      accessibilityLabel={`${count} unread announcements`}
      accessibilityRole="text"
      accessibilityLiveRegion="polite"
    >
      <EyebrowTight style={{ color: colors.txtInverse }} className="text-[9px] tracking-[0.04em]">
        {count > 9 ? "9+" : count}
      </EyebrowTight>
    </View>
  );
});

function TabsLoading() {
  return (
    <View className="flex-1 bg-bg">
      <LoaderBar visible />
      <View className="flex-1 items-center justify-center">
        <EyebrowTight tone="muted" className="tracking-[0.2em]">loading</EyebrowTight>
      </View>
    </View>
  );
}

function iconColor(color: ColorValue): string | NativeColorValue | undefined {
  if (typeof color === "number") return String(color);
  return color ?? undefined;
}

export default function TabsLayout() {
  const { isAuthenticated, isLoading, user } = useAuthStore();
  useSessionRefresh();
  const { notifications, loadPreferences, lastSyncTimestamp } = useSettingsStore();
  const queryClient = useQueryClient();
  const { data: announcements = [] } = useAnnouncements(user?.id || "");
  useAnnouncementSubscription(user?.id);
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const loadedPrefsUserRef = useRef<string | null>(null);
  // Android draws the system navigation bar over the app in edge-to-edge mode.
  // The tab bar must reserve that space or the nav buttons cover the labels.
  const bottomInset = Math.max(insets.bottom, 0);
  const tabBarHeight = 64 + bottomInset;

  useEffect(() => {
    if (!isAuthenticated || !user?.id) {
      loadedPrefsUserRef.current = null;
      return;
    }
    if (loadedPrefsUserRef.current !== user.id) {
      loadedPrefsUserRef.current = user.id;
      void loadPreferences(user.id);
    }
  }, [isAuthenticated, user?.id, loadPreferences]);

  useEffect(() => {
    // Wait for stored preferences before registering: the default state is
    // "push enabled", which would otherwise register a device for a user who
    // explicitly turned notifications off.
    if (
      !isAuthenticated ||
      !user?.id ||
      !notifications.pushEnabled ||
      lastSyncTimestamp === null
    ) {
      return;
    }
    const register = () => {
      void registerForPushNotificationsAsync(user.id).catch(() => {});
    };
    register();

    // A launch without connectivity fails registration silently; retry when the
    // app returns to the foreground instead of waiting for the next cold start.
    // Also re-checks permission after the user changes it in system settings.
    const appStateSubscription = AppState.addEventListener("change", (state) => {
      if (state === "active") register();
    });
    const removeTokenListener = addPushTokenRefreshListener(user.id);
    return () => {
      appStateSubscription.remove();
      removeTokenListener();
    };
  }, [isAuthenticated, user?.id, notifications.pushEnabled, lastSyncTimestamp]);

  useEffect(() => {
    if (!isAuthenticated || !user?.id) return;
    return setupNotificationListeners(
      () => {
        void queryClient.invalidateQueries({ queryKey: ["announcements"] });
      },
      (_notification, data) => {
        const target = data?.announcementId
          ? "announcement"
          : data?.gameId
            ? "game"
            : data?.eventId
              ? "event"
              : "none";
        logObserveEvent("notification.opened", { attributes: { target } });
        if (typeof data?.announcementId === "string" && data.announcementId) {
          router.push(`/announcements/${data.announcementId}`);
        } else if (typeof data?.gameId === "string" && data.gameId) {
          router.push(`/games/${data.gameId}`);
        } else if (typeof data?.eventId === "string" && data.eventId) {
          router.push(`/events/${data.eventId}`);
        }
      },
    );
  }, [isAuthenticated, user?.id, queryClient]);

  const unreadCount = useMemo(
    () => announcements.filter((a) => !a.isRead).length,
    [announcements],
  );

  const renderHomeIcon = useCallback(
    ({ color, size }: { color: ColorValue; size: number }) => (
      <View>
        <Ionicons name="home" size={size} color={iconColor(color)} />
        <TabBarBadge count={unreadCount} />
      </View>
    ),
    [unreadCount],
  );

  if (isLoading) return <TabsLoading />;
  if (!isAuthenticated) return <Redirect href="/(auth)/login" />;

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarStyle: {
          backgroundColor: colors.bg,
          borderTopColor: colors.surfaceBorder,
          borderTopWidth: 1,
          height: tabBarHeight,
          paddingBottom: 8 + bottomInset,
          paddingTop: 8,
        },
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.txtSecondary,
        tabBarLabelStyle: {
          fontFamily: "Inter_600SemiBold",
          fontWeight: "600",
          fontSize: 11,
          marginTop: 2,
          textTransform: "uppercase",
          letterSpacing: 1.2,
        },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: "Home",
          tabBarAccessibilityLabel: "home",
          tabBarIcon: renderHomeIcon,
        }}
      />
      <Tabs.Screen
        name="teams"
        options={{
          title: "Teams",
          tabBarAccessibilityLabel: "my teams",
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="people" size={size} color={iconColor(color)} />
          ),
        }}
      />
      <Tabs.Screen
        name="schedule"
        options={{
          title: "Schedule",
          tabBarAccessibilityLabel: "schedule",
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="calendar" size={size} color={iconColor(color)} />
          ),
        }}
      />
      <Tabs.Screen
        name="profile"
        options={{
          title: "Profile",
          tabBarAccessibilityLabel: "profile",
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="person-circle" size={size} color={iconColor(color)} />
          ),
        }}
      />
    </Tabs>
  );
}