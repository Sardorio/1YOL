-- Additive migration. Does not alter private routes or existing shares.
-- Commands or native Telegram location messages create handoffs. Links are bearer links.
CREATE TABLE IF NOT EXISTS group_route_links (
  token TEXT PRIMARY KEY,
  chat_id INTEGER NOT NULL,
  thread_id INTEGER NOT NULL DEFAULT 0,
  user_id INTEGER NOT NULL,
  destination_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_group_route_links_expiry ON group_route_links(expires_at);
-- Contains identifiers and expiry only, never message text or coordinates.
CREATE TABLE IF NOT EXISTS group_command_limits (
  scope TEXT PRIMARY KEY,
  next_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_group_command_limits_expiry ON group_command_limits(next_at);

-- Isolated actor context; slot is only the bounded expectation for a next point.
CREATE TABLE IF NOT EXISTS group_route_context (
  chat_id INTEGER NOT NULL,
  thread_id INTEGER NOT NULL DEFAULT 0,
  user_id INTEGER NOT NULL,
  token TEXT NOT NULL,
  slot TEXT CHECK (slot IN ('o','d')),
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (chat_id,thread_id,user_id)
);
CREATE INDEX IF NOT EXISTS idx_group_route_context_expiry ON group_route_context(expires_at);
