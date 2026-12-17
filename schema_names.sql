-- Safe additive migration for an existing TAXI ONE D1 database.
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
