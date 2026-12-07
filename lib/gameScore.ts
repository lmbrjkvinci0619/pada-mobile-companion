import type { Event } from "@/types";

export type ScoreTone = "success" | "danger" | "primary";

export interface GameScoreDisplay {
  isHomeUserTeam: boolean;
  isAwayUserTeam: boolean;
  homeScoreTone: ScoreTone;
  awayScoreTone: ScoreTone;
}

/**
 * Computes consistent team and score colors for game score displays:
 * - User's team is highlighted in teal (primary)
 * - Winning score is green (success), losing score is red (danger), ties are neutral (primary)
 */
export function getGameScoreDisplay(
  game: Pick<Event, "teamId" | "opponentId" | "score">,
  userTeamIds?: ReadonlySet<string>,
): GameScoreDisplay {
  const isHomeUserTeam = !!(game.teamId && userTeamIds?.has(game.teamId));
  const isAwayUserTeam = !!(game.opponentId && userTeamIds?.has(game.opponentId));

  const homeScore = game.score?.homeScore;
  const awayScore = game.score?.awayScore;
  const hasDecisiveScore = homeScore != null && awayScore != null && homeScore !== awayScore;

  return {
    isHomeUserTeam,
    isAwayUserTeam,
    homeScoreTone: hasDecisiveScore ? (homeScore > awayScore ? "success" : "danger") : "primary",
    awayScoreTone: hasDecisiveScore ? (awayScore > homeScore ? "success" : "danger") : "primary",
  };
}
