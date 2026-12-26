# Cloudflare Workers + D1 Migration Plan (PADA Mobile Companion Backend)

Status: **initial Worker (`0001_init.sql`, 2 crons) deployed 2026-12-24; hardening release
(`0002_hardening.sql`, 3rd cron `*/5 * * * *`, durable push jobs, client hardening) implemented and
locally verified, pending remote migration + deploy**. The Worker (`workers/`) and the client port
are complete with tests passing. Supabase stays deployed as the instant rollback until the
Cloudflare bake completes.

## 1. Decisions

- Single Cloudflare Worker `pada-api` (Free plan) serving `POST /v1/<function-name>` for every
  former Supabase Edge Function, plus new routes: `feedback`, `announcement-reads`,
  `announcement-signals`.
- Storage: one D1 database bound as `DB`. Fresh schema, **no Supabase data migration** (no active
  users). SQLite/D1 type mapping: `uuid -> TEXT`, `timestamptz -> TEXT` (ISO-8601 UTC),
  `boolean -> INTEGER` (0/1), `jsonb / text[] -> TEXT` (JSON), `bigserial -> INTEGER PRIMARY KEY
  AUTOINCREMENT`. Indexes and CHECK constraints carried over. No RLS (D1 is reachable only through
  the Worker). No `BEGIN`/`COMMIT` in migrations. Read replication is skipped for now.
