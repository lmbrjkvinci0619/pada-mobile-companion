import AsyncStorage from "@react-native-async-storage/async-storage";
import { supabase, isSupabaseConfigured } from "./supabase";
import type { Announcement, AnnouncementTargetType, AnnouncementType, FetchAnnouncementsResult, FetchAnnouncementsOptions, NotificationPreferences, Team, TeamRole } from "@/types";
import { getValidAccessToken } from "./auth";
import { fetchTeams } from "./api/teams";
import { fetchPersonEvents } from "./api/events";
import { sanitizeString, sanitizeAnnouncementContent } from "@/lib/validation";
import { normalizeTeamRole } from "@/lib/roles";

const HIDDEN_ANNOUNCEMENTS_KEY = "hidden_announcements";
const READ_ANNOUNCEMENTS_PREFIX = "read_announcements_";

function isSafeFilterValue(value: string): boolean {
  return typeof value === "string" && /^[A-Za-z0-9_\-:.]+$/.test(value);
}

/**
 * Team roles for a person, keyed by TopScore team id.
 *
 * TopScore returns no role on `/api/persons/me`, `/api/teams`, or
 * `/api/teams/show`; registration roles are only readable through
 * `/api/registrations`, which is coordinator/admin-only. The app therefore
 * mirrors team membership in Supabase (`team_members`), which is the only
 * role source a regular user can read. The `create-announcement` function
 * still re-checks membership server-side.
 */
export async function fetchMyTeamRoles(userId: string): Promise<Record<string, TeamRole>> {
  if (!userId || !isSupabaseConfigured()) return {};

  const { data, error } = await supabase
    .from("team_members")
    .select("role, teams!inner(topscore_id)")
    .eq("topscore_person_id", userId);

  if (error || !Array.isArray(data)) return {};

  const roles: Record<string, TeamRole> = {};
  for (const row of data) {
    const related = (row as { teams?: unknown }).teams;
    const team = Array.isArray(related) ? related[0] : related;
    const topscoreId = (team as { topscore_id?: unknown } | null | undefined)?.topscore_id;
    const role = normalizeTeamRole((row as { role?: unknown }).role);
    if (typeof topscoreId === "string" && topscoreId.length > 0 && role) {
      roles[topscoreId] = role;
    }
  }
  return roles;
}

/** Merges Supabase membership roles into teams that arrived without one. */
export function withTeamRoles(teams: Team[], roles: Record<string, TeamRole>): Team[] {
  if (Object.keys(roles).length === 0) return teams;
  return teams.map((team) => {
    const role = roles[team.id];
    if (!role || team.myMembership) return team;
    return { ...team, myMembership: { role } };
  });
}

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

