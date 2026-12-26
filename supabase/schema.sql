-- Teams table for syncing team rosters from TopScore
CREATE TABLE IF NOT EXISTS teams (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  topscore_id TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  division TEXT, -- division name for grouping teams
  sport TEXT DEFAULT 'Ultimate Frisbee',
  logo_url TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Team members linking users to teams (synced from TopScore)
CREATE TABLE IF NOT EXISTS team_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id UUID REFERENCES teams(id) ON DELETE CASCADE,
  topscore_person_id TEXT NOT NULL,
  role TEXT DEFAULT 'member', -- 'player', 'captain', 'coach', 'assistant_coach', 'admin', 'chaperone', 'volunteer', 'staff'
  joined_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (team_id, topscore_person_id)
);

-- Divisions table for organization-level grouping
CREATE TABLE IF NOT EXISTS divisions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  topscore_division_id TEXT UNIQUE NOT NULL, -- TopScore division identifier
  name TEXT NOT NULL,
  sport TEXT,
  season TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Reconcile databases created before these columns existed (see announcements note below).
-- CREATE TABLE IF NOT EXISTS does not alter existing tables, so add them here.
-- Columns are added nullable so existing rows are unaffected.
ALTER TABLE teams ADD COLUMN IF NOT EXISTS name TEXT;
ALTER TABLE teams ADD COLUMN IF NOT EXISTS division TEXT;
ALTER TABLE teams ADD COLUMN IF NOT EXISTS sport TEXT DEFAULT 'Ultimate Frisbee';
ALTER TABLE teams ADD COLUMN IF NOT EXISTS logo_url TEXT;
ALTER TABLE teams ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE teams ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

ALTER TABLE team_members ADD COLUMN IF NOT EXISTS topscore_person_id TEXT;
ALTER TABLE team_members ADD COLUMN IF NOT EXISTS role TEXT DEFAULT 'member';
ALTER TABLE team_members ADD COLUMN IF NOT EXISTS joined_at TIMESTAMPTZ DEFAULT NOW();

ALTER TABLE divisions ADD COLUMN IF NOT EXISTS topscore_division_id TEXT;
ALTER TABLE divisions ADD COLUMN IF NOT EXISTS name TEXT;
ALTER TABLE divisions ADD COLUMN IF NOT EXISTS sport TEXT;
ALTER TABLE divisions ADD COLUMN IF NOT EXISTS season TEXT;
ALTER TABLE divisions ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE divisions ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

-- Announcements table
CREATE TABLE IF NOT EXISTS announcements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  author_id TEXT NOT NULL, -- topscore_person_id
  author_name TEXT NOT NULL,
  author_role TEXT NOT NULL, -- 'league_admin', 'team_captain'
  announcement_type TEXT NOT NULL DEFAULT 'league_longterm', -- 'pada_org', 'league_longterm', 'game'
  target_type TEXT NOT NULL, -- 'league', 'division', 'team'
  target_id TEXT NOT NULL, -- league/division/team identifier
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  is_urgent BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  expires_at TIMESTAMPTZ
);

-- Reconcile databases created before these columns existed.
-- CREATE TABLE IF NOT EXISTS does not alter existing tables, so add them here.
-- Safe to re-run (IF NOT EXISTS); NOT NULL only with a default so existing rows are fine.
ALTER TABLE announcements ADD COLUMN IF NOT EXISTS author_id TEXT;
ALTER TABLE announcements ADD COLUMN IF NOT EXISTS author_name TEXT;
ALTER TABLE announcements ADD COLUMN IF NOT EXISTS author_role TEXT;
ALTER TABLE announcements ADD COLUMN IF NOT EXISTS announcement_type TEXT NOT NULL DEFAULT 'league_longterm';
ALTER TABLE announcements ADD COLUMN IF NOT EXISTS target_type TEXT;
ALTER TABLE announcements ADD COLUMN IF NOT EXISTS target_id TEXT;
ALTER TABLE announcements ADD COLUMN IF NOT EXISTS title TEXT;
ALTER TABLE announcements ADD COLUMN IF NOT EXISTS content TEXT;
ALTER TABLE announcements ADD COLUMN IF NOT EXISTS is_urgent BOOLEAN DEFAULT FALSE;
ALTER TABLE announcements ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE announcements ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;

