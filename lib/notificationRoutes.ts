/**
 * Push payloads are produced by our own edge function, but a route built from
 * notification data is still external input: a value like
 * `"../settings/profile"` would navigate somewhere the sender never intended.
 * Only plain identifier characters are accepted, and the value is encoded
 * before it becomes a path segment.
 */

export type NotificationTarget = "announcement" | "game" | "event" | "none";

export interface NotificationRoute {
  target: NotificationTarget;
  href: string | null;
}

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export function isValidNotificationId(value: unknown): value is string {
  return typeof value === "string" && ID_PATTERN.test(value);
}

function idFrom(data: Record<string, unknown>, key: string): string | null {
  const value = data[key];
  if (!isValidNotificationId(value)) return null;
  return encodeURIComponent(value);
}

export function routeFromNotificationData(
  data: Record<string, unknown> | undefined,
): NotificationRoute {
  if (!data) return { target: "none", href: null };

  const announcementId = idFrom(data, "announcementId");
  if (announcementId) {
    return { target: "announcement", href: `/announcements/${announcementId}` };
  }

  const gameId = idFrom(data, "gameId");
  if (gameId) {
    return { target: "game", href: `/games/${gameId}` };
  }

  const eventId = idFrom(data, "eventId");
  if (eventId) {
    return { target: "event", href: `/events/${eventId}` };
  }

  return { target: "none", href: null };
}