export async function fetchAnnouncementsByPageFromList(
  source: Announcement[],
  hiddenIds: Set<string>,
  userId: string,
  options?: Partial<FetchAnnouncementsOptions>
): Promise<FetchAnnouncementsResult<Announcement>> {
  const limit = clampLimit(options?.limit ?? FETCH_ANNOUNCEMENTS_PAGE_SIZE);
  const offset = Math.max(0, options?.offset ?? 0);

  const visible = source.filter((a) => !hiddenIds.has(a.id));
  const page = visible.slice(offset, offset + limit).map((ann) => ({
    ...ann,
    isRead: ann.isRead ?? false,
    isHidden: hiddenIds.has(ann.id),
  }));

  const nextOffset = offset + limit;
  return {
    data: page,
    pagination: {
      total: visible.length,
      limit,
      offset,
      hasMore: nextOffset < visible.length,
      nextOffset,
    },
  };
}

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

  const [{ data: memberData }, padaTeamsResult, padaEventsResult] = await Promise.all([
    supabase
      .from("team_members")
      .select("team_id, teams!inner(id, topscore_id)")
      .eq("topscore_person_id", userId),
    fetchTeams({ personId: userId, perPage: 100 }).catch(() => ({ data: [] })),
    fetchPersonEvents(userId, { start: "all", orderBy: "date_desc", perPage: 100 }).catch(() => []),
  ]);

  const teamIdSet = new Set<string>();
  const divisionSet = new Set<string>();
  const eventIdSet = new Set<string>(["pada-global"]);

  if (Array.isArray(memberData)) {
    for (const m of memberData) {
      if (
        m?.team_id != null &&
        m?.teams &&
        typeof m.teams === "object" &&
        "topscore_id" in m.teams
      ) {
        const topscoreId = (m.teams as { topscore_id?: unknown }).topscore_id;
        if (typeof topscoreId === "string" && topscoreId.length > 0) {
          teamIdSet.add(topscoreId);
        }
      }
    }
  }
  for (const team of padaTeamsResult.data) {
    if (team.id) teamIdSet.add(team.id);
    if (team.division) divisionSet.add(team.division);
  }
  for (const ev of padaEventsResult) {
    if (ev.id) eventIdSet.add(ev.id);
    for (const division of ev.divisions ?? (ev.division ? [ev.division] : [])) {
      divisionSet.add(division);
    }
  }

  const safeTeamIds = Array.from(teamIdSet).filter((id) => isSafeFilterValue(id));
  const safeEventIds = Array.from(eventIdSet).filter((id) => isSafeFilterValue(id));
  const safeDivisions = Array.from(divisionSet).filter((id) => isSafeFilterValue(id));

  const expiryOpen = "expires_at.is.null";
  const expiryActive = "expires_at.gt.now()";
  const expiryEither = `or(${expiryOpen},${expiryActive})`;

  const audienceFilters: string[] = [
    `and(${expiryEither},target_type.eq.league,target_id.in.(${safeEventIds.map((id) => `"${id}"`).join(",")}))`,
  ];
  if (isSafeFilterValue(userId)) {
    audienceFilters.push(`and(${expiryEither},author_id.eq."${userId}")`);
  }
  if (safeDivisions.length > 0) {
    const joinedDivs = safeDivisions.map((id) => `"${id}"`).join(",");
    audienceFilters.push(
      `and(${expiryEither},target_type.eq.division,target_id.in.(${joinedDivs}))`
    );
  }
  if (safeTeamIds.length > 0) {
    const joined = safeTeamIds.map((id) => `"${id}"`).join(",");
    audienceFilters.push(
      `and(${expiryEither},target_type.eq.team,target_id.in.(${joined}))`
    );
  }
  const audienceFilter = audienceFilters.join(",");

  const end = offset + limit - 1;

  const { data, error, count } = await supabase
    .from("announcements")
    .select("*", { count: "exact" })
    .or(audienceFilter)
    .order("created_at", { ascending: false })
    .range(offset, end);

  if (error) {
    // Surface the failure — an empty list must mean "nothing to show", not "we failed".
    if (__DEV__) console.error("Error fetching announcements:", error.message);
    throw new Error("Failed to load announcements");
  }

  const rows = data ?? [];
  const fetched = rows.length;

  const announcements: Announcement[] = rows
    .filter((ann) => !hiddenIds.has(ann.id))
    .map((ann) => ({
      id: ann.id,
      authorId: ann.author_id,
      authorName: ann.author_name,
      authorRole: ann.author_role as Announcement["authorRole"],
      announcementType: ann.announcement_type as AnnouncementType,
      targetType: ann.target_type as Announcement["targetType"],
      targetId: ann.target_id,
      title: ann.title,
      content: ann.content,
      isUrgent: ann.is_urgent,
      isRead: localReadIds.has(ann.id),
      isHidden: hiddenIds.has(ann.id),
      createdAt: ann.created_at,
      expiresAt: ann.expires_at,
    }));

  const total = typeof count === "number" ? count : offset + fetched;
  const nextOffset = offset + fetched;
  return {
    data: announcements,
    pagination: {
      total,
      limit,
      offset,
      hasMore: nextOffset < total,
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
      { event: "*", schema: "public", table: "announcements" },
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

  const [{ data, error }, localReadIds] = await Promise.all([
    supabase
      .from("announcements")
      .select("*")
      .eq("id", id)
      .single(),
    userId ? getLocalReadAnnouncementIds(userId) : Promise.resolve(new Set<string>()),
  ]);

  if (error || !data) return null;

  const isRead = userId ? localReadIds.has(data.id) : false;

  return {
    id: data.id,
    title: data.title,
    content: data.content,
    authorId: data.author_id,
    authorName: data.author_name,
    authorRole: data.author_role as Announcement["authorRole"],
    announcementType: data.announcement_type as AnnouncementType,
    targetType: data.target_type as Announcement["targetType"],
    targetId: data.target_id,
    isUrgent: data.is_urgent,
    isRead,
    createdAt: data.created_at,
    expiresAt: data.expires_at,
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