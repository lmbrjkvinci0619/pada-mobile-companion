import { create } from "zustand";
import type { NotificationPreferences, NotificationTiming as SharedNotificationTiming, UserRole } from "@/types";
import {
  saveUserPreferences,
  mapDbToNotificationPreferences,
  loadAndSyncPreferences,
  saveAndSyncPreferences,
} from "@/services/preferences";

export type NotificationTiming = SharedNotificationTiming;
export type ThemeMode = "light" | "dark" | "system";

interface DisplaySettings {
  theme: ThemeMode;
  language: string;
  timezone: string;
}

interface SettingsState {
  notifications: NotificationPreferences;
  displayName: string;
  hasCompletedOnboarding: boolean;
  lastSyncTimestamp: number | null;
  isLoadingPreferences: boolean;
  isSyncing: boolean;
  preferencesError: string | null;
  hasPendingChanges: boolean;

  setNotifications: (notifications: Partial<NotificationPreferences>) => void;
  togglePushNotifications: () => void;
  toggleAnnouncementsNotifications: () => void;
  toggleLeagueAnnouncements: () => void;
  toggleGameAnnouncements: () => void;
  togglePadaOrgAnnouncements: () => void;
  toggleScoreNotifications: () => void;
  toggleScheduleReminders: () => void;
  setDisplayName: (name: string) => void;
  completeOnboarding: () => void;
  updateLastSync: () => void;
  resetSettings: () => void;
  markChangesPending: (pending: boolean) => void;

  loadPreferences: (userId: string) => Promise<void>;
  savePreferences: (userId: string) => Promise<boolean>;
  syncPreferences: (userId: string) => Promise<void>;
}

// Defined locally (not imported from services/preferences) to keep the
// store <-> preferences module dependency acyclic at module init time.
const defaultNotifications: NotificationPreferences = {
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

const initialState = {
  notifications: defaultNotifications,
  displayName: "",
  hasCompletedOnboarding: false,
  lastSyncTimestamp: null,
  isLoadingPreferences: false,
  isSyncing: false,
  preferencesError: null,
  hasPendingChanges: false,
};

export const useSettingsStore = create<SettingsState>((set, get) => ({
  ...initialState,

  setNotifications: (updates) => {
    set((state) => ({
      notifications: { ...state.notifications, ...updates },
      hasPendingChanges: true,
    }));
  },

  togglePushNotifications: () => {
    set((state) => ({
      notifications: {
        ...state.notifications,
        pushEnabled: !state.notifications.pushEnabled,
      },
      hasPendingChanges: true,
    }));
  },

  toggleAnnouncementsNotifications: () => {
    set((state) => ({
      notifications: {
        ...state.notifications,
        announcementsEnabled: !state.notifications.announcementsEnabled,
      },
      hasPendingChanges: true,
    }));
  },

  toggleLeagueAnnouncements: () => {
    set((state) => ({
      notifications: {
        ...state.notifications,
        leagueAnnouncementsEnabled: !state.notifications.leagueAnnouncementsEnabled,
      },
      hasPendingChanges: true,
    }));
  },

  toggleGameAnnouncements: () => {
    set((state) => ({
      notifications: {
        ...state.notifications,
        gameAnnouncementsEnabled: !state.notifications.gameAnnouncementsEnabled,
      },
      hasPendingChanges: true,
    }));
  },

  togglePadaOrgAnnouncements: () => {
    set((state) => ({
      notifications: {
        ...state.notifications,
        padaOrgAnnouncementsEnabled: !state.notifications.padaOrgAnnouncementsEnabled,
      },
      hasPendingChanges: true,
    }));
  },

  toggleScoreNotifications: () => {
    set((state) => ({
      notifications: {
        ...state.notifications,
        scoreNotificationsEnabled: !state.notifications.scoreNotificationsEnabled,
      },
      hasPendingChanges: true,
    }));
  },

  toggleScheduleReminders: () => {
    set((state) => ({
      notifications: {
        ...state.notifications,
        scheduleRemindersEnabled: !state.notifications.scheduleRemindersEnabled,
      },
      hasPendingChanges: true,
    }));
  },

  setDisplayName: (name) => set({ displayName: name }),

  completeOnboarding: () => set({ hasCompletedOnboarding: true }),

  updateLastSync: () => set({ lastSyncTimestamp: Date.now() }),

  resetSettings: () => set({ ...initialState, hasPendingChanges: false }),

  markChangesPending: (pending: boolean) => set({ hasPendingChanges: pending }),

  loadPreferences: async (userId: string) => {
    // Never clobber unsaved local edits — the user is mid-editing.
    if (get().hasPendingChanges) {
      return;
    }
    set({ isLoadingPreferences: true, preferencesError: null });
    try {
      const success = await loadAndSyncPreferences(userId);
      if (!success) {
        set({ preferencesError: "Failed to load preferences" });
      }
    } catch (err) {
      set({ preferencesError: "Failed to load preferences" });
      if (__DEV__) console.error("Error loading preferences:", err);
    } finally {
      set({ isLoadingPreferences: false });
    }
  },

  savePreferences: async (userId: string) => {
    set({ isSyncing: true, preferencesError: null });
    try {
      const success = await saveAndSyncPreferences(userId, get().notifications);
      if (success) {
        set({ hasPendingChanges: false });
      } else {
        set({ preferencesError: "Failed to save preferences" });
      }
      return success;
    } catch (err) {
      set({ preferencesError: "Failed to save preferences" });
      if (__DEV__) console.error("Error saving preferences:", err);
      return false;
    } finally {
      set({ isSyncing: false });
    }
  },

  syncPreferences: async (userId: string) => {
    const { lastSyncTimestamp, hasPendingChanges } = get();

    if (hasPendingChanges) {
      const success = await get().savePreferences(userId);
      if (success) {
        set({ lastSyncTimestamp: Date.now() });
      }
      return;
    }

    if (!lastSyncTimestamp) {
      await get().loadPreferences(userId);
      return;
    }

    const timeSinceLastSync = Date.now() - lastSyncTimestamp;
    const fiveMinutes = 5 * 60 * 1000;

    if (timeSinceLastSync > fiveMinutes) {
      await get().loadPreferences(userId);
    }
  },
}));