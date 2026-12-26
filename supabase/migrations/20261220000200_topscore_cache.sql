-- Read-through cache for shared TopScore GETs (plan §7.2).
-- Service-role edge functions only: RLS enabled with no client policies.

create table if not exists public.topscore_cache (
  cache_key text primary key,
  resource text not null,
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

alter table public.topscore_cache enable row level security;

create index if not exists topscore_cache_stale_until_idx
  on public.topscore_cache (stale_until);

create index if not exists topscore_cache_resource_idx
  on public.topscore_cache (resource);
