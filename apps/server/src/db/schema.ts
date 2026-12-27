import { Database } from "bun:sqlite";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS albums (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  artist TEXT NOT NULL,
  title TEXT NOT NULL,
  normalized_key TEXT NOT NULL,
  release_year INTEGER,
  release_type TEXT NOT NULL DEFAULT 'album' CHECK (release_type IN ('album', 'ep', 'mixtape', 'other')),
  track_count INTEGER,
  duration_sec INTEGER,
  cover_url TEXT,
  mbid TEXT,
  rym_url TEXT,
  rym_release_id TEXT,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_albums_normalized_key ON albums (normalized_key);

CREATE TABLE IF NOT EXISTS listens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  album_id INTEGER NOT NULL REFERENCES albums (id) ON DELETE CASCADE,
  started_at TEXT NOT NULL,
  completed_at TEXT NOT NULL,
  tracks_scrobbled INTEGER NOT NULL,
  completion_ratio REAL NOT NULL,
  diary_queued INTEGER NOT NULL DEFAULT 0,
  diary_appended_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_listens_album ON listens (album_id, completed_at);
CREATE INDEX IF NOT EXISTS idx_listens_diary ON listens (diary_queued, diary_appended_at);

CREATE TABLE IF NOT EXISTS ratings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  album_id INTEGER NOT NULL UNIQUE REFERENCES albums (id) ON DELETE CASCADE,
  score_half_stars INTEGER CHECK (score_half_stars IS NULL OR (score_half_stars BETWEEN 1 AND 10)),
  note TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'rated', 'skipped', 'synced')),
  rated_at TEXT,
  synced_at TEXT,
  snoozed_until TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ratings_status ON ratings (status);

CREATE TABLE IF NOT EXISTS scrobbles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  artist TEXT NOT NULL,
  album TEXT NOT NULL,
  track TEXT NOT NULL,
  album_key TEXT NOT NULL,
  played_at INTEGER NOT NULL,
  cover_url TEXT,
  release_url TEXT,
  resolved INTEGER NOT NULL DEFAULT 0,
  listen_id INTEGER REFERENCES listens (id) ON DELETE SET NULL,
  UNIQUE (played_at, artist, track)
);
CREATE INDEX IF NOT EXISTS idx_scrobbles_pending ON scrobbles (resolved, played_at);

CREATE TABLE IF NOT EXISTS chart_albums (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chart TEXT NOT NULL,
  rym_url TEXT NOT NULL,
  position INTEGER,
  artist TEXT NOT NULL,
  title TEXT NOT NULL,
  release_year INTEGER,
  release_type TEXT NOT NULL DEFAULT 'album',
  rym_release_id TEXT,
  cover_url TEXT,
  spotify_url TEXT,
  rated INTEGER NOT NULL DEFAULT 0,
  heard INTEGER NOT NULL DEFAULT 0,
  suggested_at TEXT,
  UNIQUE (chart, rym_url)
);

CREATE TABLE IF NOT EXISTS acquisitions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  album_id INTEGER NOT NULL UNIQUE REFERENCES albums (id) ON DELETE CASCADE,
  reason TEXT NOT NULL,
  state TEXT NOT NULL,
  choices TEXT NOT NULL DEFAULT '[]',
  release_group_id TEXT,
  lidarr_album_id INTEGER,
  folder TEXT,
  copy_source TEXT,
  complete_at INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  due_at INTEGER NOT NULL DEFAULT 0,
  state_since INTEGER NOT NULL,
  requested_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS hidden_albums (
  album_key TEXT PRIMARY KEY,
  hidden_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

function ensureColumn(db: Database, table: string, column: string, definition: string): void {
  const columns = db.query<{ name: string }, []>(`PRAGMA table_info(${table})`).all();
  if (!columns.some((entry) => entry.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

export function applySchema(db: Database): void {
  db.exec(SCHEMA);
  ensureColumn(db, "scrobbles", "release_url", "TEXT");
}

export function openDatabase(path: string): Database {
  const db = new Database(path, { create: true });
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("PRAGMA busy_timeout = 5000");
  applySchema(db);
  return db;
}
