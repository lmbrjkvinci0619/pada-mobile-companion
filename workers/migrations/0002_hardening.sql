-- Cloudflare D1 (SQLite) hardening migration for pada-api.
-- Additive: 0001_init.sql may already be applied remotely. No BEGIN/COMMIT.

-- Redundant indexes: each one duplicates the leading columns of a UNIQUE
-- constraint or UNIQUE index on the same table.
DROP INDEX IF EXISTS idx_teams_topscore_id;
DROP INDEX IF EXISTS idx_team_members_team_id;
DROP INDEX IF EXISTS idx_announcement_reads_announcement_id;

-- announcement_signals previously referenced announcements with
-- ON DELETE SET NULL, which erased the announcement id from the 'deleted'
-- signal as soon as the row was removed. Rebuild without the FK and snapshot
-- the audience/author so signal polls can be filtered per caller.
CREATE TABLE announcement_signals_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  announcement_id TEXT,
  kind TEXT NOT NULL DEFAULT 'created' CHECK (kind IN ('created', 'updated', 'deleted')),
  author_id TEXT,
  audience_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

INSERT INTO announcement_signals_new (id, announcement_id, kind, author_id, audience_json, created_at)
SELECT
  s.id,
  s.announcement_id,
  s.kind,
  (SELECT a.author_id FROM announcements a WHERE a.id = s.announcement_id),
  COALESCE(
    (SELECT json_group_array(aa.audience_key) FROM announcement_audiences aa WHERE aa.announcement_id = s.announcement_id),
    '[]'
  ),
  s.created_at
FROM announcement_signals s;

DROP TABLE announcement_signals;
ALTER TABLE announcement_signals_new RENAME TO announcement_signals;
CREATE INDEX IF NOT EXISTS idx_announcement_signals_created_at ON announcement_signals (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_announcement_signals_announcement_id ON announcement_signals (announcement_id);

-- role_sync_state.synced_at was NOT NULL, so recording a first-time sync
-- failure (synced_at NULL + last_error) silently failed the NOT NULL check and
-- lost the failure state. Rebuild with a nullable synced_at while preserving
-- any existing rows.
CREATE TABLE role_sync_state_new (
  topscore_person_id TEXT PRIMARY KEY,
  synced_at TEXT,
  last_error TEXT
);
INSERT INTO role_sync_state_new (topscore_person_id, synced_at, last_error)
SELECT topscore_person_id, synced_at, last_error FROM role_sync_state;
DROP TABLE role_sync_state;
ALTER TABLE role_sync_state_new RENAME TO role_sync_state;

-- Durable, resumable urgent push fan-out. A job is claimed atomically and
-- advances delivered_count after every Expo chunk, so work can continue from
-- the cron trigger when the 30 s waitUntil budget runs out.
CREATE TABLE IF NOT EXISTS push_delivery_jobs (
  id TEXT PRIMARY KEY,
  announcement_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'done', 'failed')),
  recipient_ids_json TEXT,
  delivered_count INTEGER NOT NULL DEFAULT 0,
  notified INTEGER NOT NULL DEFAULT 0,
  stale_removed INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  locked_until TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_push_delivery_jobs_status ON push_delivery_jobs (status, created_at);
CREATE INDEX IF NOT EXISTS idx_push_delivery_jobs_announcement ON push_delivery_jobs (announcement_id);

-- Cross-isolate atomic fixed-window rate limits / lockout counters.
CREATE TABLE IF NOT EXISTS rate_limits (
  bucket_key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  reset_at INTEGER NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_rate_limits_reset_at ON rate_limits (reset_at);

-- Short-lived per-person audience key cache so list/home/signal polling do not
-- hit TopScore live on every request.
CREATE TABLE IF NOT EXISTS audience_cache (
  topscore_person_id TEXT PRIMARY KEY,
  keys_json TEXT NOT NULL,
  degraded INTEGER NOT NULL DEFAULT 0,
  refreshed_at TEXT NOT NULL,
  fresh_until TEXT NOT NULL,
  stale_until TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audience_cache_stale_until ON audience_cache (stale_until);

-- Best-effort distributed lease table for background refreshes.
CREATE TABLE IF NOT EXISTS runtime_locks (
  lock_key TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_runtime_locks_expires_at ON runtime_locks (expires_at);