-- Read receipts for announcements
CREATE TABLE IF NOT EXISTS announcement_reads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  announcement_id UUID REFERENCES announcements(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL, -- topscore_person_id
  read_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (announcement_id, user_id)
);

ALTER TABLE announcement_reads ADD COLUMN IF NOT EXISTS announcement_id UUID REFERENCES announcements(id) ON DELETE CASCADE;
ALTER TABLE announcement_reads ADD COLUMN IF NOT EXISTS user_id TEXT;
ALTER TABLE announcement_reads ADD COLUMN IF NOT EXISTS read_at TIMESTAMPTZ DEFAULT NOW();


-- User push notification preferences
CREATE TABLE IF NOT EXISTS user_preferences (
  topscore_person_id TEXT PRIMARY KEY,
  push_enabled BOOLEAN DEFAULT TRUE,
  announcements_enabled BOOLEAN DEFAULT TRUE,
  notification_timing TEXT DEFAULT 'immediate',
  announcement_categories TEXT[] DEFAULT ARRAY['all'],
  score_notifications_enabled BOOLEAN DEFAULT TRUE,
  league_announcements_enabled BOOLEAN DEFAULT TRUE,
  game_announcements_enabled BOOLEAN DEFAULT TRUE,
  pada_org_announcements_enabled BOOLEAN DEFAULT TRUE,
  schedule_reminders_enabled BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Reconcile databases created before these columns existed (see announcements note above).
ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS push_enabled BOOLEAN DEFAULT TRUE;
ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS announcements_enabled BOOLEAN DEFAULT TRUE;
ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS notification_timing TEXT DEFAULT 'immediate';
ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS announcement_categories TEXT[] DEFAULT ARRAY['all'];
ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS score_notifications_enabled BOOLEAN DEFAULT TRUE;
ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS league_announcements_enabled BOOLEAN DEFAULT TRUE;
ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS game_announcements_enabled BOOLEAN DEFAULT TRUE;
ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS pada_org_announcements_enabled BOOLEAN DEFAULT TRUE;
ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS schedule_reminders_enabled BOOLEAN DEFAULT TRUE;
ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

-- Quiet hours were removed from the product. Drop the columns so stale values
-- from earlier builds can never suppress a notification.
ALTER TABLE user_preferences DROP COLUMN IF EXISTS quiet_hours_start;
ALTER TABLE user_preferences DROP COLUMN IF EXISTS quiet_hours_end;
ALTER TABLE user_preferences DROP COLUMN IF EXISTS quiet_hours_timezone;

-- User push tokens for notifications
CREATE TABLE IF NOT EXISTS user_push_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  topscore_person_id TEXT NOT NULL,
  push_token TEXT NOT NULL,
  device_id TEXT,
  platform TEXT DEFAULT 'expo', -- 'expo', 'ios', 'android'
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (topscore_person_id, push_token)
);

ALTER TABLE user_push_tokens ADD COLUMN IF NOT EXISTS topscore_person_id TEXT;
ALTER TABLE user_push_tokens ADD COLUMN IF NOT EXISTS push_token TEXT;
ALTER TABLE user_push_tokens ADD COLUMN IF NOT EXISTS device_id TEXT;
ALTER TABLE user_push_tokens ADD COLUMN IF NOT EXISTS platform TEXT DEFAULT 'expo';
ALTER TABLE user_push_tokens ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE user_push_tokens ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

