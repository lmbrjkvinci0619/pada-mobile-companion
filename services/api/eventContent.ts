import { fetchEventProseSnapshot } from "@/services/padaPagesApi";

// Event Page Content
//
// The TopScore REST API does not expose league descriptions: the prose on an
// event page ("About the League", cost, schedule notes, …) lives in a CMS area
// that is only rendered on pada.org. Prose is served from the server-side
// `pada-pages` snapshot (`kind: "event"`, cached up to 14 days) — never
// scraped on-device (plan §8.4). Every failure resolves to undefined so
// callers can fall back to whatever the API returned.

export async function fetchEventDescription(
  slug: string,
  signal?: AbortSignal,
): Promise<string | undefined> {
  if (!slug) return undefined;
  try {
    const snapshot = await fetchEventProseSnapshot(slug, signal);
    if (!snapshot) return undefined;
    return snapshot.extractedText.trim().length > 0 ? snapshot.extractedText : undefined;
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") throw err;
    return undefined;
  }
}
