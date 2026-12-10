import AsyncStorage from "@react-native-async-storage/async-storage";
import { supabase } from "../supabase";
import * as auth from "../auth";
import {
  createAnnouncement,
  fetchAnnouncementById,
  fetchAnnouncements,
  hideAnnouncement,
  markAnnouncementAsRead,
  subscribeToAnnouncements,
} from "../announcements";

const mockInvoke = jest.fn();
let mockConfigured = true;

jest.mock("../supabase", () => {
  const channel = {
    on: jest.fn().mockReturnThis(),
    subscribe: jest.fn().mockReturnThis(),
  };
  const fromBuilder = {
    upsert: jest.fn().mockResolvedValue({ error: null }),
  };
  return {
    __esModule: true,
    isSupabaseConfigured: () => mockConfigured,
    supabase: {
      functions: { invoke: (...args: unknown[]) => mockInvoke(...args) },
      from: jest.fn(() => fromBuilder),
      channel: jest.fn(() => channel),
      removeChannel: jest.fn().mockResolvedValue(undefined),
    },
  };
});

jest.mock("../auth");

const accessTokenMock = auth.getValidAccessToken as jest.Mock;

const row = {
  id: "ann-1",
  author_id: "u1",
  author_name: "Coordinator",
  author_role: "league_admin",
  announcement_type: "league_longterm",
  target_type: "league",
  target_id: "e1",
  title: "<b>League</b> Update",
  content: "<p>Matches <i>start</i> tomorrow!</p>",
  is_urgent: false,
  created_at: "2026-12-06T12:00:00Z",
  expires_at: null,
};

