# PADA Buddy — Performance & Loading Optimization Plan

**Status:** Finalized from grilling answers (2026-12-20)
**Project:** `E:\Projects\aicoding\pada-mobile-companion`
**Scope:** React Native client + Supabase backend (edge functions + Postgres). Zero paid services; free tiers only; current stack preferred.
**Validation device:** Android phone, dev client for iteration, preview/release build for real numbers.
**Rollout:** One big drop is acceptable; implement in the ordered phases below.

---

## 0. Decisions locked from the grilling

| Topic | Answer | Consequence for the plan |
| --- | --- | --- |
| Slow surfaces | Attendance, PADA pages, game detail, event detail, schedule, home refresh, home first paint, cold start/splash, biometric login | Every surface has a target budget in §1. |
| Symptom | Stale content that updates later | Make stale-while-revalidate instant and deliberate, label it, cut unnecessary refetches. |
| Trigger | Every navigation and app foreground | Revisit `staleTime`, `refetchOnMount`, `refetchOnWindowFocus`; stale-only pull-to-refresh. |
| Environment | Android dev client, fast Wi-Fi, no network errors, pure latency | Optimize RTTs, waterfalls, fan-out, and redundant work — not error resilience. |
| Data volume | ~60+ games in a 6-month window, maybe more | 100/page usually 1 page, but payload is large; trim fields, share one canonical "my games" query, consider server-composed home payload. |
| Freshness | Live game days 100% fresh; attendance fresh on open; announcements realtime; roles cached 12–24 h refreshed at login/foreground | Explicit live policy and TTL table (§8, §10). |
| Telemetry | expo-observe stays for crash/native; **performance events must be saved in Supabase**; release builds wired to Observe; dev-only logs allowed; **no hidden diagnostics screen** | Phase 0 builds a Supabase telemetry sink (`perf_events` via `perf-log` edge function) + baseline. |
| Backend | Edge functions + DB migrations allowed, CLI deploy rights on the project, test against prod | Phases 2–3 deploy additive migrations and backward-compatible functions; verify before wiring client. |
| TopScore | Read-only except score reporting | Score-report mutation must invalidate game/event/schedule caches. |
| Server cache | Server-side read-through cache acceptable; single aggregated endpoint acceptable; collapse startup capability work into one edge call | `topscore-cache`, `pada_org_pages` snapshots, `me-bootstrap`, `home-bootstrap`. |
| pada.org | Not controlled; scraping acceptable; pages rarely change → save snapshots | Snapshot pages and event prose in Postgres; WebView renders app-styled snapshot HTML; prose streams after TopScore content. |
| Offline | Schedule, teams, announcements, game detail show cached data with banner | Persisted cache must actually survive (`gcTime ≥ maxAge`) + freshness pill/offline banner. |
| Security | Biometric re-auth stays on **every** cold start; no shared-device concern | Cold start parallelizes everything around the biometric prompt; one prompt only. |
| Home above-fold priority | Announcements, events, teams, next upcoming game; public events can load after "my games" | Home data plan in §8.1. |
| Game detail | Header/score/time/location first; rosters, attendance, description, map lazy below fold; only user's teams + opponent names; no opponent attendance | Gate queries on visibility + membership; attendance only on expand. |
| Libraries | Small free MIT libs OK; prefer current stack | No new client libs expected (TanStack Query + persist, AsyncStorage, expo-image, WebView already present). |
| Constraints | Dev client (no Expo Go requirement); one big drop OK; unlimited time; nothing out of scope | Native modules are fine; phases are for engineering order, not release gating. |
| Unknowns | ETag headers, TopScore rate limits, lighter endpoints, upstream timings, metric targets, rollback | Targets defined in §1; unknowns answered by Phase 0 probes (§5.2). |

---

## 1. Goals, budgets, success metrics

All numbers are **p50 / p90** on the Android validation phone over fast Wi-Fi, measured on a **preview/release build** (dev-client numbers are recorded separately for iteration only). Baseline values are recorded in Phase 0 before any optimization; targets are the acceptance bar.

### 1.1 Latency budgets

| Metric | Target p50 | Target p90 |
| --- | --- | --- |
| Cold start: process start → **biometric prompt visible** | ≤ 800 ms | ≤ 1.5 s |
| Cold start: biometric success → **interactive Home with cached data** | ≤ 400 ms | ≤ 800 ms |
| Cold start: biometric success → **Home fresh data rendered** | ≤ 1.5 s | ≤ 2.5 s |
| Warm resume: foreground → stale/active refresh finished (Home) | ≤ 800 ms | ≤ 1.5 s |
| Navigation with cached data: tap → content on screen (no skeleton) | ≤ 100 ms | ≤ 200 ms |
| Navigation with cached data: tap → fresh data applied | ≤ 800 ms | ≤ 1.5 s |
| Navigation with no cache: tap → skeleton | ≤ 100 ms | ≤ 200 ms |
| Navigation with no cache: tap → first real content | ≤ 800 ms | ≤ 1.5 s |
| Schedule (from Home, cached) → fresh | ≤ 600 ms | ≤ 1.2 s |
| Game detail header (cold, no cache) | ≤ 700 ms | ≤ 1.2 s |
| Game detail below-fold sections (lazy, on scroll/expand) | ≤ 600 ms | ≤ 1.2 s |
| Attendance: expand → fresh counts rendered | ≤ 700 ms | ≤ 1.2 s |
| Event detail header (cold) | ≤ 700 ms | ≤ 1.2 s |
| Event prose (pada.org) streamed in after header | ≤ 1.0 s | ≤ 2.5 s |
| PADA static page: tap → rendered snapshot | ≤ 300 ms | ≤ 600 ms |
| Pull-to-refresh: stale items refreshed | ≤ 800 ms | ≤ 1.5 s |
| Live game refresh while focused | ≤ 1.0 s per refresh | ≤ 2.0 s |

Excluded from app latency: time the user spends inside the OS biometric dialog itself (tracked as its own metric).

### 1.2 Request / payload budgets

| Surface | Current (approx.) | Target |
| --- | --- | --- |
| Cold start critical edge calls | 2+ background capability calls immediately + token broker if expired | 0 critical; `me-bootstrap` (cache hit) + `home-bootstrap` in parallel after unlock; token broker only if token expired |
| Home cold | 1 person-games (up to 5 sequential pages) + 2 event lists × 50 + teams × 100 + announcements + capability calls | 1 aggregated `home-bootstrap` request (+ optional fire-and-forget telemetry batch). Client-only fallback: ≤ 4 TopScore/Supabase calls |
| Home → Schedule | New requests for overlapping games | 0 network requests when cached & fresh (shared canonical query) |
| Game detail open | ~8 queries (2 waves) + eager appearances | ≤ 3 critical requests (game, event, user-team context/roles) + lazy below-fold on demand |
| Attendance expand | Eager on open | 1 request, only on expand; fresh (staleTime 0) |
| Event detail | Event + fields + prose scrape (12 s timeout path) | Header ≤ 2 requests; prose = 1 snapshot request, streamed, never blocking |
| PADA page | Full live pada.org WebView load | 1 snapshot request (or 0 if locally hydrated) rendering clean HTML |
| Cold-start capability work | `sync-my-roles` probes + `user-capabilities` every start | `me-bootstrap` returns cached roles; `sync-my-roles` runs server-side only when older than 12–24 h or at login |

### 1.3 Freshness & UX acceptance

