import { storage } from "@/lib/storage";
import { AppState } from "react-native";
import { invokeEdge, isApiConfigured } from "@/lib/edge";
import type { Announcement, AnnouncementTargetType, AnnouncementType, FetchAnnouncementsResult, FetchAnnouncementsOptions, NotificationPreferences } from "@/types";
import { getValidAccessToken } from "./auth";
import { sanitizeString, sanitizeAnnouncementContent, htmlToPlainText } from "@/lib/validation";

const READ_ANNOUNCEMENTS_PREFIX = "read_announcements_";

/** How often subscribed clients poll the content-free `announcement-signals` cursor. */
export const SIGNAL_POLL_INTERVAL_MS = 15_000;
/** Upper bound for exponential backoff after consecutive poll failures. */
export const SIGNAL_POLL_MAX_BACKOFF_MS = 5 * 60_000;
const SIGNAL_POLL_LIMIT = 100;
const SIGNAL_CURSOR_CACHE_LIMIT = 50;

async function getLocalReadAnnouncementIds(userId: string): Promise<Set<string>> {
  try {
    const stored = await storage.getItem(`${READ_ANNOUNCEMENTS_PREFIX}${userId}`);
    if (stored) {
      return new Set(JSON.parse(stored) as string[]);
    }
  } catch {
    // ignore local read cache errors
  }
  return new Set();
}

async function saveLocalReadAnnouncementId(announcementId: string, userId: string): Promise<void> {
  try {
    const readIds = await getLocalReadAnnouncementIds(userId);
    if (readIds.has(announcementId)) return;
    readIds.add(announcementId);
    await storage.setItem(`${READ_ANNOUNCEMENTS_PREFIX}${userId}`, JSON.stringify([...readIds].slice(-500)));
  } catch {
    // ignore local read cache errors
  }
}

export const FETCH_ANNOUNCEMENTS_PAGE_SIZE = 50;

interface AnnouncementRow {
  id: string;
  author_id: string;
  author_name: string;
  author_role: string;
  announcement_type: string;
  target_type: string;
  target_id: string;
  title: string;
  content: string;
  is_urgent: boolean;
  created_at: string;
  expires_at?: string | null;
}

function mapAnnouncementRow(
  row: AnnouncementRow,
  localReadIds: Set<string>,
): Announcement {
  return {
    id: row.id,
    authorId: row.author_id,
    authorName: row.author_name,
    authorRole: row.author_role as Announcement["authorRole"],
    announcementType: row.announcement_type as AnnouncementType,
    targetType: row.target_type as Announcement["targetType"],
    targetId: row.target_id,
    title: htmlToPlainText(row.title),
    content: htmlToPlainText(row.content),
    isUrgent: row.is_urgent === true,
    isRead: localReadIds.has(row.id),
    createdAt: row.created_at,
    expiresAt: row.expires_at ?? undefined,
  };
}

/**
 * The announcement feed.
 *
 * Reads go through the Worker's `list-announcements` route, which resolves the
 * caller's audience from their TopScore token. The `announcements` table is
 * never exposed directly to clients, so this is the only path.
 */
export async function fetchAnnouncements(
  userId: string,
  options?: Partial<FetchAnnouncementsOptions>
): Promise<FetchAnnouncementsResult<Announcement>> {
  const limit = clampLimit(options?.limit ?? FETCH_ANNOUNCEMENTS_PAGE_SIZE);
  const offset = Math.max(0, options?.offset ?? 0);

  if (!isApiConfigured()) {
    return {
      data: [],
      pagination: { total: 0, limit, offset, hasMore: false, nextOffset: offset },
    };
  }

  const localReadIds = await getLocalReadAnnouncementIds(userId);

  const token = await getValidAccessToken();
  if (!token) {
    throw new Error("Failed to load announcements");
  }

  const { data, error } = await invokeEdge<{
    data?: AnnouncementRow[];
    pagination?: { total?: number; hasMore?: boolean; nextOffset?: number };
  }>("list-announcements", {
    topscoreToken: token,
    action: "list",
    limit,
    offset,
  });

  if (error) {
    if (__DEV__) console.error("Error fetching announcements:", error.message);
    throw new Error("Failed to load announcements");
  }

  const rows = Array.isArray(data?.data) ? data.data : [];
  const announcements = rows.map((ann) => mapAnnouncementRow(ann, localReadIds));

  const total = typeof data?.pagination?.total === "number"
    ? data.pagination.total
    : offset + rows.length;
  const nextOffset = offset + rows.length;
  return {
    data: announcements,
    pagination: {
      total,
      limit,
      offset,
      hasMore: data?.pagination?.hasMore ?? nextOffset < total,
      nextOffset,
    },
  };
}

