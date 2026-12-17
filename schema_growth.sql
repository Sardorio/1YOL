-- 1YOL v3.0. Aggregated marketing metrics contain no GPS or Telegram IDs.
-- Per-user first touch is retained for at most 30 days and can be deleted via /delete.
CREATE TABLE IF NOT EXISTS acquisition_users (
  user_id INTEGER PRIMARY KEY,
  source TEXT NOT NULL,
  first_seen INTEGER NOT NULL,
  first_route_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_acquisition_users_seen ON acquisition_users(first_seen);
CREATE TABLE IF NOT EXISTS analytics_daily (
  day TEXT NOT NULL,
  event TEXT NOT NULL,
  source TEXT NOT NULL,
  language TEXT NOT NULL,
  total INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(day,event,source,language)
);
CREATE INDEX IF NOT EXISTS idx_analytics_day ON analytics_daily(day);
