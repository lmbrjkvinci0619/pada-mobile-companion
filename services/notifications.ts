import React from "react";
import { isRunningInExpoGo } from "expo";
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";
import { registerPushToken } from "./announcements";
import { saveAndSyncPreferences } from "./preferences";
import { useSettingsStore } from "@/store/settingsStore";
import { EXPO_PROJECT_ID } from "@/constants/config";

export type NotificationPermissionStatus = "granted" | "denied" | "not_determined" | "can_ask";

/**
 * Expo Go removed Android remote push with SDK 53: `addPushTokenListener`
 * throws and the token APIs do not exist there. Local notifications and tap
 * listeners still work, so only the remote-token path is disabled.
 */
function isRemotePushSupported(): boolean {
  return Platform.OS !== "web" && !isRunningInExpoGo();
}

export interface PushNotificationState {
  permissionStatus: NotificationPermissionStatus;
  pushToken: string | null;
  isRegistered: boolean;
}

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: true,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
});

export async function getNotificationPermissionStatus(): Promise<NotificationPermissionStatus> {
  if (Platform.OS === "web") return "denied";

  const { status } = await Notifications.getPermissionsAsync();

  if (status === Notifications.PermissionStatus.GRANTED) return "granted";
  if (status === Notifications.PermissionStatus.DENIED) return "denied";
  if (status === Notifications.PermissionStatus.UNDETERMINED) return "not_determined";
  return "can_ask";
}

export async function requestNotificationPermission(): Promise<NotificationPermissionStatus> {
  const { status: existingStatus } = await Notifications.getPermissionsAsync();

  if (existingStatus === Notifications.PermissionStatus.GRANTED) {
    return "granted";
  }

  if (existingStatus === Notifications.PermissionStatus.DENIED) {
    return "denied";
  }

  const { status } = await Notifications.requestPermissionsAsync();

  if (status === Notifications.PermissionStatus.GRANTED) return "granted";
  if (status === Notifications.PermissionStatus.DENIED) return "denied";
  return "can_ask";
}

export async function registerForPushNotificationsAsync(userId?: string): Promise<PushNotificationState> {
  if (!isRemotePushSupported()) {
    const permissionStatus: NotificationPermissionStatus =
      Platform.OS === "web" ? "denied" : await getNotificationPermissionStatus();
    return { permissionStatus, pushToken: null, isRegistered: false };
  }

  let token: string | null = null;
  let permissionStatus: NotificationPermissionStatus = "not_determined";

  if (Platform.OS === "android") {
    // Channel creation can reject (e.g. known SDK 58 Expo Go NPE in
    // ExpoNotificationChannelManager). It must not abort push registration.
    try {
      await Notifications.setNotificationChannelAsync("default", {
        name: "default",
        importance: Notifications.AndroidImportance.MAX,
        vibrationPattern: [0, 250, 250, 250],
        enableVibrate: true,
        enableLights: true,
      });
      await Notifications.setNotificationChannelAsync("urgent", {
        name: "Urgent",
        importance: Notifications.AndroidImportance.MAX,
        vibrationPattern: [0, 250, 250, 250],
        enableVibrate: true,
        enableLights: true,
      });
      await Notifications.setNotificationChannelAsync("announcements", {
        name: "Announcements",
        importance: Notifications.AndroidImportance.HIGH,
        vibrationPattern: [0, 250, 250, 250],
      });
    } catch (error) {
      if (__DEV__) console.warn("Unable to create Android notification channels:", error);
    }
  }

  if (Platform.OS !== "web") {
    permissionStatus = await getNotificationPermissionStatus();

    if (permissionStatus === "not_determined" || permissionStatus === "can_ask") {
      permissionStatus = await requestNotificationPermission();
    }

    if (permissionStatus !== "granted") {
      if (__DEV__) console.log("Push notifications not permitted:", permissionStatus);
      return {
        permissionStatus,
        pushToken: null,
        isRegistered: false,
      };
    }

    try {
      const tokenOptions = EXPO_PROJECT_ID
        ? { projectId: EXPO_PROJECT_ID }
        : undefined;
      const tokenData = await Notifications.getExpoPushTokenAsync(tokenOptions);
      token = tokenData.data;
    } catch (error) {
      if (__DEV__) console.error("Error getting push token:", error);
      return {
        permissionStatus,
        pushToken: null,
        isRegistered: false,
      };
    }
  } else {
    if (__DEV__) console.log("Web platform - push notifications not supported");
    permissionStatus = "denied";
  }

  let isRegistered = false;
  if (token && userId) {
    try {
      isRegistered = await registerPushToken(userId, token);
    } catch (error) {
      if (__DEV__) console.error("Error registering push token:", error);
    }
  } else {
    // No user to attach the token to yet; it is not usable server-side.
    isRegistered = false;
  }

  return {
    permissionStatus,
    pushToken: token,
    isRegistered,
  };
}

