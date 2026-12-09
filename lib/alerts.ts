import { format, differenceInCalendarDays } from "date-fns";
import type { Href } from "expo-router";
import type { Announcement, Event, NotificationPreferences } from "@/types";
import { parseApiDate } from "@/lib/dateUtils";

export interface PadaAlert {
  id: string;
  kind: "live_game" | "upcoming_game" | "recent_score" | "event_starting";
  title: string;
  subtitle: string;
  timestamp?: string;
  isUrgent: boolean;
  href: Href;
}

export function buildPadaAlerts(
  games: Event[],
  events: Event[],
  now: Date = new Date(),
): PadaAlert[] {
  const alerts: PadaAlert[] = [];

  for (const game of games) {
    if (game.status === "in_progress") {
      const scoreText = game.score
        ? `${game.score.homeScore}–${game.score.awayScore}`
        : "in progress";
      alerts.push({
        id: `live-${game.id}`,
        kind: "live_game",
        title: `Live: ${game.title}`,
        subtitle: [scoreText, game.fieldName ?? game.location?.name].filter(Boolean).join(" · "),
        timestamp: game.startDate,
        isUrgent: true,
        href: `/games/${game.id}` as Href,
      });
      continue;
    }

    const start = parseApiDate(game.startDate);
    if (!start) continue;
    const daysAway = differenceInCalendarDays(start, now);

    if (game.status === "scheduled" && daysAway >= 0 && daysAway <= 1) {
      const isTodayGame = daysAway === 0;
      const dayLabel = isTodayGame ? "Today" : "Tomorrow";
      const timeLabel = format(start, "h:mm a");
      const field = game.fieldName ?? game.location?.name;
      alerts.push({
        id: `upcoming-${game.id}`,
        kind: "upcoming_game",
        title: `${dayLabel}: ${game.title}`,
        subtitle: [timeLabel, field, game.eventName].filter(Boolean).join(" · "),
        timestamp: game.startDate,
        isUrgent: isTodayGame,
        href: `/games/${game.id}` as Href,
      });
      continue;
    }

    if (game.status === "completed" && game.score) {
      const daysAgo = differenceInCalendarDays(now, start);
      if (daysAgo >= 0 && daysAgo <= 3) {
        alerts.push({
          id: `score-${game.id}`,
          kind: "recent_score",
          title: `Final: ${game.score.homeTeamName} ${game.score.homeScore}–${game.score.awayScore} ${game.score.awayTeamName}`,
          subtitle: [format(start, "MMM d"), game.eventName].filter(Boolean).join(" · "),
          timestamp: game.startDate,
          isUrgent: false,
          href: `/games/${game.id}` as Href,
        });
      }
    }
  }

  for (const ev of events) {
    if (ev.type === "game") continue;
    const start = parseApiDate(ev.startDate);
    if (!start) continue;
    const daysUntil = differenceInCalendarDays(start, now);
    if (daysUntil >= 0 && daysUntil <= 7) {
      alerts.push({
        id: `event-${ev.id}`,
        kind: "event_starting",
        title: daysUntil === 0 ? `Starts today: ${ev.title}` : `Starting soon: ${ev.title}`,
        subtitle: [format(start, "MMM d"), ev.location?.name].filter(Boolean).join(" · "),
        timestamp: ev.startDate,
        isUrgent: daysUntil <= 1,
        href: `/events/${ev.id}` as Href,
      });
    }
  }

  return alerts.sort((a, b) => {
    if (a.isUrgent !== b.isUrgent) return a.isUrgent ? -1 : 1;
    return (b.timestamp ?? "").localeCompare(a.timestamp ?? "");
  });
}

export function filterAnnouncementsByPreferences(
  announcements: Announcement[],
  prefs: NotificationPreferences,
): Announcement[] {
  if (!prefs.announcementsEnabled) return [];
  return announcements.filter((ann) => {
    switch (ann.announcementType) {
      case "league_longterm":
        return prefs.leagueAnnouncementsEnabled;
      case "game":
        return prefs.gameAnnouncementsEnabled;
      case "pada_org":
        return prefs.padaOrgAnnouncementsEnabled;
      default:
        return true;
    }
  });
}

export function filterAlertsByPreferences(
  alerts: PadaAlert[],
  prefs: NotificationPreferences,
): PadaAlert[] {
  return alerts.filter((alert) => {
    if (alert.kind === "recent_score") {
      return prefs.scoreNotificationsEnabled;
    }
    return prefs.scheduleRemindersEnabled;
  });
}
