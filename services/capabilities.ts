import { supabase, isSupabaseConfigured } from "./supabase";
import { getValidAccessToken, isAppScopedSession } from "./auth";
import { normalizeTeamRole } from "@/lib/roles";
import type { TeamRole, User } from "@/types";

export interface UserCapabilities {
  isOrgAdmin: boolean;
  isCoordinator: boolean;
  canEditSite: boolean;
  /** Team roles keyed by TopScore team id (only request them when needed). */
  teamRoles: Record<string, TeamRole>;
}

interface CapabilitiesResponse {
  is_org_admin?: unknown;
  is_coordinator?: unknown;
  can_edit_site?: unknown;
  team_roles?: Record<string, unknown>;
}

function parseCapabilities(raw: unknown): UserCapabilities | null {
  if (!raw || typeof raw !== "object") return null;
  const data = raw as CapabilitiesResponse;
  const teamRoles: Record<string, TeamRole> = {};
  if (data.team_roles && typeof data.team_roles === "object") {
    for (const [teamId, rawRole] of Object.entries(data.team_roles)) {
      const role = normalizeTeamRole(rawRole);
      if (teamId && role) teamRoles[teamId] = role as TeamRole;
    }
  }
  return {
    isOrgAdmin: data.is_org_admin === true,
    isCoordinator: data.is_coordinator === true,
    canEditSite: data.can_edit_site === true,
    teamRoles,
  };
}

/**
 * Server-derived capabilities for the signed-in person.
 *
 * TopScore does not expose role/permission names through its API, and the
 * client cannot read the service-role-only `app_roles` table. The
 * `user-capabilities` edge function is the single place that combines the
 * TopScore edit flags, the org-admin allowlist (self-seeded at login by
 * `sync-my-roles` or granted manually), and team roles (Supabase mirror,
 * also self-seeded for the caller at login).
 */
export async function fetchUserCapabilities(options?: {
  includeTeamRoles?: boolean;
}): Promise<UserCapabilities | null> {
  if (!isSupabaseConfigured()) return null;
  if (await isAppScopedSession()) return null;
  const token = await getValidAccessToken();
  if (!token) return null;

  try {
    const { data, error } = await supabase.functions.invoke("user-capabilities", {
      body: {
        topscoreToken: token,
        includeTeamRoles: options?.includeTeamRoles === true,
      },
    });
    if (error) {
      if (__DEV__) console.warn("Unable to load user capabilities:", error.message);
      return null;
    }
    return parseCapabilities(data);
  } catch (err) {
    if (__DEV__) console.warn("Unable to load user capabilities:", err);
    return null;
  }
}

/** Merge server-derived flags onto a profile fetched from TopScore. */
export async function applyCapabilitiesToUser(user: User): Promise<User> {
  // Self-seed first so a fresh login reflects current roles immediately.
  await syncMyRoles();
  const capabilities = await fetchUserCapabilities();
  if (!capabilities) return user;
  return {
    ...user,
    isAdmin: capabilities.isOrgAdmin || user.isAdmin,
    isCoordinator: capabilities.isCoordinator || user.isCoordinator,
  };
}

/**
 * Self-seed the caller's own rows in `team_members` / `app_roles` from their
 * own TopScore token (login-time role reconciliation). Safe to call on every
 * login: the edge function reads `/api/teams?person_id=me&registration_role=…`
 * with the caller's token and never touches other people's rows, and manual
 * `app_roles` grants are preserved. Best effort — failures only mean the
 * mirror stays stale until the next login.
 */
export async function syncMyRoles(): Promise<boolean> {
  if (!isSupabaseConfigured()) return false;
  if (await isAppScopedSession()) return false;
  const token = await getValidAccessToken();
  if (!token) return false;

  try {
    const { error } = await supabase.functions.invoke("sync-my-roles", {
      body: { topscoreToken: token },
    });
    if (error) {
      if (__DEV__) console.warn("Unable to sync my roles:", error.message);
      return false;
    }
    return true;
  } catch (err) {
    if (__DEV__) console.warn("Unable to sync my roles:", err);
    return false;
  }
}

/**
 * Refresh the Supabase `teams` / `team_members` mirror from TopScore
 * registrations. Only org admins and coordinators are allowed to do this
 * (their token can read `/api/registrations`); everyone else gets a 403 and
 * keeps using the existing mirror.
 */
export async function syncTeamMembers(maxEvents = 5): Promise<boolean> {
  if (!isSupabaseConfigured()) return false;
  if (await isAppScopedSession()) return false;
  const token = await getValidAccessToken();
  if (!token) return false;

  try {
    const { error } = await supabase.functions.invoke("sync-team-members", {
      body: { topscoreToken: token, maxEvents },
    });
    if (error) {
      if (__DEV__) console.warn("Unable to sync team members:", error.message);
      return false;
    }
    return true;
  } catch (err) {
    if (__DEV__) console.warn("Unable to sync team members:", err);
    return false;
  }
}

/**
 * Team roles resolved by the edge function. Used as a fallback when the
 * Supabase `team_members` mirror has no row for a team the user belongs to.
 *
 * Staff seed an empty mirror on first use so captains (who cannot read
 * registrations themselves) get working roles.
 */
export async function fetchResolvedTeamRoles(): Promise<Record<string, TeamRole>> {
  let capabilities = await fetchUserCapabilities({ includeTeamRoles: true });
  if (!capabilities) return {};

  if (
    Object.keys(capabilities.teamRoles).length === 0 &&
    (capabilities.isOrgAdmin || capabilities.isCoordinator)
  ) {
    const synced = await syncTeamMembers();
    if (synced) {
      capabilities = (await fetchUserCapabilities({ includeTeamRoles: true })) ?? capabilities;
    }
  }

  return capabilities.teamRoles;
}
