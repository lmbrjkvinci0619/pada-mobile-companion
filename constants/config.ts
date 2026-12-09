// ─── API Config ──────────────────────────────────────────────────────────────

export const TOPSCORE_BASE_URL =
  process.env.EXPO_PUBLIC_TOPSCORE_BASE_URL ?? "https://pada.usetopscore.com";

if (__DEV__ && !process.env.EXPO_PUBLIC_TOPSCORE_BASE_URL) {
  console.warn("EXPO_PUBLIC_TOPSCORE_BASE_URL is not set. Using fallback URL.");
}

// ─── TopScore Auth ─────────────────────────────────────────────────────────────
// The TopScore OAuth client_id/client_secret are NEVER shipped in the app bundle.
// All token requests go through the `topscore-token` Supabase edge function, which
// holds the credentials as server-side secrets. See supabase/functions/topscore-token.

// ─── Supabase ────────────────────────────────────────────────────────────────

export const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL;
export const SUPABASE_ANON_KEY = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;

if (__DEV__ && (!SUPABASE_URL || !SUPABASE_ANON_KEY)) {
  console.warn("CRITICAL: EXPO_PUBLIC_SUPABASE_URL or EXPO_PUBLIC_SUPABASE_ANON_KEY is missing. Real-time features will fail.");
}

// ─── Expo / EAS Config ───────────────────────────────────────────────────────
// Project ID for Expo push notifications.
// For managed workflow, this is automatically detected from app.json.
// For custom builds (e.g., EAS), you may need to set this explicitly.
// Can also be configured in app.json under expo.extra.eas.projectId.
export const EXPO_PROJECT_ID = process.env.EXPO_PUBLIC_PROJECT_ID;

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