- Realtime: **polling for Phase 5a** (no Durable Objects). Content-free `announcement_signals`
  rows (`{announcement_id, kind}` plus `author_id` / `audience_json` snapshot;
  `kind in created|updated|deleted`) are emitted by create/expire/toggle/delete. Delete emits a
  `deleted` signal first. `0002_hardening.sql` rebuilds `announcement_signals` without the
  `ON DELETE SET NULL` FK so the deleted announcement id is preserved, and snapshots the
  author/audience keys. `announcement-signals` filters rows per caller (`author_id` matches or
  `audience_json` intersects the caller's audience keys, always including `pada-global`);
  legacy unfiltered rows that do not match are hidden but still advance `latestId`. Clients poll
  `announcement-signals` with a cursor (`afterId`) and refetch `list-announcements`.
- Durable urgent push fan-out: `notifyUrgent` resolves recipients, then processes Expo chunks in
  a bounded time budget while persisting progress in D1 `push_delivery_jobs` (deterministic
  `id = announcement_id`, `delivered_count`, `notified`, `stale_removed`, `attempts`,
  `locked_until`). Leftover chunks and failed Expo passes stay `pending` with a retry lock and
  are resumed by the `*/5 * * * *` cron (plus the hourly sweep); duplicate notify calls are
  idempotent. Free-plan compatible (no Queues/Durable Objects).
- Telemetry retention: **30 days**. Three Worker cron triggers in `wrangler.jsonc`:
  `*/5 * * * *` resumes due `push_delivery_jobs`; `23 * * * *` cleans caches, pages, old signals,
  90-day feedback, rate limits, audience cache, runtime locks, finished push jobs, then resumes
  push jobs; `17 3 * * *` purges `perf_events` older than 30 days.
- TopScore remains the source of truth. Audience-scoped announcements stay server-filtered.
  `NOTIFY_FUNCTION_SECRET` / `SERVICE_SECRET` / `API_KEYS` protect privileged routes.
- Brief write freeze + forced OTA cutover: flip `EXPO_PUBLIC_API_URL` to the Worker origin, freeze
  writes on Supabase, deploy Worker, force OTA, verify, then decommission Supabase after bake.
- TopScore OAuth credentials, Expo access token and shared secrets live only in Worker secrets
  (never committed).
- `sync-team-members` service auth: there is no `SUPABASE_SERVICE_ROLE_KEY` in the Worker. Use
  `SERVICE_SECRET` (fallback `NOTIFY_FUNCTION_SECRET`) compared in constant time against
  `body.serviceToken` or `Authorization: Bearer`.

## 2. Worker layout

```
workers/
  wrangler.jsonc          # Worker config, D1 binding DB, 3 cron triggers
  migrations/0001_init.sql
  migrations/0002_hardening.sql  # signal rebuild, role_sync_state nullable fix,
                                 # push_delivery_jobs, rate_limits, audience_cache, runtime_locks
  src/
    index.ts              # /v1/<name> router, central API-key gate, self-auth exemptions
    scheduled.ts          # push job resume (*/5 + :23) + cache/limits cleanup (:23) + perf (03:17)
    types.ts
    shared/               # cors, http, cache (D1 store), topscore, tsSequential, announcements,
                          # roles, runtime, sql, mappers, padaExtract, perfValidation
    routes/               # announcements, notify, roles, user, home, cache, token, pages, perf
  tests/                  # vitest + node:sqlite D1 shim applying real migrations
```

## 3. Routes (16 ported + 3 new)

| Route | Notes |
| --- | --- |
| `create-announcement` | Validation, sanitized content allowlist `b,i,u,em,strong,br,p`, `pada_org` admin-only forcing `league`/`pada-global`, audience row + `created` signal (with author/audience snapshot), urgent → `ctx.waitUntil` durable notify. |
| `manage-announcement` | org admin / author / coordinator (non-`pada_org`) / team mirror admin. delete emits signal (preserving `announcement_id`) then deletes; expire sets `expires_at=now`; toggle_urgent updates + notifies when becoming urgent (not expired). |
| `list-announcements` | TopScore-verified, audience-scoped D1 SQL (replaces RPCs), `get` ignores expiry and validates UUID, list paginated with `total/hasMore/nextOffset`. |
| `notify-urgent-announcement` | Self-auth (exempt from central API-key gate): `x-notify-secret` == `NOTIFY_FUNCTION_SECRET`, or `Bearer` == `SERVICE_SECRET` (hash + constant-time compare). Re-reads announcement and only sends when urgent. TopScore recipient resolution (registrations → roster fallback) with embedded `fields%5B%5D=Divisions` for division matching; D1 mirror fallback for team/division when credentials are absent or TopScore fails; `pada-global` → all push tokens. Respects preferences; dedupes shared device tokens; Expo batches of 100; removes `DeviceNotRegistered`; requires `EXPO_ACCESS_TOKEN`. Delivery is persisted/resumable via `push_delivery_jobs` (deterministic `id = announcement_id`) and resumed by cron. |
| `sync-team-members` | Staff (org admin/coordinator via `app_roles`) or service secret; self-auth route (exempt from central API-key gate). Upserts `teams`/`team_members` from current-event registrations, counts distinct teams/members, prunes stale members of synced teams, and returns 502 without mutating on TopScore failure. |
| `sync-my-roles` | Per-caller self-seed of `team_members` / `app_roles` via TopScore role probes + registrations oracle. Manual `app_roles` rows untouched; pruning only when all probes succeeded; records success/failure in `role_sync_state` (nullable `synced_at` on first-time failure via `0002`). |
| `me-bootstrap` | Consolidated identity/capabilities; role sync TTL 24 h in `role_sync_state`, forced when `forceRoleSync: true`; surfaces `roleSyncError`; per-person in-flight dedupe. |
| `user-capabilities` | `user-capabilities` response; `team_roles` only when `includeTeamRoles === true`. |
| `user-preferences` | TopScore token check + person match; `get|upsert|delete`; strict validation, upsert merges onto existing row. |
| `register-push-token` | Token ownership validation; `register|unregister|unregister_all`; detaches device token from other accounts first. |
| `home-bootstrap` | Aggregated Home payload, per-user D1 cache row (`home.bootstrap:<personId>:<from>:<to>`), 45 s fresh / 10 min stale, cache only when no live-window game and no partial errors. Phase 1: derived `nextGame`/`upcomingGames`/`recentGames` removed. |
| `topscore-cache` | Allowlisted SWR cache on D1; 120 req/min per IP; user-scoped keys hashed; live-sensitive resources bypass cache when body contains a live-window game; app-token 401/403 falls back to caller token without caching. |
| `topscore-token` | OAuth broker; only `password` / `refresh_token`; `client_credentials` rejected. OAuth whitelist/64 KB body cap; central `apikey`/`Bearer` gate against `API_KEYS` (fail closed in `index.ts`); D1-backed failure-only password budget (10/account + 30/client per 10 min) cleared on success, refresh 60/client per 5 min; `Cache-Control: no-store`. |
| `pada-pages` | Static page allowlist + event slug regex; D1 snapshots with page/event TTLs, negative caching, ETag/304, per-key single-flight, upstream 12 s timeout, 3 MB cap. |
| `perf-log` | Up to 50 events, 128 KB body, 120 req/min per IP, strict validation, 204. |
| `feedback` (new) | Validated feedback insert (replaces direct Supabase insert). |
| `announcement-reads` (new) | Token-verified read receipt insert (`INSERT OR IGNORE`). |
| `announcement-signals` (new) | Cursor poll of content-free signals for clients (`afterId` → rows + `latestId`), filtered per caller by snapshotted author/audience (hidden rows still advance `latestId`). |

Central auth gate: every `/v1/*` route requires `apikey` (or `Bearer`) in `API_KEYS` in
`handleFetch`, except the explicitly self-authenticated `notify-urgent-announcement` and
`sync-team-members` routes. Rate-limit keys use `cf-connecting-ip` only (never `x-real-ip`).
Migrations are applied in sorted order; `0002_hardening.sql` is required on any database that
already ran `0001_init.sql` (no `BEGIN`/`COMMIT`).

## 4. Phase 1 optimizations (applied during the port)

1. Client telemetry sampled once per session at `PERF_SAMPLE_RATE = 0.15` (sampling decision made
   on a session-level coin flip, not per call).
2. Telemetry retention reduced from 90 days to **30 days** (Worker cron and Supabase cron while
   both are live).
3. Derived game slices (`nextGame`, `upcomingGames`, `recentGames`) removed from the
   `home-bootstrap` payload, client types, and tests (Home already derives them locally).
4. Cache TTL tuning: `person.games` stale window 30–60 min (45 min), `games.list` stale window
   ~2 h, `home-bootstrap` trimmed payload.
5. `home-bootstrap`: `events` uses `start=current&order_by=start_date_asc&page=1&per_page=20&fields=lite`;
   teams `person_id, page=1, per_page=100`; games ±6 months, `per_page=100`, max 5 pages,
   concurrency 3; 60 req/min per IP.

## 5. Client changes

- New env constants: `API_URL` (`EXPO_PUBLIC_API_URL`), `API_KEY` (`EXPO_PUBLIC_API_KEY`, sent as
  `apikey` and `Authorization: Bearer`). Remove `SUPABASE_URL` / `SUPABASE_ANON_KEY` from client code.
- `lib/edge.ts` `invokeEdge` becomes a `fetch` to `${API_URL}/v1/<name>` preserving
  `{ data, error }` (HTTP status + `{error}` body mapped to `Error`). Supports per-call
  `{ signal, timeoutMs, retries }`: per-attempt timeout, retry backoff on network/timeout/429/5xx
  (not caller aborts or other 4xx), non-JSON 2xx rejected as an error, never throws, single
  `trackPerf` event per call. `services/api/cached.ts` and `services/padaPagesApi.ts` forward
  caller signals.
- `services/auth.ts` broker URL → `${API_URL}/v1/topscore-token` with `API_KEY`.
- `services/announcements.ts`: `fetchAnnouncements` / `fetchAnnouncementById` / create / manage /
  push-token calls go through `invokeEdge`; read receipts go through `announcement-reads`;
  `subscribeToAnnouncements(onChange, onStatusChange?, userId?)` polls `announcement-signals` with
  one shared poller + cursor cache per signed-in user (isolated channel for anonymous callers),
  `setTimeout` scheduling with exponential backoff (capped at 5 min) and `CHANNEL_ERROR`, and
  pauses/resumes immediately with AppState foreground/background. `useAnnouncementsApi` passes
  `userId`.
- Notification preference fields `notificationTiming` (`immediate|batched|digest`) and
  `announcementCategories` (`all` default) are mapped/normalized in `services/preferences.ts`,
  preserved in `store/settingsStore.ts` and `app/settings/notifications.tsx` save/reset paths.
- `hooks/api/useAnnouncementsApi.ts`: hook keeps invalidating on subscription callbacks (polling
  service preserves the subscribe/status interface).
- `services/feedback.ts`: posts to `/v1/feedback` via `invokeEdge`.
- `services/preferences.ts`, `services/capabilities.ts`, `services/api/cached.ts`,
  `services/api/teams.ts` (team roles via `me-bootstrap` / `user-capabilities` instead of direct
  Supabase table read), `services/padaPagesApi.ts`: use `invokeEdge`.
- `lib/perf.ts`: posts batches via `invokeEdge("perf-log", ...)`; session-level sampling 0.15.
- Remove `services/supabase.ts` and `@supabase/supabase-js` dependency after cutover.
- Update `.env.example`, `eas.json` / EAS env docs, tests and mocks for the new modules.
- Add `workers` CI job (typecheck, vitest, `wrangler deploy --dry-run`).

## 6. Deployment status

### Deployed 2026-12-24 (initial cutover)

The backend is deployed and provisioned:

- D1 database `pada-api-db` (`2a785014-f334-477e-aefd-6e830463bb84`, region
  ENAM) created and `0001_init.sql` applied remotely; schema verified.
- Worker `pada-api` deployed at `https://pada-api.padahub.workers.dev`
  (`workers_dev: true`, `preview_urls: false`); cron schedules `23 * * * *`
  and `17 3 * * *` active (the hardening release adds `*/5 * * * *`).
- Worker secrets configured: `TOPSCORE_CLIENT_ID`, `TOPSCORE_CLIENT_SECRET`,
  `EXPO_ACCESS_TOKEN`, `NOTIFY_FUNCTION_SECRET`, `SERVICE_SECRET`, `API_KEYS`.
- Smoke checks passed: `/health`, auth gates, `topscore-token` (upstream
  rejects fake credentials with an OAuth `invalid_grant` / invalid credential
  response, confirming client creds are accepted), `topscore-token`
  `client_credentials` rejected, `perf-log`, `feedback` validation,
  `announcement-signals`, `pada-pages`, and unknown-route 404. Smoke D1 rows
  were cleaned up.
- EAS project environments `production`, `preview`, and `development` contain
  `EXPO_PUBLIC_API_URL=https://pada-api.padahub.workers.dev`,
  `EXPO_PUBLIC_API_KEY`, and `EXPO_PUBLIC_TOPSCORE_BASE_URL`; legacy
  `EXPO_PUBLIC_SUPABASE_*` variables were removed from EAS production.
  Client API key lives in EAS env, not in `eas.json`.
- Supabase rollback stack: `supabase/migrations/20261223000100_perf_retention_30d.sql`
  applied to `demtbjvkxpkylhdmafxk` and recorded in migration history; pg_cron
  job `perf-events-retention` now deletes rows older than 30 days.

### Pending deployment (hardening release)

`0002_hardening.sql` has **not** been applied remotely and the Worker has **not**
been redeployed with the hardening changes yet. To ship:

1. Apply the additive migration: `cd workers && npm run db:migrate:remote`
   (rebuilds `announcement_signals` without the FK + adds author/audience
   snapshot, rebuilds `role_sync_state` with nullable `synced_at`, creates
   `push_delivery_jobs`, `rate_limits`, `audience_cache`, `runtime_locks`, and
   drops redundant indexes).
2. Deploy the Worker: `cd workers && npm run deploy`, then confirm the third
   cron `*/5 * * * *` is active alongside `23 * * * *` and `17 3 * * *`.
3. Smoke-check `/health`, central `API_KEYS` gate (including self-auth
   exemptions), token limits/whitelist, announcement signal filtering,
   durable push job resume via `push_delivery_jobs`, and role sync state.

Remaining cutover steps:

1. Build/ship the app or OTA update consuming the new EAS env values; verify
   login, dashboard, teams, announcements (list, read receipts, polling), push
   token registration, preferences, feedback, and perf telemetry on device.
2. Freeze Supabase writes, run the bake window, then decommission the legacy
   Supabase edge functions/project once the rollback window closes. The legacy
   Supabase functions and `supabase/schema.sql` are kept as rollback reference
   only; their Deno tests are no longer run in CI.

## 7. Rollback

Keep Supabase project and its edge functions untouched during bake. Rolling back is reverting
`EXPO_PUBLIC_API_URL` / `EXPO_PUBLIC_API_KEY` in the OTA env (or force a rollback OTA to the
previous update) and re-enabling Supabase writes. No data migration is needed because Cloudflare
started fresh.