-- In-app feedback submissions (bug reports and feature requests)
CREATE TABLE IF NOT EXISTS feedback (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  category TEXT NOT NULL CHECK (category IN ('bug', 'feature')),
  subject TEXT NOT NULL,
  description TEXT NOT NULL,
  app_version TEXT,
  platform TEXT,
  os_version TEXT,
  topscore_person_id TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE feedback ADD COLUMN IF NOT EXISTS category TEXT;
ALTER TABLE feedback ADD COLUMN IF NOT EXISTS subject TEXT;
ALTER TABLE feedback ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE feedback ADD COLUMN IF NOT EXISTS app_version TEXT;
ALTER TABLE feedback ADD COLUMN IF NOT EXISTS platform TEXT;
ALTER TABLE feedback ADD COLUMN IF NOT EXISTS os_version TEXT;
ALTER TABLE feedback ADD COLUMN IF NOT EXISTS topscore_person_id TEXT;
ALTER TABLE feedback ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW();

-- Performance & cache tables (Phase 0-2 migrations).
-- Mirrors supabase/migrations/20261220*.sql; created there and kept here as
-- reference documentation. All four are service-role-only: RLS is enabled and
-- NO anon/authenticated policies exist, so only edge functions using the
-- service role can read or write. Clients never touch these tables.

-- Telemetry sink for client performance events (perf-log edge function).
-- Route is a pattern ("/games/[id]"), never a raw URL; attrs carry no PII
-- (enforced by the perf-log validation layer). Rows are pruned nightly.
CREATE TABLE IF NOT EXISTS perf_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  occurred_at TIMESTAMPTZ NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  install_id UUID NOT NULL,
  session_id UUID NOT NULL,
  app_version TEXT NOT NULL,
  build_variant TEXT NOT NULL,
  platform TEXT NOT NULL,
  metric TEXT NOT NULL,
  route TEXT,
  duration_ms INTEGER,
  attrs JSONB NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT perf_events_metric_chk CHECK (metric IN (
    'cold_start.phase','screen.first_content','screen.fresh','screen.interactive',
    'query.fetch','api.request','edge.call','refresh.pull','app.foreground','live.poll'
  )),
  CONSTRAINT perf_events_duration_chk CHECK (duration_ms IS NULL OR duration_ms BETWEEN 0 AND 600000),
  CONSTRAINT perf_events_attrs_size_chk CHECK (pg_column_size(attrs) < 2048)
);
CREATE INDEX IF NOT EXISTS perf_events_metric_time_idx ON perf_events (metric, route, occurred_at DESC);
CREATE INDEX IF NOT EXISTS perf_events_occurred_at_idx ON perf_events (occurred_at DESC);

CREATE OR REPLACE VIEW perf_screen_daily AS
SELECT date_trunc('day', occurred_at) AS day,
       build_variant, app_version, route, metric,
       count(*) AS n,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms) AS p50_ms,
       percentile_cont(0.9) WITHIN GROUP (ORDER BY duration_ms) AS p90_ms
FROM perf_events
GROUP BY 1, 2, 3, 4, 5;

-- Read-through cache for shared TopScore GETs (topscore-cache edge function).
CREATE TABLE IF NOT EXISTS topscore_cache (
  cache_key TEXT PRIMARY KEY,
  resource TEXT NOT NULL,
  params_hash TEXT NOT NULL,
  body JSONB NOT NULL,
  etag TEXT,
  upstream_status SMALLINT NOT NULL DEFAULT 200,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  fresh_until TIMESTAMPTZ NOT NULL,
  stale_until TIMESTAMPTZ NOT NULL,
  last_access_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_error TEXT
);
CREATE INDEX IF NOT EXISTS topscore_cache_stale_until_idx ON topscore_cache (stale_until);
CREATE INDEX IF NOT EXISTS topscore_cache_resource_idx ON topscore_cache (resource);