- Live/today game data: **never** treated as fresh from cache — cached placeholder is labeled "updating", refetch starts on mount/focus, polls while focused.
- Attendance: staleTime 0; fetched when the attendance panel is expanded; pull-to-refresh refreshes it; cached copy only shown while revalidating/offline with label.
- Announcements: realtime subscription remains mounted once; invalidation on realtime event and reconnect; long staleTime because realtime pushes changes.
- Pull-to-refresh refreshes **only stale queries** (plus live ones, which are always stale) — never force-refetches fresh data.
- No full-screen spinner when cached data exists; skeletons only when no data; every stale cached view carries a small "updated X ago / updating…" or offline banner.
- Static PADA pages and event prose are served from Supabase snapshots; the app streams prose after TopScore content is visible.

---

## 2. Fixed requirements & constraints

1. **Zero cost:** Supabase free tier (Postgres, Edge Functions, `pg_cron`, `pg_net`), GitHub Actions free minutes, existing client libraries. No paid monitoring/APM/caching services.
2. **Biometric re-auth on every cold start** stays. Performance work must not weaken or skip it.
   - *Implementation note:* today `initialize()` only triggers biometrics when the access token has expired (`silentReauthenticate`). Meeting "every cold start" means adding an explicit cold-start biometric gate (when biometric login is enabled) that runs once, in parallel with fonts + cache hydration, and avoids a second prompt when a token also needs renewal (unlock the credential envelope in the same prompt and keep it in memory for the session).
3. **No hidden diagnostics screen.** Timing logs are `__DEV__`-only; production metrics go to Supabase and Expo Observe.
4. **No PII in telemetry:** route patterns only (never raw URLs/params), no emails/names/tokens; reuse `lib/redaction.ts` where applicable.
5. **Additive DB changes only:** new tables + optional state tables; migrations via Supabase CLI; keep existing edge functions working until the client release that stops calling them.
6. **Prod is the test project.** Apply migrations/functions in a backward-compatible order, verify with SQL/curl before shipping the client. Telemetry writes are RLS/service-role-only.
7. **Announcements remain realtime.** Do not replace realtime with polling.
8. **TopScore write flow:** score reporting must invalidate affected queries after success.

---
## 3. Verified bottlenecks (current architecture)

| # | Bottleneck | Evidence |
| --- | --- | --- |
| 1 | **Cold start is sequential**: fonts → auth `initialize()` → splash hide → `PersistQueryClientProvider` mounts → cache hydrates → screens render; network token refresh can sit on the critical path | `app/_layout.tsx:146-183` (auth init waits for `fontsSettled`; 10 s font timeout, 15 s auth timeout); `store/authStore.ts:119-244`; `lib/queryClient.ts:28` |
| 2 | **Persisted cache defeated by GC**: default `gcTime` 5 min vs persister `maxAge` 24 h; every successful query persisted on 1.5 s throttle | `lib/queryClient.ts:28`, `lib/queryPersister.ts:26-41` |
| 3 | **SecureStore read per request** for remembered sessions after cold start (`memoryTokens` only set for memory-only/refreshed tokens) | `services/auth.ts:119-130`, `443-449` |
| 4 | **Home fan-out**: person games (sequential pages, 100 rows/page, Location field) + 2 × 50 events + teams(100) + announcements edge fn | `app/(tabs)/index.tsx:166-189`, `services/api/events.ts:251-283`, `hooks/api/useTeamsApi.ts` (`useUserTeamIds`) |
| 5 | **Game detail eager 2-wave fan-out** (~8 queries) and attendance query fires while panel is collapsed | `app/games/[id].tsx:70-86`, `components/GameAttendance.tsx:52,61` |
| 6 | **Refetch churn**: events/games/dashboard staleTime 2 min + `refetchOnWindowFocus: true`; Home (−2/+6 mo) vs Schedule (±6 mo) use different keys for overlapping games; pull-to-refresh refetches all | `constants/cache.ts:8-44`, `lib/queryClient.ts:24-38`, `app/(tabs)/index.tsx`, `app/(tabs)/schedule.tsx:135` |
| 7 | **Startup capability work** races Home queries: `refreshCapabilities` immediately calls `syncMyRoles` (sequential role probes, 150 ms sleeps, up to 5 pages each) then `user-capabilities` | `store/authStore.ts:213`, `services/capabilities.ts:76-115`, `supabase/functions/sync-my-roles/index.ts:43-57,181` |
| 8 | **PADA pages** load full live pada.org site in WebView then strip via injected JS; event prose scrapes pada.org on the client with 12 s timeout | `app/p/[slug].tsx`, `components/ui/InAppBrowser.tsx:253-295`, `services/api/eventContent.ts:10` |
| 9 | **Payload size**: fields[]=Location/Divisions/Tags on broad endpoints; 100-row pages | `services/api/events.ts`, `services/api/*.ts` |
| 10 | **No durable client perf metrics of our own** (Expo Observe only; no per-phase/SQL-queryable data) | `docs/observe.md`, `lib/observability.ts` |

---

## 4. Target architecture

```
┌──────────────────────── Android app (Expo dev/release) ────────────────────────┐
│ Startup: fonts ∥ cache hydration ∥ local session restore ∥ single biometric    │
│          unlock → cached UI first → background revalidation                    │
│                                                                                │
│ React Query (gcTime ≥ 7d, selective persistence, stale-while-revalidate,       │
│               live policy, stale-only pull-to-refresh)                         │
│   ├─ screen hooks (seeded from home-bootstrap when present)                    │
│   ├─ apiClient: in-memory token, 60s GET memo, in-flight dedupe, concurrency   │
│   ├─ cached API client: Supabase edge cache for shared reads (fallback direct) │
│   └─ perf module → batched fire-and-forget → perf-log edge function            │
│ Screens: skeleton only when no data; FreshnessPill / OfflineBanner on stale    │
│ Deep links: seed query cache from payload + prefetch target                    │
└───────────────┬──────────────────────────────────────────────┬────────────────┘
                │ supabase.functions.invoke                    │ (fallback) direct TopScore
┌───────────────▼──────────────── Supabase (free tier) ────────▼────────────────┐
│ Edge functions                                                                 │
│  • me-bootstrap   identity + capabilities + team roles (TTL 12–24h, one call)   │
│  • home-bootstrap single Home payload (announcements, events, teams, my games)  │
│  • topscore-cache read-through cache for shared TopScore GETs (SWR, ETag,      │
│                   single-flight, allowlisted resources, server-held token)      │
│  • pada-pages     on-demand snapshots of pada.org static pages + event prose   │
│                   (sanitized content HTML, long TTL, background refresh)        │
│  • perf-log       validated batched perf ingest                                 │
│  • existing: topscore-token, list-announcements (realtime continues),           │
│    user-capabilities/sync-my-roles (kept; folded into me-bootstrap logic)       │
│  • shared helpers: _shared/ (TopScore fetch, token cache, allowlists, extract)  │
│ Postgres tables (RLS on; service-role only unless stated)                      │
│  • topscore_cache(key, body jsonb, etag, fresh_until, stale_until, …)           │
│  • pada_org_pages(page_key, url, content_html, fetched_at, fresh_until, …)      │
│  • role_sync_state(topscore_person_id, synced_at)                               │
│  • perf_events(metric, route, duration_ms, attrs jsonb, …) + SQL p50/p90 views  │
│  • pg_cron: retention cleanup (perf_events 90d, expired cache rows)             │
│ TopScore API (read-only + score reporting)                                      │
└─────────────────────────────────────────────────────────────────────────────────┘
```

---
## 5. Phase 0 — Measurement foundation (do first)

### 5.1 Supabase telemetry sink ("performance events saved in Supabase")

Create migration `supabase/migrations/<ts>_perf_telemetry.sql`:

