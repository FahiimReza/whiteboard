use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Mutex;

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Board {
    pub id: i64,
    pub name: String,
}

pub struct Db {
    conn: Mutex<Connection>,
}

impl Db {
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

    fn migrate(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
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
            "#,
        )
        .map_err(|e| e.to_string())?;
        // ensure at least one board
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
            conn.execute(
                "INSERT INTO search_fts (board_id, board_name, note_text) VALUES (?1, ?2, '')",
                params![id, "Board 1"],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn list_boards(&self) -> Result<Vec<Board>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT id, name FROM boards ORDER BY id")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| Ok(Board { id: r.get(0)?, name: r.get(1)? }))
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
        conn.execute(
            "INSERT INTO search_fts (board_id, board_name, note_text) VALUES (?1, ?2, '')",
            params![id, name],
        )
        .map_err(|e| e.to_string())?;
        Ok(Board { id, name: name.to_string() })
    }

    pub fn rename_board(&self, id: i64, name: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("UPDATE boards SET name=?1, updated_at=strftime('%s','now') WHERE id=?2", params![name, id])
            .map_err(|e| e.to_string())?;
        let updated = conn.execute("UPDATE search_fts SET board_name=?1 WHERE board_id=?2", params![name, id])
            .map_err(|e| e.to_string())?;
        if updated == 0 {
            conn.execute(
                "INSERT INTO search_fts (board_id, board_name, note_text) VALUES (?1, ?2, '')",
                params![id, name],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn delete_board(&self, id: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM search_fts WHERE board_id=?1", params![id]).map_err(|e| e.to_string())?;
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
        Ok(())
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
        // update fts note_text (insert if the FTS row is somehow missing)
        let updated = conn
            .execute("UPDATE search_fts SET note_text=?1 WHERE board_id=?2", params![content, board_id])
            .map_err(|e| e.to_string())?;
        if updated == 0 {
            let name: String = conn
                .query_row("SELECT name FROM boards WHERE id=?1", params![board_id], |r| r.get(0))
                .unwrap_or_default();
            conn.execute(
                "INSERT INTO search_fts (board_id, board_name, note_text) VALUES (?1, ?2, ?3)",
                params![board_id, name, content],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn search(&self, query: &str) -> Result<Vec<(i64, String)>, String> {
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
        let mut stmt = conn
            .prepare("SELECT board_id, board_name FROM search_fts WHERE search_fts MATCH ?1 ORDER BY rank LIMIT 20")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![fts_query], |r| Ok((r.get(0)?, r.get(1)?)))
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }
}
