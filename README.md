# PadaHub — Mobile Companion App

**PadaHub** is the official mobile companion application for Pada.org. Built with React Native, Expo, and NativeWind, it leverages the TopScore API for read-only league viewing while using a Cloudflare Worker (`pada-api`, Workers + D1) for custom features like announcements, captain-only live score reporting, push notifications, feedback, and read-through caching. The legacy Supabase backend stays deployed as an instant rollback until the Cloudflare bake completes (see [`docs/cloudflare-migration-plan.md`](docs/cloudflare-migration-plan.md)).

## Features

- **Authentication**: OAuth2 login with Pada.org / TopScore credentials, brokered through a server-side edge function so no client secret ships in the app.
- **Registrations**: View all registered leagues, teams, and events.
- **Teams**: The teams you are registered on (current + past seasons) with their game schedules.
- **Schedule**: Your games from pada.org — week view by default, expandable to a month view, past and future.
- **Explore**: PADA's own pages (About, Youth, Fields, Rules, Resources, …) rendered inside the app.
- **Announcements**: Broadcasts from league admins and team captains.
- **Live Score Reporting**: Captains can report game scores straight to the app.

### Where the data comes from

| Screen | TopScore endpoint |
|---|---|
| Teams | `GET /api/teams?person_id={personId}` (`active=true` for the current season) |
| Schedule | `GET /api/games?person_id={personId}&min_date=…&max_date=…` |
| Team schedule | `GET /api/games?team_id={teamId}` |
| Game detail | `GET /api/games/show?id={gameId}` |
| Event detail | `GET /api/events?id={eventId}&fields[]=Location` |
| Team detail | `GET /api/teams/show?id={teamId}` |
| Explore events | `GET /api/events?start=current&fields[]=Location` |
| Profile | `GET /api/persons/me` |

TopScore has no articles/pages endpoint, so the Explore pages are the real pada.org
pages rendered in an in-app WebView (`app/browse.tsx`) instead of API data.

Single-record lookups (`/api/events?id=…`, `/api/games/show?id=…`,
`/api/teams/show?id=…`) still return their record inside the envelope's `result`
**array**. `lib/apiClient.ts` exposes `unwrapSingle()` for these; using a record
directly without unwrapping yields an empty screen.

## Project Structure

- `app/` — Expo Router file-based screens and layouts.
- `components/` — UI components and domain views (Button, Avatar, Card).
- `constants/` — Config, colors, and Mock Data fixtures.
- `services/` — TopScore API interactions and Worker API clients.
- `store/` — Zustand state management (auth handling).
- `types/` — Shared TypeScript models.
- `workers/` — Cloudflare Worker (`pada-api`) + D1 schema, shared modules, routes, and tests.
- `supabase/` — Legacy Supabase schema, edge functions, and migrations (rollback only after cutover).

## Authentication Architecture

The TopScore OAuth `client_id` / `client_secret` **never ship in the app bundle**.
The app has no Basic Auth path and no `api_csrf` signer.

```
app  ──►  Cloudflare Worker (pada-api)  ──►  TopScore OAuth
          /v1/topscore-token                 (client_id + client_secret live here)
```

- `workers/src/routes/token.ts` holds `TOPSCORE_CLIENT_ID` and
  `TOPSCORE_CLIENT_SECRET` as Worker secrets and supports only the
  `password` and `refresh_token` grants. `client_credentials` is deliberately
  not exposed: it returns a token belonging to the OAuth key owner, which a
  mobile client must never hold. The Worker fails closed unless `API_KEYS` is
  configured and the request carries one of those keys.
- `services/auth.ts` calls that broker at `${EXPO_PUBLIC_API_URL}/v1/topscore-token`
  with the app key and receives short-lived access tokens. The app sends them as
  `Authorization: Bearer …`.
- `lib/apiClient.ts` refreshes an expired token on a `401` and retries once.
- `services/auth.ts` tracks a session generation counter so an in-flight refresh
  that was started before sign-out can never write tokens back after logout.

Only these values are client-visible (`EXPO_PUBLIC_*` is embedded in the bundle):