```sql
create table if not exists public.perf_events (
  id bigint generated always as identity primary key,
  occurred_at timestamptz not null,
  received_at timestamptz not null default now(),
  install_id uuid not null,
  session_id uuid not null,
  app_version text not null,
  build_variant text not null,          -- dev | preview | production
  platform text not null,               -- android | ios
  metric text not null,
  route text,                           -- route pattern only, e.g. "/games/[id]"
  duration_ms integer,
  attrs jsonb not null default '{}'::jsonb,
  constraint perf_events_metric_chk check (metric in (
    'cold_start.phase','screen.first_content','screen.fresh','screen.interactive',
    'query.fetch','api.request','edge.call','refresh.pull','app.foreground','live.poll'
  )),
  constraint perf_events_duration_chk check (duration_ms is null or duration_ms between 0 and 600000),
  constraint perf_events_attrs_size_chk check (pg_column_size(attrs) < 2048)
);
alter table public.perf_events enable row level security;
-- No anon/authenticated policies: writes only through the perf-log service-role function.
create index if not exists perf_events_metric_time_idx on public.perf_events (metric, route, occurred_at desc);

create or replace view public.perf_screen_daily as
select date_trunc('day', occurred_at) as day,
       build_variant, app_version, route, metric,
       count(*) as n,
       percentile_cont(0.5) within group (order by duration_ms) as p50_ms,
       percentile_cont(0.9) within group (order by duration_ms) as p90_ms
from public.perf_events
group by 1,2,3,4,5;

-- pg_cron: enable extension if needed; delete perf rows older than 90 days nightly.
select cron.schedule('perf-events-retention', '17 3 * * *',
  $$delete from public.perf_events where occurred_at < now() - interval '90 days'$$);
```

**`supabase/functions/perf-log/index.ts`**:
- Accepts `POST` with `{ events: [...] }` (max 50/batch), validates metric whitelist, duration bounds, route pattern shape, attrs size, uuid ids; rejects/ignores anything else; inserts with service role; returns 204.
- In-memory per-IP rate limit (consistent with `topscore-token` style).
- Never logs or stores tokens, emails, names, raw URLs, or raw TopScore IDs in `attrs`.

**Client `lib/perf.ts`** (new):
- `trackPerf(metric, { route?, durationMs?, attrs? })` → push to in-memory queue.
- `flushPerf()` — debounced batch (every 10 s, at 20 events, and on `AppState` → background), fire-and-forget `supabase.functions.invoke("perf-log", …)`, silent failure. No-op unless `EXPO_PUBLIC_PERF_LOGGING=1` (or release production with sampling). Dev logging behind `__DEV__` only.
- `installId` (random UUID) + `sessionId` (per launch) stored in AsyncStorage via `lib/storage.ts`.
- `EXPO_PUBLIC_PERF_LOGGING=1` in the preview profile env (and locally) so baseline runs are captured; production release uses the same endpoint with sample rate 1.0 initially (tiny volume) — make sample rate a constant.
- Instrumentation points:
  - `app/_layout.tsx` + `store/authStore.ts`: cold-start phase timings (`fonts`, `cache_hydrate`, `biometric_prompt`, `local_session`, `token_refresh`, `first_frame`, `interactive`).
  - `lib/apiClient.ts`: `api.request` (path pattern, status, duration, attempts, bytes, via `direct|edge`).
  - `services/supabase` edge wrappers: `edge.call` (function name, duration, ok).
  - `lib/queryClient.ts` (QueryCache callbacks) and/or screen hooks: `query.fetch` and `screen.first_content` / `screen.fresh` / `screen.interactive`.
  - Screen-level hook `useScreenPerf(route, { hasCache, isFresh })` used on Home, Schedule, Game detail, Event detail, Team detail, Attendance, PADA page, announcements.
  - Pull-to-refresh helper and live polling emit `refresh.pull` / `live.poll`.
- **Expo Observe stays** for crashes, native metrics, router TTI (`useMarkInteractive` remains the source of the route `tti`). Optional: if `eas observe` CLI exposes machine-readable output, add a scheduled export into `observe_snapshots(captured_at, source, payload jsonb)`; if not, the `perf_events` table is the queryable store and Observe remains the crash/native dashboard. Record the outcome in `docs/performance.md`.

**Querying:** SQL snippets saved in `docs/performance.md` — e.g. `select * from perf_screen_daily where metric='screen.first_content' order by day desc;` plus per-metric p50/p90 for the validation phone (`build_variant='preview'`).

### 5.2 Upstream probe (answers the "don't know" items)

A one-off read-only probe (local script / temporary edge invocation; results committed to `docs/performance-baseline.md`, secrets not committed) records for every endpoint the app uses:
- Endpoint + params (with and without optional `fields[]`): `/api/persons/me`, `/api/events?start=current|future&per_page=50`, `/api/events/show`, `/api/games?person_id=…&min_date&max_date&per_page=100`, `/api/games/show`, `/api/teams?person_id=…&per_page=100`, `/api/teams/show` (roster via event/team), `/api/event_fields`, `/api/game_appearances?game_id=…`.
- Timings: total ms, bytes, `content-encoding`, `content-length`, `etag`, `last-modified`, `cache-control`.
- Whether shared endpoints succeed with a **server-minted** client-credentials token vs user token (never returned to the client).
- Candidate lighter endpoints from `docs/api/ENDPOINTS.md` and `docs/topscore_api.md` for "my games"/"my teams"/roster fields.
- Cold vs warm Supabase edge invocation latency for `topscore-token`, `user-capabilities`, `sync-my-roles`, `list-announcements`.

Outcome: feed ETag/conditional-GET support and concurrency limits into Phase 2; feed payload trimming into Phase 1.

### 5.3 Baseline capture

Run and record in `docs/performance-baseline.md` (p50/p90 over ≥ 10 runs, preview/release build on your Android phone, fast Wi-Fi):

1. Cold start (force-stop): process → biometric prompt visible, prompt duration, unlock → Home cached interactive, unlock → Home fresh.
2. Warm start / foreground resume: foreground → refresh complete.
3. Home first paint, Home pull-to-refresh.
4. Home → Schedule (cache stale vs fresh), Schedule cold.
5. Game detail cold / cached / collapsed / attendance expanded.
6. Event detail header + prose arrival time.
7. PADA page (e.g. Rules, About) render.
8. Offline launch (airplane mode): cached schedule/teams/announcements/game detail + banner.
9. Push deep link cold start into a game and into an announcement.
10. Requests per route and payload bytes from `api.request` telemetry.

Record the baseline table in the doc; every later phase fills in "after" columns.

### 5.4 Foundation deliverables

- [ ] `docs/performance.md` — metric catalog, budgets (§1), how to query `perf_events`, baseline procedure.
- [ ] `docs/performance-baseline.md` — probe results + before numbers.
- [ ] Migration for `perf_events`, view, cron cleanup.
- [ ] `perf-log` edge function deployed; client `lib/perf.ts` + instrumentation wired behind env flag.
- [ ] Baseline captured.

---
## 6. Phase 1 — Client foundation & quick wins

Order within phase: 6.1 → 6.2 → 6.3 → 6.4 → 6.5 → 6.6 → 6.7 → 6.8 → 6.9 → 6.10.

