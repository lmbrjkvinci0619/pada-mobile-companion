import * as auth from "../auth";
import { fetchUserPreferences } from "../preferences";

const mockInvoke = jest.fn();

jest.mock("../supabase", () => ({
  __esModule: true,
  supabase: {
    functions: { invoke: (...args: unknown[]) => mockInvoke(...args) },
  },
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
      body: { topscore_person_id: "u1", topscore_token: "token", action: "get" },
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

  it("throws when the edge function returns an error", async () => {
    mockInvoke.mockResolvedValue({ data: null, error: { message: "boom" } });
    await expect(fetchUserPreferences("u1")).rejects.toThrow("Failed to fetch preferences: boom");
  });
});