| Variable | Purpose |
|---|---|
| `EXPO_PUBLIC_TOPSCORE_BASE_URL` | TopScore REST base URL |
| `EXPO_PUBLIC_API_URL` | Cloudflare Worker origin (`https://pada-api.<subdomain>.workers.dev`) |
| `EXPO_PUBLIC_API_KEY` | Caller key matching the Worker `API_KEYS` secret (not a secret) |
| `EXPO_PUBLIC_PROJECT_ID` | Optional Expo push project id |
| `EXPO_PUBLIC_USE_MOCK_DATA` | Deprecated; mock data mode was removed |
| `EXPO_PUBLIC_PERF_LOGGING` | `1` sends sampled (15% of sessions) performance telemetry to the Worker `perf-log` route (set in EAS preview/production profiles) |
| `EXPO_PUBLIC_EDGE_CACHE` | Optional kill switch; set to `0` to bypass the `topscore-cache` read-through cache and call TopScore directly |

Server-side only (Cloudflare Worker secrets; never in the app bundle):

| Secret | Used by |
|---|---|
| `TOPSCORE_CLIENT_ID` | `topscore-token`, `notify-urgent-announcement`, `sync-team-members` |
| `TOPSCORE_CLIENT_SECRET` | `topscore-token`, `notify-urgent-announcement`, `sync-team-members` |
| `NOTIFY_FUNCTION_SECRET` | `notify-urgent-announcement` shared-secret check |
| `SERVICE_SECRET` | Service bearer token for internal callers (falls back to `NOTIFY_FUNCTION_SECRET`) |
| `EXPO_ACCESS_TOKEN` | Expo push delivery |
| `API_KEYS` | Comma-separated or JSON-array caller keys accepted by the Worker (fails closed when unset) |

Optional Worker vars: `TOPSCORE_BASE_URL`, `TOPSCORE_OAUTH_URL`, `PADA_ORG_URL`.
The legacy Supabase deployment still uses `SUPABASE_PUBLISHABLE_KEYS` for its
`topscore-token` broker while it remains available for rollback.

> **Known exposure.** A TopScore client secret was committed to this repository
> before the broker architecture existed. The leaked values have been scrubbed
> from git history with `git filter-repo`. The credential must still be
> **rotated with TopScore** and the old value revoked — treat the repository
> history as public.

## Data Access Rules

Clients have **no direct database access**. Every backend call goes to the
Worker as `POST ${EXPO_PUBLIC_API_URL}/v1/<route>` (or direct TopScore reads),
and D1 is reachable only through Worker bindings:

- `list-announcements` verifies the caller's TopScore token, resolves their
  audience, and returns only announcements targeted at them. `announcement_reads`
  stores read receipts; read state is also cached locally.
- `announcement_signals` — content-free cursor rows (`{announcement_id, kind}`).
  Clients poll it with `afterId` and refetch `list-announcements`; announcement
  rows are never broadcast.
- `user_preferences`, `register-push-token`, and `feedback` are the only write
  paths for those tables, each verifying the caller's TopScore token.
- `teams`, `team_members`, `divisions`, `app_roles`, and `role_sync_state` are
  maintained server-side from TopScore.

The legacy Supabase policies below apply only while the rollback deployment is
still live:

- `announcements` — **not** readable with the anon key. Reads go through the
  `list-announcements` edge function, which authenticates the TopScore token,
  resolves the caller's audience, and reads through service-role-only SQL
  functions. `announcement_audiences` and `app_roles` are service-role only as
  well.
- `announcement_reads` — insert-only for the client; there is no world-readable
  policy, so read state stays local and aggregate reads would need a function.
- `announcement_signals` — content-free realtime signal rows (SELECT only, no
  client inserts). Announcement rows are never broadcast.
- `teams`, `team_members`, `divisions` — `SELECT` only.
- `user_preferences`, `user_push_tokens` — **no** anon write path; the
  `user-preferences` and `register-push-token` edge functions are the only
  writers.
- `feedback` — bounded field lengths enforced by `CHECK` constraints.

The in-app browser (`components/ui/InAppBrowser.tsx`) only renders `https`
URLs whose host is `pada.org`, `usetopscore.com`, or `ultimatecentral.com`.
Top-frame navigation stays inside that allowlist; links to any other host are
handed to the OS browser. `openUrl` accepts only `https:`, `mailto:`, and
`tel:` targets without embedded credentials.

## Running Locally

The app always talks to the live TopScore API. Mock data mode has been removed — the old
`EXPO_PUBLIC_USE_MOCK_DATA` fixtures were never wired into the service layer. If the flag
is still set, the app shows a warning banner and uses live data.

The app runs in **Expo Go** for UI and functional checks (`npm run go`). Expo Go does not ship the `expo-observe` native module, so `lib/observability.ts` loads it defensively and telemetry becomes a no-op there. Push notifications, OTA updates, and Observe need a **development build** (`expo-dev-client`, step 4) served with `npm run dev`.

### 1. Install dependencies

