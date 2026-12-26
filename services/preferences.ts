import { invokeEdge } from "@/lib/edge";
import { getValidAccessToken } from "./auth";
import { useSettingsStore } from "@/store/settingsStore";
import type { NotificationPreferences, NotificationTiming } from "@/types";

export interface UserPreferences {
  topscore_person_id: string;
  push_enabled: boolean;
  announcements_enabled: boolean;
  notification_timing: NotificationTiming;
  announcement_categories: string[];
  score_notifications_enabled: boolean;
  league_announcements_enabled: boolean;
  game_announcements_enabled: boolean;
  pada_org_announcements_enabled: boolean;
  schedule_reminders_enabled: boolean;
  created_at: string;
  updated_at: string;
}

const NOTIFICATION_TIMINGS: readonly NotificationTiming[] = ["immediate", "batched", "digest"];
const MAX_CATEGORIES = 20;
const MAX_CATEGORY_LENGTH = 50;

function normalizeNotificationTiming(value: unknown): NotificationTiming {
  return typeof value === "string" && (NOTIFICATION_TIMINGS as readonly string[]).includes(value)
    ? (value as NotificationTiming)
    : "immediate";
}

function normalizeAnnouncementCategories(value: unknown): string[] {
  let raw: unknown = value;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      raw = [];
    }
  }
  if (!Array.isArray(raw)) return ["all"];
  const categories = raw
    .filter(
      (item): item is string =>
        typeof item === "string" && item.length > 0 && item.length <= MAX_CATEGORY_LENGTH,
    )
    .slice(0, MAX_CATEGORIES);
  return categories.length > 0 ? categories : ["all"];
}

export interface UserSettings {
  displayName: string;
  emailNotifications: boolean;
  language: string;
  timezone: string;
  theme: "light" | "dark" | "system";
}

export async function fetchUserPreferences(userId: string): Promise<UserPreferences | null> {
  // A failed fetch throws so callers can distinguish "no stored preferences"
  // from "couldn't reach the server". The latter must never be treated as a
  // missing row — the old behavior silently reset the user's saved settings.
  const token = await getValidAccessToken();
  if (!token) {
    throw new Error("No access token available");
  }

  const { data, error } = await invokeEdge<{ data?: UserPreferences | null }>("user-preferences", {
    topscore_person_id: userId,
    topscore_token: token,
    action: "get",
  });

  if (error) {
    throw new Error(`Failed to fetch preferences: ${error.message}`);
  }

  return data?.data ?? null;
}

export async function saveUserPreferences(
  userId: string,
  preferences: Partial<NotificationPreferences>
): Promise<boolean> {
  try {
    const token = await getValidAccessToken();
    if (!token) {
      if (__DEV__) console.warn("saveUserPreferences: no access token");
      return false;
    }

    const has = <K extends keyof NotificationPreferences>(key: K): boolean =>
      Object.prototype.hasOwnProperty.call(preferences, key);

    // Only send keys the caller actually set — the Worker merges onto the
    // existing row, so omitting a key preserves its stored value instead of
    // clobbering it.
    const prefsData: Record<string, unknown> = {};

    if (has("pushEnabled")) prefsData.push_enabled = preferences.pushEnabled;
    if (has("announcementsEnabled")) prefsData.announcements_enabled = preferences.announcementsEnabled;
    if (has("leagueAnnouncementsEnabled")) prefsData.league_announcements_enabled = preferences.leagueAnnouncementsEnabled;
    if (has("gameAnnouncementsEnabled")) prefsData.game_announcements_enabled = preferences.gameAnnouncementsEnabled;
    if (has("padaOrgAnnouncementsEnabled")) prefsData.pada_org_announcements_enabled = preferences.padaOrgAnnouncementsEnabled;
    if (has("scoreNotificationsEnabled")) prefsData.score_notifications_enabled = preferences.scoreNotificationsEnabled;
    if (has("scheduleRemindersEnabled")) prefsData.schedule_reminders_enabled = preferences.scheduleRemindersEnabled;
    if (has("notificationTiming")) prefsData.notification_timing = preferences.notificationTiming;
    if (has("announcementCategories")) {
      prefsData.announcement_categories = normalizeAnnouncementCategories(
        preferences.announcementCategories,
      );
    }

    const { error } = await invokeEdge("user-preferences", {
      topscore_person_id: userId,
      topscore_token: token,
      action: "upsert",
      preferences: prefsData,
    });

    if (error) {
      if (__DEV__) console.error("Error saving preferences via worker:", error);
      return false;
    }

    return true;
  } catch (err) {
    if (__DEV__) console.error("Unexpected error saving user preferences:", err);
    return false;
  }
}

export async function deleteUserPreferences(userId: string): Promise<boolean> {
  try {
    const token = await getValidAccessToken();
    if (!token) {
      if (__DEV__) console.warn("deleteUserPreferences: no access token");
      return false;
    }

    const { error } = await invokeEdge("user-preferences", {
      topscore_person_id: userId,
      topscore_token: token,
      action: "delete",
    });

    if (error) {
      if (__DEV__) console.error("Error deleting preferences via worker:", error);
      return false;
    }

    return true;
  } catch (err) {
    if (__DEV__) console.error("Unexpected error deleting user preferences:", err);
    return false;
  }
}

export function mapDbToNotificationPreferences(dbPrefs: UserPreferences): NotificationPreferences {
  return {
    pushEnabled: dbPrefs.push_enabled ?? true,
    announcementsEnabled: dbPrefs.announcements_enabled ?? true,
    leagueAnnouncementsEnabled: dbPrefs.league_announcements_enabled ?? true,
    gameAnnouncementsEnabled: dbPrefs.game_announcements_enabled ?? true,
    padaOrgAnnouncementsEnabled: dbPrefs.pada_org_announcements_enabled ?? true,
    scoreNotificationsEnabled: dbPrefs.score_notifications_enabled ?? true,
    scheduleRemindersEnabled: dbPrefs.schedule_reminders_enabled ?? true,
    notificationTiming: normalizeNotificationTiming(dbPrefs.notification_timing),
    announcementCategories: normalizeAnnouncementCategories(dbPrefs.announcement_categories),
  };
}

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  pushEnabled: true,
  announcementsEnabled: true,
  leagueAnnouncementsEnabled: true,
  gameAnnouncementsEnabled: true,
  padaOrgAnnouncementsEnabled: true,
  scoreNotificationsEnabled: true,
  scheduleRemindersEnabled: true,
  notificationTiming: "immediate",
  announcementCategories: ["all"],
};

export async function loadAndSyncPreferences(userId: string): Promise<boolean> {
  const defaultNotifs: NotificationPreferences = {
    ...DEFAULT_NOTIFICATION_PREFERENCES,
    announcementCategories: [...DEFAULT_NOTIFICATION_PREFERENCES.announcementCategories],
  };

  try {
    const dbPrefs = await fetchUserPreferences(userId);

    const notifications = dbPrefs
      ? mapDbToNotificationPreferences(dbPrefs)
      : defaultNotifs;

    // Write state directly so loading remote prefs doesn't flag local edits as pending.
    useSettingsStore.setState({
      notifications,
      lastSyncTimestamp: Date.now(),
      hasPendingChanges: false,
    });
    return true;
  } catch {
    return false;
  }
}

export async function saveAndSyncPreferences(
  userId: string,
  preferences: Partial<NotificationPreferences>
): Promise<boolean> {
  const success = await saveUserPreferences(userId, preferences);

  if (success) {
    useSettingsStore.getState().updateLastSync();
  }

  return success;
}
