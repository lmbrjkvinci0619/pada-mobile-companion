import { format, parseISO, isValid } from "date-fns";

/**
 * Parse an API date string into a Date, or return null when it can't be parsed.
 * TopScore occasionally emits empty strings or non-ISO values; date-fns `format`
 * throws RangeError on Invalid Date, so callers should use the safe helpers below.
 */
export function parseApiDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const d = parseISO(value);
  return isValid(d) ? d : null;
}

/** Local calendar date key (YYYY-MM-DD) for a Date, without timezone drift. */
export function toLocalDateKey(d: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Format an API date string, returning `fallback` when the value is missing or invalid. */
export function formatApiDate(
  value: string | null | undefined,
  formatStr: string,
  fallback = ""
): string {
  const d = parseApiDate(value);
  return d ? format(d, formatStr) : fallback;
}