function clampLimit(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return FETCH_ANNOUNCEMENTS_PAGE_SIZE;
  return Math.min(Math.floor(value), 100);
}

export async function markAnnouncementAsRead(announcementId: string, userId: string): Promise<void> {
  await saveLocalReadAnnouncementId(announcementId, userId);

  if (!isApiConfigured()) return;

  try {
    const token = await getValidAccessToken();
    if (!token) return;
    // `announcement-reads` is INSERT OR IGNORE server-side, so repeats are safe.
    const { error } = await invokeEdge("announcement-reads", {
      topscoreToken: token,
      announcementId,
    });
    if (error && __DEV__) {
      console.warn("Unable to sync read receipt:", error.message);
    }
  } catch (err) {
    if (__DEV__) console.warn("Unable to sync read receipt:", err);
  }
}

interface AnnouncementSignalRow {
  id: number;
  announcement_id: string | null;
  kind: string;
  created_at: string;
}

interface AnnouncementSignalsPayload {
  data?: AnnouncementSignalRow[];
  latestId?: number;
  error?: string;
}

interface SignalSubscriber {
  onChange: () => void;
  onStatusChange?: (status: string) => void;
  lastStatus: string | null;
}

interface SignalChannel {
  key: string;
  userId: string | null;
  subscribers: Set<SignalSubscriber>;
  cursor: number | null;
  inFlight: boolean;
  stopped: boolean;
  failures: number;
  timer: ReturnType<typeof setTimeout> | null;
  appStateSubscription: { remove: () => void } | null;
}

// One shared poller per signed-in user so multiple subscribers (tabs layout,
// screens, etc.) never create parallel polling loops. Anonymous subscribers
// get a private channel.
const signalChannels = new Map<string, SignalChannel>();
// Remember the last cursor per user across unsubscribe/resubscribe so a remount
// catches up instead of replaying the baseline.
const signalCursorCache = new Map<string, number>();
let anonymousChannelCounter = 0;

function isAppActive(): boolean {
  const state = AppState.currentState;
  // Treat unknown/null startup states as active; only pause when the OS has
  // explicitly put the app in the background or an inactive transition.
  return state !== "background" && state !== "inactive";
}

function rememberSignalCursor(userId: string, cursor: number): void {
  if (signalCursorCache.has(userId)) signalCursorCache.delete(userId);
  signalCursorCache.set(userId, cursor);
  while (signalCursorCache.size > SIGNAL_CURSOR_CACHE_LIMIT) {
    const oldest = signalCursorCache.keys().next().value;
    if (oldest === undefined) break;
    signalCursorCache.delete(oldest);
  }
}

function reportSignalStatus(channel: SignalChannel, status: string): void {
  for (const subscriber of channel.subscribers) {
    if (subscriber.lastStatus === status) continue;
    subscriber.lastStatus = status;
    try {
      subscriber.onStatusChange?.(status);
    } catch (err) {
      if (__DEV__) console.warn("Signal status listener failed:", err);
    }
  }
}

function clearSignalTimer(channel: SignalChannel): void {
  if (channel.timer !== null) {
    clearTimeout(channel.timer);
    channel.timer = null;
  }
}

function scheduleSignalPoll(channel: SignalChannel, delayMs: number): void {
  clearSignalTimer(channel);
  if (channel.stopped || channel.subscribers.size === 0) return;
  if (!isAppActive()) return;
  channel.timer = setTimeout(() => {
    channel.timer = null;
    void pollSignalChannel(channel);
  }, Math.max(0, delayMs));
}

function stopSignalChannel(channel: SignalChannel): void {
  if (channel.stopped) return;
  channel.stopped = true;
  clearSignalTimer(channel);
  channel.appStateSubscription?.remove();
  channel.appStateSubscription = null;
  if (channel.userId && channel.cursor !== null) {
    rememberSignalCursor(channel.userId, channel.cursor);
  }
  if (signalChannels.get(channel.key) === channel) {
    signalChannels.delete(channel.key);
  }
}

