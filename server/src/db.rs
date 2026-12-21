use anyhow::Result;
use parking_lot::{Mutex, MutexGuard};
use rusqlite::{params, Connection, OptionalExtension};
use std::path::Path;

pub struct Db(Mutex<Connection>);

const SCHEMA: &str = r#"
CREATE TABLE users(
  id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN('admin','mod','user')), disabled INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE TABLE api_keys(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, kind TEXT NOT NULL,
  name TEXT NOT NULL, prefix TEXT NOT NULL, hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL,
  last_used_at INTEGER, expires_at INTEGER);
CREATE TABLE games(
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, sort_title TEXT NOT NULL, platform TEXT NOT NULL DEFAULT 'PC (Windows)',
  status TEXT NOT NULL DEFAULT 'active', meta_state TEXT NOT NULL DEFAULT 'pending', meta_note TEXT NOT NULL DEFAULT '',
  provider TEXT, provider_id TEXT, short_description TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '',
  developer TEXT NOT NULL DEFAULT '', publisher TEXT NOT NULL DEFAULT '', release_date TEXT NOT NULL DEFAULT '',
  website TEXT NOT NULL DEFAULT '', rating INTEGER, requirements TEXT NOT NULL DEFAULT '', links TEXT NOT NULL DEFAULT '[]',
  cover TEXT, hero TEXT, logo TEXT, header TEXT, locked TEXT NOT NULL DEFAULT '[]', evidence TEXT NOT NULL DEFAULT '{}',
  uploader_id INTEGER REFERENCES users(id) ON DELETE SET NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE game_terms(game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE, kind TEXT NOT NULL,
  name TEXT NOT NULL COLLATE NOCASE, pos INTEGER NOT NULL, PRIMARY KEY(game_id, kind, name)) WITHOUT ROWID;
CREATE INDEX terms_by_name ON game_terms(kind, name);
CREATE TABLE game_shots(game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE, pos INTEGER NOT NULL, hash TEXT NOT NULL,
  PRIMARY KEY(game_id, pos)) WITHOUT ROWID;
CREATE VIRTUAL TABLE games_fts USING fts5(title, people, terms, body, tokenize="unicode61 remove_diacritics 2", prefix='2 3');
CREATE TABLE versions(
  id INTEGER PRIMARY KEY, game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE, label TEXT NOT NULL, kind TEXT NOT NULL,
  name TEXT NOT NULL, root TEXT NOT NULL, size INTEGER NOT NULL, file_count INTEGER NOT NULL, chunk_size INTEGER NOT NULL,
  dirs TEXT NOT NULL DEFAULT '[]', uploader_id INTEGER REFERENCES users(id) ON DELETE SET NULL, created_at INTEGER NOT NULL);
CREATE INDEX versions_by_game ON versions(game_id);
CREATE TABLE version_files(version_id INTEGER NOT NULL REFERENCES versions(id) ON DELETE CASCADE, idx INTEGER NOT NULL,
  path TEXT NOT NULL, size INTEGER NOT NULL, exec INTEGER NOT NULL, hashes BLOB NOT NULL, PRIMARY KEY(version_id, idx)) WITHOUT ROWID;
CREATE TABLE uploads(
  id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_id INTEGER REFERENCES games(id) ON DELETE SET NULL, name TEXT NOT NULL, title TEXT NOT NULL, label TEXT NOT NULL,
  kind TEXT NOT NULL, platform TEXT NOT NULL, size INTEGER NOT NULL, received INTEGER NOT NULL DEFAULT 0, file_count INTEGER NOT NULL,
  chunk_size INTEGER NOT NULL, dirs TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE upload_files(upload_id TEXT NOT NULL REFERENCES uploads(id) ON DELETE CASCADE, idx INTEGER NOT NULL, path TEXT NOT NULL,
  size INTEGER NOT NULL, exec INTEGER NOT NULL, PRIMARY KEY(upload_id, idx)) WITHOUT ROWID;
CREATE TABLE upload_chunks(upload_id TEXT NOT NULL REFERENCES uploads(id) ON DELETE CASCADE, file INTEGER NOT NULL,
  chunk INTEGER NOT NULL, hash BLOB NOT NULL, PRIMARY KEY(upload_id, file, chunk)) WITHOUT ROWID;
CREATE TABLE downloads(id INTEGER PRIMARY KEY, game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL, at INTEGER NOT NULL);
CREATE INDEX downloads_by_game ON downloads(game_id);
CREATE INDEX downloads_by_user ON downloads(user_id);
CREATE TABLE revisions(id INTEGER PRIMARY KEY, game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL, at INTEGER NOT NULL, summary TEXT NOT NULL, snapshot TEXT NOT NULL);
CREATE TABLE flags(id INTEGER PRIMARY KEY, game_id INTEGER REFERENCES games(id) ON DELETE SET NULL, game_title TEXT NOT NULL,
  uploader_id INTEGER REFERENCES users(id) ON DELETE SET NULL, reporter_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reason TEXT NOT NULL, note TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', resolution TEXT, resolution_note TEXT,
  resolver_id INTEGER REFERENCES users(id) ON DELETE SET NULL, created_at INTEGER NOT NULL, resolved_at INTEGER);
CREATE TABLE audit(id INTEGER PRIMARY KEY, user_id INTEGER, username TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE art(hash TEXT PRIMARY KEY, mime TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL) WITHOUT ROWID;
"#;

/// Each person's own list, collections and what they looked at, curated front-page shelves, and trailers.
const LIBRARY: &str = r#"
CREATE TABLE marks(user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN('favorite','played','ignored')), at INTEGER NOT NULL, PRIMARY KEY(user_id,game_id,kind)) WITHOUT ROWID;
CREATE INDEX marks_by_game ON marks(game_id,kind);
CREATE TABLE collections(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX collections_by_user ON collections(user_id);
CREATE TABLE collection_games(collection_id INTEGER NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
  game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE, at INTEGER NOT NULL, PRIMARY KEY(collection_id,game_id)) WITHOUT ROWID;
CREATE INDEX collection_games_by_game ON collection_games(game_id);
CREATE TABLE views(user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  n INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(user_id,game_id)) WITHOUT ROWID;
CREATE TABLE shelves(id INTEGER PRIMARY KEY, title TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', rule TEXT, pos INTEGER NOT NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE shelf_games(shelf_id INTEGER NOT NULL REFERENCES shelves(id) ON DELETE CASCADE, game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  pos INTEGER NOT NULL, PRIMARY KEY(shelf_id,game_id)) WITHOUT ROWID;
CREATE TABLE game_trailers(game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE, pos INTEGER NOT NULL, source TEXT NOT NULL,
  src TEXT NOT NULL, title TEXT NOT NULL, thumb TEXT, PRIMARY KEY(game_id,pos)) WITHOUT ROWID;
ALTER TABLE games ADD COLUMN trailers_at INTEGER;
"#;

/// Checksums of game files, the No-Intro and Redump lists, RetroAchievements matches, and each person's RetroAchievements name.
const CHECKS: &str = r#"
CREATE TABLE file_hashes(version_id INTEGER NOT NULL REFERENCES versions(id) ON DELETE CASCADE, idx INTEGER NOT NULL, inner TEXT NOT NULL,
  size INTEGER NOT NULL, crc TEXT NOT NULL, md5 TEXT NOT NULL, sha1 TEXT NOT NULL, bare TEXT, ra_md5 TEXT, PRIMARY KEY(version_id,idx,inner)) WITHOUT ROWID;
CREATE INDEX file_hashes_ra ON file_hashes(ra_md5);
CREATE TABLE version_hashed(version_id INTEGER PRIMARY KEY REFERENCES versions(id) ON DELETE CASCADE, at INTEGER NOT NULL);
CREATE TABLE version_checks(version_id INTEGER PRIMARY KEY REFERENCES versions(id) ON DELETE CASCADE, state TEXT NOT NULL, system TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '', name TEXT NOT NULL DEFAULT '', matched INTEGER NOT NULL DEFAULT 0, total INTEGER NOT NULL DEFAULT 0, checked_at INTEGER NOT NULL);
CREATE TABLE dat_sets(system TEXT NOT NULL, source TEXT NOT NULL, version TEXT NOT NULL, entries INTEGER NOT NULL, fetched_at INTEGER NOT NULL, PRIMARY KEY(system,source)) WITHOUT ROWID;
CREATE TABLE dat_roms(system TEXT NOT NULL, source TEXT NOT NULL, game TEXT NOT NULL, rom TEXT NOT NULL, size INTEGER NOT NULL, crc TEXT NOT NULL, sha1 TEXT NOT NULL);
CREATE INDEX dat_roms_sha1 ON dat_roms(system,sha1);
CREATE INDEX dat_roms_crc ON dat_roms(system,crc,size);
CREATE INDEX dat_roms_set ON dat_roms(system,source);
CREATE TABLE ra_games(id INTEGER PRIMARY KEY, console INTEGER NOT NULL, title TEXT NOT NULL, achievements INTEGER NOT NULL, points INTEGER NOT NULL, icon TEXT NOT NULL);
CREATE INDEX ra_games_console ON ra_games(console);
CREATE TABLE ra_hashes(md5 TEXT PRIMARY KEY, game INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE ra_lists(console INTEGER PRIMARY KEY, fetched_at INTEGER NOT NULL);
CREATE TABLE game_ra(game_id INTEGER PRIMARY KEY REFERENCES games(id) ON DELETE CASCADE, ra_id INTEGER, how TEXT NOT NULL, checked_at INTEGER NOT NULL);
CREATE TABLE ra_cache(key TEXT PRIMARY KEY, body TEXT NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID;
ALTER TABLE users ADD COLUMN ra_user TEXT;
"#;

const SAVES: &str = r#"
ALTER TABLE uploads ADD COLUMN reused INTEGER NOT NULL DEFAULT 0;
ALTER TABLE versions ADD COLUMN reused INTEGER NOT NULL DEFAULT 0;
CREATE TABLE save_sets(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, kind TEXT NOT NULL CHECK(kind IN('game','folder','ludusavi')),
  game_id INTEGER REFERENCES games(id) ON DELETE SET NULL, name TEXT NOT NULL, head INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE UNIQUE INDEX save_sets_game ON save_sets(user_id,game_id) WHERE kind='game';
CREATE UNIQUE INDEX save_sets_name ON save_sets(user_id,kind,name COLLATE NOCASE) WHERE kind<>'game';
CREATE TABLE save_revs(id INTEGER PRIMARY KEY, set_id INTEGER NOT NULL REFERENCES save_sets(id) ON DELETE CASCADE, size INTEGER NOT NULL, files INTEGER NOT NULL,
  digest TEXT NOT NULL, device TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL);
CREATE INDEX save_revs_set ON save_revs(set_id,id);
"#;

/// Finished uploads stay a while, so a client that missed the answer learns the result instead of starting over.
const FINISHED: &str = r#"
ALTER TABLE uploads ADD COLUMN done_version INTEGER;
ALTER TABLE uploads ADD COLUMN done_game INTEGER;
"#;

/// Schema steps in order. Add new ones to the end; never edit a released one.
const MIGRATIONS: &[&str] = &[SCHEMA, LIBRARY, CHECKS, SAVES, FINISHED];

impl Db {
    pub fn open(path: &Path) -> Result<Self> {
        let mut c = Connection::open(path)?;
        c.pragma_update(None, "journal_mode", "WAL")?;
        c.pragma_update(None, "synchronous", "NORMAL")?;
        c.pragma_update(None, "foreign_keys", "ON")?;
        c.busy_timeout(std::time::Duration::from_secs(10))?;
        let at: usize = c.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? as usize;
        anyhow::ensure!(at <= MIGRATIONS.len(), "this database was made by a newer Alexandarr; update the server image");
        for (i, sql) in MIGRATIONS.iter().enumerate().skip(at) {
            let tx = c.transaction()?;
            tx.execute_batch(sql)?;
            tx.pragma_update(None, "user_version", (i + 1) as i64)?;
            tx.commit()?;
        }
        c.set_prepared_statement_cache_capacity(128);
        Ok(Self(Mutex::new(c)))
    }

    pub fn get(&self) -> MutexGuard<'_, Connection> {
        self.0.lock()
    }

    pub fn setting(&self, key: &str) -> Option<String> {
        self.get().query_row("SELECT value FROM settings WHERE key=?", [key], |r| r.get(0)).optional().ok().flatten()
    }

    pub fn set_setting(&self, key: &str, value: &str) -> Result<()> {
        self.get().execute("INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", params![key, value])?;
        Ok(())
    }

    pub fn audit(&self, user: Option<(i64, &str)>, action: &str, detail: &str) {
        let (id, name) = user.map_or((None, "system"), |(i, n)| (Some(i), n));
        let _ = self.get().execute(
            "INSERT INTO audit(user_id,username,action,detail,at) VALUES(?,?,?,?,?)",
            params![id, name, action, detail, now()],
        );
    }
}

pub fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64
}
