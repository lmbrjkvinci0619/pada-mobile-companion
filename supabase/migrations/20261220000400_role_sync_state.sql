-- Per-user role sync freshness (avoids probing TopScore every cold start; plan §7.2/§7.5).
-- Service-role edge functions only: RLS enabled with no client policies.

create table if not exists public.role_sync_state (
  topscore_person_id text primary key,
  synced_at timestamptz not null default now(),
  last_error text
);

alter table public.role_sync_state enable row level security;

-- Hourly cleanup: delete cache rows past stale_until (plan §7.2).
select cron.schedule('cache-cleanup', '23 * * * *', $$
  delete from public.topscore_cache where stale_until < now();
  delete from public.pada_org_pages where stale_until < now();
$$);
