import { addMonths, format } from "date-fns";

export interface PersonGamesRange {
  from: string;
  to: string;
}

/**
 * Canonical "my games" window shared by Home and Schedule (plan §6.5).
 * Both screens derive their game lists from the same ±6 month range so a
 * navigation between them reuses one cache entry.
 */
export function canonicalPersonGamesRange(now: Date = new Date()): PersonGamesRange {
  return {
    from: format(addMonths(now, -6), "yyyy-MM-dd"),
    to: format(addMonths(now, 6), "yyyy-MM-dd"),
  };
}
