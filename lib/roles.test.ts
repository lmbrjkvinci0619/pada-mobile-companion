import {
  isCoachRole,
  isPlayingRole,
  isTeamAdminRole,
  normalizeTeamRole,
  normalizeUserRole,
  resolveTeamRole,
  withTeamRole,
  withTeamRoles,
} from "./roles";
import type { Team } from "@/types";

describe("TopScore role normalization", () => {
  it("normalizes the API's spaced spellings", () => {
    expect(normalizeTeamRole("assistant coach")).toBe("assistant_coach");
    expect(normalizeTeamRole("spirit captain")).toBe("spirit_captain");
    expect(normalizeTeamRole("  Captain  ")).toBe("captain");
    expect(normalizeTeamRole("Assistant-Coach")).toBe("assistant_coach");
  });

  it("maps legacy aliases", () => {
    expect(normalizeTeamRole("team_captain")).toBe("captain");
    expect(normalizeTeamRole("team_admin")).toBe("admin");
    expect(normalizeTeamRole("substitute")).toBe("sub");
  });

  it("returns undefined for unknown values", () => {
    expect(normalizeTeamRole("mystery")).toBeUndefined();
    expect(normalizeTeamRole(undefined)).toBeUndefined();
    expect(normalizeTeamRole(42)).toBeUndefined();
  });

  it("normalizes person roles", () => {
    expect(normalizeUserRole("assistant coach")).toBe("assistant_coach");
    expect(normalizeUserRole("league_admin")).toBe("league_admin");
    expect(normalizeUserRole("coordinator")).toBe("coordinator");
    expect(normalizeUserRole("spirit captain")).toBe("spirit_captain");
  });

  it("picks the highest-authority role from mixed input", () => {
    expect(resolveTeamRole(["player", "assistant coach"])).toBe("assistant_coach");
    expect(resolveTeamRole(["coach", "captain"])).toBe("captain");
    expect(resolveTeamRole("player")).toBe("player");
    expect(resolveTeamRole([])).toBeUndefined();
  });

  it("classifies roles using the TopScore groups", () => {
    expect(isTeamAdminRole("assistant coach")).toBe(true);
    expect(isTeamAdminRole("team_captain")).toBe(true);
    expect(isTeamAdminRole("spirit captain")).toBe(false);
    expect(isPlayingRole("captain")).toBe(true);
    expect(isPlayingRole("coach")).toBe(false);
    expect(isCoachRole("assistant coach")).toBe(true);
  });
});

describe("withTeamRole", () => {
  const team = { id: "100012", name: "B Lo", sport: "Ultimate" } as Team;

  it("attaches a role from the Supabase mirror", () => {
    expect(withTeamRole(team, "captain").myMembership?.role).toBe("captain");
  });

  it("does not overwrite a role supplied by TopScore", () => {
    const withMembership: Team = { ...team, myMembership: { role: "coach" } };
    expect(withTeamRole(withMembership, "captain").myMembership?.role).toBe("coach");
  });

  it("returns the team unchanged when there is no role", () => {
    expect(withTeamRole(team, undefined)).toBe(team);
  });

  it("merges a role map across a team list", () => {
    const other = { id: "100013", name: "C Lo" } as Team;
    const [first, second] = withTeamRoles([team, other], { "100012": "assistant_coach" });
    expect(first.myMembership?.role).toBe("assistant_coach");
    expect(second.myMembership).toBeUndefined();
  });
});
