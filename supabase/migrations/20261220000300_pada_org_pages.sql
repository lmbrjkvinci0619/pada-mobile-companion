-- Snapshots of pada.org pages + event prose (plan §7.2).
-- Service-role edge functions only: RLS enabled with no client policies.

create table if not exists public.pada_org_pages (
  page_key text primary key,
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

create index if not exists pada_org_pages_stale_until_idx
  on public.pada_org_pages (stale_until);