### 6.1 Cache configuration & persistence (fixes offline + cold paint)
- **Problem:** `gcTime` 5 min < persister `maxAge` 24 h; all successful queries persisted on a 1.5 s throttle; hydration waits on auth.
- **Change:**
  - `lib/queryClient.ts`: `gcTime: 7 * 24 * 60 * 60 * 1000` (7 days) and keep `staleTime` default modest; React Query schedules GC only when unobserved.
  - `lib/queryPersister.ts`: `maxAge` = 7 days; selective dehydration whitelist (prefix match):
    - persist: announcements, events list + byId + description, person games, game byId, game appearances, team list/team byId/roster, event fields, standings/brackets.
    - exclude: auth/user-private ephemeral keys, mutations, health/diagnostic queries.
  - Throttle `1500 → 3000 ms`; `shouldDehydrateQuery` keeps only `status === "success"` and whitelist.
  - Add `useIsRestoring` / hydration gate so screens never fire network fetches before persisted data is restored (prevents flash of skeleton/empty + duplicate requests on cold start).
- **Files:** `lib/queryClient.ts`, `lib/queryPersister.ts`, `lib/queryKeys.ts` (prefix helpers), `app/_layout.tsx`.
- **Acceptance:** force-stop app, reopen offline → Schedule/Teams/Announcements/Game detail show last data with banner; persisted data still present after >5 min of app inactivity; cold-start hydration < 150 ms p50.
- **Tests:** config invariant test (`gcTime ≥ maxAge`), whitelist snapshot test, hydration-before-fetch test.

### 6.2 Cold start unblocking (with mandatory biometrics)
- **Problem:** fonts → auth (SecureStore reads + `ensureFreshSession` network refresh + biometrics) → splash hide → provider mount → hydration; capability sync starts immediately.
- **Change:**
  - Start `loadTokens`/`loadUser` + biometric availability reads **immediately at root mount**, in parallel with `useFonts` (remove the `if (!fontsSettled) return` gate on auth init; use independent effects).
  - Mount `PersistQueryClientProvider` on the first root render (before auth/fonts settle) so hydration runs concurrently; keep a lightweight `StartupGate` that only renders routes once fonts + local session restore + biometric unlock are settled. Keep splash until then.
  - Split `initialize()` into:
    - `restoreLocalSession()` — SecureStore token read + cached user + capability cache read (no network).
    - `unlockWithBiometrics()` — single prompt at cold start when biometric login is enabled (required on every cold start). Release the credential envelope in the same prompt and keep the decrypted envelope in memory for the session so a token renewal doesn't prompt twice. Cancel/failure → locked screen with retry / sign out; no cached content revealed before unlock.
    - `revalidateSession()` — background: if token expired, mint new token (`getValidAccessToken` handles refreshLock; queries wait on it), optionally refresh profile; never blocks first cached frame.
  - Keep `refreshCapabilities` out of the critical path: apply cached capabilities immediately; schedule network refresh via `InteractionManager.runAfterInteractions` (see 6.9 / Phase 2 `me-bootstrap`).
  - Auth guards: add explicit `status: "restoring" | "locked" | "revalidating" | "authenticated" | "signed_out"` so `useAuthRedirect` never bounces to login while revalidating or offline.
  - `initialize()` keeps the 15 s safety timeout; `unlockWithBiometrics` failure semantics match existing `silentReauthenticate` behavior (cancel keeps session, retry allowed).
- **Files:** `app/_layout.tsx`, `store/authStore.ts`, `services/auth.ts`, `hooks/useAuthRedirect.ts`, `hooks/useSessionRefresh.ts`.
- **Acceptance:** cached Home interactive ≤ 400 ms p50 after biometric success; biometric prompt ≤ 800 ms p50 after process start; no double prompt on expired token; offline cold start reaches cached UI; cancel biometrics stays on locked screen.
- **Tests:** auth store state transitions (restore → unlock → revalidate), no-network-in-restore test, single-prompt regression test, timeout behavior.

### 6.3 Access-token memory cache
- **Problem:** `loadTokens()` hits SecureStore on every API call for remembered sessions (`memoryTokens` stays null after first read).
- **Change:** in `services/auth.ts` `loadTokens()`, when the secure read succeeds and `!memoryOnlySession`, set `memoryTokens = parsed` so subsequent calls are in-memory. `clearTokens()`, logout, user-switch, and `saveTokens()` (replace cached value) keep memory coherent. Token still lives in memory for the session only; SecureStore stays the at-rest store.
- **Files:** `services/auth.ts`.
- **Acceptance:** after cold start, exactly 1 SecureStore read for tokens per session (instrument in test); no behavior change on logout/user switch.
- **Tests:** unit test counting `getStoredItem` calls; clear/logout invalidation; expired-token refresh path.

### 6.4 Parallel person-games paging + payload trim
- **Problem:** `fetchPersonGames` fetches pages sequentially (up to 5 × 100 rows with Location field). 60+ games/6 months is usually 1 page at 100/page but payload is large; 100+ games costs sequential RTTs.
- **Change:**
  - After page 1 returns `count`, compute `totalPages = ceil(count / per_page)` capped sensibly (e.g. 5). Fetch pages 2..N concurrently with a concurrency limit of 3 and a tiny stagger; keep existing 429/`Retry-After` retry. Short page → stop.
  - Server-side equivalent in `home-bootstrap` (Phase 3) using `Promise.all` with bounded concurrency.
  - Trim `fields[]` to what `mapGame`/UI need (probe 5.2 shows which fields are safe to drop; e.g., avoid Divisions/Tags where unrendered). Keep Location only when the UI needs it.
  - Verify whether a lighter endpoint exists for "my games" (5.2); if yes, switch.
- **Files:** `services/api/events.ts`, `lib/mappers/topscore.ts` (only if a field is dropped from mappers), hooks as needed.
- **Acceptance:** 1 page → 1 request; 2 pages → 1 RTT window; request count and bytes recorded before/after in `perf_events`.
- **Tests:** mocked 250-row response → pages 2–3 fetched in parallel, cap respected; 429 on one page retried; no extra page when count reached.

### 6.5 Canonical "my games" query shared by Home and Schedule
- **Problem:** Home uses −2/+6 months and Schedule ±6 months → two cache entries, repeated TopScore fetches on every nav.
- **Change:** define one canonical range/key (`queryKeys.events.personGames(personId, from, to)`) used by both; Home derives next/upcoming/recent from it until `home-bootstrap` lands (then bootstrap seeds the same key or replaces the Home query). Schedule reads the same key → instant open.
- **Files:** `app/(tabs)/index.tsx`, `app/(tabs)/schedule.tsx`, `hooks/api/useEventsApi.ts`, `lib/queryKeys.ts`.
- **Acceptance:** Home → Schedule with fresh cache = 0 network requests for games; stale cache = SWR with content visible immediately.
### 6.6 Stale-time & refetch policy overhaul
- **Problem:** 2-minute staleTimes + focus refetch → stale content revalidates on every navigation/foreground; pull-to-refresh force-refetches everything.
- **Change:**
  - Update `constants/cache.ts` per §10 (longer staleTimes for slow data, live overrides for today/in-progress, attendance 0).
  - Hooks use `refetchOnMount` default (only when stale); no `refetchOnMount: 'always'` except live queries.
  - Foreground: `refetchOnWindowFocus` only refetches stale active queries (React Query default) + `useSessionRefresh` renews only stale tokens; add reconnect invalidation for realtime announcements if the realtime channel dropped.
  - Add `lib/refresh.ts`: `refreshStale(queryClient, prefixes)` → `queryClient.refetchQueries({ queryKey: prefix, stale: true, type: "active" })`; live queries are always stale so they refresh; fresh queries are skipped. Wire Home/Schedule/Teams/Announcements/Game detail/Event detail pull-to-refresh to it.
  - Live policy helper `lib/live.ts`: `isSameLocalDay`, `hasLiveGames(games)`; `usePersonGames` uses `staleTime: (q) => hasLiveGames(q.state.data) ? 0 : scheduleStale` and `refetchInterval` 20–30 s while live & focused; `useGameById`/standings/brackets same for today/in-progress.
  - Score reporting success → invalidate `games.byId`, `events.byId`, `events.personGames` prefix, `events.standings`, `events.bracket`.
