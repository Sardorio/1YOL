-- Non-destructive migration: shared reverse-geocoding cache (30 days).
CREATE TABLE IF NOT EXISTS address_cache (
  point_key TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  source TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_address_cache_updated_at ON address_cache(updated_at);
