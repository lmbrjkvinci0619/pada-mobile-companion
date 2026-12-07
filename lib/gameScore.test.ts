import { getGameScoreDisplay } from "./gameScore";

describe("getGameScoreDisplay", () => {
  it("highlights user home team in teal and marks winning/losing scores", () => {
    const result = getGameScoreDisplay(
      {
        teamId: "10",
        opponentId: "20",
        score: { homeTeamName: "My Team", awayTeamName: "Opp", homeScore: 15, awayScore: 11 },
      },
      new Set(["10"]),
    );
    expect(result).toEqual({
      isHomeUserTeam: true,
      isAwayUserTeam: false,
      homeScoreTone: "success",
      awayScoreTone: "danger",
    });
  });

  it("highlights user away team in teal even when losing", () => {
    const result = getGameScoreDisplay(
      {
        teamId: "10",
        opponentId: "20",
        score: { homeTeamName: "Opp", awayTeamName: "My Team", homeScore: 15, awayScore: 9 },
      },
      new Set(["20"]),
    );
    expect(result).toEqual({
      isHomeUserTeam: false,
      isAwayUserTeam: true,
      homeScoreTone: "success",
      awayScoreTone: "danger",
    });
  });

  it("uses primary tone for tied scores", () => {
    const result = getGameScoreDisplay(
      {
        teamId: "10",
        opponentId: "20",
        score: { homeTeamName: "A", awayTeamName: "B", homeScore: 10, awayScore: 10 },
      },
      new Set(["10"]),
    );
    expect(result.homeScoreTone).toBe("primary");
    expect(result.awayScoreTone).toBe("primary");
  });
});
