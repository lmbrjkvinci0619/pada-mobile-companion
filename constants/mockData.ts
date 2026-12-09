// ─── Mock Data Mode ──────────────────────────────────────────────────────────
// Mock data mode has been removed. The fixtures that used to live here were
// never wired into the service layer, so `EXPO_PUBLIC_USE_MOCK_DATA` silently
// did nothing while the README advertised it as a feature. The app always
// talks to the live TopScore API.
//
// `USE_MOCK_DATA` is kept only so the root layout can warn when a build is
// configured with the obsolete flag.

export const USE_MOCK_DATA = process.env.EXPO_PUBLIC_USE_MOCK_DATA === "true";
