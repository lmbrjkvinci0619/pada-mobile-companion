import AsyncStorage from "@react-native-async-storage/async-storage";
import { supabase, isSupabaseConfigured } from "./supabase";
import type { Announcement, AnnouncementTargetType, AnnouncementType, FetchAnnouncementsResult, FetchAnnouncementsOptions, NotificationPreferences } from "@/types";
import { getValidAccessToken } from "./auth";
import { sanitizeString, sanitizeAnnouncementContent, htmlToPlainText } from "@/lib/validation";

const HIDDEN_ANNOUNCEMENTS_KEY = "hidden_announcements";
const READ_ANNOUNCEMENTS_PREFIX = "read_announcements_";

async function getLocalReadAnnouncementIds(userId: string): Promise<Set<string>> {
  try {
    const stored = await AsyncStorage.getItem(`${READ_ANNOUNCEMENTS_PREFIX}${userId}`);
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
    await AsyncStorage.setItem(`${READ_ANNOUNCEMENTS_PREFIX}${userId}`, JSON.stringify([...readIds].slice(-500)));
  } catch {
    // ignore local read cache errors
  }
}

async function getHiddenAnnouncementIds(): Promise<Set<string>> {
  try {
    const stored = await AsyncStorage.getItem(HIDDEN_ANNOUNCEMENTS_KEY);
    if (stored) {
      return new Set(JSON.parse(stored) as string[]);
    }
  } catch (err) {
    if (__DEV__) console.error("Failed to get hidden announcement IDs:", err);
  }
  return new Set();
}

async function saveHiddenAnnouncementIds(ids: Set<string>): Promise<void> {
  try {
    await AsyncStorage.setItem(HIDDEN_ANNOUNCEMENTS_KEY, JSON.stringify([...ids].slice(-500)));
  } catch (err) {
    if (__DEV__) console.error("Failed to save hidden announcement IDs:", err);
  }
}

export async function hideAnnouncement(announcementId: string): Promise<void> {
  const hidden = await getHiddenAnnouncementIds();
  hidden.add(announcementId);
  await saveHiddenAnnouncementIds(hidden);
}

export async function unhideAnnouncement(announcementId: string): Promise<void> {
  const hidden = await getHiddenAnnouncementIds();
  hidden.delete(announcementId);
  await saveHiddenAnnouncementIds(hidden);
}

export async function isAnnouncementHidden(announcementId: string): Promise<boolean> {
  const hidden = await getHiddenAnnouncementIds();
  return hidden.has(announcementId);
}

export async function getHiddenAnnouncementCount(): Promise<number> {
  const hidden = await getHiddenAnnouncementIds();
  return hidden.size;
}

export async function clearHiddenAnnouncements(): Promise<void> {
  await AsyncStorage.removeItem(HIDDEN_ANNOUNCEMENTS_KEY);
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
  hiddenIds: Set<string>,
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
    isHidden: hiddenIds.has(row.id),
    createdAt: row.created_at,
    expiresAt: row.expires_at ?? undefined,
  };
}

/**
 * The announcement feed.
 *
 * Reads go through `list-announcements`, which resolves the caller's audience
 * from their TopScore token. The announcements table is not readable with the
 * anon key (see supabase/schema.sql), so this is the only path.
 */