-- Snapshots of pada.org static pages + event prose (pada-pages edge function).
CREATE TABLE IF NOT EXISTS pada_org_pages (
  page_key TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  title TEXT,
  content_html TEXT NOT NULL,
  extracted_text TEXT,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  fresh_until TIMESTAMPTZ NOT NULL,
  stale_until TIMESTAMPTZ NOT NULL,
  etag TEXT,
  last_error TEXT
);
CREATE INDEX IF NOT EXISTS pada_org_pages_stale_until_idx ON pada_org_pages (stale_until);

-- Per-user role-sync freshness so cold starts skip the TopScore role probes
-- while the snapshot is under the 24 h TTL (me-bootstrap edge function).
CREATE TABLE IF NOT EXISTS role_sync_state (
  topscore_person_id TEXT PRIMARY KEY,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_error TEXT
);

-- Retention:
--   perf-events-retention (nightly 03:17 UTC): perf_events older than 90 days.
--   cache-cleanup (hourly :23): topscore_cache / pada_org_pages past stale_until.

-- ROW LEVEL SECURITY
-- Service-role-only tables used by the performance edge functions (no
-- anon/authenticated policies are created for them).
ALTER TABLE perf_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE topscore_cache ENABLE ROW LEVEL SECURITY;
ALTER TABLE pada_org_pages ENABLE ROW LEVEL SECURITY;
ALTER TABLE role_sync_state ENABLE ROW LEVEL SECURITY;

-- 1. Announcements Policies
ALTER TABLE announcements ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Anyone can read announcements" ON announcements;
DROP POLICY IF EXISTS "No direct inserts for announcements" ON announcements;
DROP POLICY IF EXISTS "Read non-expired announcements" ON announcements;

-- Announcements are NOT directly readable with the anon key: their audience
-- (league / division / team) cannot be expressed as a row-level policy because
-- the app carries no Supabase JWT. Reads go through the `list-announcements`
-- edge function, which authenticates the TopScore token, resolves the caller's
-- audience server-side, and uses the service role. Without a SELECT policy the
-- anon key can read nothing.
DROP POLICY IF EXISTS "Read non-expired announcements" ON announcements;
CREATE POLICY "No direct inserts for announcements" ON announcements FOR INSERT WITH CHECK (false);

