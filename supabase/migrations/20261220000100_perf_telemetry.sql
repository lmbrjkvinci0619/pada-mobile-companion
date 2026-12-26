-- Performance telemetry sink (Phase 0).
-- Additive only: writes go through the `perf-log` edge function (service role).
-- No anon/authenticated policies are created, so RLS denies all client reads
-- and writes. Rows are pruned after 90 days by pg_cron.

create table if not exists public.perf_events (
  id bigint generated always as identity primary key,
  occurred_at timestamptz not null,
  received_at timestamptz not null default now(),
  install_id uuid not null,
  session_id uuid not null,
  app_version text not null,
  build_variant text not null,
  platform text not null,
  metric text not null,
  route text,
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

create index if not exists perf_events_metric_time_idx
  on public.perf_events (metric, route, occurred_at desc);

create index if not exists perf_events_occurred_at_idx
  on public.perf_events (occurred_at desc);

create or replace view public.perf_screen_daily as
select date_trunc('day', occurred_at) as day,
       build_variant, app_version, route, metric,
       count(*) as n,
       percentile_cont(0.5) within group (order by duration_ms) as p50_ms,
       percentile_cont(0.9) within group (order by duration_ms) as p90_ms
from public.perf_events
group by 1, 2, 3, 4, 5;

-- Retention: delete perf rows older than 90 days nightly (03:17 UTC).
create extension if not exists pg_cron with schema pg_catalog;

select cron.schedule(
  'perf-events-retention',
  '17 3 * * *',
  $$delete from public.perf_events where occurred_at < now() - interval '90 days'$$
);