describe("Announcements Service", () => {
  const userId = "user-1";

  beforeEach(async () => {
    jest.clearAllMocks();
    mockConfigured = true;
    await AsyncStorage.clear();
    accessTokenMock.mockResolvedValue("fake-token");
  });

  describe("fetchAnnouncements", () => {
    it("maps rows returned by the list-announcements function", async () => {
      mockInvoke.mockResolvedValueOnce({
        data: { data: [row], pagination: { total: 1, hasMore: false } },
        error: null,
      });

      const result = await fetchAnnouncements(userId);

      expect(mockInvoke).toHaveBeenCalledWith("list-announcements", {
        body: { topscoreToken: "fake-token", action: "list", limit: 50, offset: 0 },
      });
      expect(result.data).toHaveLength(1);
      expect(result.data[0]).toMatchObject({
        id: "ann-1",
        title: "League Update",
        content: "Matches start tomorrow!",
        isRead: false,
        isHidden: false,
      });
      expect(result.pagination).toMatchObject({ total: 1, hasMore: false });
    });

    it("passes limit and offset through to the function", async () => {
      mockInvoke.mockResolvedValueOnce({ data: { data: [], pagination: { total: 0 } }, error: null });

      await fetchAnnouncements(userId, { limit: 10, offset: 20 });

      expect(mockInvoke).toHaveBeenCalledWith("list-announcements", {
        body: { topscoreToken: "fake-token", action: "list", limit: 10, offset: 20 },
      });
    });

    it("drops locally hidden announcements", async () => {
      mockInvoke.mockResolvedValueOnce({ data: { data: [row], pagination: { total: 1 } }, error: null });
      await hideAnnouncement("ann-1");

      const result = await fetchAnnouncements(userId);

      expect(result.data).toEqual([]);
    });

    it("marks locally read announcements", async () => {
      await markAnnouncementAsRead("ann-1", userId);
      mockInvoke.mockResolvedValueOnce({ data: { data: [row], pagination: { total: 1 } }, error: null });

      const result = await fetchAnnouncements(userId);

      expect(result.data[0].isRead).toBe(true);
    });

    it("throws when the function returns an error", async () => {
      mockInvoke.mockResolvedValueOnce({ data: null, error: { message: "boom" } });

      await expect(fetchAnnouncements(userId)).rejects.toThrow("Failed to load announcements");
    });

    it("throws when there is no access token", async () => {
      accessTokenMock.mockResolvedValue(null);

      await expect(fetchAnnouncements(userId)).rejects.toThrow("Failed to load announcements");
      expect(mockInvoke).not.toHaveBeenCalled();
    });

    it("returns an empty page when Supabase is not configured", async () => {
      mockConfigured = false;

      const result = await fetchAnnouncements(userId);

      expect(result.data).toEqual([]);
      expect(result.pagination?.hasMore).toBe(false);
      expect(mockInvoke).not.toHaveBeenCalled();
    });
  });

  describe("fetchAnnouncementById", () => {
    it("loads a single announcement through the get action", async () => {
      mockInvoke.mockResolvedValueOnce({ data: { data: row }, error: null });

      const announcement = await fetchAnnouncementById("ann-1", userId);

      expect(mockInvoke).toHaveBeenCalledWith("list-announcements", {
        body: { topscoreToken: "fake-token", action: "get", id: "ann-1" },
      });
      expect(announcement?.id).toBe("ann-1");
      expect(announcement?.content).toBe("Matches start tomorrow!");
    });

    it("keeps expired announcements so a push deep link can render the banner", async () => {
      const expired = { ...row, expires_at: "2026-01-01T00:00:00Z" };
      mockInvoke.mockResolvedValueOnce({ data: { data: expired }, error: null });

      const announcement = await fetchAnnouncementById("ann-1", userId);

      expect(announcement?.expiresAt).toBe("2026-01-01T00:00:00Z");
    });

    it("marks the announcement read when the local cache says so", async () => {
      await markAnnouncementAsRead("ann-1", userId);
      mockInvoke.mockResolvedValueOnce({ data: { data: row }, error: null });

      const announcement = await fetchAnnouncementById("ann-1", userId);

      expect(announcement?.isRead).toBe(true);
    });

    it("returns null when the function returns no row", async () => {
      mockInvoke.mockResolvedValueOnce({ data: { data: null }, error: null });

      await expect(fetchAnnouncementById("missing", userId)).resolves.toBeNull();
    });

    it("returns null when there is no access token", async () => {
      accessTokenMock.mockResolvedValue(null);

      await expect(fetchAnnouncementById("ann-1", userId)).resolves.toBeNull();
      expect(mockInvoke).not.toHaveBeenCalled();
    });
  });

  describe("markAnnouncementAsRead", () => {
    it("writes a read receipt", async () => {
      await markAnnouncementAsRead("ann-1", userId);

      const builder = (supabase.from as unknown as jest.Mock).mock.results[0].value;
      expect(supabase.from).toHaveBeenCalledWith("announcement_reads");
      expect(builder.upsert).toHaveBeenCalledWith(
        { announcement_id: "ann-1", user_id: userId },
        { onConflict: "announcement_id,user_id", ignoreDuplicates: true },
      );
    });
  });

  describe("subscribeToAnnouncements", () => {
    it("subscribes to the content-free announcement_signals table", () => {
      const onChange = jest.fn();

      const unsubscribe = subscribeToAnnouncements(onChange);

      const channelMock = supabase.channel as unknown as jest.Mock;
      expect(channelMock).toHaveBeenCalledTimes(1);
      const channel = channelMock.mock.results[0].value;

      expect(channel.on).toHaveBeenCalledWith(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "announcement_signals" },
        expect.any(Function),
      );

      const handler = channel.on.mock.calls[0][2] as () => void;
      handler();
      expect(onChange).toHaveBeenCalledTimes(1);

      unsubscribe();
      expect(supabase.removeChannel as unknown as jest.Mock).toHaveBeenCalledWith(channel);
    });
  });

  describe("createAnnouncement", () => {
    const payload = {
      authorId: "u1",
      authorName: "Coordinator",
      authorRole: "league_admin",
      targetType: "league" as const,
      targetId: "e1",
      title: "Week 1",
      content: "<script>alert(1)</script>Games are on",
      isUrgent: true,
    };

    it("returns false when not authenticated", async () => {
      accessTokenMock.mockResolvedValue(null);

      await expect(createAnnouncement(payload)).resolves.toBe(false);
      expect(mockInvoke).not.toHaveBeenCalled();
    });

    it("invokes create-announcement with sanitized content", async () => {
      mockInvoke.mockResolvedValueOnce({ data: { success: true }, error: null });

      await expect(createAnnouncement(payload)).resolves.toBe(true);

      const [name, options] = mockInvoke.mock.calls[0];
      expect(name).toBe("create-announcement");
      expect(options.body).toMatchObject({
        topscoreToken: "fake-token",
        targetType: "league",
        targetId: "e1",
        title: "Week 1",
        isUrgent: true,
      });
      expect(options.body.content).not.toContain("<script>");
    });

    it("returns false when the function returns an error", async () => {
      mockInvoke.mockResolvedValueOnce({ data: null, error: { message: "nope" } });

      await expect(createAnnouncement(payload)).resolves.toBe(false);
    });
  });
});
