import {
  isOrgAdmin,
  isEventCoordinator,
  canManageLeagueOrEvent,
  canCreateAnnouncement,
  canManageAnnouncement,
} from "./permissions";
import type { Announcement, Team, User } from "@/types";

const baseUser: User = {
  id: "u1",
  firstName: "Alex",
  lastName: "Player",
  email: "alex@example.com",
  role: "player",
};

const team1: Team = {
  id: "t1",
  name: "Team One",
  sport: "Ultimate",
  myMembership: { role: "captain" },
};

const team2: Team = {
  id: "t2",
  name: "Team Two",
  sport: "Ultimate",
  myMembership: { role: "player" },
};

const leagueAnn: Announcement = {
  id: "a1",
  authorId: "other-user",
  authorName: "Coord",
  authorRole: "league_admin",
  announcementType: "league_longterm",
  targetType: "league",
  targetId: "event-100",
  title: "League Alert",
  content: "Fields updated",
  isUrgent: false,
  createdAt: "2026-12-06T12:00:00Z",
};

const orgAnn: Announcement = {
  ...leagueAnn,
  id: "a2",
  announcementType: "pada_org",
  targetId: "pada-global",
};

const team1Ann: Announcement = {
  ...leagueAnn,
  id: "a3",
  announcementType: "game",
  targetType: "team",
  targetId: "t1",
};

describe("permissions hierarchy", () => {
  it("grants org admins full create and manage permissions", () => {
    const admin: User = { ...baseUser, isAdmin: true };
    expect(isOrgAdmin(admin)).toBe(true);
    expect(canManageLeagueOrEvent(admin)).toBe(true);
    expect(canCreateAnnouncement(admin, [])).toBe(true);
    expect(canManageAnnouncement(orgAnn, admin, [])).toBe(true);
    expect(canManageAnnouncement(leagueAnn, admin, [])).toBe(true);
    expect(canManageAnnouncement(team1Ann, admin, [])).toBe(true);
  });

  it("grants coordinators league/event/team permissions but not pada_org management", () => {
    const coord: User = { ...baseUser, isCoordinator: true };
    expect(isEventCoordinator(coord)).toBe(true);
    expect(canManageLeagueOrEvent(coord)).toBe(true);
    expect(canCreateAnnouncement(coord, [])).toBe(true);
    expect(canManageAnnouncement(leagueAnn, coord, [])).toBe(true);
    expect(canManageAnnouncement(team1Ann, coord, [])).toBe(true);
    expect(canManageAnnouncement(orgAnn, coord, [])).toBe(false);
  });

  it("grants team captains create and manage permissions only for their managed teams", () => {
    expect(canCreateAnnouncement(baseUser, [team1, team2])).toBe(true);
    expect(canManageAnnouncement(team1Ann, baseUser, [team1, team2])).toBe(true);
    expect(canManageAnnouncement(leagueAnn, baseUser, [team1, team2])).toBe(false);
  });

  it("denies regular players without leadership roles", () => {
    expect(canCreateAnnouncement(baseUser, [team2])).toBe(false);
    expect(canManageAnnouncement(team1Ann, baseUser, [team2])).toBe(false);
  });

  it("treats assistant coaches as team admins", () => {
    const assistant: Team = { ...team2, myMembership: { role: "assistant_coach" } };
    expect(canCreateAnnouncement(baseUser, [assistant])).toBe(true);
    const team2Ann: Announcement = { ...team1Ann, targetId: "t2" };
    expect(canManageAnnouncement(team2Ann, baseUser, [assistant])).toBe(true);
  });

  it("uses the person role returned by /api/persons/me", () => {
    const coachUser: User = { ...baseUser, role: "assistant_coach" };
    expect(canCreateAnnouncement(coachUser, [])).toBe(true);
    const spiritCaptain: User = { ...baseUser, role: "spirit_captain" };
    expect(canCreateAnnouncement(spiritCaptain, [])).toBe(false);
  });
});