- **Files:** `constants/cache.ts`, `lib/queryClient.ts`, `lib/refresh.ts` (new), `lib/live.ts` (new), hooks in `hooks/api/*`, screens' refresh handlers, score reporting service/mutation.
- **Acceptance:** navigating between tabs with fresh cache → no network request; foreground with fresh cache → no request; pull-to-refresh with everything fresh → 0 requests and spinner ends immediately; live game → always refetched/polled; stale data never unlabeled.

### 6.7 Game detail: progressive, membership-scoped, lazy below fold
- **Problem:** ~8 queries in 2 waves; attendance queried while collapsed; opponent roster/attendance fetched even when not the user's team; everything gates the screen.
- **Change:**
  - Header (teams, score, time, location, status) renders from `game` query first. Fetch `event` + `eventFields` in parallel after game; do not block header.
  - Determine `isHomeUserTeam` / `isAwayUserTeam` from the user's team ids (shared query). Rosters: fetch only user's team roster(s) needed for the attendance panel; opponent names come from the game payload. No opponent attendance.
  - `GameAttendance`: add `enabled` (or pass an `expanded` gate) so `useGameAppearances` runs only when expanded **or** when scrolled into view; `staleTime: 0`, `refetchOnMount: 'always'`, short `gcTime`; show cached placeholder with "updating" if present. On expand, fetch fresh. No fetch on initial screen open while collapsed.
  - Defer below-fold sections (rosters, attendance, event description, map) with visibility gating (scroll intersection / expand). Event prose comes from snapshot (Phase 2/3) and streams in.
  - Score-report permission: load team + role only when needed for the action/button; when score reporting is possible, fetch in parallel after game resolves without blocking header.
- **Files:** `app/games/[id].tsx`, `components/GameAttendance.tsx`, `hooks/api/useEventsApi.ts` (`useGameAppearances` options), team/role hooks.
- **Acceptance:** open game detail → ≤ 3 critical requests before header; 0 attendance requests while collapsed; expand attendance → 1 fresh request; opponent roster never requested.
- **Tests:** render test with mocked hooks asserting attendance disabled while collapsed / enabled on expand; membership gating test.

### 6.8 Event detail & PADA pages (client side)
- **Event detail:** header (event/fields) renders immediately; description/prose query independent and streamed (never blocks header); map lazy. Client temporarily keeps `useEventDescription` direct fetch until Phase 2 snapshot endpoint, then switches to snapshot (long staleTime).
- **PADA pages (`app/p/[slug].tsx`):** switch to snapshot rendering once `pada-pages` edge function exists (Phase 2): fetch snapshot via React Query (`staleTime` 7 days, persisted), render `WebView source={{ html: wrapped, baseUrl }}` with app theme CSS and stripped scripts, fallback to live `InAppBrowser` on failure. While offline, show last snapshot.
- **Files:** `app/events/[id].tsx`, `services/api/eventContent.ts`, `hooks/api/useEventsApi.ts`, `app/p/[slug].tsx`, `components/ui/InAppBrowser.tsx` (snapshot mode or new component), `lib/padaPages.ts`.
- **Acceptance:** event header cold ≤ 700 ms; prose appears when ready; PADA page renders snapshot ≤ 300 ms p50.

### 6.9 Startup capability work: defer, cache, one call
- **Change (client side for Phase 1, server consolidation in Phase 2):**
  - Cache `{ capabilities, teamRoles, syncedAt }` per user in AsyncStorage (non-secret) and apply immediately on cold start.
  - Only call capability/role refresh when `now - syncedAt > 12–24 h`, at login, or on foreground when TTL elapsed — never on every cold start.
  - Never fire at startup before first interaction; schedule after `InteractionManager.runAfterInteractions` (or idle).
  - Score-report authority still re-checked server-side on writes.
- **Files:** `services/capabilities.ts`, `store/authStore.ts`, `hooks/useSessionRefresh.ts`, new `services/capabilityCache.ts` (or inside capabilities.ts).
- **Acceptance:** cold start with TTL hit → no `sync-my-roles`/`user-capabilities` call; login → refresh runs once; foreground within TTL → no call.

