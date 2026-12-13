# AGENTS.md — PadaHub Mobile Companion

React Native (Expo) companion for pada.org. Talks to the TopScore REST API at
`https://pada.usetopscore.com` through the `topscore-token` Supabase function.

This file is an index. Details live in the files below — read them before
changing the area they cover.

| Topic | File |
|-------|------|
| API behaviour, auth, response shapes, verified map | `docs/topscore_api.md` |
| Roles, permissions, who can post announcements | `docs/topscore_roles.md` |
| Raw API probe output (140 endpoints, response shapes) | `docs/api/` |
| Endpoint verification status registry | `lib/endpointCatalog.ts` |
| Role normalization and role groups | `lib/roles.ts` |
| Client permission logic | `lib/permissions.ts` |
| TopScore request client / cache / retry | `lib/apiClient.ts`, `lib/api/` |
| TopScore calls and mappers | `services/topscore.ts`, `lib/mappers/topscore.ts` |
| Auth broker | `supabase/functions/topscore-token/index.ts` |
| Session renewal (Strategy A, biometric-gated credential envelope) | `services/sessionCredentials.ts`, `services/auth.ts` |
| Global 401 handling / session teardown | `lib/apiClient.ts`, `store/authStore.ts` |
| Offline query cache | `lib/queryPersister.ts` |
| Local error journal | `lib/crashReporting.ts` |
| Expo Observe (startup/route metrics, events, errors) | `lib/observability.ts`, `app/_layout.tsx`, `docs/observe.md` |
| Server-side announcement checks | `supabase/functions/create-announcement/index.ts` |
| Audience-scoped announcement reads | `supabase/functions/list-announcements/index.ts` |
| Capability + team-role resolution | `supabase/functions/user-capabilities/index.ts`, `supabase/functions/sync-my-roles/index.ts`, `supabase/functions/sync-team-members/index.ts` |
| Database schema and RLS | `supabase/schema.sql` |
| Research notes (unverified background) | `docs/memory_bank.md`, `docs/api_spec.txt`, `TopScore API User Information and Role-Based Access Control.txt` (role brief; claims verified/rejected in `docs/topscore_roles.md`) |
| Push notification and maps credential setup | `docs/native-credentials.md` |

## Non-negotiables

- **OAuth2 only.** Send `Authorization: Bearer <token>`. Never reintroduce
  `auth_token`, `api_csrf`, or Basic Auth. `client_id`/`client_secret` live only
  in Supabase secrets — never in the bundle or `.env`.
- **GET and POST only.** No PUT/PATCH/DELETE. Single resources use query params
  (`/api/events?id=X`); `/{id}` paths return 404.
- **Response envelope** is `{ action, status, count, result, errors }`.
  `/api/persons/me` returns an object; error responses add `is_auth`/`action`.
- **TopScore returns no user role.** Roles exist only as filters and on
  `/api/registrations` (coordinator-only). Team roles come from Supabase
  `team_members`; org-admin/coordinator authority comes from the
  service-role-only `app_roles` table; site capability comes from
  `is_desktop_edit_enabled` / `is_mobile_edit_enabled` (never coordinator
  authority). See `docs/topscore_roles.md`.
- **Announcements are audience-scoped server-side.** The `announcements` table
  has no anon `SELECT` policy; reads go through `list-announcements`, and
  realtime broadcasts only the content-free `announcement_signals` table.
- Roles on the wire use spaces (`"assistant coach"`); normalize through
  `lib/roles.ts`.
- Server-side permission checks are authoritative; client checks are UX.
- **Observe must never carry PII.** Event names, attributes, and reported error
  messages leave the device; keep emails, names, free text, and tokens out.
  `reportObserveError` redacts emails, `Bearer …` credentials, and secret query
  values, but it is not a security boundary. Do not double-report unhandled
  errors — `expo-observe` already records them. Debug builds only dispatch when
  `EXPO_PUBLIC_OBSERVE_DISPATCH_IN_DEBUG=1`.

## Conventions

- TypeScript strict, prefer `unknown` over `any`.
- No comments unless the code is genuinely unclear; no `TODO`/`FIXME`/`HACK`.
- API types stay snake_case (`ApiPerson`); domain models camelCase.
- Tests are colocated (`*.test.ts`), mock `global.fetch` directly (no MSW).
- `EXPO_PUBLIC_*` for client config; everything else is a Supabase secret.
- Do not change `lib/endpointCatalog.ts` statuses without running
  `node scripts/verify-endpoints.js` against the live API.

## Commands

```bash
npm run typecheck   # tsc --noEmit
npm test            # jest
npm run test:e2e    # maestro (creds from MAESTRO_TEST_EMAIL / MAESTRO_TEST_PASSWORD)
node scripts/probe-api.js                 # anonymous probe -> docs/api/
TOPSCORE_ACCESS_TOKEN=… node scripts/probe-api.js   # include user-scoped shapes
```
