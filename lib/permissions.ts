import type { Announcement, Team, User } from "@/types";
import { isTeamAdminRole } from "@/lib/roles";

/**
 * Permission model.
 *
 * TopScore does not return a user role: `/api/persons/me`, `/api/teams`, and
 * `/api/teams/show` carry no `role`, `site_permissions`, or `my_membership`
 * (verified 2026-12-09). What the API does expose:
 *
 *  - Site capability: `is_desktop_edit_enabled` / `is_mobile_edit_enabled`,
 *    mapped to `User.isSiteEditor` in `mapPerson`. This means "may edit site
 *    content" and is NOT coordinator authority.
 *  - Nothing at team level. Team roles come from the Supabase `team_members`
 *    mirror (`fetchMyTeamRoles` + `withTeamRoles`), cached by React Query.
 *
 * Org-admin and coordinator flags are resolved by the `user-capabilities` edge
 * function from the service-role-only `app_roles` table and merged onto the
 * cached profile by the auth store.
 *
 * The server-side check in `supabase/functions/create-announcement` is
 * authoritative; the helpers below only decide which UI a user sees.
 */

export function isOrgAdmin(user?: User | null): boolean {
  if (!user) return false;
  return !!(
    user.isAdmin ||
    user.isTrustedAdmin ||
    user.isLiteAdmin ||
    user.role === "site_admin" ||
    user.role === "admin"
  );
}

export function isEventCoordinator(user?: User | null): boolean {
  if (!user) return false;
  // Site editors are deliberately NOT event coordinators — editing site content
  // is not the same as running leagues. Coordinators are explicit
  // (`coordinator` permission or the league_admin role).
  return !!(
    user.isCoordinator ||
    user.role === "league_admin" ||
    user.role === "coordinator"
  );
}

export function canManageLeagueOrEvent(user?: User | null): boolean {
  return isOrgAdmin(user) || isEventCoordinator(user);
}

export function getManagedTeamIds(teams: Team[], userId?: string): Set<string> {
  const ids = new Set<string>();
  for (const team of teams) {
    if (team.myMembership && isTeamAdminRole(team.myMembership.role)) {
      ids.add(team.id);
    } else if (userId && team.captainId === userId) {
      ids.add(team.id);
    }
  }
  return ids;
}

export function canCreateAnnouncement(user: User | null | undefined, teams: Team[]): boolean {
  if (!user) return false;
  if (canManageLeagueOrEvent(user)) return true;
  if (getManagedTeamIds(teams, user.id).size > 0) return true;
  // `/api/persons/me` may report the user's highest team role directly.
  return isTeamAdminRole(user.role);
}

export function canManageAnnouncement(
  announcement: Announcement,
  user: User | null | undefined,
  teams: Team[],
): boolean {
  if (!user) return false;
  if (isOrgAdmin(user)) return true;
  if (announcement.authorId === user.id) return true;
  if (isEventCoordinator(user) && announcement.announcementType !== "pada_org") {
    return true;
  }
  if (announcement.targetType === "team") {
    return getManagedTeamIds(teams, user.id).has(announcement.targetId);
  }
  return false;
}

export function getUserPermissionLabel(user: User | null | undefined, teams: Team[] = []): string {
  if (!user) return "Player";
  if (isOrgAdmin(user)) return "Org Admin";
  if (isEventCoordinator(user)) return "Coordinator";
  if (user.role === "captain" || getManagedTeamIds(teams, user.id).size > 0) {
    return "Team Captain";
  }
  if (user.role === "coach" || user.role === "assistant_coach") return "Coach";
  if (user.role === "team_admin") return "Team Admin";
  return "Player";
}
