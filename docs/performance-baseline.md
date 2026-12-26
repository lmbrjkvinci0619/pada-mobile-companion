# PADA Hub — Performance Baseline (Phase 0)

**Status:** To be recorded after Phase 0 deployment

Run this procedure on an Android validation phone over fast Wi-Fi before any optimizations.

---

## 1. Test Configuration

| Setting | Value |
| --- | --- |
| Device | Android phone |
| Build | Preview / Release |
| Network | Fast Wi-Fi |
| Profile | Preview (EXPO_PUBLIC_PERF_LOGGING=1) |

---

## 2. Baseline Measurements

### Cold Start (Force-stop → Biometric → Home)

| Phase | p50 Target | p50 Actual | p90 Target | p90 Actual |
| --- | --- | --- | --- | --- |
| Font load | ≤ 300 ms |  | ≤ 600 ms |  |
| Local session restore | ≤ 200 ms |  | ≤ 500 ms |  |
| Biometric prompt → Home cached | ≤ 400 ms |  | ≤ 800 ms |  |
| Biometric → Home fresh | ≤ 1.5 s |  | ≤ 2.5 s |  |

### Warm Start (Foreground → Refresh Complete)

| Metric | p50 Target | p50 Actual | p90 Target | p90 Actual |
| --- | --- | --- | --- | --- |
| Home refresh | ≤ 800 ms |  | ≤ 1.5 s |  |

### Navigation (Cached Data)

| Surface | p50 Target | p50 Actual | p90 Target | p90 Actual |
| --- | --- | --- | --- | --- |
| Home → Schedule | ≤ 100 ms |  | ≤ 200 ms |  |
| Schedule → Game | ≤ 100 ms |  | ≤ 200 ms |  |
| Game → Event | ≤ 100 ms |  | ≤ 200 ms |  |

### Game Detail

| Scenario | p50 Target | p50 Actual | p90 Target | p90 Actual |
| --- | --- | --- | --- | --- |
| Header (no cache) | ≤ 700 ms |  | ≤ 1.2 s |  |
| Header (cached) | ≤ 100 ms |  | ≤ 200 ms |  |
| Attendance expand (no cache) | ≤ 700 ms |  | ≤ 1.2 s |  |

### Event Detail

| Scenario | p50 Target | p50 Actual | p90 Target | p90 Actual |
| --- | --- | --- | --- | --- |
| Header (no cache) | ≤ 700 ms |  | ≤ 1.2 s |  |
| Header (cached) | ≤ 100 ms |  | ≤ 200 ms |  |
| Prose arrival | ≤ 1.0 s |  | ≤ 2.5 s |  |

### PADA Page

| Scenario | p50 Target | p50 Actual | p90 Target | p90 Actual |
| --- | --- | --- | --- | --- |
| Snapshot render | ≤ 300 ms |  | ≤ 600 ms |  |

### Pull-to-Refresh

| Surface | p50 Target | p50 Actual | p90 Target | p90 Actual |
| --- | --- | --- | --- | --- |
| Home stale items | ≤ 800 ms |  | ≤ 1.5 s |  |

### Offline Launch

| Scenario | Expected | Actual |
| --- | --- | --- |
| Cold start with no network | Shows cached data with banner |  |
| Schedule/Teams/Game detail | Shows last known data |  |
| Attendance expand | Shows cached copy labeled stale |  |

---

## 3. Request Count Analysis

### Cold Start Requests

| Source | Count | Target |
| --- | --- | --- |
| Token broker (if needed) | 0-1 | 0 when cached |
| Profile fetch | 0-1 | 1 (only if no cached user) |
| Home bootstrap | 0-1 | 1 (only if signed in) |
| Announcements | 0-1 | Shared via bootstrap or realtime |
| Games (person-games) | 0-1 | 1 (via bootstrap or shared query) |
| Teams | 0-1 | 1 (via bootstrap or shared query) |
| Events | 0-1 | 1 (via bootstrap or shared query) |

### Home Cold Request Target: ≤ 4 direct TopScore/Supabase calls

### Game Detail Open Target: ≤ 3 critical requests before header

---

## 4. SQL Queries for Data Collection

```sql
-- Screen performance baseline
select day, route, metric,
       p50_ms, p90_ms, n
from perf_screen_daily
where metric in ('screen.first_content', 'screen.fresh', 'screen.interactive')
  and build_variant in ('dev', 'preview', 'production')
order by day desc, route;
```

```sql
-- Cold start phases
select occurred_at, duration_ms, attrs->>'phase' as phase
from perf_events
where metric = 'cold_start.phase'
  and build_variant = 'preview'
order by occurred_at desc
limit 50;
```

```sql
-- API request distribution
select key as route, avg(duration_ms) as avg_ms, count(*) as n
from perf_events
where metric = 'api.request'
  and build_variant = 'preview'
group by 1
order by avg_ms desc;
```

---

## 5. Upstream Probe (§5.2)

One-off read-only probe of the TopScore endpoints the app uses. Run it with a
user access token (and optional client credentials to test whether shared
endpoints accept a server-minted app token). Secrets come from the environment
only and are never printed or committed.

```bash
TOPSCORE_ACCESS_TOKEN=… node scripts/probe-upstream.js

# Optional extras:
TOPSCORE_CLIENT_ID=… TOPSCORE_CLIENT_SECRET=…   # app-token acceptance test
SUPABASE_URL=… SUPABASE_ANON_KEY=…              # edge cold/warm latency
PROBE_PERSON_ID=… PROBE_GAME_ID=… PROBE_EVENT_ID=… PROBE_TEAM_ID=…
```

Paste the stdout table below and feed the findings into Phase 2 (ETag /
conditional-GET support, concurrency limits) and Phase 1 (payload trimming).

### Timings

| request | run | status | ms | bytes | rows | encoding | cache-control |
| --- | --- | --- | --- | --- | --- | --- | --- |
| _to be recorded_ | | | | | | | |

### Findings

| Question | Answer |
| --- | --- |
| Do shared endpoints accept a client-credentials token? | _to be recorded_ |
| ETag support (conditional GET viable)? | _to be recorded_ |
| `fields[]` byte savings on broad endpoints? | _to be recorded_ |
| Rate limit observed (429s / Retry-After)? | _to be recorded_ |
| Edge cold vs warm invocation latency? | _to be recorded_ |

## 6. After Optimization

Fill in the "Actual" columns above after running the same procedures. Record:

- p50/p90 for all scenarios
- Request counts per cold start
- Any regressions observed

Compare against targets in the performance plan (§1.1, §1.2) and adjust as needed.