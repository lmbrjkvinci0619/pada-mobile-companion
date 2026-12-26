-- Phase 1 telemetry tuning: reduce perf_events retention from 90 days to 30
-- days while Supabase stays deployed as the rollback target. The Cloudflare
-- Worker's scheduled handler enforces the same 30-day retention.

select cron.unschedule('perf-events-retention');

select cron.schedule(
  'perf-events-retention',
  '17 3 * * *',
  $$delete from public.perf_events where occurred_at < now() - interval '30 days'$$
);
