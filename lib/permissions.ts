import type { Announcement, Team, TeamRole, User } from "@/types";

const TEAM_LEAD_ROLES: ReadonlySet<TeamRole> = new Set([
  "captain",
  "coach",
  "assistant_coach",
  "admin",
]);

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
  // Note: site editors are deliberately NOT event coordinators — editing
  // site content is not the same as running leagues. Coordinators are
  // explicit (`coordinator` permission or the league_admin role).
  return !!(
    user.isCoordinator ||
    user.role === "league_admin"
  );
}

export function canManageLeagueOrEvent(user?: User | null): boolean {
  return isOrgAdmin(user) || isEventCoordinator(user);
}

export function getManagedTeamIds(teams: Team[], userId?: string): Set<string> {
  const ids = new Set<string>();
  for (const team of teams) {
    if (team.myMembership && TEAM_LEAD_ROLES.has(team.myMembership.role)) {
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
  if (user.role === "captain" || user.role === "team_admin" || user.role === "coach") return true;
  return getManagedTeamIds(teams, user.id).size > 0;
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
