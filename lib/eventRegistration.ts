import type { Event } from "@/types";
import { parseApiDate } from "@/lib/dateUtils";

/**
 * Whether an event's registration window is currently open. An open-ended
 * window counts as open; an event with no reg window at all does not.
 */
export function isRegistrationOpen(event: Event, now: Date = new Date()): boolean {
  const opens = parseApiDate(event.registrationOpens);
  const closes = parseApiDate(event.registrationCloses);
  if (!opens && !closes) return false;
  if (opens && now < opens) return false;
  if (closes && now > closes) return false;
  return true;
}
