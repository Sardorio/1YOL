-- 1YOL v2.8: additive migration. Does not touch existing routes or tokens.
CREATE TABLE IF NOT EXISTS user_languages (
  user_id INTEGER PRIMARY KEY,
  language TEXT NOT NULL CHECK (language IN ('ru', 'uz')),
  updated_at INTEGER NOT NULL
);
