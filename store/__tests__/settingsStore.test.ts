jest.mock("@/services/preferences", () => ({
  fetchUserPreferences: jest.fn(async () => null),
  saveUserPreferences: jest.fn(async () => true),
  mapDbToNotificationPreferences: jest.fn(),
  loadAndSyncPreferences: jest.fn(async () => true),
  saveAndSyncPreferences: jest.fn(async () => true),
}));

import { useSettingsStore } from "../settingsStore";
import { loadAndSyncPreferences, saveAndSyncPreferences } from "@/services/preferences";

describe("settingsStore", () => {
  beforeEach(() => {
    useSettingsStore.getState().resetSettings();
    jest.clearAllMocks();
  });

  it("does not clobber unsaved edits when preferences load", async () => {
    useSettingsStore.getState().setNotifications({ pushEnabled: false });

    await useSettingsStore.getState().loadPreferences("user-1");

    expect(loadAndSyncPreferences).not.toHaveBeenCalled();
    expect(useSettingsStore.getState().notifications.pushEnabled).toBe(false);
    expect(useSettingsStore.getState().hasPendingChanges).toBe(true);
  });

  it("loads preferences when there are no pending edits", async () => {
    await useSettingsStore.getState().loadPreferences("user-1");

    expect(loadAndSyncPreferences).toHaveBeenCalledWith("user-1");
  });

  it("clears the pending flag after a successful save", async () => {
    useSettingsStore.getState().setNotifications({ pushEnabled: false });

    const saved = await useSettingsStore.getState().savePreferences("user-1");

    expect(saved).toBe(true);
    expect(useSettingsStore.getState().hasPendingChanges).toBe(false);
  });

  it("keeps the pending flag when the save fails", async () => {
    (saveAndSyncPreferences as jest.Mock).mockResolvedValueOnce(false);
    useSettingsStore.getState().setNotifications({ pushEnabled: false });

    const saved = await useSettingsStore.getState().savePreferences("user-1");

    expect(saved).toBe(false);
    expect(useSettingsStore.getState().hasPendingChanges).toBe(true);
    expect(useSettingsStore.getState().preferencesError).toBe(
      "Failed to save preferences"
    );
  });

  it("pushes pending edits during a sync instead of reloading", async () => {
    useSettingsStore.getState().setNotifications({ pushEnabled: false });

    await useSettingsStore.getState().syncPreferences("user-1");

    expect(loadAndSyncPreferences).not.toHaveBeenCalled();
    expect(saveAndSyncPreferences).toHaveBeenCalled();
  });

  it("flips every notification toggle and marks the change pending", () => {
    const toggles = [
      ["togglePushNotifications", "pushEnabled"],
      ["toggleAnnouncementsNotifications", "announcementsEnabled"],
      ["toggleLeagueAnnouncements", "leagueAnnouncementsEnabled"],
      ["toggleGameAnnouncements", "gameAnnouncementsEnabled"],
      ["togglePadaOrgAnnouncements", "padaOrgAnnouncementsEnabled"],
      ["toggleScoreNotifications", "scoreNotificationsEnabled"],
      ["toggleScheduleReminders", "scheduleRemindersEnabled"],
    ] as const;

    for (const [toggle, key] of toggles) {
      useSettingsStore.getState().resetSettings();
      const before = useSettingsStore.getState().notifications[key];

      useSettingsStore.getState()[toggle]();

      expect(useSettingsStore.getState().notifications[key]).toBe(!before);
      expect(useSettingsStore.getState().hasPendingChanges).toBe(true);
    }
  });
});
