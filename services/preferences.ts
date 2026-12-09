import { supabase } from "./supabase";
import { getValidAccessToken } from "./auth";
import { useSettingsStore } from "@/store/settingsStore";
import type { NotificationPreferences } from "@/types";

export interface UserPreferences {
  topscore_person_id: string;
  push_enabled: boolean;
  announcements_enabled: boolean;
  notification_timing: "immediate" | "batched" | "digest";
  quiet_hours_start: string | null;
  quiet_hours_end: string | null;
  quiet_hours_timezone?: string | null;
  announcement_categories: string[];
  score_notifications_enabled: boolean;
  league_announcements_enabled: boolean;
  game_announcements_enabled: boolean;
  pada_org_announcements_enabled: boolean;
  schedule_reminders_enabled: boolean;
  created_at: string;
  updated_at: string;
}

export interface UserSettings {
  displayName: string;
  emailNotifications: boolean;
  language: string;
  timezone: string;
  theme: "light" | "dark" | "system";
}

export async function fetchUserPreferences(userId: string): Promise<UserPreferences | null> {
  try {
    const token = await getValidAccessToken();
    if (!token) {
      if (__DEV__) console.warn("fetchUserPreferences: no access token");
      return null;
    }

    const { data, error } = await supabase.functions.invoke("user-preferences", {
      body: { topscore_person_id: userId, topscore_token: token, action: "get" },
    });

    if (error) {
      if (__DEV__) console.error("Edge function error fetching preferences:", error.message);
      return null;
    }

    const result = data as { data: UserPreferences | null };
    return result.data || null;
  } catch (err) {
    if (__DEV__) console.error("Unexpected error fetching user preferences:", err);
    return null;
  }
}

function deviceTimezone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone ?? null;
  } catch {
    return null;
  }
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

    // Only send keys the caller actually set — the edge function merges, so
    // omitting a key preserves its stored value instead of clobbering it.
    const prefsData: Record<string, unknown> = {};

    if (has("pushEnabled")) prefsData.push_enabled = preferences.pushEnabled;
    if (has("announcementsEnabled")) prefsData.announcements_enabled = preferences.announcementsEnabled;
    if (has("leagueAnnouncementsEnabled")) prefsData.league_announcements_enabled = preferences.leagueAnnouncementsEnabled;
    if (has("gameAnnouncementsEnabled")) prefsData.game_announcements_enabled = preferences.gameAnnouncementsEnabled;
    if (has("padaOrgAnnouncementsEnabled")) prefsData.pada_org_announcements_enabled = preferences.padaOrgAnnouncementsEnabled;
    if (has("scoreNotificationsEnabled")) prefsData.score_notifications_enabled = preferences.scoreNotificationsEnabled;
    if (has("scheduleRemindersEnabled")) prefsData.schedule_reminders_enabled = preferences.scheduleRemindersEnabled;
    if (has("quietHoursStart") || has("quietHoursEnd")) {
      prefsData.quiet_hours_start = preferences.quietHoursStart ?? null;
      prefsData.quiet_hours_end = preferences.quietHoursEnd ?? null;
      prefsData.quiet_hours_timezone = deviceTimezone();
    }

    const { error } = await supabase.functions.invoke("user-preferences", {
      body: { topscore_person_id: userId, topscore_token: token, action: "upsert", preferences: prefsData },
    });

    if (error) {
      if (__DEV__) console.error("Error saving preferences via edge function:", error);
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

    const { error } = await supabase.functions.invoke("user-preferences", {
      body: { topscore_person_id: userId, topscore_token: token, action: "delete" },
    });

    if (error) {
      if (__DEV__) console.error("Error deleting preferences via edge function:", error);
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
    quietHoursStart: dbPrefs.quiet_hours_start || undefined,
    quietHoursEnd: dbPrefs.quiet_hours_end || undefined,
  };
}

export async function loadAndSyncPreferences(userId: string): Promise<boolean> {
  const defaultNotifs: NotificationPreferences = {
    pushEnabled: true,
    announcementsEnabled: true,
    leagueAnnouncementsEnabled: true,
    gameAnnouncementsEnabled: true,
    padaOrgAnnouncementsEnabled: true,
    scoreNotificationsEnabled: true,
    scheduleRemindersEnabled: true,
    quietHoursStart: undefined,
    quietHoursEnd: undefined,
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
