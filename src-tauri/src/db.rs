use rusqlite::{params, Connection, DatabaseName};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Mutex;

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Board {
    pub id: i64,
    pub name: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub deleted_at: Option<i64>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct SearchHit {
    pub board_id: i64,
    pub name: String,
    pub snippet: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct NoteText {
    pub board_id: i64,
    pub name: String,
    pub content: String,
    #[serde(default)]
    pub tags: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct HistoryEntry {
    pub id: i64,
    pub board_id: i64,
    pub created_at: i64,
    pub label: String,
    /// Byte lengths, so the history list stays light (#15).
    pub canvas_bytes: i64,
    pub note_chars: i64,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct HistorySnapshot {
    pub id: i64,
    pub board_id: i64,
    pub created_at: i64,
    pub label: String,
    pub canvas_json: String,
    pub note_text: String,
}

pub const HISTORY_KEEP_PER_BOARD: i64 = 50;
pub const HISTORY_AUTO_THROTTLE_SECS: i64 = 60;

/// Current schema version, stored in `PRAGMA user_version`.
/// v1 (2026-12-15): baseline schema + FTS upkeep triggers on boards/notes
/// (replacing manual FTS writes in Rust) + one-time FTS rebuild.
pub const SCHEMA_VERSION: i64 = 1;

fn parse_tags(raw: &str) -> Vec<String> {
    serde_json::from_str::<Vec<String>>(raw).unwrap_or_default()
}

fn sanitize_tags(tags: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for t in tags {
        let t = t.trim().trim_start_matches('#').to_lowercase();
        if !t.is_empty() && t.chars().all(|c| c.is_alphanumeric() || "-_".contains(c)) && !out.contains(&t) {
            out.push(t);
        }
        if out.len() >= 20 {
            break;
        }
    }
    out
}

pub struct Db {
    conn: Mutex<Connection>,
}

impl Db {
    /// Flush WAL into the main file so the file content is complete
    /// before it is encrypted at exit (#18).
    pub fn checkpoint(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")
            .map_err(|e| e.to_string())
    }

    pub fn new(db_path: PathBuf) -> Result<Self, String> {
        if let Some(parent) = db_path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let conn = Connection::open(&db_path).map_err(|e| e.to_string())?;
        conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;").map_err(|e| e.to_string())?;
        let db = Db { conn: Mutex::new(conn) };
        db.migrate()?;
        Ok(db)
    }

    /// In-memory DB restored from serialized bytes (#18 hardened): the
    /// decrypted database then exists only in RAM, so a crash/force-kill
    /// can never leave a plaintext file on disk. `bytes` ownership passes
    /// to SQLite (SQLITE_DESERIALIZE_FREEONCLOSE).
    pub fn new_in_memory_from_bytes(bytes: Vec<u8>) -> Result<Self, String> {
        use rusqlite::ffi;
        use rusqlite::serialize::OwnedData;
        use std::ptr::NonNull;
        let len = bytes.len();
        let ptr = unsafe { ffi::sqlite3_malloc64(len as u64) };
        let nn = NonNull::new(ptr)
            .ok_or("out of memory restoring encrypted database")?
            .cast::<u8>();
        unsafe {
            std::ptr::copy_nonoverlapping(bytes.as_ptr(), nn.as_ptr(), len);
        }
        drop(bytes);
        let data = unsafe { OwnedData::from_raw_nonnull(nn, len) };
        let mut conn = Connection::open_in_memory().map_err(|e| e.to_string())?;
        conn.deserialize(DatabaseName::Main, data, false)
            .map_err(|e| e.to_string())?;
        conn.execute_batch("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;")
            .map_err(|e| e.to_string())?;
        let db = Db { conn: Mutex::new(conn) };
        db.migrate()?;
        Ok(db)
    }

    /// Serialize the whole database to bytes (for encrypted persistence).
    /// Switches journal mode to DELETE first: a WAL-format image cannot be
    /// deserialized into an in-memory DB (SQLITE_CANTOPEN). No-op on
    /// in-memory DBs; the file-backed DB returns to WAL when reopened.
    pub fn serialize_to_vec(&self) -> Result<Vec<u8>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE;");
        let data = conn
            .serialize(DatabaseName::Main)
            .map_err(|e| e.to_string())?;
        Ok(data.to_vec())
    }

    fn migrate(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        if version < 1 {
            self.migrate_to_v1(&conn)?;
        }
        // ensure at least one board (FTS row comes from the boards trigger)
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM boards", [], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        if count == 0 {
            conn.execute("INSERT INTO boards (name) VALUES (?1)", params!["Board 1"])
                .map_err(|e| e.to_string())?;
            let id: i64 = conn.last_insert_rowid();
            conn.execute(
                "INSERT INTO notes (board_id, content) VALUES (?1, '')",
                params![id],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    /// v0 -> v1: baseline schema (idempotent), additive columns, FTS upkeep
    /// triggers, one-time FTS rebuild (heals any drift from the previous
    /// manual FTS writes), then stamp user_version.
    fn migrate_to_v1(&self, conn: &Connection) -> Result<(), String> {
        conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS boards (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
                updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
            );
            CREATE TABLE IF NOT EXISTS canvas_snapshots (
                board_id INTEGER PRIMARY KEY,
                json TEXT NOT NULL,
                updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
                FOREIGN KEY(board_id) REFERENCES boards(id) ON DELETE CASCADE
            );
            CREATE TABLE IF NOT EXISTS notes (
                board_id INTEGER PRIMARY KEY,
                content TEXT NOT NULL DEFAULT '',
                updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
                FOREIGN KEY(board_id) REFERENCES boards(id) ON DELETE CASCADE
            );
            CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(
                board_id UNINDEXED,
                board_name,
                note_text,
                tokenize='porter'
            );
            CREATE TABLE IF NOT EXISTS board_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                board_id INTEGER NOT NULL,
                canvas_json TEXT NOT NULL DEFAULT '',
                note_text TEXT NOT NULL DEFAULT '',
                label TEXT NOT NULL DEFAULT 'auto',
                created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
                FOREIGN KEY(board_id) REFERENCES boards(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_history_board ON board_history(board_id, created_at);
            "#,
        )
        .map_err(|e| e.to_string())?;
        // Additive migrations (#13 tags, #16 soft delete): ignore
        // "duplicate column" errors when already applied.
        for stmt in [
            "ALTER TABLE boards ADD COLUMN tags TEXT NOT NULL DEFAULT '[]'",
            "ALTER TABLE boards ADD COLUMN deleted_at INTEGER",
        ] {
            let _ = conn.execute(stmt, []);
        }
        // FTS upkeep triggers (v1): boards/notes writes keep search_fts in
        // sync, replacing the manual FTS writes Rust used to do. The notes
        // triggers also heal a missing FTS row instead of silently drifting.
        conn.execute_batch(
            r#"
            CREATE TRIGGER IF NOT EXISTS trg_fts_boards_ai AFTER INSERT ON boards BEGIN
                INSERT INTO search_fts (board_id, board_name, note_text)
                VALUES (NEW.id, NEW.name, '');
            END;
            CREATE TRIGGER IF NOT EXISTS trg_fts_boards_au AFTER UPDATE OF name ON boards BEGIN
                UPDATE search_fts SET board_name = NEW.name WHERE board_id = NEW.id;
                INSERT INTO search_fts (board_id, board_name, note_text)
                SELECT NEW.id, NEW.name, COALESCE((SELECT content FROM notes WHERE board_id = NEW.id), '')
                WHERE NOT EXISTS (SELECT 1 FROM search_fts WHERE board_id = NEW.id);
            END;
            CREATE TRIGGER IF NOT EXISTS trg_fts_boards_ad AFTER DELETE ON boards BEGIN
                DELETE FROM search_fts WHERE board_id = OLD.id;
            END;
            CREATE TRIGGER IF NOT EXISTS trg_fts_notes_ai AFTER INSERT ON notes BEGIN
                UPDATE search_fts SET note_text = NEW.content WHERE board_id = NEW.board_id;
                INSERT INTO search_fts (board_id, board_name, note_text)
                SELECT NEW.board_id, b.name, NEW.content FROM boards b
                WHERE b.id = NEW.board_id
                  AND NOT EXISTS (SELECT 1 FROM search_fts WHERE board_id = NEW.board_id);
            END;
            CREATE TRIGGER IF NOT EXISTS trg_fts_notes_au AFTER UPDATE OF content ON notes BEGIN
                UPDATE search_fts SET note_text = NEW.content WHERE board_id = NEW.board_id;
                INSERT INTO search_fts (board_id, board_name, note_text)
                SELECT NEW.board_id, b.name, NEW.content FROM boards b
                WHERE b.id = NEW.board_id
                  AND NOT EXISTS (SELECT 1 FROM search_fts WHERE board_id = NEW.board_id);
            END;
            "#,
        )
        .map_err(|e| e.to_string())?;
        // One-time rebuild so pre-v1 databases (manual FTS upkeep) are healed.
        conn.execute_batch(
            r#"
            DELETE FROM search_fts;
            INSERT INTO search_fts (board_id, board_name, note_text)
            SELECT b.id, b.name, COALESCE(n.content, '')
            FROM boards b LEFT JOIN notes n ON n.board_id = b.id;
            "#,
        )
        .map_err(|e| e.to_string())?;
        conn.execute_batch(&format!("PRAGMA user_version = {SCHEMA_VERSION};"))
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_boards(&self) -> Result<Vec<Board>, String> {
        self.list_boards_where(false)
    }

    pub fn list_trash(&self) -> Result<Vec<Board>, String> {
        self.list_boards_where(true)
    }

    fn list_boards_where(&self, trashed: bool) -> Result<Vec<Board>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let sql = if trashed {
            "SELECT id, name, tags, deleted_at FROM boards WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC"
        } else {
            "SELECT id, name, tags, deleted_at FROM boards WHERE deleted_at IS NULL ORDER BY id"
        };
        let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let tags_raw: String = r.get(2)?;
                Ok(Board {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    tags: parse_tags(&tags_raw),
                    deleted_at: r.get(3)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn create_board(&self, name: &str) -> Result<Board, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("INSERT INTO boards (name) VALUES (?1)", params![name])
            .map_err(|e| e.to_string())?;
        let id = conn.last_insert_rowid();
        conn.execute("INSERT INTO notes (board_id, content) VALUES (?1, '')", params![id])
            .map_err(|e| e.to_string())?;
        // search_fts row maintained by triggers (v1)
        Ok(Board { id, name: name.to_string(), tags: Vec::new(), deleted_at: None })
    }

    pub fn set_board_tags(&self, id: i64, tags: &[String]) -> Result<Vec<String>, String> {
        let clean = sanitize_tags(tags);
        let json = serde_json::to_string(&clean).map_err(|e| e.to_string())?;
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE boards SET tags=?1, updated_at=strftime('%s','now') WHERE id=?2",
            params![json, id],
        )
        .map_err(|e| e.to_string())?;
        Ok(clean)
    }

    /// Soft delete (#16): board disappears from lists/search but its
    /// canvas/note survive for restore.
    pub fn trash_board(&self, id: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE boards SET deleted_at=strftime('%s','now'), updated_at=strftime('%s','now') WHERE id=?1",
            params![id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn restore_board(&self, id: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE boards SET deleted_at=NULL, updated_at=strftime('%s','now') WHERE id=?1",
            params![id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// All live boards with their note text — backlinks (#12) and
    /// ask-your-notes retrieval (#22) compute over this in the frontend.
    pub fn list_note_texts(&self) -> Result<Vec<NoteText>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT b.id, b.name, COALESCE(n.content,''), b.tags FROM boards b
                 LEFT JOIN notes n ON n.board_id = b.id
                 WHERE b.deleted_at IS NULL ORDER BY b.id",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let tags_raw: String = r.get(3)?;
                Ok(NoteText {
                    board_id: r.get(0)?,
                    name: r.get(1)?,
                    content: r.get(2)?,
                    tags: parse_tags(&tags_raw),
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn rename_board(&self, id: i64, name: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("UPDATE boards SET name=?1, updated_at=strftime('%s','now') WHERE id=?2", params![name, id])
            .map_err(|e| e.to_string())?;
        // search_fts.board_name updated by trigger (v1)
        Ok(())
    }

    pub fn delete_board(&self, id: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        // search_fts row removed by the boards DELETE trigger (v1)
        conn.execute("DELETE FROM board_history WHERE board_id=?1", params![id]).map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM canvas_snapshots WHERE board_id=?1", params![id]).map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM notes WHERE board_id=?1", params![id]).map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM boards WHERE id=?1", params![id]).map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_canvas(&self, board_id: i64) -> Result<Option<String>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT json FROM canvas_snapshots WHERE board_id=?1")
            .map_err(|e| e.to_string())?;
        let mut rows = stmt.query(params![board_id]).map_err(|e| e.to_string())?;
        if let Some(row) = rows.next().map_err(|e| e.to_string())? {
            Ok(Some(row.get(0).map_err(|e| e.to_string())?))
        } else {
            Ok(None)
        }
    }

    pub fn save_canvas(&self, board_id: i64, json: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO canvas_snapshots (board_id, json) VALUES (?1, ?2)
             ON CONFLICT(board_id) DO UPDATE SET json=excluded.json, updated_at=strftime('%s','now')",
            params![board_id, json],
        )
        .map_err(|e| e.to_string())?;
        Self::maybe_auto_snapshot(&conn, board_id);
        Ok(())
    }

    fn current_state(conn: &Connection, board_id: i64) -> (String, String) {
        let canvas: String = conn
            .query_row("SELECT json FROM canvas_snapshots WHERE board_id=?1", params![board_id], |r| r.get(0))
            .unwrap_or_default();
        let note: String = conn
            .query_row("SELECT content FROM notes WHERE board_id=?1", params![board_id], |r| r.get(0))
            .unwrap_or_default();
        (canvas, note)
    }

    fn latest_history(conn: &Connection, board_id: i64) -> Option<(String, String, i64)> {
        conn.query_row(
            "SELECT canvas_json, note_text, created_at FROM board_history WHERE board_id=?1 ORDER BY id DESC LIMIT 1",
            params![board_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .ok()
    }

    fn insert_history(conn: &Connection, board_id: i64, label: &str, canvas: &str, note: &str) -> i64 {
        let _ = conn.execute(
            "INSERT INTO board_history (board_id, canvas_json, note_text, label) VALUES (?1, ?2, ?3, ?4)",
            params![board_id, canvas, note, label],
        );
        let id = conn.last_insert_rowid();
        let _ = conn.execute(
            "DELETE FROM board_history WHERE board_id=?1 AND id NOT IN \
             (SELECT id FROM board_history WHERE board_id=?1 ORDER BY id DESC LIMIT ?2)",
            params![board_id, HISTORY_KEEP_PER_BOARD],
        );
        id
    }

    /// Automatic snapshot after autosave (#15): skip when unchanged or when
    /// the last snapshot is younger than the throttle window, so typing
    /// does not flood history (manual snapshots bypass the throttle).
    fn maybe_auto_snapshot(conn: &Connection, board_id: i64) {
        let (canvas, note) = Self::current_state(conn, board_id);
        if let Some((c, n, ts)) = Self::latest_history(conn, board_id) {
            if c == canvas && n == note {
                return;
            }
            let now: i64 = conn
                .query_row("SELECT CAST(strftime('%s','now') AS INTEGER)", [], |r| r.get(0))
                .unwrap_or(ts);
            if now - ts < HISTORY_AUTO_THROTTLE_SECS {
                return;
            }
        }
        Self::insert_history(conn, board_id, "auto", &canvas, &note);
    }

    /// Manual snapshot; returns the new history id, or -1 when unchanged.
    pub fn snapshot_board(&self, board_id: i64, label: &str) -> Result<i64, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let (canvas, note) = Self::current_state(&conn, board_id);
        if let Some((c, n, _)) = Self::latest_history(&conn, board_id)
            && c == canvas
            && n == note
        {
            return Ok(-1);
        }
        Ok(Self::insert_history(&conn, board_id, label, &canvas, &note))
    }

    pub fn list_history(&self, board_id: i64) -> Result<Vec<HistoryEntry>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, board_id, created_at, label, LENGTH(canvas_json), LENGTH(note_text) \
                 FROM board_history WHERE board_id=?1 ORDER BY id DESC LIMIT 100",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![board_id], |r| {
                Ok(HistoryEntry {
                    id: r.get(0)?,
                    board_id: r.get(1)?,
                    created_at: r.get(2)?,
                    label: r.get(3)?,
                    canvas_bytes: r.get(4)?,
                    note_chars: r.get(5)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn get_history(&self, id: i64) -> Result<HistorySnapshot, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT id, board_id, created_at, label, canvas_json, note_text FROM board_history WHERE id=?1",
            params![id],
            |r| {
                Ok(HistorySnapshot {
                    id: r.get(0)?,
                    board_id: r.get(1)?,
                    created_at: r.get(2)?,
                    label: r.get(3)?,
                    canvas_json: r.get(4)?,
                    note_text: r.get(5)?,
                })
            },
        )
        .map_err(|e| e.to_string())
    }

    /// Restore a snapshot. The pre-restore state is itself snapshotted
    /// first, so a restore is reversible.
    pub fn restore_history(&self, id: i64) -> Result<i64, String> {
        let snap = self.get_history(id)?;
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let (cur_canvas, cur_note) = Self::current_state(&conn, snap.board_id);
        if cur_canvas != snap.canvas_json || cur_note != snap.note_text {
            Self::insert_history(&conn, snap.board_id, "before-restore", &cur_canvas, &cur_note);
        }
        if snap.canvas_json.is_empty() {
            conn.execute("DELETE FROM canvas_snapshots WHERE board_id=?1", params![snap.board_id])
                .map_err(|e| e.to_string())?;
        } else {
            conn.execute(
                "INSERT INTO canvas_snapshots (board_id, json) VALUES (?1, ?2)
                 ON CONFLICT(board_id) DO UPDATE SET json=excluded.json, updated_at=strftime('%s','now')",
                params![snap.board_id, snap.canvas_json],
            )
            .map_err(|e| e.to_string())?;
        }
        conn.execute(
            "INSERT INTO notes (board_id, content) VALUES (?1, ?2)
             ON CONFLICT(board_id) DO UPDATE SET content=excluded.content, updated_at=strftime('%s','now')",
            params![snap.board_id, snap.note_text],
        )
        .map_err(|e| e.to_string())?;
        // search_fts.note_text updated by the notes trigger (v1)
        Ok(snap.board_id)
    }

    pub fn get_note(&self, board_id: i64) -> Result<String, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT content FROM notes WHERE board_id=?1")
            .map_err(|e| e.to_string())?;
        let mut rows = stmt.query(params![board_id]).map_err(|e| e.to_string())?;
        match rows.next().map_err(|e| e.to_string())? {
            Some(row) => Ok(row.get(0).map_err(|e| e.to_string())?),
            None => Ok(String::new()),
        }
    }

    pub fn save_note(&self, board_id: i64, content: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO notes (board_id, content) VALUES (?1, ?2)
             ON CONFLICT(board_id) DO UPDATE SET content=excluded.content, updated_at=strftime('%s','now')",
            params![board_id, content],
        )
        .map_err(|e| e.to_string())?;
        // search_fts.note_text maintained by triggers (v1)
        Self::maybe_auto_snapshot(&conn, board_id);
        Ok(())
    }

    pub fn search(&self, query: &str) -> Result<Vec<SearchHit>, String> {
        // Sanitize raw user text into safe FTS5 terms: alphanumerics only,
        // each quoted as a prefix term, OR-joined. Avoids MATCH syntax errors.
        let terms: Vec<String> = query
            .split(|c: char| !c.is_alphanumeric())
            .filter(|t| !t.is_empty())
            .take(16)
            .map(|t| format!("\"{}\"*", t.replace('"', "\"\"")))
            .collect();
        if terms.is_empty() {
            return Ok(Vec::new());
        }
        let fts_query = terms.join(" OR ");
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        // snippet() yields a highlighted excerpt of the note text (#14);
        // trashed boards are excluded even though their FTS row remains.
        let mut stmt = conn
            .prepare(
                "SELECT board_id, board_name, snippet(search_fts, 2, '<b>', '</b>', '...', 12) \
                 FROM search_fts \
                 WHERE search_fts MATCH ?1 \
                 AND board_id IN (SELECT id FROM boards WHERE deleted_at IS NULL) \
                 ORDER BY rank LIMIT 20",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![fts_query], |r| {
                Ok(SearchHit {
                    board_id: r.get(0)?,
                    name: r.get(1)?,
                    snippet: r.get(2)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_db(tag: &str) -> (Db, PathBuf) {
        let path = std::env::temp_dir().join(format!("whiteboard-test-{}-{tag}.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("db-wal"));
        let _ = std::fs::remove_file(path.with_extension("db-shm"));
        (Db::new(path.clone()).unwrap(), path)
    }

    #[test]
    fn board_crud_and_defaults() {
        let (db, _path) = temp_db("crud");
        let boards = db.list_boards().unwrap();
        assert_eq!(boards.len(), 1);
        assert_eq!(boards[0].name, "Board 1");
        let id = boards[0].id;
        // missing note/canvas rows behave (empty, None)
        assert_eq!(db.get_note(id).unwrap(), "");
        assert_eq!(db.get_canvas(id).unwrap(), None);
        let b2 = db.create_board("Second").unwrap();
        assert_eq!(db.list_boards().unwrap().len(), 2);
        db.rename_board(b2.id, "Renamed").unwrap();
        assert!(db.list_boards().unwrap().iter().any(|b| b.name == "Renamed"));
        db.delete_board(b2.id).unwrap();
        assert_eq!(db.list_boards().unwrap().len(), 1);
    }

    #[test]
    fn note_canvas_and_search_sanitization() {
        let (db, _path) = temp_db("search");
        let b = db.create_board("Project Alpha").unwrap();
        db.save_note(b.id, "fix the login bug before Friday").unwrap();
        assert_eq!(db.get_note(b.id).unwrap(), "fix the login bug before Friday");
        db.save_canvas(b.id, "{\"elements\":[]}").unwrap();
        assert_eq!(db.get_canvas(b.id).unwrap().unwrap(), "{\"elements\":[]}");
        // plain term, punctuation-heavy FTS syntax, and empty query must not error
        assert!(db.search("login").unwrap().iter().any(|h| h.board_id == b.id));
        assert!(db.search("\"login\" -bug OR (broken").unwrap().iter().any(|h| h.board_id == b.id));
        assert!(db.search("!!!").unwrap().is_empty());
        assert!(db.search("").unwrap().is_empty());
        assert!(db.search("alpha").unwrap().iter().any(|h| h.board_id == b.id));
        // snippet highlights the matched term (#14)
        let hit = db.search("login").unwrap().into_iter().find(|h| h.board_id == b.id).unwrap();
        assert!(hit.snippet.contains("<b>"), "snippet highlighted: {}", hit.snippet);
    }

    #[test]
    fn history_snapshot_restore_and_autosave() {
        let (db, _p) = temp_db("history");
        let b = db.create_board("Hist").unwrap();
        db.save_note(b.id, "version one canvasv1").unwrap();
        db.save_canvas(b.id, "{\"elements\":[1]}").unwrap();
        // first autosave creates a snapshot; identical re-save is deduped/throttled
        let after_first = db.list_history(b.id).unwrap();
        assert!(!after_first.is_empty(), "auto snapshot on save");
        db.save_note(b.id, "version one canvasv1").unwrap();
        assert_eq!(db.list_history(b.id).unwrap().len(), after_first.len());
        // manual snapshot captures v1
        let v1 = db.snapshot_board(b.id, "manual").unwrap();
        assert!(v1 > 0);
        assert_eq!(db.snapshot_board(b.id, "manual").unwrap(), -1, "unchanged manual snapshot deduped");
        // change content, restore v1 (get_history full payload)
        let snap = db.get_history(v1).unwrap();
        assert!(snap.note_text.contains("version one"));
        db.save_note(b.id, "version two").unwrap();
        db.save_canvas(b.id, "{\"elements\":[2]}").unwrap();
        let restored_board = db.restore_history(v1).unwrap();
        assert_eq!(restored_board, b.id);
        assert_eq!(db.get_note(b.id).unwrap(), "version one canvasv1");
        assert_eq!(db.get_canvas(b.id).unwrap().unwrap(), "{\"elements\":[1]}");
        // pre-restore state was itself snapshotted
        assert!(db.list_history(b.id).unwrap().iter().any(|e| e.label == "before-restore"));
        // permanent delete clears history
        db.delete_board(b.id).unwrap();
        assert!(db.list_history(b.id).unwrap().is_empty());
    }

    #[test]
    fn tags_sanitized_and_roundtrip() {
        let (db, _p) = temp_db("tags");
        let b = db.create_board("Tagged").unwrap();
        let applied = db.set_board_tags(b.id, &[" Research ".into(), "#Work".into(), "research".into(), "bad tag!".into(), "".into()]).unwrap();
        assert_eq!(applied, vec!["research".to_string(), "work".to_string()]);
        let listed = db.list_boards().unwrap();
        assert_eq!(listed.iter().find(|x| x.id == b.id).unwrap().tags, applied);
        let notes = db.list_note_texts().unwrap();
        assert_eq!(notes.iter().find(|n| n.board_id == b.id).unwrap().tags, applied);
    }

    #[test]
    fn trash_restore_and_permanent_delete() {
        let (db, _p) = temp_db("trash");
        let b = db.create_board("Trashable").unwrap();
        db.save_note(b.id, "secret verifyme").unwrap();
        db.trash_board(b.id).unwrap();
        assert!(!db.list_boards().unwrap().iter().any(|x| x.id == b.id));
        assert!(db.list_trash().unwrap().iter().any(|x| x.id == b.id && x.deleted_at.is_some()));
        // trashed boards vanish from search (#14/#16)
        assert!(!db.search("verifyme").unwrap().iter().any(|h| h.board_id == b.id));
        db.restore_board(b.id).unwrap();
        assert!(db.list_boards().unwrap().iter().any(|x| x.id == b.id));
        assert_eq!(db.get_note(b.id).unwrap(), "secret verifyme");
        db.delete_board(b.id).unwrap();
        assert!(db.list_trash().unwrap().is_empty());
        assert_eq!(db.get_note(b.id).unwrap(), "");
    }

    #[test]
    fn migrates_old_shape_db_to_v1_with_fts_triggers() {
        // Build a pre-v1 database by hand: baseline tables WITHOUT the
        // tags/deleted_at columns, no triggers, user_version = 0, and a
        // deliberately drifted FTS row (manual upkeep could drift).
        let path = std::env::temp_dir().join(format!("whiteboard-test-{}-oldshape.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("db-wal"));
        let _ = std::fs::remove_file(path.with_extension("db-shm"));
        let legacy_id;
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(
                r#"
                CREATE TABLE boards (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL,
                    created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
                    updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
                );
                CREATE TABLE notes (
                    board_id INTEGER PRIMARY KEY,
                    content TEXT NOT NULL DEFAULT '',
                    updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
                );
                CREATE VIRTUAL TABLE search_fts USING fts5(
                    board_id UNINDEXED, board_name, note_text, tokenize='porter'
                );
                "#,
            )
            .unwrap();
            conn.execute("INSERT INTO boards (name) VALUES ('Legacy')", []).unwrap();
            legacy_id = conn.last_insert_rowid();
            conn.execute(
                "INSERT INTO notes (board_id, content) VALUES (?1, 'legacy zebra content')",
                params![legacy_id],
            )
            .unwrap();
            // drifted FTS row: wrong note text, as manual upkeep might leave
            conn.execute(
                "INSERT INTO search_fts (board_id, board_name, note_text) VALUES (?1, 'Legacy', 'stale wrongtext')",
                params![legacy_id],
            )
            .unwrap();
        }
        let db = Db::new(path.clone()).unwrap();
        let conn = db.conn.lock().unwrap();
        let v: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, SCHEMA_VERSION, "user_version stamped");
        let n_triggers: i64 = conn
            .query_row("SELECT COUNT(*) FROM sqlite_master WHERE type='trigger' AND name LIKE 'trg_fts_%'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(n_triggers, 5, "FTS triggers installed");
        drop(conn);
        // FTS rebuilt during migration: real content searchable, drift gone
        assert!(db.search("zebra").unwrap().iter().any(|h| h.board_id == legacy_id));
        assert!(db.search("wrongtext").unwrap().is_empty());
        // additive columns arrived
        let applied = db.set_board_tags(legacy_id, &["old".into()]).unwrap();
        assert_eq!(applied, vec!["old".to_string()]);
        // trigger upkeep without any manual FTS writes in Rust:
        db.rename_board(legacy_id, "Renamed Legacy").unwrap();
        assert!(db.search("renamed").unwrap().iter().any(|h| h.board_id == legacy_id));
        db.save_note(legacy_id, "fresh quokka content").unwrap();
        assert!(db.search("quokka").unwrap().iter().any(|h| h.board_id == legacy_id));
        assert!(db.search("zebra").unwrap().is_empty(), "old term replaced via trigger");
        db.delete_board(legacy_id).unwrap();
        assert!(db.search("quokka").unwrap().is_empty(), "delete removes FTS row via trigger");
        assert!(db.search("renamed").unwrap().is_empty());
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn serialize_in_memory_roundtrip() {
        // #18 hardened: file DB -> serialized bytes -> in-memory DB keeps
        // data (incl. FTS search) and stays writable; re-serializing the
        // in-memory DB after a write captures the write.
        let (db, _p) = temp_db("ser");
        let b = db.create_board("SerBoard").unwrap();
        db.save_note(b.id, "memonly searchable zebra").unwrap();
        let bytes = db.serialize_to_vec().unwrap();
        assert!(bytes.starts_with(b"SQLite format 3\0"));
        let mem = Db::new_in_memory_from_bytes(bytes).unwrap();
        assert!(mem.list_boards().unwrap().iter().any(|x| x.id == b.id && x.name == "SerBoard"));
        assert_eq!(mem.get_note(b.id).unwrap(), "memonly searchable zebra");
        assert!(mem.search("zebra").unwrap().iter().any(|h| h.board_id == b.id));
        mem.save_note(b.id, "after in-memory write").unwrap();
        let bytes2 = mem.serialize_to_vec().unwrap();
        let mem2 = Db::new_in_memory_from_bytes(bytes2).unwrap();
        assert_eq!(mem2.get_note(b.id).unwrap(), "after in-memory write");
    }
}
