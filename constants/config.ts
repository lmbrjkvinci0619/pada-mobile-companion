import Constants from "expo-constants";

// ─── API Config ──────────────────────────────────────────────────────────────

export const TOPSCORE_BASE_URL =
  process.env.EXPO_PUBLIC_TOPSCORE_BASE_URL ?? "https://pada.usetopscore.com";

if (__DEV__ && !process.env.EXPO_PUBLIC_TOPSCORE_BASE_URL) {
  console.warn("EXPO_PUBLIC_TOPSCORE_BASE_URL is not set. Using fallback URL.");
}

// ─── TopScore Auth ─────────────────────────────────────────────────────────────
// The TopScore OAuth client_id/client_secret are NEVER shipped in the app bundle.
// All token requests go through the `topscore-token` Worker route, which
// holds the credentials as server-side secrets. See workers/src/routes/token.ts.

// ─── Cloudflare Worker API ───────────────────────────────────────────────────
// Every backend call (token broker, announcements, push tokens, preferences,
// feedback, read-through cache, telemetry) goes through the `pada-api` Worker.
// API_KEY identifies the app to the Worker; it is not a secret.

export const API_URL = process.env.EXPO_PUBLIC_API_URL;
export const API_KEY = process.env.EXPO_PUBLIC_API_KEY;

if (__DEV__ && (!API_URL || !API_KEY)) {
  console.warn("EXPO_PUBLIC_API_URL or EXPO_PUBLIC_API_KEY is missing. Backend features (announcements, push tokens) are disabled.");
}

// ─── Expo / EAS Config ───────────────────────────────────────────────────────
// Project ID for Expo push notifications. `getExpoPushTokenAsync` needs it in
// production builds; fall back to the EAS project id baked into app.json so a
// missing EXPO_PUBLIC_PROJECT_ID does not silently disable push registration.
const configuredProjectId = process.env.EXPO_PUBLIC_PROJECT_ID;
const easProjectId =
  (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)?.eas?.projectId ??
  Constants.easConfig?.projectId;

export const EXPO_PROJECT_ID = configuredProjectId || easProjectId || undefined;

// ─── Expo Observe ────────────────────────────────────────────────────────────
// Debug builds never dispatch telemetry unless this is set for integration
// testing. Never set it for a build you ship.

export const OBSERVE_DISPATCH_IN_DEBUG =
  process.env.EXPO_PUBLIC_OBSERVE_DISPATCH_IN_DEBUG === "1";

// Release bundles always set NODE_ENV to "production", so the default
// environment would merge preview/internal builds into production data.
// EAS profiles set this explicitly (see `build.preview.env` in eas.json).
// An empty value must not become the environment label: Observe would file
// that data under a nameless bucket instead of the release environment.
export const OBSERVE_ENVIRONMENT =
  process.env.EXPO_PUBLIC_OBSERVE_ENVIRONMENT?.trim() || (__DEV__ ? "development" : "production");

// ─── Cache TTLs (milliseconds) ───────────────────────────────────────────────

export const CACHE_TTL = {
  userProfile: 24 * 60 * 60 * 1000,   // 24 hours
  schedule:     1 * 60 * 60 * 1000,   // 1 hour
  roster:       6 * 60 * 60 * 1000,   // 6 hours
  registrations: 2 * 60 * 60 * 1000,  // 2 hours
  teams:         6 * 60 * 60 * 1000,  // 6 hours
} as const;

// ─── Session ─────────────────────────────────────────────────────────────────

export const SESSION_DURATION_DAYS = 30;

// ─── Pagination ──────────────────────────────────────────────────────────────

export const PAGE_SIZE = 20;

// ─── App ─────────────────────────────────────────────────────────────────────

export const APP_NAME = "PADA Buddy";
export const APP_VERSION = "1.0.0";
export const PADA_ORG_URL = "https://pada.org";
export const PADA_REGISTER_URL = "https://pada.org/e";

// ─── User Agent ──────────────────────────────────────────────────────────────
// Per API spec Section 2: include a descriptive User-Agent to pass bot filters.
export const APP_USER_AGENT = "Pada.org Mobile App/1.0";

// ─── Sport ───────────────────────────────────────────────────────────────────

export const SPORT_NAME = "Ultimate Frisbee";
export const SPORT_EMOJI = "🥏";
