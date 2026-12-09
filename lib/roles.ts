import type { Team, TeamRole, UserRole } from "@/types";

/**
 * Canonical TopScore role vocabulary.
 *
 * Source of truth: `GET /api/help?endpoint=/api/persons`, which documents the
 * `role` filter as:
 *
 *   admin | assistant coach | captain | chaperone | coach | coordinator |
 *   player | spirit captain | staff | sub | volunteer
 *
 * TopScore sends role names with spaces ("assistant coach", "spirit captain").
 * The app stores them snake_case, so every value coming off the wire has to be
 * normalized before it is compared against a role set. Skipping this step
 * silently demotes assistant coaches and spirit captains to "player".
 */

/** Team roles as returned by the API, in descending authority order. */
export const TEAM_ROLE_PRIORITY: readonly TeamRole[] = [
  "captain",
  "coach",
  "assistant_coach",
  "admin",
  "coordinator",
  "spirit_captain",
  "player",
  "chaperone",
  "volunteer",
  "staff",
  "sub",
];

/** Roles that can edit the team and its registrations (TopScore "Team Admin"). */
export const TEAM_ADMIN_ROLES: ReadonlySet<TeamRole> = new Set<TeamRole>([
  "captain",
  "coach",
  "assistant_coach",
  "admin",
]);

/** Roles counted against roster limits (TopScore "playing members"). */
export const PLAYING_ROLES: ReadonlySet<TeamRole> = new Set<TeamRole>(["player", "captain"]);

/** Roles labeled as coaches on a roster. */
export const COACH_ROLES: ReadonlySet<TeamRole> = new Set<TeamRole>(["coach", "assistant_coach"]);

const TEAM_ROLE_ALIASES: Record<string, TeamRole> = {
  team_admin: "admin",
  team_captain: "captain",
  administrator: "admin",
  asst_coach: "assistant_coach",
  spirit_captain: "spirit_captain",
  substitute: "sub",
};

const USER_ROLE_ALIASES: Record<string, UserRole> = {
  team_admin: "team_admin",
  team_captain: "captain",
  administrator: "admin",
  asst_coach: "assistant_coach",
  spirit_captain: "spirit_captain",
  substitute: "sub",
};

function normalizeToken(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
}

/** Normalizes a TopScore team role string. Returns undefined for unknown values. */
export function normalizeTeamRole(raw: unknown): TeamRole | undefined {
  const token = normalizeToken(raw);
  if (!token) return undefined;
  const alias = TEAM_ROLE_ALIASES[token];
  if (alias) return alias;
  return TEAM_ROLE_PRIORITY.find((role) => role === token);
}

/** Normalizes a TopScore person role string. Returns undefined for unknown values. */
export function normalizeUserRole(raw: unknown): UserRole | undefined {
  const token = normalizeToken(raw);
  if (!token) return undefined;
  const alias = USER_ROLE_ALIASES[token];
  if (alias) return alias;
  const known: readonly UserRole[] = [
    "player",
    "captain",
    "coach",
    "assistant_coach",
    "admin",
    "team_admin",
    "league_admin",
    "site_admin",
    "coordinator",
    "spirit_captain",
    "chaperone",
    "volunteer",
    "staff",
    "sub",
  ];
  return known.find((role) => role === token);
}

/**
 * The highest-authority role in a mixed `role`/`roles` payload.
 * Accepts a single string, an array, or undefined.
 */
export function resolveTeamRole(raw: unknown): TeamRole | undefined {
  const values = Array.isArray(raw) ? raw : [raw];
  let best: TeamRole | undefined;
  let bestRank = Number.POSITIVE_INFINITY;
  for (const value of values) {
    const role = normalizeTeamRole(value);
    if (!role) continue;
    const rank = TEAM_ROLE_PRIORITY.indexOf(role);
    if (rank >= 0 && rank < bestRank) {
      best = role;
      bestRank = rank;
    }
  }
  return best;
}

export function isTeamAdminRole(raw: unknown): boolean {
  const role = normalizeTeamRole(raw);
  return role !== undefined && TEAM_ADMIN_ROLES.has(role);
}

export function isPlayingRole(raw: unknown): boolean {
  const role = normalizeTeamRole(raw);
  return role !== undefined && PLAYING_ROLES.has(role);
}

export function isCoachRole(raw: unknown): boolean {
  const role = normalizeTeamRole(raw);
  return role !== undefined && COACH_ROLES.has(role);
}

/**
 * Attaches a role that came from the Supabase `team_members` mirror.
 *
 * TopScore team payloads carry no `my_membership`, so anything that reads
 * `team.myMembership` needs this. A role supplied by TopScore always wins.
 */
export function withTeamRole<T extends Team>(team: T, role: TeamRole | undefined): T {
  if (!role || team.myMembership) return team;
  return { ...team, myMembership: { role } };
}

/** Merges a `{topscoreTeamId: role}` map into a list of teams. */
export function withTeamRoles(
  teams: Team[],
  roles: Record<string, TeamRole>,
): Team[] {
  if (Object.keys(roles).length === 0) return teams;
  return teams.map((team) => withTeamRole(team, roles[team.id]));
}