-- Indexes for announcements
CREATE INDEX IF NOT EXISTS idx_announcements_target_type_id ON announcements(target_type, target_id);
CREATE INDEX IF NOT EXISTS idx_announcements_target_id ON announcements(target_id);
CREATE INDEX IF NOT EXISTS idx_announcements_created_at ON announcements(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_announcements_expires_at ON announcements(expires_at);
CREATE INDEX IF NOT EXISTS idx_announcements_type ON announcements(announcement_type);
CREATE INDEX IF NOT EXISTS idx_announcements_author_id ON announcements(author_id);

-- 5. Announcement Reads
-- The app talks to Supabase with the anon key and carries NO Supabase JWT
-- (identity comes from the TopScore OAuth token, which Supabase cannot see),
-- so per-user row-level policies are not possible. To avoid exposing who
-- read which announcement, anonymous readers get INSERT only — no SELECT,
-- UPDATE, or DELETE. Read receipts are write-only from the client; the app
-- tracks read state locally, and aggregate reads (if ever needed) should go
-- through an edge function with the service role.
ALTER TABLE announcement_reads ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Anyone can manage their own reads" ON announcement_reads;
DROP POLICY IF EXISTS "Users manage own announcement reads" ON announcement_reads;
DROP POLICY IF EXISTS "Anyone can read announcement reads" ON announcement_reads;
DROP POLICY IF EXISTS "Anyone can insert announcement reads" ON announcement_reads;
CREATE POLICY "Anyone can insert announcement reads" ON announcement_reads
  FOR INSERT WITH CHECK (true);

-- 6. User Preferences - service-role only.
-- The app never reaches this table directly with a working identity: clients
-- carry no Supabase JWT, so JWT-claim policies would match nothing and silently
-- drop every write. All reads/writes go through the `user-preferences` edge
-- function, which validates the caller's TopScore token and uses the service
-- role (which bypasses RLS). No anon policies are granted on purpose:
-- preferences hold per-user notification behavior.
ALTER TABLE user_preferences ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users can manage their own preferences" ON user_preferences;
DROP POLICY IF EXISTS "Users manage own preferences" ON user_preferences;

-- 7. User Push Tokens - service-role only.
-- Same model as user_preferences: all reads/writes go through the
-- `register-push-token` edge function (TopScore-token validated, service role).
-- Push tokens are bearer credentials for sending notifications to a device,
-- so they must not be readable/writable by the anon key.
ALTER TABLE user_push_tokens ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users can manage their own push tokens" ON user_push_tokens;
DROP POLICY IF EXISTS "Users manage own push tokens" ON user_push_tokens;

-- 8. Feedback - anonymous inserts only, rows are never readable from the client.
-- Length limits are enforced here (not just client-side) so the table cannot be
-- used as an anonymous dumping ground.
ALTER TABLE feedback ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Anyone can submit feedback" ON feedback;
DROP POLICY IF EXISTS "No direct reads of feedback" ON feedback;
CREATE POLICY "Anyone can submit feedback" ON feedback
  FOR INSERT WITH CHECK (
    char_length(subject) BETWEEN 1 AND 200
    AND char_length(description) BETWEEN 1 AND 5000
  );
CREATE POLICY "No direct reads of feedback" ON feedback
  FOR SELECT USING (false);

-- 9. League structure tables (teams / team_members / divisions).
-- These mirror public-ish TopScore data and are read by the app with the anon
-- key to show team divisions and the caller's mirrored team role. Read-only
-- for anon; ALL writes go through the service role (sync jobs / edge
-- functions). Announcement audience resolution happens server-side.
ALTER TABLE teams ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Public read access to teams" ON teams;
CREATE POLICY "Public read access to teams" ON teams
  FOR SELECT USING (true);

ALTER TABLE team_members ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Public read access to team_members" ON team_members;
CREATE POLICY "Public read access to team_members" ON team_members
  FOR SELECT USING (true);

ALTER TABLE divisions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Public read access to divisions" ON divisions;
CREATE POLICY "Public read access to divisions" ON divisions
  FOR SELECT USING (true);

-- Note: the app never holds a Supabase JWT (identity is the TopScore OAuth
-- token), so RLS policies must not depend on request.jwt.claims. Privileged
-- access goes through edge functions (service role); the anon key can read the
-- league-structure mirror, insert announcement_reads, and submit feedback.
-- Announcements and their audiences are not readable with the anon key: reads
-- go through `list-announcements`, which filters by the caller's audience.

-- Realtime publication membership is configured at the end of this file, after
-- `announcement_signals` exists. Announcement rows themselves are never
-- broadcast (see the table definition below).

-- Add indexes for announcement reads (user + announcement lookups)
CREATE INDEX IF NOT EXISTS idx_announcement_reads_user_id ON announcement_reads(user_id);
CREATE INDEX IF NOT EXISTS idx_announcement_reads_announcement_id ON announcement_reads(announcement_id);

-- Data-integrity constraints (NOT VALID so existing rows are not scanned;
-- enforced for all new/updated rows).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'announcements_announcement_type_check') THEN
    ALTER TABLE announcements ADD CONSTRAINT announcements_announcement_type_check
      CHECK (announcement_type IN ('pada_org', 'league_longterm', 'game')) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'announcements_target_type_check') THEN
    ALTER TABLE announcements ADD CONSTRAINT announcements_target_type_check
      CHECK (target_type IN ('league', 'division', 'team')) NOT VALID;
  END IF;
END $$;