```bash
npm install --legacy-peer-deps
```

### 2. Start Metro

```bash
npm run go       # expo start --go (Expo Go, e.g. for UI/functional checks)
npm run dev      # expo start --dev-client (development build)
```

### 3. Open the app

- **Physical Android device** (no SDK or `adb` required): install a development build (step 4), open it, tap **Scan QR code**, and scan the terminal QR. Alternatively enter the URL printed on the `Metro:` line, for example `http://192.168.1.20:8081`. The phone must be on the same Wi-Fi as this machine.
- **Android emulator or USB device**: install the Android SDK (see [Android SDK setup](#android-sdk-setup)), then press **a**, or run `npm run android` to build, install, and launch.
- **iOS**: on macOS, press **i** or run `npm run ios`.
- **Web**: `npm run web`.

> The development-build QR encodes `exp+pada-buddy://?__expo_url=http://<host>:8081`. Do not scan it with Expo Go, and do not paste it into the launcher's server field — that field expects the plain `http://<host>:8081` URL.

### 4. Build a development client

Only needed once, and again whenever native dependencies change:

```bash
npx expo run:android   # local build, requires the Android SDK
# or a cloud build (no SDK needed):
npx eas-cli@latest build --profile development --platform android
```

### Android SDK setup

`npm run android` and the **a** shortcut need `adb` and the Android SDK. If the CLI reports `Failed to resolve the Android SDK path` or `'adb' is not recognized`:

1. Open Android Studio → **More Actions → SDK Manager** and install **Android SDK Platform-Tools**, an **SDK Platform**, and (for an emulator) **Android Emulator** plus a system image.
2. Point the tools at the SDK (open a new terminal afterwards):

   ```powershell
   $sdk = "$env:LOCALAPPDATA\Android\Sdk"
   [Environment]::SetEnvironmentVariable("ANDROID_HOME", $sdk, "User")
   [Environment]::SetEnvironmentVariable("ANDROID_SDK_ROOT", $sdk, "User")
   [Environment]::SetEnvironmentVariable("JAVA_HOME", "C:\Program Files\Android\Android Studio\jbr", "User")
   $p = [Environment]::GetEnvironmentVariable("Path", "User")
   [Environment]::SetEnvironmentVariable("Path", "$p;$sdk\platform-tools;$sdk\emulator", "User")
   ```

3. Verify with `adb devices`, then run `npm run android`.

## Troubleshooting

### "Error loading app" in the development client

The launcher shows this when it cannot fetch the JS bundle. The message tells you which URL it tried:

| Message | Cause | Fix |
| --- | --- | --- |
| `Expected URL scheme 'http' or 'https' but was 'exp+pada-buddy'` | A dev-client URL was used as the server address, or a stale *Recently opened* entry. | Tap **RESET** next to *Recently opened*, then connect to `http://<host>:8081`. |
| `Invalid URL host: ""` | The URL has no host, e.g. a bare `http://` or `http://:8081`. | Enter the full server URL, host included: `http://192.168.1.20:8081`. |

If the launcher keeps failing, clear its saved state and reopen the app from `npm run dev`:

```bash
adb shell pm clear org.pada.padabuddy
```

### Expo Go vs development build

Expo Go is fine for UI and functional checks (`npm run go`). `expo-observe` is loaded through a
guard in `lib/observability.ts`, so its missing native module no longer crashes startup — telemetry
is simply disabled. `react-native-maps` and the other runtime native modules match the versions
bundled in Expo Go. Remote push notifications, OTA updates, and Observe still require the
development build from step 4 (`npm run dev`), a preview build, or a production build.

### Blank screen after startup

If startup logs complete (`[FontDiag] native font loading is healthy`, `authStore: no tokens found, not
authenticated`) and the route renders in the logs but the device shows nothing, the styling engine and the
Expo SDK are out of step. `nativewind` and `react-native-css` are version-locked to each other *and* to an
Expo SDK; a mismatched pair fails silently on native only, while the web build keeps rendering.

| `nativewind` | `react-native-css` | Tested against |
| --- | --- | --- |
| `5.0.0-rc.2` | `4.0.0-rc.1` | Expo 58.1.x, RN 0.88.1, React 19.3, Reanimated 4.7.1, Worklets 0.13.0 |
| `5.0.0-rc.1` | `3.1.0-rc.1` | Expo 57.x, RN 0.86.3 — **do not use on SDK 58** |

Upgrade both together, keep `lightningcss` pinned (`overrides` in `package.json`), then restart Metro with
`npx expo start --clear` so the cached CSS transform is rebuilt.

### Stuck on "starting up"

The root layout waits for `useAuthStore().initialize()` before rendering. If the startup logs show
`Font loading failed … Cannot read property 'getAssetByID' of undefined`, `expo-asset` is resolving the
`react-native` import to the `react-native-css` component proxy instead of the real module, so
`Asset.fromModule()` cannot read `AssetRegistry`. `react-native-css` 4.x re-exports the full `react-native`
surface from its shim; `metro.config.js` additionally pins that import back to the real `react-native` for
`expo-asset`, so keep that override if you downgrade the styling engine.

In development the app also logs a `[FontDiag]` block at startup (`lib/fontDiagnostics.ts`) with the
platform, React Native and Expo package versions plus the result of each font-loading stage:

| Stage | Failed / timed out means |
| --- | --- |
| `native-module` | `ExpoFontLoader` is missing from the build — the dev client predates the native modules. Rebuild it. |
| `asset-download` | The `.ttf` could not be fetched from Metro — check the device can reach the Metro server on the LAN. |
| `native-load` | The native font registration never settled — the dev client's native `expo-font` is out of sync. Rebuild it. |

## Moving to Production

The deploy order matters: **D1 schema → Worker secrets → Worker deploy → app config → build.**

> **Current deployment (2026-12-24):** Worker `pada-api` is live at
> `https://pada-api.padahub.workers.dev` with D1 database `pada-api-db`
> (`0001_init.sql` applied remotely), all Worker secrets configured, and cron
> triggers `23 * * * *` + `17 3 * * *` active. The EAS project environments
> `production`, `preview`, and `development` contain `EXPO_PUBLIC_API_URL`,
> `EXPO_PUBLIC_API_KEY`, and `EXPO_PUBLIC_TOPSCORE_BASE_URL`; the legacy
> Supabase variables were removed from EAS. The Supabase rollback stack also
> has the 30-day perf-retention migration applied.

For a fresh environment, follow these steps:

1. Deploy the Worker backend:
   ```bash
   cd workers
   npm install
   npx wrangler d1 create pada-api-db        # paste database_id into wrangler.jsonc
   npx wrangler d1 migrations apply pada-api-db --remote
   npx wrangler secret put TOPSCORE_CLIENT_ID
   npx wrangler secret put TOPSCORE_CLIENT_SECRET
   npx wrangler secret put NOTIFY_FUNCTION_SECRET
   npx wrangler secret put SERVICE_SECRET
   npx wrangler secret put EXPO_ACCESS_TOKEN
   npx wrangler secret put API_KEYS
   npm run deploy
   ```
   **Rotate the TopScore credentials first** — the previous pair is in the git
   history (see the note above).
2. Update `.env` and the EAS environments (production/preview/development) with
   only the client-visible values matching `.env.example`:
   - `EXPO_PUBLIC_TOPSCORE_BASE_URL=https://pada.usetopscore.com`
   - `EXPO_PUBLIC_API_URL=https://pada-api.<your-subdomain>.workers.dev`
   - `EXPO_PUBLIC_API_KEY=<one of the Worker API_KEYS>`
   Keep `EXPO_PUBLIC_API_KEY` in EAS environment variables (not `eas.json`).
3. The legacy Supabase project and its edge functions stay untouched as rollback
   during the bake window; see [`docs/cloudflare-migration-plan.md`](docs/cloudflare-migration-plan.md)
   before decommissioning them.
4. Make sure `EXPO_PUBLIC_USE_MOCK_DATA` is **NOT** set to `"true"` in `.env` (mock mode was removed; the app always uses live data).
5. Configure push notifications (FCM for Android, APNs for iOS) and the
   Google Maps key for Android — see [`docs/native-credentials.md`](docs/native-credentials.md).
6. Run `npx expo prebuild` then `npx expo run:android` or `npx expo run:ios` to build.
7. Production builds upload JS source maps and native debug symbols for Expo
   Observe automatically (`eas.json`). See [`docs/observe.md`](docs/observe.md);
   set `EXPO_PUBLIC_OBSERVE_DISPATCH_IN_DEBUG=1` only when testing telemetry in
   a development build.

### Smoke checklist (device)

1. Sign in → dashboard loads **your** teams (not another user's).
2. Team detail shows a roster.
3. Announcements list loads; opening one marks it read (badge decrements).
4. Report a score as a captain; the score updates.
5. Open an in-app page → only `https` allow-listed hosts render.
6. Enable airplane mode → the offline banner appears and disappears on reconnect.

### Performance monitoring (Expo Observe)

Production builds report startup, per-route navigation, custom events, and
errors to [Expo Observe](https://docs.expo.dev/eas/observe/introduction/).
Instrumentation lives in `lib/observability.ts`; setup, event catalog, and the
CLI queries are documented in [`docs/observe.md`](docs/observe.md). The native
module needs a development or production build; in Expo Go telemetry is a no-op.
Debug builds stay silent unless `EXPO_PUBLIC_OBSERVE_DISPATCH_IN_DEBUG=1`.

## Testing

```bash
npm run typecheck    # tsc --noEmit
npm test             # jest (unit)

# Cloudflare Worker
cd workers
npm run typecheck
npm test             # vitest (routes + shared modules)
npm run deploy:dry-run
```

End-to-end tests use [Maestro](https://maestro.mobile.dev/):

```bash
MAESTRO_TEST_EMAIL=... MAESTRO_TEST_PASSWORD=... npm run test:e2e
```

Credentials come from the environment and are never committed. CI (`.github/workflows/ci.yml`)
runs the typecheck, the unit tests, and a secret scan on every push and pull request.


### How announcements flow in production

1. All backend routes are served by the single Cloudflare Worker `pada-api`
   (`POST /v1/<name>`), with D1 schema in `workers/migrations/0001_init.sql`.
   Deploy with `cd workers && npm run deploy` after applying D1 migrations and
   Worker secrets (see "Moving to Production" above).
2. `create-announcement` / `manage-announcement` emit content-free
   `announcement_signals` rows (`created` / `updated` / `deleted`) in D1 and
   invoke urgent push delivery in-process via `ctx.waitUntil(notifyUrgent(...))`.
   `notify-urgent-announcement` remains callable as an authenticated route with
   `x-notify-secret`, but no database webhook is required.
3. Recipient resolution happens at send time directly against the TopScore API (no team sync required). Calls are paced (400ms apart) and retried on HTTP 429:
   - **Team announcement** -> games for that team (`/api/games?team_id=`) -> distinct recent/upcoming event ids -> `/api/persons?team_id&event_id=...` rosters.
   - **League/event announcement** (target id is an event) -> `/api/registrations?event_id=` (uses the author's token - coordinators/admins only, may 403) -> falls back to per-team rosters via `/api/teams?event_id=` + `/api/persons`.
   - **Division announcement** (target id is a division name) -> events whose division matches -> per-event resolution as above. On TopScore installs without event division data this resolves nobody; it then falls back to the `team_members` table.
   - **pada-global** (PADA org-wide) -> every registered device.
   The resolver prefers the **author token** (passed from `create-announcement`, letting coordinate-level roles read registrations); otherwise it uses a `client_credentials` grant made with the `TOPSCORE_CLIENT_ID` / `TOPSCORE_CLIENT_SECRET` Worker secrets. Final fallback is the `team_members` table. Delivery is filtered by `user_preferences` (push enabled and per-type toggles; only urgent posts push), deduplicated per device token, and sent via Expo Push using `EXPO_ACCESS_TOKEN`. Dead tokens (`DeviceNotRegistered`) are deleted automatically. Marking an existing announcement urgent in the app triggers the same push path.
4. Clients read announcements through the Worker `list-announcements` route (the caller's TopScore token proves identity; the Worker resolves their audience). Live updates arrive by polling `announcement-signals` with a cursor (`afterId`); signals carry no content, and the client refetches through `list-announcements` when a new signal lands.
5. Read receipts sync to `announcement_reads` through the Worker; push tokens sync through `register-push-token`, and preferences/feedback use their Worker routes (clients have no direct database access).
6. Org-admin / coordinator authority lives in the D1 `app_roles` table. `user-capabilities` returns those flags plus the caller's mirrored team roles; every login self-seeds the caller's own rows via `sync-my-roles`: it probes `/api/teams?person_id=me&registration_role=<role>` (a live role filter, verified 2026-12-10) for team roles, plus the `coordinator`/`admin` probes for the org-level flags and a registrations 403/200 oracle as a weak cross-check. Seeder rows carry `source='api-seed'` and are refreshed/revoked on each login; manually granted rows (`source='manual'`) are never modified. `sync-team-members` remains for whole-org refreshes from `/api/registrations` (coordinator/admin token required).

> Roster visibility caveat: the TopScore API only exposes rosters event-scoped (`/api/persons?team_id=X&event_id=Y`). "Current roster" for a team notification is therefore resolved from the team's most recent/upcoming events (up to 5). This matches how the app displays rosters.
