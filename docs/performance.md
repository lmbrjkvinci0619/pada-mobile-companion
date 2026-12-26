# PADA Hub — Performance Metrics & Telemetry

**Status:** Phase 0 complete; live in the Cloudflare Worker D1 `perf_events` table
(30-day retention via the nightly Worker cron).

---

## 0. Expo Observe vs `perf_events`

Expo Observe stays the source for crashes, native metrics, and router TTI
(`useMarkInteractive`). The `eas observe` CLI does not expose machine-readable
per-event output suitable for a scheduled export, so there is no
`observe_snapshots` table; `perf_events` (below) is the queryable performance
store, queried with the SQL in §2–§3. `live.poll` is emitted by the query cache
when a polling (live) query completes a fetch cycle.

---

## 1. Metric Catalog

All metrics are recorded through `lib/perf.ts` → `invokeEdge("perf-log", ...)`
(Cloudflare Worker route).

### Cold Start Phases (`cold_start.phase`)

| Phase | What it Measures |
| --- | --- |
| `fonts` | Time until `useFonts` settled (loaded or errored) |
| `local_session` | Time to restore tokens + cached user + biometric availability |
| `biometric_prompt` | Duration of the biometric unlock prompt |
| `token_refresh` | Time to renew an expired access token |
| `renewed` | Time for strategy A silent renewal |
| `cache_hydrate` | Time to hydrate persisted queries from AsyncStorage |
| `first_frame` | Time from fonts settled to first render |

### Screen Metrics

| Metric | When Emitted | What it Measures |
| --- | --- | --- |
| `screen.first_content` | First time cached data renders | Time from mount to first content paint |
| `screen.fresh` | First time fresh data renders | Time from mount to fresh/revalidated content |
| `screen.interactive` | Screen is interactive | Time from mount to user can interact |

### Request Metrics

| Metric | When Emitted | What it Measures |
| --- | --- | --- |
| `query.fetch` | React Query `onSettled` | Total fetch + transform time |
| `api.request` | `lib/apiClient.ts` | Individual API request (TopScore or edge) |
| `edge.call` | `lib/edge.ts` | Edge function invocation |
| `refresh.pull` | `lib/refresh.ts` | Pull-to-refresh completion |
| `live.poll` | Live game polling cycle | Polling refresh duration |
| `app.foreground` | App state `active` | Time since last background |

### Attr Keys

| Key | Type | Description |
| --- | --- | --- |
| `phase` | string | Cold start phase name |
| `ok` | boolean | Whether the operation succeeded |
| `via` | string | `"direct"` or `"edge"` for API requests |
| `method` | string | HTTP method |
| `status` | number | HTTP status code |
| `key` | string | Query key kind |

---

## 2. Querying the Data

### Daily Screen Performance View

```sql
-- Home screen performance (p50/p90)
select * from perf_screen_daily
where metric = 'screen.first_content'
  and route = '/(tabs)/'
order by day desc
limit 7;
```

```sql
-- Cold start phases over time
select occurred_at, duration_ms, attrs->>'phase' as phase
from perf_events
where metric = 'cold_start.phase'
  and build_variant in ('dev', 'preview', 'production')
order by occurred_at desc
limit 50;
```

```sql
-- API request distribution
select key as route, avg(duration_ms) as avg_ms, count(*) as n
from perf_events
where metric = 'api.request'
group by 1
order by avg_ms desc;
```

### Production Query Thresholds

| Metric | Production Alert Threshold |
| --- | --- |
| `cold_start.phase` → `fonts` | p90 > 1.0 s |
| `cold_start.phase` → `local_session` | p90 > 500 ms |
| `screen.first_content` (Home) | p90 > 800 ms |
| `screen.fresh` (Home) | p90 > 1.5 s |
| `api.request` (topscore-cache) | p90 > 300 ms |

---

## 3. Querying p50/p90

Run these queries to compute per-route percentiles:

```sql
-- Per-route p50/p90 for screen metrics
select route, metric,
       percentile_cont(0.5) within group (order by duration_ms) as p50_ms,
       percentile_cont(0.9) within group (order by duration_ms) as p90_ms,
       count(*) as n
from perf_events
where metric in ('screen.first_content', 'screen.fresh', 'screen.interactive')
  and build_variant = 'preview'
  and occurred_at > now() - interval '7 days'
group by 1, 2
order by route, metric;
```

```sql
-- Cold start phase times
select attrs->>'phase' as phase,
       percentile_cont(0.5) within group (order by duration_ms) as p50_ms,
       percentile_cont(0.9) within group (order by duration_ms) as p90_ms
from perf_events
where metric = 'cold_start.phase'
  and occurred_at > now() - interval '7 days'
group by 1
order by p50_ms desc;
```

---

## 4. Env Configuration

| Variable | Purpose |
| --- | --- |
| `EXPO_PUBLIC_PERF_LOGGING=1` | Enable telemetry batching to `perf-log` |
| `PERF_SAMPLE_RATE` (code const) | Batch sampling (default 1.0) |
| `EXPO_PUBLIC_EDGE_CACHE=0` | Bypass edge cache (debug only) |

---

## 5. Baseline Recording Procedure

1. Force-stop the app
2. Launch the preview/release build
3. Complete at least 10 cold starts
4. Run warm start / foreground resume tests (5+ each)
5. Trigger pull-to-refresh on Home, Schedule, Game detail
6. Query the `perf_screen_daily` view for p50/p90

Record results in `docs/performance-baseline.md`.