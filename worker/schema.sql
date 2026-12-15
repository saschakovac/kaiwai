CREATE TABLE IF NOT EXISTS dates (
  id TEXT PRIMARY KEY,
  emoji TEXT NOT NULL DEFAULT '💖',
  idea TEXT NOT NULL,
  date TEXT NOT NULL,          -- YYYY-MM-DD
  time TEXT NOT NULL,          -- HH:MM (local, "floating" time)
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
