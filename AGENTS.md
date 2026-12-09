# Agent Guidelines — PadaHub Mobile Companion

## Project Overview

PadaHub is a React Native (Expo) mobile companion app for pada.org (TopScore platform).
It communicates with the TopScore REST API at `https://pada.usetopscore.com`.

## Key Files

| File | Purpose |
|------|---------|
| `docs/topscore_api.md` | **Source of truth** for TopScore API behavior |
| `lib/apiClient.ts` | HTTP client (GET/POST, auth, response unwrapping) |
| `lib/api/cache.ts` | Variant-aware in-memory GET cache (LRU, per-user) |
| `lib/api/retry.ts` | Retry policy, `Retry-After` handling, abortable sleep |
| `lib/endpointCatalog.ts` | Single source of truth for endpoint verification status |
| `lib/urlUtils.ts` | URL construction helpers + in-app browser host allowlist |
| `services/auth.ts` | Token-broker auth client (login, refresh, logout) |
| `supabase/functions/topscore-token/index.ts` | Server-side OAuth broker (holds client_id/secret) |
| `services/topscore.ts` | All TopScore API calls (events, teams, games, etc.) |
| `lib/mappers/topscore.ts` | Raw API response → typed domain models |

## TopScore API Conventions (read `docs/topscore_api.md` first)

- **Only GET and POST** are supported — no PUT/PATCH/DELETE.
- Single-resource lookups use query params: `/api/events?id=X` NOT `/api/events/{id}`.
- Response wrapper: `{ status: number, count: number, result: T|T[], errors: [] }`.
- **OAuth2 only.** The app sends `Authorization: Bearer <access_token>`. Basic Auth
  (`auth_token` query param) and the `api_csrf` HMAC signer have been removed.
- The OAuth `client_id`/`client_secret` live only in Supabase secrets and are used
  by the `topscore-token` edge function. Never reintroduce them into the app.

## Code Style

- **No comments** unless the code is genuinely unclear or an unusual pattern requires explanation.
- Use TypeScript strict mode. Prefer `unknown` over `any`.
- All API field names from TopScore stay snake_case in mapper types (`ApiPerson`, `ApiEvent`).
- Internal domain models use camelCase (`id`, `firstName`, `startDate`).
- Error messages: user-friendly, never leak internals.
- No `// TODO: remove before shipping` or similar — either fix now or open an issue.

## Adding New API Features

1. Check `lib/endpointCatalog.ts` to see if the endpoint is VERIFIED / DEPRECATED / SPECULATIVE.
2. If SPECULATIVE, prefer not adding it without first testing against `/api/help?endpoint=...`.
3. Add the mapping function in `lib/mappers/topscore.ts` if a new `Api*` type is needed.
4. Add the service function in `services/topscore.ts`.
5. Add a React Query hook in `hooks/useApi.ts`.
6. If adding a new domain model, add it to `types/index.ts`.

## Testing

- Unit tests: Jest. Mock `global.fetch` directly — do not use MSW.
- Test file location: same directory as the module, `*.test.ts` or `*.test.tsx`.
- Cover: response unwrapping, error paths, cache isolation, retry/Retry-After handling,
  URL normalization, token-broker requests, date parsing.
- End-to-end: Maestro flows in `e2e/`. Credentials come from `MAESTRO_TEST_EMAIL` /
  `MAESTRO_TEST_PASSWORD` — never hardcode them.

## Environment Variables

Client-visible vars use the `EXPO_PUBLIC_` prefix (`EXPO_PUBLIC_TOPSCORE_BASE_URL`,
`EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_ANON_KEY`, `EXPO_PUBLIC_PROJECT_ID`,
`EXPO_PUBLIC_USE_MOCK_DATA`). Server-side secrets (`TOPSCORE_CLIENT_ID`,
`TOPSCORE_CLIENT_SECRET`, `NOTIFY_FUNCTION_SECRET`, `EXPO_ACCESS_TOKEN`) belong in
Supabase secrets or CI — never in `.env` files that reach the bundle.

## Architecture Notes

- **Auth**: Tokens are obtained from the `topscore-token` edge function and stored in
  `expo-secure-store`. `memoryTokens` for session-only (non-persistent) mode. A session
  generation counter invalidates in-flight refreshes after logout.
- **Cache**: In-memory Map in `lib/api/cache.ts`, keyed by method + raw/data variant +
  user context. Cleared on auth change.
- **Deduplication**: In-flight GET requests share a Promise for the same cache key.
- **Retry**: 5xx → exponential backoff (2 attempts). 429 → honors `Retry-After` (clamped
  to 60s). 401 → forced token refresh + one retry. 4xx (except 408/429) → no retry.
- **Abortion**: All API calls accept `AbortSignal`. Cleanup in `finally` block.
- **Supabase writes**: edge functions only. `user_preferences` and `user_push_tokens`
  have no anon write path.

## DO NOT

- Do not add `// HACK`, `// FIXME`, or `// BUG` comments — either fix or open an issue.
- Do not commit credentials, tokens, or real API keys.
- Do not put the TopScore `client_id`/`client_secret` in the app bundle.
- Do not use `_method` override for write operations unless absolutely necessary and documented.
- Do not call speculative endpoints from production UI paths without guards.
- Do not change `lib/endpointCatalog.ts` verification statuses without running the verification script (`node scripts/verify-endpoints.js`) against a live TopScore server.