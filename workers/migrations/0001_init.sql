-- Cloudflare D1 (SQLite) schema for pada-api.
-- Fresh database; no Supabase data migration. Timestamps are ISO-8601 UTC TEXT
-- and booleans are INTEGER 0/1. No BEGIN/COMMIT in D1 migrations.

CREATE TABLE IF NOT EXISTS teams (
  id TEXT PRIMARY KEY,
  topscore_id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  division TEXT,
  sport TEXT DEFAULT 'Ultimate Frisbee',
  logo_url TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_teams_topscore_id ON teams (topscore_id);
CREATE INDEX IF NOT EXISTS idx_teams_division ON teams (division);

CREATE TABLE IF NOT EXISTS team_members (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
  topscore_person_id TEXT NOT NULL,
  role TEXT DEFAULT 'member',
  joined_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (team_id, topscore_person_id)
);
CREATE INDEX IF NOT EXISTS idx_team_members_team_id ON team_members (team_id);
CREATE INDEX IF NOT EXISTS idx_team_members_person_id ON team_members (topscore_person_id);

CREATE TABLE IF NOT EXISTS divisions (
  id TEXT PRIMARY KEY,
  topscore_division_id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  sport TEXT,
  season TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS announcements (
  id TEXT PRIMARY KEY,
  author_id TEXT NOT NULL,
  author_name TEXT NOT NULL,
  author_role TEXT NOT NULL,
  announcement_type TEXT NOT NULL DEFAULT 'league_longterm'
    CHECK (announcement_type IN ('pada_org', 'league_longterm', 'game')),
  target_type TEXT NOT NULL
    CHECK (target_type IN ('league', 'division', 'team')),
  target_id TEXT NOT NULL,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 100),
  content TEXT NOT NULL CHECK (length(content) BETWEEN 1 AND 2000),
  is_urgent INTEGER NOT NULL DEFAULT 0 CHECK (is_urgent IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  expires_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_announcements_target_type_id ON announcements (target_type, target_id);
CREATE INDEX IF NOT EXISTS idx_announcements_target_id ON announcements (target_id);
CREATE INDEX IF NOT EXISTS idx_announcements_created_at ON announcements (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_announcements_expires_at ON announcements (expires_at);
CREATE INDEX IF NOT EXISTS idx_announcements_type ON announcements (announcement_type);
CREATE INDEX IF NOT EXISTS idx_announcements_author_id ON announcements (author_id);

CREATE TABLE IF NOT EXISTS announcement_reads (
  id TEXT PRIMARY KEY,
  announcement_id TEXT NOT NULL REFERENCES announcements (id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  read_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (announcement_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_announcement_reads_user_id ON announcement_reads (user_id);
CREATE INDEX IF NOT EXISTS idx_announcement_reads_announcement_id ON announcement_reads (announcement_id);

CREATE TABLE IF NOT EXISTS announcement_audiences (
  announcement_id TEXT NOT NULL REFERENCES announcements (id) ON DELETE CASCADE,
  audience_key TEXT NOT NULL,
  PRIMARY KEY (announcement_id, audience_key)
);
CREATE INDEX IF NOT EXISTS idx_announcement_audiences_key ON announcement_audiences (audience_key);

CREATE TABLE IF NOT EXISTS announcement_signals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  announcement_id TEXT REFERENCES announcements (id) ON DELETE SET NULL,
  kind TEXT NOT NULL DEFAULT 'created' CHECK (kind IN ('created', 'updated', 'deleted')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_announcement_signals_created_at ON announcement_signals (created_at DESC);

CREATE TABLE IF NOT EXISTS user_preferences (
  topscore_person_id TEXT PRIMARY KEY,
  push_enabled INTEGER NOT NULL DEFAULT 1 CHECK (push_enabled IN (0, 1)),
  announcements_enabled INTEGER NOT NULL DEFAULT 1 CHECK (announcements_enabled IN (0, 1)),
  notification_timing TEXT NOT NULL DEFAULT 'immediate'
    CHECK (notification_timing IN ('immediate', 'batched', 'digest')),
  announcement_categories TEXT NOT NULL DEFAULT '["all"]',
  score_notifications_enabled INTEGER NOT NULL DEFAULT 1 CHECK (score_notifications_enabled IN (0, 1)),
  league_announcements_enabled INTEGER NOT NULL DEFAULT 1 CHECK (league_announcements_enabled IN (0, 1)),
  game_announcements_enabled INTEGER NOT NULL DEFAULT 1 CHECK (game_announcements_enabled IN (0, 1)),
  pada_org_announcements_enabled INTEGER NOT NULL DEFAULT 1 CHECK (pada_org_announcements_enabled IN (0, 1)),
  schedule_reminders_enabled INTEGER NOT NULL DEFAULT 1 CHECK (schedule_reminders_enabled IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS user_push_tokens (
  id TEXT PRIMARY KEY,
  topscore_person_id TEXT NOT NULL,
  push_token TEXT NOT NULL,
  device_id TEXT,
  platform TEXT DEFAULT 'expo',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (topscore_person_id, push_token)
);
CREATE INDEX IF NOT EXISTS idx_user_push_tokens_person_id ON user_push_tokens (topscore_person_id);
CREATE INDEX IF NOT EXISTS idx_user_push_tokens_push_token ON user_push_tokens (push_token);

CREATE TABLE IF NOT EXISTS feedback (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL CHECK (category IN ('bug', 'feature')),
  subject TEXT NOT NULL CHECK (length(subject) BETWEEN 1 AND 200),
  description TEXT NOT NULL CHECK (length(description) BETWEEN 1 AND 5000),
  app_version TEXT,
  platform TEXT,
  os_version TEXT,
  topscore_person_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_feedback_created_at ON feedback (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_feedback_category ON feedback (category);

CREATE TABLE IF NOT EXISTS app_roles (
  topscore_person_id TEXT PRIMARY KEY,
  is_org_admin INTEGER NOT NULL DEFAULT 0 CHECK (is_org_admin IN (0, 1)),
  is_coordinator INTEGER NOT NULL DEFAULT 0 CHECK (is_coordinator IN (0, 1)),
  source TEXT NOT NULL DEFAULT 'manual',
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS topscore_cache (
  cache_key TEXT PRIMARY KEY,
  resource TEXT NOT NULL,
  params_hash TEXT NOT NULL,
  body TEXT NOT NULL,
  etag TEXT,
  upstream_status INTEGER NOT NULL DEFAULT 200,
  fetched_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  fresh_until TEXT NOT NULL,
  stale_until TEXT NOT NULL,
  last_access_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_error TEXT
);
CREATE INDEX IF NOT EXISTS topscore_cache_stale_until_idx ON topscore_cache (stale_until);
CREATE INDEX IF NOT EXISTS topscore_cache_resource_idx ON topscore_cache (resource);

CREATE TABLE IF NOT EXISTS pada_org_pages (
  page_key TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  title TEXT,
  content_html TEXT NOT NULL,
  extracted_text TEXT,
  fetched_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  fresh_until TEXT NOT NULL,
  stale_until TEXT NOT NULL,
  etag TEXT,
  last_error TEXT
);
CREATE INDEX IF NOT EXISTS pada_org_pages_stale_until_idx ON pada_org_pages (stale_until);

CREATE TABLE IF NOT EXISTS role_sync_state (
  topscore_person_id TEXT PRIMARY KEY,
  synced_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_error TEXT
);

CREATE TABLE IF NOT EXISTS perf_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  occurred_at TEXT NOT NULL,
  received_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  install_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  app_version TEXT NOT NULL,
  build_variant TEXT NOT NULL,
  platform TEXT NOT NULL,
  metric TEXT NOT NULL CHECK (metric IN (
    'cold_start.phase', 'screen.first_content', 'screen.fresh', 'screen.interactive',
    'query.fetch', 'api.request', 'edge.call', 'refresh.pull', 'app.foreground', 'live.poll'
  )),
  route TEXT,
  duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms BETWEEN 0 AND 600000),
  attrs TEXT NOT NULL DEFAULT '{}' CHECK (length(CAST(attrs AS BLOB)) < 2048)
);
CREATE INDEX IF NOT EXISTS perf_events_metric_time_idx ON perf_events (metric, route, occurred_at DESC);
CREATE INDEX IF NOT EXISTS perf_events_occurred_at_idx ON perf_events (occurred_at DESC);

-- SQLite-compatible daily rollup: p50 is the average of the two middle ranks
-- and p90 is the nearest-rank value (ceil(0.9 * n)).
CREATE VIEW IF NOT EXISTS perf_screen_daily AS
WITH ranked AS (
  SELECT
    date(occurred_at) AS day,
    build_variant,
    app_version,
    route,
    metric,
    duration_ms,
    ROW_NUMBER() OVER (
      PARTITION BY date(occurred_at), build_variant, app_version, route, metric
      ORDER BY duration_ms
    ) AS rn,
    COUNT(*) OVER (
      PARTITION BY date(occurred_at), build_variant, app_version, route, metric
    ) AS n
  FROM perf_events
  WHERE duration_ms IS NOT NULL
)
SELECT
  day,
  build_variant,
  app_version,
  route,
  metric,
  MAX(n) AS n,
  AVG(CASE WHEN rn IN ((n + 1) / 2, (n + 2) / 2) THEN duration_ms END) AS p50_ms,
  MAX(CASE WHEN rn = CAST((n * 9 + 9) / 10 AS INTEGER) THEN duration_ms END) AS p90_ms
FROM ranked
GROUP BY day, build_variant, app_version, route, metric;

-- Backfill audience rows for any announcement inserted without one.
INSERT OR IGNORE INTO announcement_audiences (announcement_id, audience_key)
SELECT id, target_id FROM announcements WHERE target_id IS NOT NULL AND target_id <> '';
