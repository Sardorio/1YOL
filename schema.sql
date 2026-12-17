CREATE TABLE IF NOT EXISTS routes (
  user_id INTEGER PRIMARY KEY,
  o_lat REAL, o_lon REAL, d_lat REAL, d_lon REAL,
  p_lat REAL, p_lon REAL, pending_id TEXT, expecting TEXT,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS processed_updates (
  update_id INTEGER PRIMARY KEY,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_routes_updated ON routes(updated_at);
CREATE INDEX IF NOT EXISTS idx_processed_created ON processed_updates(created_at);

CREATE TABLE IF NOT EXISTS shared_routes (
  token TEXT PRIMARY KEY,
  owner_id INTEGER NOT NULL UNIQUE,
  o_lat REAL NOT NULL, o_lon REAL NOT NULL,
  d_lat REAL NOT NULL, d_lon REAL NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_shared_routes_expiry ON shared_routes(expires_at);


-- 1YOL route names
CREATE TABLE IF NOT EXISTS route_names (
  user_id INTEGER PRIMARY KEY,
  o_name TEXT, d_name TEXT, p_name TEXT, expecting TEXT,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS share_names (
  owner_id INTEGER PRIMARY KEY,
  token TEXT NOT NULL UNIQUE,
  o_name TEXT, d_name TEXT
);


-- Shared reverse-geocoding cache (30 days).
CREATE TABLE IF NOT EXISTS address_cache (
  point_key TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  source TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_address_cache_updated_at ON address_cache(updated_at);


-- 1YOL language preferences
CREATE TABLE IF NOT EXISTS user_languages (
  user_id INTEGER PRIMARY KEY,
  language TEXT NOT NULL CHECK (language IN ('ru', 'uz')),
  updated_at INTEGER NOT NULL
);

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

-- Group context never reads or modifies private routes. A pending slot expires with its card.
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