export async function fetchAnnouncements(
  userId: string,
  options?: Partial<FetchAnnouncementsOptions>
): Promise<FetchAnnouncementsResult<Announcement>> {
  const limit = clampLimit(options?.limit ?? FETCH_ANNOUNCEMENTS_PAGE_SIZE);
  const offset = Math.max(0, options?.offset ?? 0);

  if (!isSupabaseConfigured()) {
    return {
      data: [],
      pagination: { total: 0, limit, offset, hasMore: false, nextOffset: offset },
    };
  }

  const [hiddenIds, localReadIds] = await Promise.all([
    getHiddenAnnouncementIds(),
    getLocalReadAnnouncementIds(userId),
  ]);

  const token = await getValidAccessToken();
  if (!token) {
    throw new Error("Failed to load announcements");
  }

  const { data, error } = await supabase.functions.invoke("list-announcements", {
    body: { topscoreToken: token, action: "list", limit, offset },
  });

  if (error) {
    if (__DEV__) console.error("Error fetching announcements:", error.message);
    throw new Error("Failed to load announcements");
  }

  const payload = data as {
    data?: AnnouncementRow[];
    pagination?: { total?: number; hasMore?: boolean; nextOffset?: number };
  } | null;
  const rows = Array.isArray(payload?.data) ? payload.data : [];
  const announcements = rows
    .filter((ann) => !hiddenIds.has(ann.id))
    .map((ann) => mapAnnouncementRow(ann, localReadIds, hiddenIds));

  const total = typeof payload?.pagination?.total === "number"
    ? payload.pagination.total
    : offset + rows.length;
  const nextOffset = offset + rows.length;
  return {
    data: announcements,
    pagination: {
      total,
      limit,
      offset,
      hasMore: payload?.pagination?.hasMore ?? nextOffset < total,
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

  if (!isSupabaseConfigured()) return;

  // INSERT-only policy on announcement_reads; ignoreDuplicates keeps this
  // working for repeats and for databases where the row already exists.
  const { error } = await supabase
    .from("announcement_reads")
    .upsert(
      { announcement_id: announcementId, user_id: userId },
      { onConflict: "announcement_id,user_id", ignoreDuplicates: true }
    );

  if (error) {
    if (__DEV__) console.warn("Unable to sync read receipt to Supabase:", error.message);
  }
}

let announcementsChannelCounter = 0;

export function subscribeToAnnouncements(onChange: () => void): () => void {
  if (!isSupabaseConfigured()) return () => {};

  // Each subscriber gets its own topic: supabase.channel() returns the *existing*
  // channel when the topic already exists, so reusing one topic means the second
  // caller registers `.on()` after `.subscribe()` and realtime-js throws.
  const channel = supabase
    .channel(`announcements-realtime-${++announcementsChannelCounter}`)
    .on(
      "postgres_changes",
      { event: "INSERT", schema: "public", table: "announcement_signals" },
      () => {
        onChange();
      }
    )
    .subscribe();

  return () => {
    void supabase.removeChannel(channel);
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
    const { error } = await supabase.functions.invoke("create-announcement", {
      body: {
        topscoreToken: token,
        targetType: payload.targetType,
        targetId: payload.targetId,
        title: sanitizeString(payload.title),
        content: sanitizeAnnouncementContent(payload.content),
        isUrgent: payload.isUrgent,
        announcementType: payload.announcementType || "league_longterm",
        expiresAt: payload.expiresAt || null,
      },
    });

    if (error) {
      if (__DEV__) console.error("Error creating announcement via edge function:", error);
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
  if (!isSupabaseConfigured()) return false;
  const token = await getValidAccessToken();
  if (!token) return false;

  try {
    const { error } = await supabase.functions.invoke("manage-announcement", {
      body: {
        topscoreToken: token,
        announcementId,
        action,
        isUrgent,
      },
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
  if (!isSupabaseConfigured()) return null;

  const token = await getValidAccessToken();
  if (!token) return null;

  const [{ data, error }, localReadIds] = await Promise.all([
    supabase.functions.invoke("list-announcements", {
      body: { topscoreToken: token, action: "get", id },
    }),
    userId ? getLocalReadAnnouncementIds(userId) : Promise.resolve(new Set<string>()),
  ]);

  if (error) {
    if (__DEV__) console.warn("Unable to load announcement:", error.message);
    return null;
  }

  const row = (data as { data?: AnnouncementRow | null } | null)?.data;
  if (!row) return null;

  // Expired announcements are still returned to their audience so a push deep
  // link renders with the "expired" banner instead of a 404.
  const isRead = userId ? localReadIds.has(row.id) : false;
  return {
    ...mapAnnouncementRow(row, localReadIds, new Set<string>()),
    isRead,
  };
}

export async function syncUserPreferences(
  userId: string,
  preferences: Partial<NotificationPreferences>
): Promise<boolean> {
  // Delegates to the shared preferences service, which routes through the
  // `user-preferences` edge function (direct table writes are RLS-blocked).
  const { saveUserPreferences } = await import("./preferences");
  return saveUserPreferences(userId, preferences);
}

type PushTokenAction = "register" | "unregister" | "unregister_all";

// Push tokens are written exclusively via the register-push-token edge function
// (direct table writes are blocked by RLS).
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
  const { error } = await supabase.functions.invoke("register-push-token", {
    body: { ...body, topscore_token: token },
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
  if (!isSupabaseConfigured()) return false;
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
  if (!isSupabaseConfigured()) return false;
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
  if (!isSupabaseConfigured()) return false;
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