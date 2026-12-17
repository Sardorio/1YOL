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