async function pollSignalChannel(channel: SignalChannel): Promise<void> {
  if (channel.stopped || channel.inFlight || channel.subscribers.size === 0) return;
  if (!isAppActive()) return;
  channel.inFlight = true;

  let nextDelay = SIGNAL_POLL_INTERVAL_MS;
  try {
    const token = await getValidAccessToken();
    if (channel.stopped) return;
    if (!token) {
      reportSignalStatus(channel, "CLOSED");
      return;
    }

    const body: Record<string, unknown> = {
      topscoreToken: token,
      limit: SIGNAL_POLL_LIMIT,
    };
    if (channel.cursor !== null) body.afterId = channel.cursor;

    const { data, error } = await invokeEdge<AnnouncementSignalsPayload>("announcement-signals", body);
    if (channel.stopped) return;

    if (error || !data || data.error) {
      channel.failures += 1;
      reportSignalStatus(channel, "CHANNEL_ERROR");
      nextDelay = Math.min(
        SIGNAL_POLL_INTERVAL_MS * 2 ** Math.min(channel.failures, 10),
        SIGNAL_POLL_MAX_BACKOFF_MS,
      );
      return;
    }

    channel.failures = 0;
    const latestId =
      typeof data.latestId === "number" && Number.isFinite(data.latestId)
        ? Math.floor(data.latestId)
        : null;
    const rows = Array.isArray(data.data) ? data.data : [];

    if (channel.cursor === null) {
      channel.cursor = latestId ?? 0;
    } else {
      let nextCursor = channel.cursor;
      if (rows.length > 0) {
        for (const row of rows) {
          if (typeof row.id === "number" && row.id > nextCursor) nextCursor = row.id;
        }
      }
      if (latestId !== null && latestId > nextCursor) nextCursor = latestId;
      channel.cursor = nextCursor;
      if (rows.length > 0) {
        for (const subscriber of channel.subscribers) {
          try {
            subscriber.onChange();
          } catch (err) {
            if (__DEV__) console.warn("Signal change listener failed:", err);
          }
        }
      }
    }
    if (channel.userId) rememberSignalCursor(channel.userId, channel.cursor);

    reportSignalStatus(channel, "SUBSCRIBED");
  } finally {
    channel.inFlight = false;
    if (!channel.stopped) {
      // If the app went to background while the request was in flight, leave
      // the timer cleared; the AppState listener resumes on foreground.
      scheduleSignalPoll(channel, nextDelay);
    }
  }
}

/**
 * Subscribes to announcement changes by polling the content-free
 * `announcement-signals` cursor route (Phase 5a: no realtime sockets).
 *
 * The first poll establishes the cursor at the current head so historical
 * signals are not replayed. Later polls fetch rows with `id > cursor` and call
 * `onChange` when anything changed; callers refetch `list-announcements`.
 * Status values mirror the old realtime channel vocabulary (`SUBSCRIBED`,
 * `CHANNEL_ERROR`, `CLOSED`) so existing hooks keep working.
 *
 * When `userId` is provided all subscribers for that user share one poller
 * and its cached cursor. Failed polls back off exponentially (capped at
 * SIGNAL_POLL_MAX_BACKOFF_MS) and polling pauses while the app is not active.
 */
export function subscribeToAnnouncements(
  onChange: () => void,
  onStatusChange?: (status: string) => void,
  userId?: string,
): () => void {
  if (!isApiConfigured()) return () => {};

  const key = userId ? `user:${userId}` : `anon:${++anonymousChannelCounter}`;
  let channel = signalChannels.get(key);
  if (!channel) {
    channel = {
      key,
      userId: userId ?? null,
      subscribers: new Set(),
      cursor: userId && signalCursorCache.has(userId) ? (signalCursorCache.get(userId) ?? null) : null,
      inFlight: false,
      stopped: false,
      failures: 0,
      timer: null,
      appStateSubscription: null,
    };
    signalChannels.set(key, channel);
    const watchedChannel = channel;
    watchedChannel.appStateSubscription = AppState.addEventListener("change", (nextState) => {
      if (watchedChannel.stopped) return;
      if (nextState === "active") {
        // Catch up right away when returning to the foreground.
        watchedChannel.failures = 0;
        if (!watchedChannel.inFlight) {
          scheduleSignalPoll(watchedChannel, 0);
        }
      } else {
        clearSignalTimer(watchedChannel);
      }
    });
  }

  const subscriber: SignalSubscriber = {
    onChange,
    onStatusChange,
    lastStatus: null,
  };
  channel.subscribers.add(subscriber);

  const activeChannel = channel;
  if (activeChannel.timer === null && !activeChannel.inFlight && isAppActive()) {
    // Poll immediately on first subscribe so the cursor is established without
    // an extra timer tick; subsequent polls are scheduled after each attempt.
    void pollSignalChannel(activeChannel);
  }

  let unsubscribed = false;
  return () => {
    if (unsubscribed) return;
    unsubscribed = true;
    activeChannel.subscribers.delete(subscriber);
    if (activeChannel.subscribers.size === 0) {
      stopSignalChannel(activeChannel);
    }
  };
}

