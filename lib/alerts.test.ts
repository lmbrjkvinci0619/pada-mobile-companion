import {
  buildPadaAlerts,
  filterAlertsByPreferences,
} from "./alerts";
import type { Event, NotificationPreferences } from "@/types";

const baseGame: Event = {
  id: "g1",
  type: "game",
  status: "scheduled",
  title: "Team A vs Team B",
  startDate: "2026-12-06T19:00:00",
  eventName: "Winter League",
  fieldName: "Edgely 1",
};

describe("buildPadaAlerts", () => {
  const now = new Date(2026, 11, 6, 12, 0, 0);

  it("prioritizes live and today games as urgent alerts", () => {
    const liveGame: Event = {
      ...baseGame,
      id: "g-live",
      status: "in_progress",
      score: { homeTeamName: "A", awayTeamName: "B", homeScore: 7, awayScore: 6 },
    };
    const todayGame: Event = {
      ...baseGame,
      id: "g-today",
      startDate: "2026-12-06T20:00:00",
    };

    const alerts = buildPadaAlerts([todayGame, liveGame], [], now);
    expect(alerts).toHaveLength(2);
    expect(alerts.every((a) => a.isUrgent)).toBe(true);
    expect(alerts.map((a) => a.id)).toContain("live-g-live");
    expect(alerts.map((a) => a.id)).toContain("upcoming-g-today");
  });

  it("includes recent final scores within 3 days and ignores older ones", () => {
    const recentScore: Event = {
      ...baseGame,
      id: "g-recent",
      status: "completed",
      startDate: "2026-12-05T18:00:00",
      score: { homeTeamName: "Home", awayTeamName: "Away", homeScore: 15, awayScore: 11 },
    };
    const oldScore: Event = {
      ...baseGame,
      id: "g-old",
      status: "completed",
      startDate: "2026-11-20T18:00:00",
      score: { homeTeamName: "Home", awayTeamName: "Away", homeScore: 10, awayScore: 8 },
    };

    const alerts = buildPadaAlerts([recentScore, oldScore], [], now);
    expect(alerts).toHaveLength(1);
    expect(alerts[0].kind).toBe("recent_score");
    expect(alerts[0].title).toContain("15–11");
  });

  it("includes registered events starting within 7 days", () => {
    const upcomingEvent: Event = {
      id: "ev-1",
      type: "tournament",
      status: "scheduled",
      title: "Holiday Hat",
      startDate: "2026-12-10T09:00:00",
      location: { id: "loc-1", name: "Edgely", address: "", city: "Philadelphia" },
    };

    const alerts = buildPadaAlerts([], [upcomingEvent], now);
    expect(alerts).toHaveLength(1);
    expect(alerts[0].kind).toBe("event_starting");
    expect(alerts[0].href).toBe("/events/ev-1");
  });

  it("filters alerts according to notification preferences", () => {
    const prefs: NotificationPreferences = {
      pushEnabled: true,
      announcementsEnabled: true,
      leagueAnnouncementsEnabled: false,
      gameAnnouncementsEnabled: true,
      padaOrgAnnouncementsEnabled: true,
      scoreNotificationsEnabled: false,
      scheduleRemindersEnabled: true,
      notificationTiming: "immediate",
      announcementCategories: ["all"],
    };

    const alerts = buildPadaAlerts(
      [
        { ...baseGame, id: "g1", startDate: "2026-12-06T20:00:00" },
        {
          ...baseGame,
          id: "g2",
          status: "completed",
          startDate: "2026-12-05T18:00:00",
          score: { homeTeamName: "A", awayTeamName: "B", homeScore: 15, awayScore: 10 },
        },
      ],
      [],
      now,
    );
    expect(filterAlertsByPreferences(alerts, prefs).map((a) => a.id)).toEqual(["upcoming-g1"]);
  });

  it("gates live game alerts by the score notification preference", () => {
    const liveGame: Event = {
      ...baseGame,
      id: "g-live",
      status: "in_progress",
      score: { homeTeamName: "A", awayTeamName: "B", homeScore: 3, awayScore: 2 },
    };
    const alerts = buildPadaAlerts([liveGame], [], now);
    expect(alerts.map((a) => a.kind)).toEqual(["live_game"]);

    const basePrefs: NotificationPreferences = {
      pushEnabled: true,
      announcementsEnabled: true,
      leagueAnnouncementsEnabled: true,
      gameAnnouncementsEnabled: true,
      padaOrgAnnouncementsEnabled: true,
      scoreNotificationsEnabled: false,
      scheduleRemindersEnabled: true,
      notificationTiming: "immediate",
      announcementCategories: ["all"],
    };

    expect(filterAlertsByPreferences(alerts, basePrefs)).toHaveLength(0);
    expect(
      filterAlertsByPreferences(alerts, { ...basePrefs, scoreNotificationsEnabled: true }),
    ).toHaveLength(1);
  });
});
