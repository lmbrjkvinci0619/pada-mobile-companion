import AsyncStorage from "@react-native-async-storage/async-storage";
import { AppState } from "react-native";
import * as auth from "../auth";
import {
  SIGNAL_POLL_INTERVAL_MS,
  createAnnouncement,
  fetchAnnouncementById,
  fetchAnnouncements,
  markAnnouncementAsRead,
  subscribeToAnnouncements,
} from "../announcements";

const mockInvoke = jest.fn();
let mockConfigured = true;

jest.mock("@/lib/edge", () => ({
  __esModule: true,
  invokeEdge: (...args: unknown[]) => mockInvoke(...args),
  isApiConfigured: () => mockConfigured,
}));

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

async function flushAsync(times = 12): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve();
}

describe("Announcements Service", () => {
  const userId = "user-1";

  beforeEach(async () => {
    jest.clearAllMocks();
    mockConfigured = true;
    mockInvoke.mockReset();
    mockInvoke.mockResolvedValue({ data: { success: true }, error: null });
    await AsyncStorage.clear();
    accessTokenMock.mockResolvedValue("fake-token");
  });

  describe("fetchAnnouncements", () => {
    it("maps rows returned by the list-announcements route", async () => {
      mockInvoke.mockResolvedValueOnce({
        data: { data: [row], pagination: { total: 1, hasMore: false } },
        error: null,
      });

      const result = await fetchAnnouncements(userId);

      expect(mockInvoke).toHaveBeenCalledWith("list-announcements", {
        topscoreToken: "fake-token",
        action: "list",
        limit: 50,
        offset: 0,
      });
      expect(result.data).toHaveLength(1);
      expect(result.data[0]).toMatchObject({
        id: "ann-1",
        title: "League Update",
        content: "Matches start tomorrow!",
        isRead: false,
      });
      expect(result.pagination).toMatchObject({ total: 1, hasMore: false });
    });

    it("passes limit and offset through to the route", async () => {
      mockInvoke.mockResolvedValueOnce({ data: { data: [], pagination: { total: 0 } }, error: null });

      await fetchAnnouncements(userId, { limit: 10, offset: 20 });

      expect(mockInvoke).toHaveBeenCalledWith("list-announcements", {
        topscoreToken: "fake-token",
        action: "list",
        limit: 10,
        offset: 20,
      });
    });

    it("marks locally read announcements and syncs the receipt", async () => {
      await markAnnouncementAsRead("ann-1", userId);
      expect(mockInvoke).toHaveBeenCalledWith("announcement-reads", {
        topscoreToken: "fake-token",
        announcementId: "ann-1",
      });
      mockInvoke.mockClear();
      mockInvoke.mockResolvedValueOnce({ data: { data: [row], pagination: { total: 1 } }, error: null });

      const result = await fetchAnnouncements(userId);

      expect(result.data[0].isRead).toBe(true);
    });

    it("throws when the route returns an error", async () => {
      mockInvoke.mockResolvedValueOnce({ data: null, error: new Error("boom") });

      await expect(fetchAnnouncements(userId)).rejects.toThrow("Failed to load announcements");
    });

    it("throws when there is no access token", async () => {
      accessTokenMock.mockResolvedValue(null);

      await expect(fetchAnnouncements(userId)).rejects.toThrow("Failed to load announcements");
      expect(mockInvoke).not.toHaveBeenCalled();
    });

    it("returns an empty page when the API is not configured", async () => {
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
        topscoreToken: "fake-token",
        action: "get",
        id: "ann-1",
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

    it("returns null when the route returns no row", async () => {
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
    it("writes a read receipt through announcement-reads", async () => {
      await markAnnouncementAsRead("ann-1", userId);

      expect(mockInvoke).toHaveBeenCalledWith("announcement-reads", {
        topscoreToken: "fake-token",
        announcementId: "ann-1",
      });
    });

    it("keeps the local read mark when the route fails", async () => {
      mockInvoke.mockResolvedValueOnce({ data: null, error: new Error("offline") });

      await expect(markAnnouncementAsRead("ann-1", userId)).resolves.toBeUndefined();
      expect(mockInvoke).toHaveBeenCalledTimes(1);
    });
  });

  describe("subscribeToAnnouncements", () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it("polls announcement-signals from a baseline cursor and reports changes", async () => {
      mockInvoke.mockResolvedValueOnce({ data: { data: [], latestId: 10 }, error: null });
      const statuses: string[] = [];
      const onChange = jest.fn();

      const unsubscribe = subscribeToAnnouncements(onChange, (status) => statuses.push(status));
      await flushAsync();

      expect(mockInvoke).toHaveBeenCalledTimes(1);
      expect(mockInvoke).toHaveBeenCalledWith("announcement-signals", {
        topscoreToken: "fake-token",
        limit: 100,
      });
      expect(statuses).toEqual(["SUBSCRIBED"]);
      expect(onChange).not.toHaveBeenCalled();

      mockInvoke.mockResolvedValueOnce({
        data: {
          data: [{ id: 11, announcement_id: "ann-1", kind: "created", created_at: "2026-12-06T12:00:00Z" }],
          latestId: 11,
        },
        error: null,
      });
      jest.advanceTimersByTime(SIGNAL_POLL_INTERVAL_MS);
      await flushAsync();

      expect(mockInvoke).toHaveBeenLastCalledWith("announcement-signals", {
        topscoreToken: "fake-token",
        afterId: 10,
        limit: 100,
      });
      expect(onChange).toHaveBeenCalledTimes(1);

      mockInvoke.mockResolvedValueOnce({ data: { data: [], latestId: 11 }, error: null });
      jest.advanceTimersByTime(SIGNAL_POLL_INTERVAL_MS);
      await flushAsync();

      expect(mockInvoke).toHaveBeenLastCalledWith("announcement-signals", {
        topscoreToken: "fake-token",
        afterId: 11,
        limit: 100,
      });
      expect(onChange).toHaveBeenCalledTimes(1);

      unsubscribe();
      jest.advanceTimersByTime(SIGNAL_POLL_INTERVAL_MS * 2);
      await flushAsync();
      expect(mockInvoke).toHaveBeenCalledTimes(3);
    });

    it("reports CHANNEL_ERROR and recovers with SUBSCRIBED after a failed poll", async () => {
      mockInvoke.mockResolvedValueOnce({ data: { data: [], latestId: 5 }, error: null });
      const statuses: string[] = [];
      const onChange = jest.fn();

      const unsubscribe = subscribeToAnnouncements(onChange, (status) => statuses.push(status));
      await flushAsync();
      expect(statuses).toEqual(["SUBSCRIBED"]);

      mockInvoke.mockResolvedValueOnce({ data: null, error: new Error("offline") });
      jest.advanceTimersByTime(SIGNAL_POLL_INTERVAL_MS);
      await flushAsync();
      expect(statuses).toEqual(["SUBSCRIBED", "CHANNEL_ERROR"]);
      expect(onChange).not.toHaveBeenCalled();

      mockInvoke.mockResolvedValueOnce({
        data: {
          data: [{ id: 6, announcement_id: "ann-2", kind: "updated", created_at: "2026-12-06T12:01:00Z" }],
          latestId: 6,
        },
        error: null,
      });
      // Failed polls back off exponentially: the first retry waits 2x interval.
      jest.advanceTimersByTime(SIGNAL_POLL_INTERVAL_MS);
      await flushAsync();
      expect(mockInvoke).toHaveBeenCalledTimes(2);
      jest.advanceTimersByTime(SIGNAL_POLL_INTERVAL_MS);
      await flushAsync();
      expect(statuses).toEqual(["SUBSCRIBED", "CHANNEL_ERROR", "SUBSCRIBED"]);
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(mockInvoke).toHaveBeenLastCalledWith("announcement-signals", {
        topscoreToken: "fake-token",
        afterId: 5,
        limit: 100,
      });

      unsubscribe();
    });

    it("is a no-op when the API is not configured", () => {
      mockConfigured = false;
      const unsubscribe = subscribeToAnnouncements(jest.fn());
      jest.advanceTimersByTime(SIGNAL_POLL_INTERVAL_MS * 2);
      unsubscribe();
      expect(mockInvoke).not.toHaveBeenCalled();
    });

    it("shares one poller per signed-in user and remembers the cursor across resubscribes", async () => {
      const sharedUser = "shared-user-1";
      mockInvoke.mockResolvedValueOnce({ data: { data: [], latestId: 10 }, error: null });
      const onChangeA = jest.fn();
      const onChangeB = jest.fn();
      const statusesA: string[] = [];
      const statusesB: string[] = [];

      const unsubscribeA = subscribeToAnnouncements(
        onChangeA,
        (status) => statusesA.push(status),
        sharedUser,
      );
      const unsubscribeB = subscribeToAnnouncements(
        onChangeB,
        (status) => statusesB.push(status),
        sharedUser,
      );
      await flushAsync();

      // Both subscribers share a single poller.
      expect(mockInvoke).toHaveBeenCalledTimes(1);
      expect(statusesA).toEqual(["SUBSCRIBED"]);
      expect(statusesB).toEqual(["SUBSCRIBED"]);

      mockInvoke.mockResolvedValueOnce({
        data: {
          data: [{ id: 11, announcement_id: "ann-1", kind: "created", created_at: "2026-12-06T12:00:00Z" }],
          latestId: 11,
        },
        error: null,
      });
      jest.advanceTimersByTime(SIGNAL_POLL_INTERVAL_MS);
      await flushAsync();
      expect(mockInvoke).toHaveBeenLastCalledWith("announcement-signals", {
        topscoreToken: "fake-token",
        afterId: 10,
        limit: 100,
      });
      expect(onChangeA).toHaveBeenCalledTimes(1);
      expect(onChangeB).toHaveBeenCalledTimes(1);

      // One subscriber leaving keeps the shared poller alive for the other.
      unsubscribeA();
      mockInvoke.mockResolvedValueOnce({ data: { data: [], latestId: 11 }, error: null });
      jest.advanceTimersByTime(SIGNAL_POLL_INTERVAL_MS);
      await flushAsync();
      expect(mockInvoke).toHaveBeenCalledTimes(3);
      expect(onChangeA).toHaveBeenCalledTimes(1);
      unsubscribeB();

      // Resubscribing catches up from the cached cursor instead of replaying
      // the baseline.
      mockInvoke.mockResolvedValueOnce({ data: { data: [], latestId: 11 }, error: null });
      const unsubscribeC = subscribeToAnnouncements(jest.fn(), undefined, sharedUser);
      await flushAsync();
      expect(mockInvoke).toHaveBeenLastCalledWith("announcement-signals", {
        topscoreToken: "fake-token",
        afterId: 11,
        limit: 100,
      });
      unsubscribeC();
    });

    it("backs off exponentially on repeated failures and resets after success", async () => {
      const backoffUser = "backoff-user-1";
      mockInvoke.mockResolvedValueOnce({ data: { data: [], latestId: 1 }, error: null });
      const statuses: string[] = [];
      const unsubscribe = subscribeToAnnouncements(
        jest.fn(),
        (status) => statuses.push(status),
        backoffUser,
      );
      await flushAsync();
      expect(statuses).toEqual(["SUBSCRIBED"]);

      // First failed poll after 15s schedules the next attempt 30s later.
      mockInvoke.mockResolvedValueOnce({ data: null, error: new Error("offline") });
      jest.advanceTimersByTime(SIGNAL_POLL_INTERVAL_MS);
      await flushAsync();
      expect(mockInvoke).toHaveBeenCalledTimes(2);
      expect(statuses).toEqual(["SUBSCRIBED", "CHANNEL_ERROR"]);

      jest.advanceTimersByTime(SIGNAL_POLL_INTERVAL_MS * 2 - 1);
      await flushAsync();
      expect(mockInvoke).toHaveBeenCalledTimes(2);

      // Second failure schedules 60s (4x interval); duplicate status is not
      // reported again.
      mockInvoke.mockResolvedValueOnce({ data: null, error: new Error("offline") });
      jest.advanceTimersByTime(1);
      await flushAsync();
      expect(mockInvoke).toHaveBeenCalledTimes(3);
      expect(statuses).toEqual(["SUBSCRIBED", "CHANNEL_ERROR"]);

      jest.advanceTimersByTime(SIGNAL_POLL_INTERVAL_MS * 4 - 1);
      await flushAsync();
      expect(mockInvoke).toHaveBeenCalledTimes(3);

      mockInvoke.mockResolvedValueOnce({ data: { data: [], latestId: 1 }, error: null });
      jest.advanceTimersByTime(1);
      await flushAsync();
      expect(mockInvoke).toHaveBeenCalledTimes(4);
      expect(statuses).toEqual(["SUBSCRIBED", "CHANNEL_ERROR", "SUBSCRIBED"]);

      // Recovery resets the delay to the normal poll interval.
      mockInvoke.mockResolvedValueOnce({ data: { data: [], latestId: 1 }, error: null });
      jest.advanceTimersByTime(SIGNAL_POLL_INTERVAL_MS);
      await flushAsync();
      expect(mockInvoke).toHaveBeenCalledTimes(5);
      unsubscribe();
    });

    it("pauses while backgrounded and catches up on foreground", async () => {
      const stateListeners = new Set<(state: string) => void>();
      let currentState = "background";
      const originalStateDescriptor = Object.getOwnPropertyDescriptor(AppState, "currentState");
      const addListenerSpy = jest
        .spyOn(AppState, "addEventListener")
        .mockImplementation(((type: string, handler: (state: string) => void) => {
          if (type === "change") stateListeners.add(handler);
          return {
            remove: () => {
              stateListeners.delete(handler);
            },
          };
        }) as unknown as typeof AppState.addEventListener);
      Object.defineProperty(AppState, "currentState", {
        configurable: true,
        get: () => currentState,
      });
      const emitState = (next: string) => {
        currentState = next;
        for (const listener of [...stateListeners]) listener(next);
      };

      try {
        const appStateUser = "appstate-user-1";
        const unsubscribe = subscribeToAnnouncements(jest.fn(), undefined, appStateUser);
        await flushAsync();
        expect(mockInvoke).not.toHaveBeenCalled();

        mockInvoke.mockResolvedValueOnce({ data: { data: [], latestId: 7 }, error: null });
        emitState("active");
        jest.advanceTimersByTime(1);
        await flushAsync();
        expect(mockInvoke).toHaveBeenCalledTimes(1);
        expect(mockInvoke).toHaveBeenLastCalledWith("announcement-signals", {
          topscoreToken: "fake-token",
          limit: 100,
        });

        emitState("background");
        jest.advanceTimersByTime(SIGNAL_POLL_INTERVAL_MS * 4);
        await flushAsync();
        expect(mockInvoke).toHaveBeenCalledTimes(1);

        mockInvoke.mockResolvedValueOnce({ data: { data: [], latestId: 7 }, error: null });
        emitState("active");
        jest.advanceTimersByTime(1);
        await flushAsync();
        expect(mockInvoke).toHaveBeenCalledTimes(2);
        expect(mockInvoke).toHaveBeenLastCalledWith("announcement-signals", {
          topscoreToken: "fake-token",
          afterId: 7,
          limit: 100,
        });

        unsubscribe();
        expect(stateListeners.size).toBe(0);
      } finally {
        addListenerSpy.mockRestore();
        if (originalStateDescriptor) {
          Object.defineProperty(AppState, "currentState", originalStateDescriptor);
        }
        jest.advanceTimersByTime(SIGNAL_POLL_INTERVAL_MS * 4);
        await flushAsync();
      }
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

      const [name, body] = mockInvoke.mock.calls[0];
      expect(name).toBe("create-announcement");
      expect(body).toMatchObject({
        topscoreToken: "fake-token",
        targetType: "league",
        targetId: "e1",
        title: "Week 1",
        isUrgent: true,
      });
      expect(body.content).not.toContain("<script>");
    });

    it("returns false when the route returns an error", async () => {
      mockInvoke.mockResolvedValueOnce({ data: null, error: new Error("nope") });

      await expect(createAnnouncement(payload)).resolves.toBe(false);
    });
  });
});