export async function createAnnouncement(payload: {
  authorId: string;
  authorName: string;
  authorRole: string;
  targetType: AnnouncementTargetType;
  targetId: string;
  title: string;
  content: string;
  isUrgent: boolean;
  announcementType?: AnnouncementType;
  expiresAt?: string;
}): Promise<boolean> {
  const token = await getValidAccessToken();
  if (!token) return false;

  try {
    const { error } = await invokeEdge("create-announcement", {
      topscoreToken: token,
      targetType: payload.targetType,
      targetId: payload.targetId,
      title: sanitizeString(payload.title),
      content: sanitizeAnnouncementContent(payload.content),
      isUrgent: payload.isUrgent,
      announcementType: payload.announcementType || "league_longterm",
      expiresAt: payload.expiresAt || null,
    });

    if (error) {
      if (__DEV__) console.error("Error creating announcement via worker:", error);
      return false;
    }
    return true;
  } catch (err) {
    if (__DEV__) console.error("Unexpected error creating announcement:", err);
    return false;
  }
}

export async function manageAnnouncement(
  announcementId: string,
  action: "delete" | "expire" | "toggle_urgent",
  isUrgent?: boolean
): Promise<boolean> {
  if (!isApiConfigured()) return false;
  const token = await getValidAccessToken();
  if (!token) return false;

  try {
    const { error } = await invokeEdge("manage-announcement", {
      topscoreToken: token,
      announcementId,
      action,
      isUrgent,
    });
    if (error) {
      if (__DEV__) console.error("Error managing announcement:", error);
      return false;
    }
    return true;
  } catch (err) {
    if (__DEV__) console.error("Unexpected error managing announcement:", err);
    return false;
  }
}

export async function fetchAnnouncementById(
  id: string,
  userId?: string
): Promise<Announcement | null> {
  if (!isApiConfigured()) return null;

  const token = await getValidAccessToken();
  if (!token) return null;

  const [{ data, error }, localReadIds] = await Promise.all([
    invokeEdge<{ data?: AnnouncementRow | null }>("list-announcements", {
      topscoreToken: token,
      action: "get",
      id,
    }),
    userId ? getLocalReadAnnouncementIds(userId) : Promise.resolve(new Set<string>()),
  ]);

  if (error) {
    if (__DEV__) console.warn("Unable to load announcement:", error.message);
    return null;
  }

  const row = data?.data;
  if (!row) return null;

  // Expired announcements are still returned to their audience so a push deep
  // link renders with the "expired" banner instead of a 404.
  const isRead = userId ? localReadIds.has(row.id) : false;
  return {
    ...mapAnnouncementRow(row, localReadIds),
    isRead,
  };
}

export async function syncUserPreferences(
  userId: string,
  preferences: Partial<NotificationPreferences>
): Promise<boolean> {
  // Delegates to the shared preferences service, which routes through the
  // `user-preferences` Worker route.
  const { saveUserPreferences } = await import("./preferences");
  return saveUserPreferences(userId, preferences);
}

type PushTokenAction = "register" | "unregister" | "unregister_all";

// Push tokens are written exclusively via the `register-push-token` Worker
// route; the `user_push_tokens` table is never exposed directly.
async function invokeRegisterPushToken(body: {
  action: PushTokenAction;
  topscore_person_id: string;
  push_token?: string;
  device_id?: string;
  platform?: string;
}): Promise<boolean> {
  const token = await getValidAccessToken();
  if (!token) {
    if (__DEV__) console.warn("Cannot sync push token: no TopScore token available");
    return false;
  }
  const { error } = await invokeEdge("register-push-token", {
    ...body,
    topscore_token: token,
  });
  if (error) {
    if (__DEV__) console.error("Push token sync failed:", error);
    return false;
  }
  return true;
}

export async function registerPushToken(
  userId: string,
  pushToken: string,
  deviceId?: string,
  platform: string = "expo"
): Promise<boolean> {
  if (!isApiConfigured()) return false;
  try {
    return await invokeRegisterPushToken({
      action: "register",
      topscore_person_id: userId,
      push_token: pushToken,
      device_id: deviceId,
      platform,
    });
  } catch (err) {
    if (__DEV__) console.error("Unexpected error registering push token:", err);
    return false;
  }
}

export async function unregisterPushToken(userId: string, pushToken: string): Promise<boolean> {
  if (!isApiConfigured()) return false;
  try {
    return await invokeRegisterPushToken({
      action: "unregister",
      topscore_person_id: userId,
      push_token: pushToken,
    });
  } catch (err) {
    if (__DEV__) console.error("Unexpected error unregistering push token:", err);
    return false;
  }
}

export async function unregisterAllPushTokensForUser(userId: string): Promise<boolean> {
  if (!isApiConfigured()) return false;
  try {
    return await invokeRegisterPushToken({
      action: "unregister_all",
      topscore_person_id: userId,
    });
  } catch (err) {
    if (__DEV__) console.error("Unexpected error unregistering all push tokens:", err);
    return false;
  }
}
