import * as auth from "../auth";
import {
  fetchUserPreferences,
  mapDbToNotificationPreferences,
  saveUserPreferences,
  type UserPreferences,
} from "../preferences";

const mockInvoke = jest.fn();

jest.mock("@/lib/edge", () => ({
  __esModule: true,
  invokeEdge: (...args: unknown[]) => mockInvoke(...args),
}));

jest.mock("../auth");

const tokenMock = auth.getValidAccessToken as jest.Mock;

const row = {
  topscore_person_id: "u1",
  push_enabled: false,
  announcements_enabled: true,
  notification_timing: "immediate" as const,
  announcement_categories: [],
  score_notifications_enabled: false,
  league_announcements_enabled: true,
  game_announcements_enabled: true,
  pada_org_announcements_enabled: true,
  schedule_reminders_enabled: false,
  created_at: "2026-12-06T12:00:00Z",
  updated_at: "2026-12-06T12:00:00Z",
};

describe("fetchUserPreferences", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    tokenMock.mockResolvedValue("token");
    mockInvoke.mockResolvedValue({ data: { data: row }, error: null });
  });

  it("returns preferences when the server has a row", async () => {
    await expect(fetchUserPreferences("u1")).resolves.toEqual(row);
    expect(mockInvoke).toHaveBeenCalledWith("user-preferences", {
      topscore_person_id: "u1",
      topscore_token: "token",
      action: "get",
    });
  });

  it("returns null only when the server has no stored row", async () => {
    mockInvoke.mockResolvedValue({ data: { data: null }, error: null });
    await expect(fetchUserPreferences("u1")).resolves.toBeNull();
  });

  it("throws when no access token is available", async () => {
    tokenMock.mockResolvedValue(null);
    await expect(fetchUserPreferences("u1")).rejects.toThrow("No access token available");
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it("throws when the route returns an error", async () => {
    mockInvoke.mockResolvedValue({ data: null, error: new Error("boom") });
    await expect(fetchUserPreferences("u1")).rejects.toThrow("Failed to fetch preferences: boom");
  });
});

describe("notification preference mapping", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    tokenMock.mockResolvedValue("token");
    mockInvoke.mockResolvedValue({ data: { success: true }, error: null });
  });

  it("maps stored timing and categories with safe fallbacks", () => {
    expect(mapDbToNotificationPreferences(row)).toMatchObject({
      notificationTiming: "immediate",
      announcementCategories: ["all"],
    });

    expect(
      mapDbToNotificationPreferences({
        ...row,
        notification_timing: "digest",
        announcement_categories: ["league", "game"],
      }),
    ).toMatchObject({
      notificationTiming: "digest",
      announcementCategories: ["league", "game"],
    });

    const malformed = {
      ...row,
      notification_timing: "sometimes",
      announcement_categories: "not-json",
    } as unknown as UserPreferences;
    expect(mapDbToNotificationPreferences(malformed)).toMatchObject({
      notificationTiming: "immediate",
      announcementCategories: ["all"],
    });

    const overlong = {
      ...row,
      announcement_categories: ["ok", "", "x".repeat(51), 42],
    } as unknown as UserPreferences;
    expect(mapDbToNotificationPreferences(overlong).announcementCategories).toEqual(["ok"]);
  });

  it("saves timing and categories only when the caller provided them", async () => {
    await expect(
      saveUserPreferences("u1", {
        notificationTiming: "batched",
        announcementCategories: ["league", "pada_org"],
      }),
    ).resolves.toBe(true);

    expect(mockInvoke).toHaveBeenCalledWith("user-preferences", {
      topscore_person_id: "u1",
      topscore_token: "token",
      action: "upsert",
      preferences: {
        notification_timing: "batched",
        announcement_categories: ["league", "pada_org"],
      },
    });

    mockInvoke.mockClear();
    await saveUserPreferences("u1", { pushEnabled: false });
    const sent = mockInvoke.mock.calls[0][1].preferences;
    expect(sent).toEqual({ push_enabled: false });
    expect(sent).not.toHaveProperty("notification_timing");
    expect(sent).not.toHaveProperty("announcement_categories");
  });
});
