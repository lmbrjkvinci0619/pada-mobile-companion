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
  quiet_hours_start TIME,
  quiet_hours_end TIME,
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
ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS quiet_hours_start TIME;
ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS quiet_hours_end TIME;
ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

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

-- ROW LEVEL SECURITY
-- 1. Announcements Policies
ALTER TABLE announcements ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Anyone can read announcements" ON announcements;
DROP POLICY IF EXISTS "No direct inserts for announcements" ON announcements;

CREATE POLICY "Anyone can read announcements" ON announcements FOR SELECT USING (true);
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
-- so JWT-claim-based policies would block every client read/write.
-- Read receipts are non-sensitive (which person read which announcement id),
-- so we allow anonymous SELECT and INSERT. No UPDATE/DELETE is granted.
ALTER TABLE announcement_reads ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Anyone can manage their own reads" ON announcement_reads;
DROP POLICY IF EXISTS "Users manage own announcement reads" ON announcement_reads;
DROP POLICY IF EXISTS "Anyone can read announcement reads" ON announcement_reads;
DROP POLICY IF EXISTS "Anyone can insert announcement reads" ON announcement_reads;
CREATE POLICY "Anyone can read announcement reads" ON announcement_reads
  FOR SELECT USING (true);
CREATE POLICY "Anyone can insert announcement reads" ON announcement_reads
  FOR INSERT WITH CHECK (true);

-- 6. User Preferences - service-role only.
-- The app never reaches this table directly with a working identity: clients
-- carry no Supabase JWT, so JWT-claim policies would match nothing and silently
-- drop every write. All reads/writes go through the `user-preferences` edge
-- function, which validates the caller's TopScore token and uses the service
-- role (which bypasses RLS). No anon policies are granted on purpose:
-- preferences can contain quiet-hours / notification behavior per user.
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

-- 8. Feedback - anonymous inserts only, rows are never readable from the client
ALTER TABLE feedback ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Anyone can submit feedback" ON feedback;
DROP POLICY IF EXISTS "No direct reads of feedback" ON feedback;
CREATE POLICY "Anyone can submit feedback" ON feedback
  FOR INSERT WITH CHECK (true);
CREATE POLICY "No direct reads of feedback" ON feedback
  FOR SELECT USING (false);

-- Note: the app never holds a Supabase JWT (identity is the TopScore OAuth
-- token), so RLS policies must not depend on request.jwt.claims. Privileged
-- access goes through edge functions (service role); the anon key can only
-- read announcements + announcement_reads and insert announcement_reads.

-- Enable realtime for announcements so supabase.channel('postgres_changes')
-- subscriptions in the app actually fire. Idempotent.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
     AND NOT EXISTS (
       SELECT 1 FROM pg_publication_tables
       WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'announcements'
     ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE announcements;
  END IF;
END $$;

-- Add indexes for announcement reads (user + announcement lookups)
CREATE INDEX IF NOT EXISTS idx_announcement_reads_user_id ON announcement_reads(user_id);
CREATE INDEX IF NOT EXISTS idx_announcement_reads_announcement_id ON announcement_reads(announcement_id);

-- Index for user push tokens
CREATE INDEX IF NOT EXISTS idx_user_push_tokens_person_id ON user_push_tokens(topscore_person_id);

-- Indexes for feedback
CREATE INDEX IF NOT EXISTS idx_feedback_created_at ON feedback(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_feedback_category ON feedback(category);

-- Indexes for team_members (critical for join performance)
CREATE INDEX IF NOT EXISTS idx_team_members_team_id ON team_members(team_id);
CREATE INDEX IF NOT EXISTS idx_team_members_person_id ON team_members(topscore_person_id);

-- Indexes for teams
CREATE INDEX IF NOT EXISTS idx_teams_topscore_id ON teams(topscore_id);
CREATE INDEX IF NOT EXISTS idx_teams_division ON teams(division);
