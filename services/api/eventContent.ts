import { APP_USER_AGENT, PADA_ORG_URL } from "@/constants/config";

// ─── Event Page Content ───────────────────────────────────────────────────────
// The TopScore REST API does not expose league descriptions: the prose on an
// event page ("About the League", cost, schedule notes, …) lives in a CMS area
// that is only rendered on pada.org. This module fetches the public event page
// and extracts that content best-effort; every failure resolves to undefined so
// callers can fall back to whatever the API returned.

const PAGE_TIMEOUT_MS = 12000;
const MAX_REGION_LENGTH = 60000;
const MAX_TEXT_LENGTH = 8000;

const NAMED_ENTITIES: Record<string, string> = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  hellip: "…",
  ndash: "–",
  mdash: "—",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  bull: "•",
  middot: "·",
  copy: "©",
  reg: "®",
  trade: "™",
  deg: "°",
  eacute: "é",
  egrave: "è",
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const code = parseInt(body.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    if (body.startsWith("#")) {
      const code = parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    const named = NAMED_ENTITIES[body.toLowerCase()];
    return named ?? match;
  });
}

function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<head[\s\S]*?<\/head>/gi, " ")
      .replace(/<(script|style|svg)[\s\S]*?<\/\1>/gi, " ")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|h[1-6]|li|tr|section)>/gi, "\n")
      .replace(/<[^>]+>/g, "")
  )
    .replace(/[ \t]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Extracts the event description CMS area from a pada.org event page.
 *
 * The region starts at the `cms-area-<id>-event_summary` div and ends at the
 * first structural boundary — the next CMS area, the end of `<main>`, or site
 * chrome (`<footer>`, scripts) — which keeps parsing resilient to the exact
 * slot markup inside (rich text sections, notices, headings, …).
 */
function extractEventSummary(html: string): string | undefined {
  const startMatch = html.match(/id="cms-area-\d+-event_summary"/);
  if (!startMatch || startMatch.index == null) return undefined;
  // Skip past the opening tag of the CMS area div (it spans several lines).
  const openTagEnd = html.indexOf(">", startMatch.index);
  if (openTagEnd < 0) return undefined;
  const regionStart = openTagEnd + 1;
  const rest = html.slice(regionStart, regionStart + MAX_REGION_LENGTH);
  let end = rest.length;
  for (const marker of ['<div id="cms-area-', "</main>", "<footer", "<script"]) {
    const idx = rest.indexOf(marker, 10);
    if (idx > 0 && idx < end) end = idx;
  }
  const text = htmlToText(rest.slice(0, end)).slice(0, MAX_TEXT_LENGTH);
  return text.length > 0 ? text : undefined;
}

export async function fetchEventDescription(
  slug: string,
  signal?: AbortSignal
): Promise<string | undefined> {
  if (!slug) return undefined;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), PAGE_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort);
  try {
    const response = await fetch(`${PADA_ORG_URL}/e/${encodeURIComponent(slug)}`, {
      headers: { "User-Agent": APP_USER_AGENT, Accept: "text/html" },
      signal: controller.signal,
    });
    if (!response.ok) return undefined;
    const html = await response.text();
    return extractEventSummary(html);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", onAbort);
  }
}