/**
 * Expo can rotate a device's push token while the app is running. The listener
 * reports the new *native* token, so re-run the full registration flow to
 * exchange it for a fresh Expo push token and store that server-side.
 */
export function addPushTokenRefreshListener(userId: string): () => void {
  if (!isRemotePushSupported()) return () => {};

  try {
    const subscription = Notifications.addPushTokenListener(() => {
      void registerForPushNotificationsAsync(userId).catch((error) => {
        if (__DEV__) console.error("Error registering refreshed push token:", error);
      });
    });
    return () => subscription.remove();
  } catch (error) {
    if (__DEV__) console.warn("Push token refresh listener unavailable:", error);
    return () => {};
  }
}

let lastHandledResponseId: string | null = null;
let lastHandledResponseAt = 0;
// The cold-start response and the listener can report the same tap. Collapse
// only that immediate duplicate; later taps must still navigate.
const RESPONSE_DEDUPE_MS = 1500;

export function setupNotificationListeners(
  onNotificationReceived?: (notification: Notifications.Notification) => void,
  onNotificationTapped?: (notification: Notifications.Notification, data?: Record<string, unknown>) => void
): () => void {
  const handleTap = (notification: Notifications.Notification) => {
    const identifier = notification.request.identifier;
    const now = Date.now();
    // A cold-start response can surface through both paths on some platforms.
    if (
      identifier &&
      identifier === lastHandledResponseId &&
      now - lastHandledResponseAt < RESPONSE_DEDUPE_MS
    ) {
      return;
    }
    if (identifier) {
      lastHandledResponseId = identifier;
      lastHandledResponseAt = now;
    }

    const data = notification.request.content.data as Record<string, unknown> | undefined;
    onNotificationTapped?.(notification, data);

    // Clear the stored response so a later normal launch does not replay the
    // same navigation.
    void Notifications.clearLastNotificationResponseAsync().catch(() => {});
  };

  const notificationSubscription = Notifications.addNotificationReceivedListener(
    (notification) => {
      if (__DEV__) console.log("Notification received:", notification.request.identifier);
      onNotificationReceived?.(notification);
    }
  );

  const notificationResponseSubscription = Notifications.addNotificationResponseReceivedListener(
    (response) => {
      handleTap(response.notification);
    }
  );

  // A tap that launched the app from a killed state is not delivered to the
  // response listener above; Expo keeps it as the "last response".
  void Notifications.getLastNotificationResponseAsync()
    .then((response) => {
      if (response) handleTap(response.notification);
    })
    .catch(() => {});

  return () => {
    notificationSubscription.remove();
    notificationResponseSubscription.remove();
  };
}

export async function syncNotificationPreferences(userId: string): Promise<void> {
  const notifications = useSettingsStore.getState().notifications;
  try {
    await saveAndSyncPreferences(userId, notifications);
  } catch (error) {
    if (__DEV__) console.error("Error syncing notification preferences:", error);
  }
}

export async function scheduleLocalNotification(
  title: string,
  body: string,
  data?: Record<string, unknown>,
  seconds: number = 1
): Promise<string> {
  const id = await Notifications.scheduleNotificationAsync({
    content: {
      title,
      body,
      data,
      sound: true,
    },
    trigger: {
      seconds,
      type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,
    },
  });
  return id;
}

export async function cancelAllScheduledNotifications(): Promise<void> {
  await Notifications.cancelAllScheduledNotificationsAsync();
}

export async function getPresentedNotifications(): Promise<Notifications.Notification[]> {
  return Notifications.getPresentedNotificationsAsync();
}

export async function setBadgeCountAsync(count: number): Promise<void> {
  await Notifications.setBadgeCountAsync(count);
}

export async function clearBadge(): Promise<void> {
  await Notifications.setBadgeCountAsync(0);
}

export function useNotificationObserver() {
  const lastNotificationResponse = Notifications.useLastNotificationResponse();

  React.useEffect(() => {
    if (lastNotificationResponse && __DEV__) {
      const data = lastNotificationResponse.notification.request.content.data;
      console.log("Notification tapped:", data);
    }
  }, [lastNotificationResponse]);

  return lastNotificationResponse;
}

export function useNotificationPermissions() {
  const [permissionStatus, setPermissionStatus] = React.useState<NotificationPermissionStatus>("not_determined");
  const [isChecking, setIsChecking] = React.useState(true);

  React.useEffect(() => {
    checkPermissions();
  }, []);

  const checkPermissions = async () => {
    setIsChecking(true);
    const status = await getNotificationPermissionStatus();
    setPermissionStatus(status);
    setIsChecking(false);
  };

  const requestPermission = async () => {
    const status = await requestNotificationPermission();
    setPermissionStatus(status);
    return status;
  };

  return {
    permissionStatus,
    isChecking,
    checkPermissions,
    requestPermission,
    isGranted: permissionStatus === "granted",
    isDenied: permissionStatus === "denied",
    canAskAgain: permissionStatus === "can_ask",
  };
}