### 6.10 Home data priority (client interim)
- **Order above fold:** Announcements → Events → Teams → Next upcoming game (per user's priority list). Public events may wait for "my games".
- **Change:** Home renders announcements from cache first, then my games (next game + lists), then events, then teams. Reduce Home events to a lighter query: `perPage: 20`, trimmed fields, "see all" navigates to full events list; do not fire the second 50-row event list from Home (move to events tab / see-all). Reuse the shared teams query for `useUserTeamIds`. Ensure skeletons only where no cached data exists.
- **Files:** `app/(tabs)/index.tsx`, `hooks/api/useEventsApi.ts`, `hooks/api/useTeamsApi.ts`, `services/api/events.ts`.
- **Acceptance:** Home cold requests drop from ~8 to ≤ 4 before Phase 3 bootstrap; no 50+50 event double fetch; events query does not delay my-games/announcements render.

---
## 7. Phase 2 — Supabase platform (migrations, caches, snapshots, identity)

Deploy backend changes before wiring client to them; keep old functions untouched so existing builds keep working.

### 7.1 Shared edge helpers (`supabase/functions/_shared/`)
- `topscore.ts` — fetch with timeout, gzip passthrough, `Retry-After` handling, ETag capture, server-held app token (client-credentials grant minted server-side, never returned to clients), path allowlists, response size limits.
- `cache.ts` — read-through SWR logic: `getOrFetch({ key, resource, ttl, staleTtl, fetcher })` with single-flight via Postgres advisory lock (`pg_try_advisory_lock(hashtext(key))`) or lock row, `EdgeRuntime.waitUntil` background refresh when stale, serve stale on upstream failure, record `last_error`.
- `padaExtract.ts` — port/extend client `eventContent.ts` parsing (extract main content column, strip scripts/styles/handlers, absolutize URLs, whitelist tags/attrs) with fixture tests (`deno test`).
- `announcements.ts` — audience resolution + RPC reads shared between `list-announcements` and `home-bootstrap`.
- `cors.ts` / response helpers shared.

### 7.2 Migrations (additive only)
Files under `supabase/migrations/` (create the directory; `supabase db push` to the linked prod project). Keep `supabase/schema.sql` updated as documentation.

```sql
-- Read-through cache for shared TopScore GETs
create table if not exists public.topscore_cache (
  cache_key text primary key,
  resource text not null,              -- allowlisted resource name
  params_hash text not null,
  body jsonb not null,
  etag text,
  upstream_status smallint not null default 200,
  fetched_at timestamptz not null default now(),
  fresh_until timestamptz not null,
  stale_until timestamptz not null,
  last_access_at timestamptz not null default now(),
  last_error text
);
alter table public.topscore_cache enable row level security; -- no client policies

-- Snapshots of pada.org pages + event prose
create table if not exists public.pada_org_pages (
  page_key text primary key,           -- 'page:<slug>' | 'event:<slug>'
  url text not null,
  title text,
  content_html text not null,
  extracted_text text,
  fetched_at timestamptz not null default now(),
  fresh_until timestamptz not null,
  stale_until timestamptz not null,
  etag text,
  last_error text
);
alter table public.pada_org_pages enable row level security;

-- Per-user role sync freshness (avoids probing TopScore every cold start)
create table if not exists public.role_sync_state (
  topscore_person_id text primary key,
  synced_at timestamptz not null default now(),
  last_error text
);
alter table public.role_sync_state enable row level security;

-- Hourly cleanup: delete cache rows past stale_until
select cron.schedule('cache-cleanup', '23 * * * *', $$
  delete from public.topscore_cache where stale_until < now();
  delete from public.pada_org_pages where stale_until < now();
$$);
```

All new tables: RLS enabled, **no anon/authenticated policies**; only service-role edge functions touch them.

### 7.3 `topscore-cache` edge function
- `POST` body `{ resource, params }` (or `GET` with validated query). **Allowlist only** — never a free-form URL proxy. Resources (initial): `events.list`, `event.show`, `event.fields`, `teams.list`, `team.show`, `team.roster`, `event.bracket`, `event.standings` (extend from probe results).
- Validates param shapes (ids numeric/slug regex, page/per_page bounds, date bounds); normalizes cache key from resource + sorted params.
- Uses server-minted token for shared reads if supported (probe 5.2), otherwise forwards caller token and scopes keys by user; never exposes app tokens.
- TTL policy in one table (`TTL` constant map):

| Resource | fresh | stale-while-revalidate |
| --- | --- | --- |
| events.list (current/future/past) | 5 min | 6 h |
| event.show / event.fields | 10 min | 24 h |
| event.standings / event.bracket | 2 min (past 1 h) | 24 h |
| teams.list / team.show | 1 h (or 6 h probe) | 7 days |
| team.roster | 6 h | 7 days |
| person-scoped games | 60–120 s | 24 h (server bootstrap only) |
| live/today games, attendance | bypass cache | — |
| pada pages (static) | 7 days | 30 days |
| pada event prose | 14 days | 60 days |

- Stale hit → return cached immediately + background refresh via `EdgeRuntime.waitUntil`; miss → await fetch (single-flight); upstream error with stale available → serve stale, record `last_error`; ETag → send `If-None-Match` on refresh, 304 refreshes timestamps without body rewrite.
- Global upstream concurrency guard (bounded parallel refreshes + small jitter) to avoid TopScore bursts.
- Client wrapper `services/api/cached.ts` exposes `fetchCachedResource(resource, params, signal)` with `supabase.functions.invoke`; on edge failure falls back to direct TopScore `apiClient` (so the app never becomes dependent on the edge function being warm/available).
### 7.4 `pada-pages` edge function (snapshots + prose)
- `POST { kind: "page", slug }` or `{ kind: "event", slug }`.
- On fresh row → return `{ title, contentHtml, fetchedAt }`.
- On stale row → serve row + background refresh (`waitUntil`); on miss → fetch live page via `PADA_ORG_URL` constant; validate slug allowlist for static pages and slug regex for event pages; extract sanitized content HTML via `_shared/padaExtract.ts`; upsert row; return.
- Static slugs: the 17 `PADA_PAGES` slugs. Event slug: whatever the app currently passes to `fetchEventDescription`.
- Respect upstream timeout (12 s) and cache errors in `last_error` while serving stale.
- Client: `usePadaPage(slug)` and `useEventDescription(slug)` call this function instead of scraping pada.org on-device; React Query `staleTime` 7 days persisted; WebView renders wrapped snapshot HTML with app CSS; fallback to live `InAppBrowser` URL on error/miss timeout.

### 7.5 `me-bootstrap` edge function (collapse `user-capabilities` + `sync-my-roles` + profile)
- `POST { topscoreToken }`; verifies caller via `/api/persons/me` (short-lived cache per token hash, never persisted in logs); returns:
  `{ person, capabilities: { is_org_admin, is_coordinator, can_edit_site, team_roles }, rolesSyncedAt, roleSyncFresh }`.
- Uses `role_sync_state`: if `synced_at` within 24 h → skip `sync-my-roles`. Otherwise run the role sync **server-side, in parallel with bounded concurrency** (replace the 150 ms sequential probe loop with `Promise.all` over ≤4 probes and one combined query where possible), upsert mirror rows + `role_sync_state`.
- Keep existing `user-capabilities` and `sync-my-roles` functions deployed unchanged for old clients; new client uses `me-bootstrap` only. Decommission old ones after the new client is the floor.
- Client: on login and on foreground/cold-start when TTL elapsed, one `supabase.functions.invoke("me-bootstrap")` call (background, after first interaction); cache result in AsyncStorage; apply immediately at next start.

### 7.6 Phase 2 acceptance
- `topscore-cache` shared read hit p50 < 150 ms (warm edge); cold miss p50 < upstream direct.
- Repeat Home events/teams/event detail loads hit cache (visible in `perf_events` via `via: "edge"` and `topscore_cache.last_access_at`).
- `pada-pages` serves snapshot; PADA page render ≤ 300 ms p50; event prose streamed after header.
- `me-bootstrap` TTL hit makes 0 TopScore role-probe calls; role sync executes in ≤ 1 probe window when needed.
- Deno tests for `_shared/cache.ts` (TTL/SWR/single-flight/allowlist) and `_shared/padaExtract.ts` (fixtures) pass in CI.

---

## 8. Phase 3 — Aggregated read paths & live freshness

### 8.1 `home-bootstrap` edge function (single aggregated Home request)
- `POST { topscoreToken }` → authenticates the user with TopScore, then in parallel:
  - announcements via shared `_shared/announcements.ts` (same SQL RPCs as `list-announcements`; realtime continues via existing subscription),
  - user's teams (compact: id, name, eventId, logo URL) via shared `topscore-cache`,
  - public events list (lighter top 20, trimmed fields) via `topscore-cache`,
  - user's games via user token: compute `nextGame`, `upcomingGames` (≤ 4), `recentGames` (≤ 4) server-side; page through TopScore in parallel with bounded concurrency; **if any game is today/in_progress → bypass per-user cache** (live rule).
- Response shape mirrors existing client `Event`, `Team`, `Announcement` shapes so the client can seed existing query keys:
  - set `events.listFiltered`, `events.personGames`, `teams.list`, `announcements.all` directly from the bootstrap response (matching current query keys) and mark them fresh; Home reads them as usual.
  - Per-user cache key `home:<personId>` (fresh 30–60 s, stale 10 min) **only when no live games today**; shared sections come from `topscore-cache`.
- Client: Home makes one `home-bootstrap` query; screens keep existing hooks (they read seeded cache; `staleTime` prevents immediate refetch). Realtime announcement event → invalidate announcements (refetch via `list-announcements` or re-run bootstrap). Pull-to-refresh → `refreshStale` on Home prefixes; if bootstrap is stale, re-run it and reseed.
- Fallback: if `home-bootstrap` fails, Home falls back to the Phase 1 hook set.
- Result: Home cold = 1 request, small payload, prioritized fields; public events still load after my-games data in render order.

### 8.2 Schedule
- Uses canonical `personGames` query (±6 months), seeded from bootstrap where possible (bootstrap returns top recent/upcoming; full list is fetched on Schedule open or prefetched on Schedule tab press).
- Live/today games: staleTime 0, refetch on mount/focus, 20–30 s polling while focused.
- Offline: persisted data + banner.
- Prefetch: on Schedule tab press or when the user's next game card is pressed (see Phase 4).

### 8.3 Game detail (final)
- Critical path: `game` (via `topscore-cache` single game or direct) → header renders; then event/fields and user-team context in parallel, non-blocking; rosters for user's team(s) fetched lazily when attendance/roster section mounts; attendance fetched only on expand, staleTime 0; event prose snapshot streamed; map lazy.
- Live game: game/score/standings staleTime 0, poll while focused, invalidate after score reporting.
- Deep link fast path: cold launch from push to `/games/[id]`:
  - seed `game` query from notification payload if it includes lightweight fields (game id, team names, start time, score/status) — extend push payload builders to include a small `prefetch` object;
  - render header immediately from seed (labeled updating), fetch fresh in background; below-fold stays lazy; token/edge calls in parallel.
### 8.4 Event detail
- Header from event query (cache-first); fields/location lazy; prose via `pada-pages` (`kind: "event"`) streamed and cached 14 days; no 12 s client scrape.
- Live event/standings follow live policy.

### 8.5 PADA pages
- Index screen unchanged. Detail screen uses `usePadaPage(slug)` snapshot; WebView source `html` with app CSS + baseUrl; fallback live URL; persisted snapshot available offline.
- Publish/refresh: snapshot TTL 7 days; background refresh on stale request; optional manual admin refresh via existing admin tooling (not required).

### 8.6 Deep-link & push fast path (general)
- Foreground/background notification receipt → `queryClient.prefetchQuery` for the target route's primary query (game, event, announcement detail, team).
- Announcement detail: cache from notification/push payload if present; otherwise `list-announcements` `action: "get"` is already fast; keep it on critical path only for announcement deep links.
- Cold start: token broker only invoked if token expired; `me-bootstrap` (TTL hit) + target query go in parallel; Home bootstrap is not fired when launching into a deep link (avoid wasted requests/contention) — fire only the target's data + identity.

### 8.7 Offline behavior
- Persisted cache hydrated before gate release (6.1/6.2); `OfflineBanner` + per-screen `FreshnessPill` ("Showing saved data · updated 12 min ago") when offline or query is stale/updating.
- Schedule, Teams, Announcements, Game detail work offline from cache (matches Q17). Attendance cached copy labeled stale when offline.
- On reconnect: invalidate stale active queries + realtime channels resubscribe.

---

## 9. Phase 4 — Interaction polish

- **Prefetch on intent:** `queryClient.prefetchQuery` on press-in for game cards, event cards, team rows, PADA page slugs; on Schedule/Teams tab press. Never prefetch live/attendance data eagerly (respect freshness and request budgets).
- **Images:** `expo-image` `cachePolicy="memory-disk"`, `recyclingKey` in lists, `Image.prefetch` for above-the-fold logos/heroes; confirm list thumbnails don't request 370px variants.
- **Lists:** FlatList tuning (`windowSize`, `initialNumToRender`, `removeClippedSubviews` where safe, memoized row components, stable keys); avoid re-sorting large arrays per render.
- **Skeletons:** replace empty/spinner states with lightweight skeletons only when there is no cached data (announcements/events/teams/next game cards, schedule rows, game header, event header, attendance block). Never replace existing content with a skeleton during SWR.
- **Freshness UI:** small `FreshnessPill`/inline "updating…" in section headers; live-score indicator on live games; stale banner when serving cached + refresh failed.
- **Client concurrency limiter:** in `apiClient`, cap concurrent in-flight TopScore GETs (e.g., 4) with priority for the visible screen; keep existing in-flight dedupe and 60 s GET memo. Tune from probe/rate-limit data.
- **PADA WebView render:** snapshot HTML with inline app CSS (reuse InAppBrowser theme), images load from pada.org absolute URLs with WebView cache; no remote CSS/JS/fonts in snapshot.

---

## 10. Freshness & cache policy (single source of truth)

### 10.1 Stale-time table (client React Query)

| Data class | staleTime | Live/today override | Persisted | Refetch triggers |
| --- | --- | --- | --- | --- |
| Announcements | 15 min | — (realtime invalidates) | yes | realtime event, reconnect, pull-to-refresh if stale |
| Events list (current/future) | 10 min | — | yes | pull-to-refresh if stale |
| Events past | 1 h | — | yes | pull-to-refresh if stale |
| Event detail | 30 min | — | yes | pull-to-refresh if stale |
| Event fields/locations | 24 h | — | yes | — |
| Event prose (pada snapshot) | 7 days | — | yes | server snapshot TTL; manual refresh |
| Person games (canonical, Home + Schedule) | 5 min | 0 if any game today/in_progress | yes | focus/mount if stale; 20–30 s poll while live & focused |
| Game detail | 15 min future / 1 h past | 0 if today/in_progress | yes | mount/focus; poll while live; score-report invalidation |
| Standings / bracket | 5 min | 0 live | yes | live poll; invalidation |
| Teams list | 6–12 h | — | yes | foreground TTL / login |
| Team detail / roster | 6–12 h | — | yes | pull-to-refresh if stale |
| Attendance (`game_appearances`) | 0 | always | yes (stale-labeled offline) | on expand, focus while expanded, pull-to-refresh |
| User profile / capabilities | 24 h / 12–24 h | login + foreground when TTL elapsed | yes | `me-bootstrap` |
| Schedule export | 6 h | — | no | on demand |
| PADA static page snapshot | 7 days | server TTL | yes | server TTL |

React Query defaults: `gcTime` 7 days; `retry` unchanged (existing `shouldRetry`); `refetchOnWindowFocus: true` (stale-only); `refetchOnReconnect: true`.

### 10.2 Pull-to-refresh
`refreshStale(queryClient, prefixes)` → `refetchQueries({ queryKey: prefix, stale: true, type: 'active' })` for each prefix. Because live queries have staleTime 0, they are always included. Fresh queries are untouched.

### 10.3 Live policy
`isLiveGame(game, now)` = `status === "in_progress"` OR start date is today (local timezone) and status scheduled. `hasLiveGames(list)` = any live. Live → staleTime 0, refetch on mount/focus, `refetchInterval` 20–30 s while focused/active, server bootstrap/cache bypass for that user's games, after score report invalidate game/event/schedule/standings.

---
## 11. CI guardrails & tests

Extend `.github/workflows/ci.yml` (keep existing typecheck/test/doctor/secret-scan):

1. **Jest perf-invariant suite** (`lib/__tests__/perfInvariants.test.ts` + existing suites):
   - `gcTime >= persisted maxAge`; selective-dehydration whitelist snapshot.
   - `STALE_TIME` table snapshot (fails if a staleTime regresses) + live override behavior (`hasLiveGames` → 0).
   - `fetchPersonGames` parallel page fetch: request count, concurrency cap, short-page stop, 429 retry.
   - Token memory cache: one SecureStore read per session; clear/logout/switch invalidates.
   - Attendance query disabled when collapsed, enabled on expand; opponent roster never requested when not user team.
   - Pull-to-refresh refreshes only stale queries (mock QueryClient: fresh query has 0 refetch calls; stale + live queries refetched).
   - Cold-start orchestration: fonts/cache/auth run in parallel (fake timers), biometric unlock required before route render, no double prompt.
   - Auth state transitions incl. offline/transient failure keeps cached user.
   - Edge client fallback: when `topscore-cache` fails, direct TopScore path used.
   - Home `home-bootstrap` seeding test: one request, query keys populated, fallback to hook set on failure.
   - No `refetchOnMount: 'always'` outside live policy (static check test).
2. **Deno edge tests** (new CI job with `denoland/setup-deno` or `deno test`): `_shared/cache.ts` (fresh/stale/expired, single-flight, SWR background refresh, ETag 304), `_shared/padaExtract.ts` (fixture HTML → sanitized content; strips scripts/styles; absolutizes URLs), `perf-log` payload validation (rejects unknown metrics/oversized attrs), `topscore-cache` resource allowlist validation.
3. **Request-budget smoke test** (jest render with mocked fetch): Home ≤ budget requests (fallback path ≤ 4; bootstrap path = 1), Game detail open ≤ 3 critical, attendance collapsed = 0.
4. Optional (non-blocking): exported Android bundle-size check in CI only if it proves stable.

CI stays free (GitHub Actions). No production perf thresholds in CI; real numbers come from `perf_events`.

---

## 12. Rollout, verification, risks

### 12.1 Rollout order (one big drop is fine; still deploy in this order)
1. Phase 0 migration + `perf-log` + client instrumentation (flag on for your device/preview).
2. Phase 2 migrations + edge functions (`topscore-cache`, `pada-pages`, `me-bootstrap`) deployed and curl/SQL-verified against prod.
3. Phase 1 client changes + Phase 2/3 client wiring in one release branch; run `npm run typecheck`, `npm test`, Deno tests.
4. Ship preview/release build to Android phone.
5. Run the verification matrix; fill "after" columns in `docs/performance-baseline.md`; query `perf_screen_daily`.

### 12.2 Verification matrix (your Android phone, fast Wi-Fi)
| Scenario | Cold (no cache) | Warm (cache, stale) | Offline |
| --- | --- | --- | --- |
| Cold start → biometric → Home | ✓ | ✓ | ✓ (cached + banner) |
| Home first paint / refresh / pull-to-refresh | ✓ | ✓ | ✓ |
| Schedule (from Home and direct) | ✓ | ✓ | ✓ |
| Game detail collapsed / attendance expanded | ✓ | ✓ | ✓ (stale-labeled) |
| Event detail header + prose stream | ✓ | ✓ | cached if snapshot exists |
| PADA page (Rules/About) | ✓ | ✓ | cached snapshot |
| Announcements realtime update while open | ✓ | | |
| Live game: score freshness + poll | ✓ | | |
| Push deep link cold start (game, announcement) | ✓ | | |
| Score reporting mutation invalidation | ✓ | | |

Each run records latency (`perf_events`), request count, and bytes. Acceptance = §1 budgets met or explained.

### 12.3 Rollback
- DB migrations are additive; old edge functions stay deployed and unchanged (`user-capabilities`, `sync-my-roles`, `list-announcements`); new client falls back to direct TopScore if cache/edge fails.
- If a perf regression appears, toggling the client is a normal app revert; server caches can be bypassed by setting TTLs to 0/server flag or clearing tables without touching schema.
- No feature-flag framework added; constants/env flags only (`EXPO_PUBLIC_PERF_LOGGING`; optional `EXPO_PUBLIC_EDGE_CACHE=0` kill switch).

### 12.4 Risks & mitigations
| Risk | Mitigation |
| --- | --- |
| Parallel paging / background cache refreshes trigger TopScore 429 (limits unknown) | Bounded concurrency (client ≤ 3–4, server single-flight + jitter), honor `Retry-After`, monitor 429 via `api.request` telemetry, tune from probe. |
| Stale data shown as fresh | Live policy forces fresh; FreshnessPill/offline banner; live `home-bootstrap` bypass; score-report invalidation. |
| Biometric gate friction / double prompt | Single cold-start prompt; envelope unlocked in same prompt; cancel stays on locked screen; prompt duration measured separately. |
| TopScore shared endpoints require a user token | Probe 5.2; fallback to caller-token requests with user-scoped cache keys; keep direct fallback path. |
| PADA HTML extraction regressions / sanitization | Server-side allowlist + sanitization, fixture tests, fallback to live InAppBrowser on failure; keep existing URL allowlist. |
| Free-tier quotas | `perf_events` 90-day retention, cache stale cleanup, batched telemetry, edge calls reduced (bootstrap/cache). |
| Expo Observe → Supabase export not supported by CLI | `perf_events` is the queryable perf store; Observe remains for crashes/native metrics; document limitation. |
| Prod testing | Additive migrations, verified with SQL/curl; telemetry RLS/service-role-only; no destructive changes. |

---

## 13. Open implementation notes (confirm during build, not blockers)

1. **Biometric behavior:** current code prompts only when the access token expired. "Every cold start" requires an explicit gate when biometrics are enabled (plus a decision on whether device-credential fallback counts as valid unlock). Plan assumes yes.
2. **Probe-dependent choices:** ETag support, rate limits, lighter TopScore endpoints, server app-token usability for shared reads — settled by Phase 0 probe, fed into Phase 2 tuning.
3. **`home-bootstrap` seeding:** verify all seeded query keys match existing screen hooks so no duplicate requests fire; if a query is not seeded, its hook must remain paused until seed or fetch normally.
4. **Preview/release build for baselines:** dev-client numbers include dev overhead; record dev separately and use preview/release for the budgets.
5. **`supabase/migrations/` does not exist yet:** create it; keep `supabase/schema.sql` in sync as reference documentation.
6. **Skeleton components:** none currently exist beyond LoaderBar/spinner; create a small set of layout-matched skeletons in `components/ui/`.

---

## Appendix A — Env/config additions

| Name | Where | Purpose |
| --- | --- | --- |
| `EXPO_PUBLIC_PERF_LOGGING=1` | preview profile env + local `.env` + production build env | Enables batched perf telemetry to `perf-log` |
| `PERF_SAMPLE_RATE` (constant in `lib/perf.ts`) | client | 1.0 initially; lower later if volume grows |
| `EXPO_PUBLIC_EDGE_CACHE=0` (optional kill switch) | client | Force direct TopScore reads if edge cache misbehaves |

## Appendix B — Files to create / modify (map)

**New client files:** `lib/perf.ts`, `lib/refresh.ts`, `lib/live.ts`, `lib/__tests__/perfInvariants.test.ts`, `services/api/cached.ts`, `services/padaPagesApi.ts` (or in `services/api/`), `components/ui/Skeleton.tsx` (+ variants), `components/ui/FreshnessPill.tsx`, `docs/performance.md`, `docs/performance-baseline.md`.

**Modified client files:** `app/_layout.tsx`, `store/authStore.ts`, `services/auth.ts`, `services/capabilities.ts`, `services/api/events.ts`, `services/api/eventContent.ts`, `lib/queryClient.ts`, `lib/queryPersister.ts`, `lib/queryKeys.ts`, `lib/apiClient.ts`, `constants/cache.ts`, `app/(tabs)/index.tsx`, `app/(tabs)/schedule.tsx`, `app/(tabs)/teams.tsx`, `app/games/[id].tsx`, `app/events/[id].tsx`, `app/p/[slug].tsx`, `components/GameAttendance.tsx`, `components/ui/InAppBrowser.tsx`, `hooks/api/useEventsApi.ts`, `hooks/api/useTeamsApi.ts`, `hooks/useSessionRefresh.ts`, `hooks/useAuthRedirect.ts`, notification route handlers/push payload builders, `.github/workflows/ci.yml`.

**New Supabase files:** `supabase/migrations/<ts>_perf_telemetry.sql`, `<ts>_topscore_cache.sql`, `<ts>_pada_org_pages.sql`, `<ts>_role_sync_state.sql`; `supabase/functions/perf-log/index.ts`, `topscore-cache/index.ts`, `pada-pages/index.ts`, `me-bootstrap/index.ts`, `home-bootstrap/index.ts`; `supabase/functions/_shared/{topscore,cache,padaExtract,announcements,cors}.ts`; Deno tests under `supabase/functions/_shared/__tests__/`.

**Unchanged (kept for compatibility):** `supabase/functions/topscore-token`, `user-capabilities`, `sync-my-roles`, `list-announcements`, `register-push-token`, `user-preferences`, `create-announcement`, `manage-announcement`, `notify-urgent-announcement`, `sync-team-members`.