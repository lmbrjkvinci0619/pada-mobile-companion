import { invokeEdge, isApiConfigured } from "@/lib/edge";
import { getValidAccessToken, isAppScopedSession } from "./auth";
import { normalizeTeamRole } from "@/lib/roles";
import {
  isCapabilityFresh,
  loadCapabilitySnapshot,
  saveCapabilitySnapshot,
  type CapabilitySnapshot,
} from "./capabilityCache";
import type { TeamRole, User } from "@/types";

export {
  CAPABILITY_TTL_MS,
  clearCapabilitySnapshot,
  isCapabilityFresh,
  loadCapabilitySnapshot,
  saveCapabilitySnapshot,
  type CapabilitySnapshot,
} from "./capabilityCache";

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

interface MeBootstrapResponse {
  person?: unknown;
  capabilities?: CapabilitiesResponse;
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

function snapshotToCapabilities(snapshot: CapabilitySnapshot): UserCapabilities {
  return {
    isOrgAdmin: snapshot.isOrgAdmin,
    isCoordinator: snapshot.isCoordinator,
    canEditSite: snapshot.canEditSite,
    teamRoles: snapshot.teamRoles,
  };
}

function applyCapabilities(capabilities: UserCapabilities, user: User): User {
  return {
    ...user,
    isAdmin: capabilities.isOrgAdmin || user.isAdmin,
    isCoordinator: capabilities.isCoordinator || user.isCoordinator,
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
  if (!isApiConfigured()) return null;
  if (await isAppScopedSession()) return null;
  const token = await getValidAccessToken();
  if (!token) return null;

  const { data, error } = await invokeEdge<CapabilitiesResponse>("user-capabilities", {
    topscoreToken: token,
    includeTeamRoles: options?.includeTeamRoles === true,
  });
  if (error) {
    if (__DEV__) console.warn("Unable to load user capabilities:", error.message);
    return null;
  }
  return parseCapabilities(data);
}

/**
 * Consolidated identity/capabilities call (`me-bootstrap`). The edge function
 * skips the TopScore role probes when `role_sync_state` is within its 24 h
 * freshness window and runs them in parallel when it is not.
 */
async function fetchMeBootstrap(
  token: string,
  forceRoleSync = false,
): Promise<UserCapabilities | null> {
  const { data, error } = await invokeEdge<MeBootstrapResponse>("me-bootstrap", {
    topscoreToken: token,
    ...(forceRoleSync ? { forceRoleSync: true } : {}),
  });
  if (error || !data || typeof data !== "object") return null;
  return parseCapabilities(data.capabilities ?? data);
}

/**
 * Refresh capabilities + team roles for a user, using the AsyncStorage
 * snapshot within its TTL. Falls back to the legacy `sync-my-roles` +
 * `user-capabilities` pair if `me-bootstrap` is unavailable.
 */
export async function refreshCapabilitiesForUser(
  userId: string,
  options?: { force?: boolean; forceRoleSync?: boolean },
): Promise<UserCapabilities | null> {
  if (!isApiConfigured()) return null;
  if (await isAppScopedSession()) return null;

  if (!options?.force) {
    const cached = await loadCapabilitySnapshot(userId);
    if (cached && isCapabilityFresh(cached)) return snapshotToCapabilities(cached);
  }

  const token = await getValidAccessToken();
  if (!token) return null;

  let capabilities = await fetchMeBootstrap(token, options?.forceRoleSync === true);
  if (!capabilities) {
    await syncMyRoles();
    capabilities = await fetchUserCapabilities({ includeTeamRoles: true });
  }
  if (capabilities) {
    await saveCapabilitySnapshot(userId, { ...capabilities, syncedAt: Date.now() });
  }
  return capabilities;
}

/** Merge the cached snapshot (if any) onto a profile without any network call. */
export async function applyCachedCapabilitiesToUser(
  user: User,
): Promise<{ user: User; fresh: boolean }> {
  const snapshot = await loadCapabilitySnapshot(user.id);
  if (!snapshot) return { user, fresh: false };
  return { user: applyCapabilities(snapshotToCapabilities(snapshot), user), fresh: isCapabilityFresh(snapshot) };
}

/** Merge server-derived flags onto a profile fetched from TopScore. */
export async function applyCapabilitiesToUser(
  user: User,
  options?: { force?: boolean; forceRoleSync?: boolean },
): Promise<User> {
  const capabilities = await refreshCapabilitiesForUser(user.id, options);
  if (!capabilities) return user;
  return applyCapabilities(capabilities, user);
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
  if (!isApiConfigured()) return false;
  if (await isAppScopedSession()) return false;
  const token = await getValidAccessToken();
  if (!token) return false;

  const { error } = await invokeEdge("sync-my-roles", { topscoreToken: token });
  if (error) {
    if (__DEV__) console.warn("Unable to sync my roles:", error.message);
    return false;
  }
  return true;
}

/**
 * Refresh the Supabase `teams` / `team_members` mirror from TopScore
 * registrations. Only org admins and coordinators are allowed to do this
 * (their token can read `/api/registrations`); everyone else gets a 403 and
 * keeps using the existing mirror.
 */
export async function syncTeamMembers(maxEvents = 5): Promise<boolean> {
  if (!isApiConfigured()) return false;
  if (await isAppScopedSession()) return false;
  const token = await getValidAccessToken();
  if (!token) return false;

  const { error } = await invokeEdge("sync-team-members", { topscoreToken: token, maxEvents });
  if (error) {
    if (__DEV__) console.warn("Unable to sync team members:", error.message);
    return false;
  }
  return true;
}

/**
 * Team roles resolved by the edge function. Used as a fallback when the
 * Supabase `team_members` mirror has no row for a team the user belongs to.
 *
 * Staff seed an empty mirror on first use so captains (who cannot read
 * registrations themselves) get working roles.
 */
export async function fetchResolvedTeamRoles(): Promise<Record<string, TeamRole>> {
  if (!isApiConfigured()) return {};
  if (await isAppScopedSession()) return {};
  const token = await getValidAccessToken();
  if (!token) return {};

  let capabilities = await fetchMeBootstrap(token);
  if (!capabilities) capabilities = await fetchUserCapabilities({ includeTeamRoles: true });
  if (!capabilities) return {};

  if (
    Object.keys(capabilities.teamRoles).length === 0 &&
    (capabilities.isOrgAdmin || capabilities.isCoordinator)
  ) {
    const synced = await syncTeamMembers();
    if (synced) {
      capabilities = (await fetchMeBootstrap(token)) ?? capabilities;
    }
  }

  return capabilities.teamRoles;
}
