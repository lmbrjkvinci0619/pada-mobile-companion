import { Linking } from "react-native";
import { router } from "expo-router";
import { TOPSCORE_BASE_URL, PADA_ORG_URL } from "@/constants/config";

/**
 * Host allowlist for any in-app browsing surface. Deep links (`/browse?url=`)
 * are attacker-controlled input, so anything outside PADA-owned domains is
 * refused.
 */
const ALLOWED_HOST_SUFFIXES = [
  "pada.org",
  "usetopscore.com",
  "ultimatecentral.com",
] as const;

export function isAllowedWebHost(host: string): boolean {
  const h = host.toLowerCase();
  return ALLOWED_HOST_SUFFIXES.some((suffix) => h === suffix || h.endsWith(`.${suffix}`));
}

export function sanitizeWebUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:") return null;
    if (!isAllowedWebHost(parsed.hostname)) return null;
    // A URL carrying a userinfo component is never a legitimate PADA page and
    // would hand those credentials to whatever the WebView renders.
    if (parsed.username || parsed.password) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

const EXTERNAL_URL_PROTOCOLS = new Set(["https:", "mailto:", "tel:"]);

/**
 * URL schemes the app may hand to the operating system. Plain `http:` is
 * excluded: it would downgrade an otherwise protected link and expose query
 * values on the wire.
 */
export function isSafeExternalUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.username || parsed.password) return false;
    return EXTERNAL_URL_PROTOCOLS.has(parsed.protocol);
  } catch {
    return false;
  }
}

export function hostFromUrl(url: string | null): string {
  if (!url) return "";
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/**
 * Normalize the TopScore base URL to a canonical host root (no trailing /api).
 * Per TopScore API doc Section 2, the configured base URL may or may not
 * include the `/api` suffix. This helper always returns the host root so
 * callers can safely append path components.
 */
export function normalizeTopScoreBaseUrl(): string {
  if (TOPSCORE_BASE_URL.endsWith("/api")) return TOPSCORE_BASE_URL.slice(0, -4);
  if (TOPSCORE_BASE_URL.endsWith("/api/")) return TOPSCORE_BASE_URL.slice(0, -5);
  return TOPSCORE_BASE_URL.replace(/\/$/, "");
}

/**
 * Constructs a TopScore URL from a path.
 *
 * Per doc Section 2 the base URL has two acceptable configurations:
 *   1. https://pada.usetopscore.com       (paths prepend `/api`)
 *   2. https://pada.usetopscore.com/api   (paths do NOT prepend `/api`)
 *
 * This helper handles both by inspecting the configured base URL.
 */
export function getTopScoreUrl(path: string): string {
  const base = normalizeTopScoreBaseUrl();
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const baseIncludesApi = TOPSCORE_BASE_URL.includes("/api");

  if (baseIncludesApi) {
    if (normalizedPath.startsWith("/api")) return `${base}${normalizedPath}`;
    return `${base}/api${normalizedPath}`;
  }
  if (!normalizedPath.startsWith("/api")) return `${base}/api${normalizedPath}`;
  return `${base}${normalizedPath}`;
}

export function getEventUrl(eventSlug: string): string {
  return `${PADA_ORG_URL}/e/${eventSlug}`;
}

export function getTeamUrl(teamSlug: string): string {
  return `${PADA_ORG_URL}/t/${teamSlug}`;
}

export function getEventsPageUrl(): string {
  return `${PADA_ORG_URL}/e`;
}

export function getTeamsPageUrl(): string {
  return `${PADA_ORG_URL}/t`;
}

export function openEventInBrowser(eventSlug: string): void {
  const url = getEventUrl(eventSlug);
  Linking.openURL(url).catch((err) => {
    if (__DEV__) console.error("Failed to open URL:", err);
  });
}

export function openTeamInBrowser(teamSlug: string): void {
  const url = getTeamUrl(teamSlug);
  Linking.openURL(url).catch((err) => {
    if (__DEV__) console.error("Failed to open URL:", err);
  });
}

export function openUrl(url: string): void {
  if (!isSafeExternalUrl(url)) {
    if (__DEV__) console.warn("Blocked potentially unsafe URL:", url);
    return;
  }
  Linking.openURL(url).catch((err) => {
    if (__DEV__) console.error("Failed to open URL:", err);
  });
}

/**
 * Render a web page inside the app instead of handing it to the OS browser.
 * Only allow-listed https URLs are accepted; anything else falls back to `openUrl`.
 */
export function openInApp(url: string, title?: string): void {
  const safe = sanitizeWebUrl(url);
  if (!safe) {
    if (__DEV__) console.warn("Blocked in-app navigation to a non-allowlisted URL:", url);
    openUrl(url);
    return;
  }
  router.push({
    pathname: "/browse",
    params: { url: safe, ...(title ? { title } : {}) },
  });
}

/**
 * Try to open a custom-scheme deep link (e.g. `venmo://`) in its native app.
 * Falls back to a web URL if the app isn't installed or the scheme fails.
 */
export function openWithAppFallback(appUrl: string, webUrl: string): void {
  Linking.openURL(appUrl).catch(() => openUrl(webUrl));
}

export function openPadaOrg(path: string): void {
  Linking.openURL(`${PADA_ORG_URL}${path}`).catch((err) => {
    if (__DEV__) console.error("Failed to open URL:", err);
  });
}

export function openExternalPage(path: string): void {
  if (path.startsWith("http")) {
    openUrl(path);
  } else if (/^[a-z0-9-]+$/i.test(path)) {
    openPadaOrg(path);
  } else {
    if (__DEV__) console.warn("Blocked potentially unsafe path:", path);
  }
}

export const EXTERNAL_URLS = {
  donate: `${PADA_ORG_URL}/donate`,
  devDonateKofi: "https://ko-fi.com/anastronautsloth",
  privacy: "https://www.usetopscore.com/privacy-policy",
  terms: "https://www.usetopscore.com/terms-of-service",
  help: "https://help.ultimatecentral.com/",
  newToPada: `${PADA_ORG_URL}/new-to-pada`,
  youth: `${PADA_ORG_URL}/youth`,
  community: `${PADA_ORG_URL}/community`,
  rules: `${PADA_ORG_URL}/rules`,
  resources: `${PADA_ORG_URL}/resources`,
  about: `${PADA_ORG_URL}/history-mission-core-values`,
  aboutHome: `${PADA_ORG_URL}/about`,
  fields: `${PADA_ORG_URL}/fields`,
  schedule: `${PADA_ORG_URL}/pada-event-calendar`,
  spirit: `${PADA_ORG_URL}/spirit-reporting`,
  financials: `${PADA_ORG_URL}/about/documents/financials`,
  captainsPacket: `${PADA_ORG_URL}/captains-packet`,
  hallOfFame: `${PADA_ORG_URL}/pada-hall-of-fame`,
  volunteer: `${PADA_ORG_URL}/volunteering-for-pada`,
  scholarships: `${PADA_ORG_URL}/scholarships`,
  phillyLeagues: `${PADA_ORG_URL}/philly-leagues`,
  satelliteLeagues: `${PADA_ORG_URL}/satellite-leagues`,
  posts: `${PADA_ORG_URL}/p/site/pada/limit/12/include_posts_made_by_users/1/include_event_posts/1/include_network_posts/1/include_team_posts/`,
} as const;