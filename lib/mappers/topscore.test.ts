import { mapEvent, mapGame, mapGameAppearance, mapPerson, mapRosterMember, mapTeam } from "./topscore";

describe("TopScore mappers", () => {
  describe("mapPerson", () => {
    it("uses the id field returned by /api/persons/me", () => {
      const user = mapPerson({
        id: 223042,
        first_name: "Jane",
        last_name: "Doe",
        email: "jane@example.com",
      } as never);

      expect(user.id).toBe("223042");
    });

    it("prefers person_id when present", () => {
      const user = mapPerson({
        person_id: 42,
        id: 99,
        first_name: "Jane",
        last_name: "Doe",
        email: "jane@example.com",
      } as never);

      expect(user.id).toBe("42");
    });

    it("normalizes the role returned by /api/persons/me", () => {
      const user = mapPerson({
        id: 7,
        first_name: "Jane",
        last_name: "Doe",
        email: "jane@example.com",
        role: "assistant coach",
      } as never);

      expect(user.role).toBe("assistant_coach");
    });
  });

  describe("mapEvent", () => {
    it("maps TopScore start/end fields", () => {
      const event = mapEvent({
        id: 176618,
        name: "Philly Pups Fall Competitive 2026",
        start: "2026-09-03",
        end: "2026-11-07",
      } as never);

      expect(event.startDate).toBe("2026-09-03");
      expect(event.endDate).toBe("2026-11-07");
      expect(event.title).toBe("Philly Pups Fall Competitive 2026");
    });

    it("maps an embedded Location", () => {
      const event = mapEvent({
        id: 1,
        name: "Event",
        start: "2026-01-01",
        Location: {
          id: 1,
          formatted_address: "Philadelphia",
          locality: "Philadelphia",
          region: "PA",
          postal_code: "19103",
        },
      } as never);

      expect(event.location?.name).toBe("Philadelphia");
      expect(event.location?.city).toBe("Philadelphia");
      expect(event.location?.state).toBe("PA");
      expect(event.location?.zip).toBe("19103");
    });

    it("reads the division from the embedded Divisions field", () => {
      const event = mapEvent({
        id: 177891,
        name: "Philly Fall Indoor 2026",
        start: "2026-11-08",
        Divisions: [{ id: 159648, name: "Mixed", gender: "Mixed" }],
      } as never);

      expect(event.division).toBe("Mixed");
      expect(event.divisions).toEqual(["Mixed"]);
    });

    it("keeps every division when an event has several", () => {
      const event = mapEvent({
        id: 177972,
        name: "U20 Winter Leagues 2027",
        start: "2027-01-10",
        Divisions: [
          { id: 159788, name: "Boy-Matching Players" },
          { id: 159787, name: "Girl-Matching Players" },
        ],
      } as never);

      expect(event.division).toBe("Boy-Matching Players");
      expect(event.divisions).toEqual(["Boy-Matching Players", "Girl-Matching Players"]);
    });

    it("falls back to the flat division string", () => {
      const event = mapEvent({
        id: 5,
        name: "Event",
        start: "2026-01-01",
        division_name: "Open",
      } as never);

      expect(event.division).toBe("Open");
      expect(event.divisions).toEqual(["Open"]);
    });

    it("leaves divisions empty when the event has none", () => {
      const event = mapEvent({
        id: 6,
        name: "Event",
        start: "2026-01-01",
        Divisions: [],
      } as never);

      expect(event.division).toBeUndefined();
      expect(event.divisions).toEqual([]);
    });
  });

  describe("mapGame", () => {
    it("maps game timestamps, teams and score", () => {
      const game = mapGame({
        id: 2064032,
        event_id: 176618,
        event_name: "Philly Pups Fall Competitive 2026",
        start_date: "2026-11-07",
        start_time: "11:45:00",
        start_datetime_tz: "2026-11-07 11:45:00",
        home_team_description: "08 Teammates",
        away_team_description: "Lucky 13 - Bridget and John",
        home_score: 13,
        away_score: 9,
        status: "has_outcome",
        field_name: "Field 2",
        field_number: 2,
      } as never);

      expect(game.type).toBe("game");
      expect(game.status).toBe("completed");
      expect(game.startDate).toBe("2026-11-07T11:45:00");
      expect(game.title).toBe("08 Teammates vs Lucky 13 - Bridget and John");
      expect(game.teamName).toBe("08 Teammates");
      expect(game.opponentName).toBe("Lucky 13 - Bridget and John");
      expect(game.eventName).toBe("Philly Pups Fall Competitive 2026");
      expect(game.eventId).toBe("176618");
      expect(game.fieldName).toBe("Field 2");
      expect(game.score?.homeScore).toBe(13);
      expect(game.score?.awayScore).toBe(9);
    });

    it("treats scheduled games as scheduled", () => {
      const game = mapGame({
        id: 1,
        start_date: "2026-12-05",
        start_time: "19:00:00",
        home_team_description: "Home",
        away_team_description: "Away",
        status: "scheduled",
      } as never);

      expect(game.status).toBe("scheduled");
      expect(game.startDate).toBe("2026-12-05T19:00:00");
      expect(game.score).toBeUndefined();
    });
  });

  describe("mapGameAppearance", () => {
    it("maps attending, maybe, and declined statuses", () => {
      expect(mapGameAppearance({ person_id: 1, is_attending: 1 })).toEqual({
        personId: "1",
        isAttending: true,
        status: "attending",
      });
      expect(mapGameAppearance({ person_id: 2, is_attending: 2 })).toEqual({
        personId: "2",
        isAttending: false,
        status: "maybe",
      });
      expect(mapGameAppearance({ person_id: 3, is_attending: 0 })).toEqual({
        personId: "3",
        isAttending: false,
        status: "declined",
      });
    });
  });

  it("preserves rawType on mapEvent", () => {
    const event = mapEvent({
      id: 10,
      name: "Summer League",
      type: "league",
    } as never);
    expect(event.type).toBe("other");
    expect(event.rawType).toBe("league");
  });

  describe("mapRosterMember", () => {
    const person = { id: 42, first_name: "Jane", last_name: "Doe" };

    it("picks the highest-priority role from a roles array", () => {
      const member = mapRosterMember({
        id: 5,
        person_id: 42,
        jersey_number: 7,
        roles: ["player", "captain"],
        person,
      } as never);

      expect(member.role).toBe("captain");
      expect(member.personId).toBe("42");
    });

    it("accepts a single role string", () => {
      const member = mapRosterMember({
        id: 6,
        person_id: 43,
        jersey_number: 8,
        role: "coach",
        person,
      } as never);

      expect(member.role).toBe("coach");
    });

    it("maps legacy role aliases", () => {
      const member = mapRosterMember({
        id: 7,
        person_id: 44,
        jersey_number: 9,
        role: "team_captain",
        person,
      } as never);

      expect(member.role).toBe("captain");
    });

    it("falls back to player for unknown roles", () => {
      const member = mapRosterMember({
        id: 8,
        person_id: 45,
        jersey_number: 10,
        role: "mystery",
        person,
      } as never);

      expect(member.role).toBe("player");
    });

    it("combines role and roles arrays", () => {
      const member = mapRosterMember({
        id: 9,
        person_id: 46,
        jersey_number: 11,
        role: "player",
        roles: ["assistant_coach"],
        person,
      } as never);

      expect(member.role).toBe("assistant_coach");
    });

    it("normalizes the API's spaced role names", () => {
      const member = mapRosterMember({
        id: 10,
        person_id: 47,
        jersey_number: 12,
        role: "assistant coach",
        person,
      } as never);

      expect(member.role).toBe("assistant_coach");
    });

    it("keeps spirit captain distinct from captain", () => {
      const member = mapRosterMember({
        id: 11,
        person_id: 48,
        jersey_number: 13,
        role: "spirit captain",
        person,
      } as never);

      expect(member.role).toBe("spirit_captain");
    });
  });

  describe("mapTeam", () => {
    it("reads the division from the live division_name field", () => {
      const team = mapTeam({
        id: 1234,
        name: "Philly Pups",
        division_name: "Mixed 4v4",
      } as never);

      expect(team.division).toBe("Mixed 4v4");
    });

    it("accepts the legacy division field", () => {
      const team = mapTeam({
        id: 5678,
        name: "Legacy",
        division: "Women's",
      } as never);

      expect(team.division).toBe("Women's");
    });
  });
});