-- Keep the database limits identical to the composer (see
-- app/announcements/create.tsx). Recreated unconditionally so older databases
-- that allowed 200/5000 are tightened as well.
ALTER TABLE announcements DROP CONSTRAINT IF EXISTS announcements_title_length;
ALTER TABLE announcements DROP CONSTRAINT IF EXISTS announcements_content_length;
ALTER TABLE announcements ADD CONSTRAINT announcements_title_length
  CHECK (char_length(title) BETWEEN 1 AND 100) NOT VALID;
ALTER TABLE announcements ADD CONSTRAINT announcements_content_length
  CHECK (char_length(content) BETWEEN 1 AND 2000) NOT VALID;

-- Index for user push tokens
CREATE INDEX IF NOT EXISTS idx_user_push_tokens_person_id ON user_push_tokens(topscore_person_id);
CREATE INDEX IF NOT EXISTS idx_user_push_tokens_push_token ON user_push_tokens(push_token);

-- Indexes for feedback
CREATE INDEX IF NOT EXISTS idx_feedback_created_at ON feedback(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_feedback_category ON feedback(category);

-- Indexes for team_members (critical for join performance)
CREATE INDEX IF NOT EXISTS idx_team_members_team_id ON team_members(team_id);
CREATE INDEX IF NOT EXISTS idx_team_members_person_id ON team_members(topscore_person_id);

-- Indexes for teams
CREATE INDEX IF NOT EXISTS idx_teams_topscore_id ON teams(topscore_id);
CREATE INDEX IF NOT EXISTS idx_teams_division ON teams(division);

-- ── Staff role allowlist ─────────────────────────────────────────────────────
-- TopScore exposes no role or permission names through its API
-- (`/api/persons/me` carries no `role`/`is_admin`/`site_permissions`).
-- `sync-my-roles` self-seeds rows from the caller's own `registration_role`
-- probes and the registrations oracle (source = 'api-seed'); operators grant
-- additional access manually (source = 'manual'). Manual rows are never
-- modified by the seeder. Service-role only table; clients read via
-- `user-capabilities`.
CREATE TABLE IF NOT EXISTS app_roles (
  topscore_person_id TEXT PRIMARY KEY,
  is_org_admin BOOLEAN NOT NULL DEFAULT FALSE,
  is_coordinator BOOLEAN NOT NULL DEFAULT FALSE,
  source TEXT NOT NULL DEFAULT 'manual',
  updated_at TIMESTAMPTZ DEFAULT NOW()
);
-- Existing installs predate the `source` column; treat pre-existing rows as
-- manually granted so the seeder never silently revokes them.
ALTER TABLE app_roles ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'manual';

ALTER TABLE app_roles ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "No direct access to app_roles" ON app_roles;

-- ── Announcement audience index ──────────────────────────────────────────────
-- One row per audience key an announcement targets. Lets `list-announcements`
-- resolve a caller's audience with a single indexed lookup instead of growing
-- a PostgREST `.or()` expression with every event the person has ever played.
CREATE TABLE IF NOT EXISTS announcement_audiences (
  announcement_id UUID NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
  audience_key TEXT NOT NULL,
  PRIMARY KEY (announcement_id, audience_key)
);

ALTER TABLE announcement_audiences ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "No direct access to announcement_audiences" ON announcement_audiences;
CREATE INDEX IF NOT EXISTS idx_announcement_audiences_key ON announcement_audiences(audience_key);

-- Backfill audiences for announcements created before this table existed.
INSERT INTO announcement_audiences (announcement_id, audience_key)
SELECT id, target_id FROM announcements WHERE target_id IS NOT NULL AND target_id <> ''
ON CONFLICT DO NOTHING;

-- ── Realtime signals ─────────────────────────────────────────────────────────
-- Payload-free notification that an announcement changed. Clients read these
-- with the anon key (id + kind only), then refetch through `list-announcements`
-- so content is never broadcast to subscribers outside the audience.
CREATE TABLE IF NOT EXISTS announcement_signals (
  id BIGSERIAL PRIMARY KEY,
  announcement_id UUID REFERENCES announcements(id) ON DELETE SET NULL,
  kind TEXT NOT NULL DEFAULT 'created' CHECK (kind IN ('created', 'updated', 'deleted')),
  created_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE announcement_signals ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Anyone can read announcement signals" ON announcement_signals;
DROP POLICY IF EXISTS "No direct inserts for announcement signals" ON announcement_signals;
CREATE POLICY "Anyone can read announcement signals" ON announcement_signals FOR SELECT USING (true);
CREATE POLICY "No direct inserts for announcement signals" ON announcement_signals FOR INSERT WITH CHECK (false);
CREATE INDEX IF NOT EXISTS idx_announcement_signals_created_at ON announcement_signals(created_at DESC);

-- ── Audience-scoped reads ────────────────────────────────────────────────────
-- These functions are the only way to read announcements. They are executable
-- by the service role only (the `list-announcements` edge function), never by
-- the anon key: accepting caller-supplied audience keys from the public would
-- recreate the exposure the RLS lockdown removes.
CREATE OR REPLACE FUNCTION list_announcements_for_audience(
  audience_keys TEXT[],
  person_id TEXT,
  page_offset INT DEFAULT 0,
  page_limit INT DEFAULT 50
)
RETURNS TABLE (
  id UUID,
  author_id TEXT,
  author_name TEXT,
  author_role TEXT,
  announcement_type TEXT,
  target_type TEXT,
  target_id TEXT,
  title TEXT,
  content TEXT,
  is_urgent BOOLEAN,
  created_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  total_count BIGINT
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  WITH matched AS (
    SELECT a.*
    FROM announcements a
    WHERE (a.expires_at IS NULL OR a.expires_at > now())
      AND (
        a.author_id = person_id
        OR EXISTS (
          SELECT 1 FROM announcement_audiences aa
          WHERE aa.announcement_id = a.id
            AND aa.audience_key = ANY(audience_keys)
        )
      )
  )
  SELECT
    m.id, m.author_id, m.author_name, m.author_role, m.announcement_type,
    m.target_type, m.target_id, m.title, m.content, m.is_urgent,
    m.created_at, m.expires_at, count(*) OVER() AS total_count
  FROM matched m
  ORDER BY m.created_at DESC
  OFFSET GREATEST(page_offset, 0)
  LIMIT LEAST(GREATEST(page_limit, 1), 100);
$$;

CREATE OR REPLACE FUNCTION get_announcement_for_audience(
  announcement_id UUID,
  audience_keys TEXT[],
  person_id TEXT
)
RETURNS SETOF announcements
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT a.*
  FROM announcements a
  WHERE a.id = announcement_id
    AND (
      a.author_id = person_id
      OR EXISTS (
        SELECT 1 FROM announcement_audiences aa
        WHERE aa.announcement_id = a.id
          AND aa.audience_key = ANY(audience_keys)
      )
    )
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION list_announcements_for_audience(TEXT[], TEXT, INT, INT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION get_announcement_for_audience(UUID, TEXT[], TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION list_announcements_for_audience(TEXT[], TEXT, INT, INT) TO service_role;
GRANT EXECUTE ON FUNCTION get_announcement_for_audience(UUID, TEXT[], TEXT) TO service_role;

-- Realtime must never broadcast announcement rows: postgres_changes payloads
-- bypass the edge function's audience filter, so every subscriber would receive
-- every announcement. Clients subscribe to `announcement_signals` instead,
-- which carries only an id and then refetches through `list-announcements`.
-- Idempotent; removing a table that is not in the publication is a no-op.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'announcements'
  ) THEN
    ALTER PUBLICATION supabase_realtime DROP TABLE announcements;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
     AND NOT EXISTS (
       SELECT 1 FROM pg_publication_tables
       WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'announcement_signals'
     ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE announcement_signals;
  END IF;
END $$;
