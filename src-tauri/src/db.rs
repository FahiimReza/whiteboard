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

/// Aggregate history storage for Settings (#15): stored (compressed) bytes.
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct HistoryStats {
    pub snapshots: i64,
    pub total_bytes: i64,
}

/// Outcome of a history prune (Settings): rows deleted and bytes freed.
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct PruneResult {
    pub deleted: i64,
    pub freed_bytes: i64,
}

/// One outgoing wikilink of a board (v4): `target_id`/`target_name` are set
/// when the link resolves to a live board (by stored ID, else live name
/// lookup); `raw_name` is the text as written in the note.
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct LinkOut {
    pub raw_name: String,
    pub target_id: Option<i64>,
    pub target_name: Option<String>,
}

/// A board linking to the requested one (v4 backlink).
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct LinkedFrom {
    pub board_id: i64,
    pub name: String,
}

/// Full link neighbourhood of a board (v4), for the backlinks panel.
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct BoardLinks {
    pub out: Vec<LinkOut>,
    pub incoming: Vec<LinkedFrom>,
}

/// A board's AI chat conversation (v5; AI Co-Pilot v2 Stage 2).
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ChatConversation {
    pub id: i64,
    pub board_id: i64,
    pub title: String,
    pub mode: String,
    pub skill_id: Option<String>,
    pub apply_mode: String,
    pub summary: Option<String>,
    pub summary_upto_msg_id: Option<i64>,
    pub created_at: i64,
    pub updated_at: i64,
}

/// One message in a chat conversation (v5). `meta_json` carries structured
/// extras (attachments, @-refs, proposal ids, tool activity) as JSON text;
/// `badge` is VERIFIED / UNVERIFIED / FAILED-AND-REPAIRED when present.
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ChatMessage {
    pub id: i64,
    pub conversation_id: i64,
    pub role: String,
    pub content: String,
    pub meta_json: Option<String>,
    pub badge: Option<String>,
    pub created_at: i64,
}

/// One cached handwriting transcription (v6; AI Co-Pilot v2 Stage 3).
/// `group_hash` identifies the clustered stroke set; a user correction in
/// `corrected_text` overrides the model reading everywhere it is shown.
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct InkTranscription {
    pub group_hash: String,
    pub board_id: i64,
    pub strokes_hash: String,
    pub text: String,
    pub latex: Option<String>,
    pub confidence: Option<f64>,
    pub corrected_text: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

/// One spaced-repetition study card (v7; AI Co-Pilot v2 Stage 6). Unique per
/// (board, front) so re-saving/migrating the same question never duplicates.
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct StudyCard {
    pub id: i64,
    pub board_id: i64,
    pub front: String,
    pub back: String,
    pub citation: String,
    pub topic: String,
    pub due_at: i64,
    pub interval_d: f64,
    pub ease: f64,
    pub reps: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

/// Card payload from the webview (study skill / backup import / legacy
/// localStorage migration). Scheduling fields default to a fresh card.
#[derive(Debug, Deserialize, Clone)]
pub struct StudyCardInput {
    pub front: String,
    #[serde(default)]
    pub back: String,
    #[serde(default)]
    pub citation: String,
    #[serde(default)]
    pub topic: String,
    #[serde(default)]
    pub due_at: i64,
    #[serde(default)]
    pub interval_d: f64,
    #[serde(default = "default_ease")]
    pub ease: f64,
    #[serde(default)]
    pub reps: i64,
}

fn default_ease() -> f64 {
    2.5
}

/// Per-topic miss counter for weak-topic tracking (v7).
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct StudyTopic {
    pub board_id: i64,
    pub topic: String,
    pub misses: i64,
}

#[derive(Debug, Deserialize, Clone)]
pub struct StudyTopicInput {
    pub topic: String,
    #[serde(default)]
    pub misses: i64,
}

pub const HISTORY_KEEP_PER_BOARD: i64 = 50;
pub const HISTORY_AUTO_THROTTLE_SECS: i64 = 60;
/// Per-board ceiling on stored (compressed) history bytes (#15 size cap):
/// oldest snapshots are pruned first, count and byte caps both apply.
pub const HISTORY_MAX_BYTES_PER_BOARD: i64 = 8 * 1024 * 1024;

/// Current schema version, stored in `PRAGMA user_version`.
/// v1 (2026-12-15): baseline schema + FTS upkeep triggers on boards/notes
/// (replacing manual FTS writes in Rust) + one-time FTS rebuild.
/// v2: `images` table — embedded canvas images stored once as hash-keyed
/// blobs; canvas JSON in `canvas_snapshots`/`board_history` references them
/// by `wbHash` instead of inline data URLs (dedupes identical images).
/// v3: history snapshots stored zlib-compressed (`canvas_z`/`note_z` blobs
/// + original length columns); per-board byte cap joins the count cap.
///
/// v4: `board_links` — wikilink targets stored by stable board ID alongside
/// the raw `[[Name]]` text, so renames preserve links; refreshed on save.
/// v5 (AI Co-Pilot v2 Stage 2): `chat_conversations` + `chat_messages` for
/// the live chat panel. FK CASCADE ties chats to boards (permanent delete
/// removes them; soft-delete/trash keeps them). Chat is not snapshot
/// content — history snapshots stay canvas+note only.
/// v6 (AI Co-Pilot v2 Stage 3): `ink_transcriptions` — cached vision-model
/// readings of clustered freedraw strokes, with user corrections.
/// v7 (AI Co-Pilot v2 Stage 6): `study_cards` + `study_topics` — DB-backed
/// spaced-repetition cards and weak-topic counters (replacing per-board
/// localStorage study state). FK CASCADE like chats/ink.
pub const SCHEMA_VERSION: i64 = 7;

fn ink_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<InkTranscription> {
    Ok(InkTranscription {
        group_hash: row.get(0)?,
        board_id: row.get(1)?,
        strokes_hash: row.get(2)?,
        text: row.get(3)?,
        latex: row.get(4)?,
        confidence: row.get(5)?,
        corrected_text: row.get(6)?,
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
    })
}

fn study_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<StudyCard> {
    Ok(StudyCard {
        id: row.get(0)?,
        board_id: row.get(1)?,
        front: row.get(2)?,
        back: row.get(3)?,
        citation: row.get(4)?,
        topic: row.get(5)?,
        due_at: row.get(6)?,
        interval_d: row.get(7)?,
        ease: row.get(8)?,
        reps: row.get(9)?,
        created_at: row.get(10)?,
        updated_at: row.get(11)?,
    })
}

const STUDY_CARD_COLS: &str =
    "id, board_id, front, back, citation, topic, due_at, interval_d, ease, reps, created_at, updated_at";

fn topic_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<StudyTopic> {
    Ok(StudyTopic {
        board_id: row.get(0)?,
        topic: row.get(1)?,
        misses: row.get(2)?,
    })
}

fn conv_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ChatConversation> {
    Ok(ChatConversation {
        id: row.get(0)?,
        board_id: row.get(1)?,
        title: row.get(2)?,
        mode: row.get(3)?,
        skill_id: row.get(4)?,
        apply_mode: row.get(5)?,
        summary: row.get(6)?,
        summary_upto_msg_id: row.get(7)?,
        created_at: row.get(8)?,
        updated_at: row.get(9)?,
    })
}

fn msg_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ChatMessage> {
    Ok(ChatMessage {
        id: row.get(0)?,
        conversation_id: row.get(1)?,
        role: row.get(2)?,
        content: row.get(3)?,
        meta_json: row.get(4)?,
        badge: row.get(5)?,
        created_at: row.get(6)?,
    })
}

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

// --- Embedded image store (v2): canvas `files` entries carry a data URL in
// transit but are persisted as `wbHash` references into the `images` table
// (SHA-256 of the decoded bytes), so identical images are stored once and
// canvas JSON stays small. `get_canvas` rehydrates data URLs on the way out.

fn b64_encode(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = ((b[0] as u32) << 16) | ((b[1] as u32) << 8) | b[2] as u32;
        out.push(ALPHABET[(n >> 18) as usize & 63] as char);
        out.push(ALPHABET[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { ALPHABET[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { ALPHABET[n as usize & 63] as char } else { '=' });
    }
    out
}

fn b64_decode(s: &str) -> Option<Vec<u8>> {
    fn val(c: u8) -> Option<u32> {
        match c {
            b'A'..=b'Z' => Some((c - b'A') as u32),
            b'a'..=b'z' => Some((c - b'a' + 26) as u32),
            b'0'..=b'9' => Some((c - b'0' + 52) as u32),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    }
    let clean: Vec<u8> = s.bytes().filter(|c| !c.is_ascii_whitespace()).collect();
    if clean.is_empty() {
        return Some(Vec::new());
    }
    let mut out = Vec::with_capacity(clean.len() * 3 / 4);
    for chunk in clean.chunks(4) {
        if chunk.len() < 2 {
            return None;
        }
        let mut vals = [0u32; 4];
        let mut pad = 0usize;
        for (i, &c) in chunk.iter().enumerate() {
            if c == b'=' {
                pad += 1;
            } else if pad > 0 {
                return None;
            } else {
                vals[i] = val(c)?;
            }
        }
        let n = (vals[0] << 18) | (vals[1] << 12) | (vals[2] << 6) | vals[3];
        out.push((n >> 16) as u8);
        if pad < 2 {
            out.push((n >> 8) as u8);
        }
        if pad < 1 {
            out.push(n as u8);
        }
    }
    Some(out)
}

fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::Digest;
    let digest = sha2::Sha256::digest(bytes);
    let mut hex = String::with_capacity(64);
    for b in digest {
        hex.push_str(&format!("{b:02x}"));
    }
    hex
}

// --- History snapshot compression (v3): zlib blobs so repeated canvas JSON
// costs a fraction of its plaintext size in `board_history`.

fn compress_str(s: &str) -> Vec<u8> {
    use flate2::write::ZlibEncoder;
    use flate2::Compression;
    use std::io::Write;
    let mut enc = ZlibEncoder::new(Vec::new(), Compression::fast());
    let _ = enc.write_all(s.as_bytes());
    enc.finish().unwrap_or_default()
}

fn decompress_str(bytes: &[u8]) -> Result<String, String> {
    use flate2::read::ZlibDecoder;
    use std::io::Read;
    let mut out = String::new();
    ZlibDecoder::new(bytes)
        .read_to_string(&mut out)
        .map_err(|e| e.to_string())?;
    Ok(out)
}

/// Stored byte size of one history row (compressed blobs + any legacy text).
fn history_row_bytes_sql() -> &'static str {
    "LENGTH(COALESCE(canvas_z,'')) + LENGTH(COALESCE(note_z,'')) \
     + LENGTH(canvas_json) + LENGTH(note_text)"
}

// --- Wikilink ID mapping (v4): notes keep `[[Name]]` text; `board_links`
// remembers which board ID each raw name pointed at when last saved, so a
// later rename does not break the link. Resolution always prefers the
// stored ID (if that board is still live) and falls back to live
// case-insensitive name lookup (same semantics the frontend used pre-v4).

/// Parse `[[Name]]` targets like the frontend: no `]`/newline inside,
/// trimmed, de-duplicated case-insensitively keeping first-seen casing.
fn parse_wikilinks(content: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut rest = content;
    while let Some(start) = rest.find("[[") {
        let after = &rest[start + 2..];
        let Some(end) = after.find("]]") else { break };
        let inner = &after[..end];
        if !inner.contains(']') && !inner.contains('\n') {
            let name = inner.trim();
            if !name.is_empty()
                && !out.iter().any(|n| n.to_lowercase() == name.to_lowercase())
            {
                out.push(name.to_string());
            }
        }
        rest = &after[end + 2..];
    }
    out
}

/// Live (non-trashed) boards as (id, name), oldest first — the same order
/// `list_boards` returns, so name resolution matches the old frontend pick.
fn live_boards(conn: &Connection) -> Vec<(i64, String)> {
    let Ok(mut stmt) = conn.prepare("SELECT id, name FROM boards WHERE deleted_at IS NULL ORDER BY id") else {
        return Vec::new();
    };
    let Ok(mapped) = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))) else {
        return Vec::new();
    };
    mapped.filter_map(|r| r.ok()).collect()
}

fn resolve_name_live(boards: &[(i64, String)], raw: &str) -> Option<(i64, String)> {
    let key = raw.trim().to_lowercase();
    boards
        .iter()
        .find(|(_, name)| name.trim().to_lowercase() == key)
        .cloned()
}

/// Rewrite one board's outgoing link rows from its current note text.
fn refresh_board_links(conn: &Connection, source_id: i64) {
    let _ = conn.execute("DELETE FROM board_links WHERE source_id=?1", params![source_id]);
    let content: String = conn
        .query_row("SELECT content FROM notes WHERE board_id=?1", params![source_id], |r| r.get(0))
        .unwrap_or_default();
    if content.is_empty() {
        return;
    }
    let boards = live_boards(conn);
    for raw in parse_wikilinks(&content) {
        let target_id = resolve_name_live(&boards, &raw).map(|(id, _)| id);
        let _ = conn.execute(
            "INSERT OR REPLACE INTO board_links (source_id, target_id, raw_name) VALUES (?1, ?2, ?3)",
            params![source_id, target_id, raw],
        );
    }
}

/// Move every base64 `dataURL` in the canvas files map into the `images`
/// table (deduped by content hash) and replace it with a `wbHash` reference.
/// JSON without embedded images is returned unchanged (byte-identical).
fn extract_images(conn: &Connection, json: &str) -> Result<String, String> {
    if !json.contains("dataURL") {
        return Ok(json.to_string());
    }
    let mut value: serde_json::Value = serde_json::from_str(json).map_err(|e| e.to_string())?;
    let Some(files) = value.get_mut("files").and_then(|f| f.as_object_mut()) else {
        return Ok(json.to_string());
    };
    // (old files-map key, content hash) for entries rewritten below. Older
    // canvases used the data URL itself as the file id/key; remapping those
    // keys (and element fileIds) to the hash keeps the stored JSON free of
    // duplicated payloads.
    let mut remap: Vec<(String, String)> = Vec::new();
    let mut new_files: serde_json::Map<String, serde_json::Value> = serde_json::Map::new();
    for (key, entry) in files.iter_mut() {
        let Some(obj) = entry.as_object_mut() else {
            new_files.insert(key.clone(), std::mem::take(entry));
            continue;
        };
        let Some(data_url) = obj.get("dataURL").and_then(|v| v.as_str()).map(str::to_string) else {
            new_files.insert(key.clone(), std::mem::take(entry));
            continue;
        };
        let Some((header, payload)) = data_url.split_once(',') else {
            new_files.insert(key.clone(), std::mem::take(entry));
            continue;
        };
        if !header.contains(";base64") {
            new_files.insert(key.clone(), std::mem::take(entry));
            continue;
        }
        let Some(bytes) = b64_decode(payload) else {
            new_files.insert(key.clone(), std::mem::take(entry));
            continue;
        };
        let mime = obj
            .get("mimeType")
            .and_then(|v| v.as_str())
            .filter(|m| !m.is_empty())
            .map(str::to_string)
            .or_else(|| {
                header
                    .strip_prefix("data:")
                    .and_then(|h| h.split(';').next())
                    .filter(|m| !m.is_empty())
                    .map(str::to_string)
            })
            .unwrap_or_else(|| "application/octet-stream".to_string());
        let hash = sha256_hex(&bytes);
        conn.execute(
            "INSERT OR IGNORE INTO images (hash, mime, data) VALUES (?1, ?2, ?3)",
            params![hash, mime, bytes],
        )
        .map_err(|e| e.to_string())?;
        obj.remove("dataURL");
        obj.insert("wbHash".to_string(), serde_json::Value::String(hash.clone()));
        // Legacy entries also stored the data URL in their own `id` field.
        if obj.get("id").and_then(|v| v.as_str()) == Some(key.as_str()) {
            obj.insert("id".to_string(), serde_json::Value::String(hash.clone()));
        }
        if key != &hash {
            remap.push((key.clone(), hash.clone()));
        }
        new_files.insert(hash, std::mem::take(entry));
    }
    *files = new_files;
    if !remap.is_empty()
        && let Some(elements) = value.get_mut("elements").and_then(|e| e.as_array_mut())
    {
        for el in elements.iter_mut() {
            if let Some(obj) = el.as_object_mut()
                && let Some(fid) = obj.get("fileId").and_then(|v| v.as_str()).map(str::to_string)
                && let Some((_, hash)) = remap.iter().find(|(old, _)| old == &fid)
            {
                obj.insert("fileId".to_string(), serde_json::Value::String(hash.clone()));
            }
        }
    }
    serde_json::to_string(&value).map_err(|e| e.to_string())
}

/// Inverse of `extract_images`: turn `wbHash` references back into data URLs
/// for the frontend. Missing blobs simply drop the dataURL (the element then
/// renders as broken-image in Excalidraw rather than failing the load).
fn rehydrate_images(conn: &Connection, json: &str) -> Result<String, String> {
    if !json.contains("wbHash") {
        return Ok(json.to_string());
    }
    let mut value: serde_json::Value = serde_json::from_str(json).map_err(|e| e.to_string())?;
    let Some(files) = value.get_mut("files").and_then(|f| f.as_object_mut()) else {
        return Ok(json.to_string());
    };
    for entry in files.values_mut() {
        let Some(obj) = entry.as_object_mut() else { continue };
        let Some(hash) = obj.get("wbHash").and_then(|v| v.as_str()).map(str::to_string) else {
            continue;
        };
        let found: Option<(String, Vec<u8>)> = conn
            .query_row("SELECT mime, data FROM images WHERE hash=?1", params![hash], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .ok();
        if let Some((mime, bytes)) = found {
            obj.insert(
                "dataURL".to_string(),
                serde_json::Value::String(format!("data:{mime};base64,{}", b64_encode(&bytes))),
            );
        }
    }
    serde_json::to_string(&value).map_err(|e| e.to_string())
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
        if version < 2 {
            self.migrate_to_v2(&conn)?;
        }
        if version < 3 {
            self.migrate_to_v3(&conn)?;
        }
        if version < 4 {
            self.migrate_to_v4(&conn)?;
        }
        if version < 5 {
            self.migrate_to_v5(&conn)?;
        }
        if version < 6 {
            self.migrate_to_v6(&conn)?;
        }
        if version < 7 {
            self.migrate_to_v7(&conn)?;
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
        conn.execute_batch("PRAGMA user_version = 1;")
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// v1 -> v2: create the hash-keyed `images` blob table and rewrite every
    /// canvas/history JSON, replacing inline `dataURL`s with `wbHash`
    /// references (identical images collapse to one row). Rehydration back
    /// to data URLs happens transparently in `get_canvas`.
    fn migrate_to_v2(&self, conn: &Connection) -> Result<(), String> {
        conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS images (
                hash TEXT PRIMARY KEY,
                mime TEXT NOT NULL,
                data BLOB NOT NULL,
                created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
            );
            "#,
        )
        .map_err(|e| e.to_string())?;
        for (table, id_col) in [("canvas_snapshots", "board_id"), ("board_history", "id")] {
            let col = if table == "canvas_snapshots" { "json" } else { "canvas_json" };
            let rows: Vec<(i64, String)> = {
                let mut stmt = conn
                    .prepare(&format!("SELECT {id_col}, {col} FROM {table}"))
                    .map_err(|e| e.to_string())?;
                let mapped = stmt
                    .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))
                    .map_err(|e| e.to_string())?;
                let mut v = Vec::new();
                for r in mapped {
                    v.push(r.map_err(|e| e.to_string())?);
                }
                v
            };
            for (id, json) in rows {
                if !json.contains("dataURL") {
                    continue;
                }
                let extracted = extract_images(conn, &json)?;
                if extracted != json {
                    conn.execute(
                        &format!("UPDATE {table} SET {col}=?1 WHERE {id_col}=?2"),
                        params![extracted, id],
                    )
                    .map_err(|e| e.to_string())?;
                }
            }
        }
        conn.execute_batch(&format!("PRAGMA user_version = {SCHEMA_VERSION};"))
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// v2 -> v3: history snapshots move to zlib-compressed blobs. Existing
    /// plaintext rows are compressed into `canvas_z`/`note_z` (original
    /// lengths kept in `canvas_len`/`note_len` for display) and their text
    /// columns emptied, reclaiming the duplicated space.
    fn migrate_to_v3(&self, conn: &Connection) -> Result<(), String> {
        for stmt in [
            "ALTER TABLE board_history ADD COLUMN canvas_z BLOB",
            "ALTER TABLE board_history ADD COLUMN note_z BLOB",
            "ALTER TABLE board_history ADD COLUMN canvas_len INTEGER",
            "ALTER TABLE board_history ADD COLUMN note_len INTEGER",
        ] {
            let _ = conn.execute(stmt, []);
        }
        let rows: Vec<(i64, String, String)> = {
            let mut stmt = conn
                .prepare("SELECT id, canvas_json, note_text FROM board_history WHERE canvas_z IS NULL")
                .map_err(|e| e.to_string())?;
            let mapped = stmt
                .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))
                .map_err(|e| e.to_string())?;
            let mut v = Vec::new();
            for r in mapped {
                v.push(r.map_err(|e| e.to_string())?);
            }
            v
        };
        for (id, canvas, note) in rows {
            conn.execute(
                "UPDATE board_history SET canvas_z=?1, note_z=?2, canvas_len=?3, note_len=?4, \
                 canvas_json='', note_text='' WHERE id=?5",
                params![
                    compress_str(&canvas),
                    compress_str(&note),
                    canvas.len() as i64,
                    note.len() as i64,
                    id
                ],
            )
            .map_err(|e| e.to_string())?;
        }
        conn.execute_batch(&format!("PRAGMA user_version = {SCHEMA_VERSION};"))
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// v3 -> v4: build the wikilink ID mapping table and populate it from
    /// every existing note, so pre-v4 `[[Name]]` links survive renames.
    fn migrate_to_v4(&self, conn: &Connection) -> Result<(), String> {
        conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS board_links (
                source_id INTEGER NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
                target_id INTEGER REFERENCES boards(id) ON DELETE CASCADE,
                raw_name TEXT NOT NULL,
                PRIMARY KEY (source_id, raw_name)
            );
            CREATE INDEX IF NOT EXISTS idx_board_links_target ON board_links(target_id);
            "#,
        )
        .map_err(|e| e.to_string())?;
        let sources: Vec<i64> = {
            let mut stmt = conn
                .prepare("SELECT board_id FROM notes")
                .map_err(|e| e.to_string())?;
            let mapped = stmt
                .query_map([], |r| r.get::<_, i64>(0))
                .map_err(|e| e.to_string())?;
            let mut v = Vec::new();
            for r in mapped {
                v.push(r.map_err(|e| e.to_string())?);
            }
            v
        };
        for source_id in sources {
            refresh_board_links(conn, source_id);
        }
        conn.execute_batch(&format!("PRAGMA user_version = {SCHEMA_VERSION};"))
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// v4 -> v5: chat tables for the AI Co-Pilot v2 live chat panel.
    /// Purely additive; existing boards/notes/history untouched.
    fn migrate_to_v5(&self, conn: &Connection) -> Result<(), String> {
        conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS chat_conversations (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                board_id INTEGER NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
                title TEXT NOT NULL DEFAULT 'New chat',
                mode TEXT NOT NULL DEFAULT 'do',
                skill_id TEXT,
                apply_mode TEXT NOT NULL DEFAULT 'ask',
                summary TEXT,
                summary_upto_msg_id INTEGER,
                created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
                updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
            );
            CREATE INDEX IF NOT EXISTS idx_chat_conv_board ON chat_conversations(board_id, updated_at);
            CREATE TABLE IF NOT EXISTS chat_messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                conversation_id INTEGER NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
                role TEXT NOT NULL,
                content TEXT NOT NULL DEFAULT '',
                meta_json TEXT,
                badge TEXT,
                created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
            );
            CREATE INDEX IF NOT EXISTS idx_chat_msg_conv ON chat_messages(conversation_id, id);
            "#,
        )
        .map_err(|e| e.to_string())?;
        conn.execute_batch(&format!("PRAGMA user_version = {SCHEMA_VERSION};"))
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// v5 -> v6: cached handwriting transcriptions (AI Co-Pilot v2 Stage 3).
    /// Purely additive.
    fn migrate_to_v6(&self, conn: &Connection) -> Result<(), String> {
        conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS ink_transcriptions (
                group_hash TEXT PRIMARY KEY,
                board_id INTEGER NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
                strokes_hash TEXT NOT NULL,
                text TEXT NOT NULL,
                latex TEXT,
                confidence REAL,
                corrected_text TEXT,
                created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
                updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
            );
            CREATE INDEX IF NOT EXISTS idx_ink_board ON ink_transcriptions(board_id);
            "#,
        )
        .map_err(|e| e.to_string())?;
        conn.execute_batch(&format!("PRAGMA user_version = {SCHEMA_VERSION};"))
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// v6 -> v7: DB-backed study cards + weak-topic counters (AI Co-Pilot v2
    /// Stage 6). Purely additive; legacy localStorage state migrates from JS.
    fn migrate_to_v7(&self, conn: &Connection) -> Result<(), String> {
        conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS study_cards (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                board_id INTEGER NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
                front TEXT NOT NULL,
                back TEXT NOT NULL DEFAULT '',
                citation TEXT NOT NULL DEFAULT '',
                topic TEXT NOT NULL DEFAULT 'General',
                due_at INTEGER NOT NULL DEFAULT 0,
                interval_d REAL NOT NULL DEFAULT 0,
                ease REAL NOT NULL DEFAULT 2.5,
                reps INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
                updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
                UNIQUE(board_id, front)
            );
            CREATE INDEX IF NOT EXISTS idx_study_cards_due ON study_cards(board_id, due_at);
            CREATE TABLE IF NOT EXISTS study_topics (
                board_id INTEGER NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
                topic TEXT NOT NULL,
                misses INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY(board_id, topic)
            );
            "#,
        )
        .map_err(|e| e.to_string())?;
        conn.execute_batch(&format!("PRAGMA user_version = {SCHEMA_VERSION};"))
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_ink_transcriptions(&self, board_id: i64) -> Result<Vec<InkTranscription>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT group_hash, board_id, strokes_hash, text, latex, confidence, \
                 corrected_text, created_at, updated_at FROM ink_transcriptions \
                 WHERE board_id = ?1 ORDER BY created_at ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![board_id], ink_from_row)
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    /// Insert or refresh a transcription. An existing user correction is
    /// preserved across re-transcriptions.
    pub fn save_ink_transcription(
        &self,
        group_hash: &str,
        board_id: i64,
        strokes_hash: &str,
        text: &str,
        latex: Option<&str>,
        confidence: Option<f64>,
    ) -> Result<InkTranscription, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO ink_transcriptions (group_hash, board_id, strokes_hash, text, latex, confidence) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6) \
             ON CONFLICT(group_hash) DO UPDATE SET strokes_hash = excluded.strokes_hash, \
             text = excluded.text, latex = excluded.latex, confidence = excluded.confidence, \
             updated_at = strftime('%s','now')",
            params![group_hash, board_id, strokes_hash, text, latex, confidence],
        )
        .map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT group_hash, board_id, strokes_hash, text, latex, confidence, \
             corrected_text, created_at, updated_at FROM ink_transcriptions WHERE group_hash = ?1",
            params![group_hash],
            ink_from_row,
        )
        .map_err(|e| e.to_string())
    }

    pub fn correct_ink_transcription(
        &self,
        group_hash: &str,
        corrected_text: &str,
    ) -> Result<InkTranscription, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let n = conn
            .execute(
                "UPDATE ink_transcriptions SET corrected_text = ?1, updated_at = strftime('%s','now') \
                 WHERE group_hash = ?2",
                params![corrected_text, group_hash],
            )
            .map_err(|e| e.to_string())?;
        if n == 0 {
            return Err("no transcription with that hash".into());
        }
        conn.query_row(
            "SELECT group_hash, board_id, strokes_hash, text, latex, confidence, \
             corrected_text, created_at, updated_at FROM ink_transcriptions WHERE group_hash = ?1",
            params![group_hash],
            ink_from_row,
        )
        .map_err(|e| e.to_string())
    }

    pub fn list_study_cards(&self, board_id: i64) -> Result<Vec<StudyCard>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(&format!(
                "SELECT {STUDY_CARD_COLS} FROM study_cards WHERE board_id = ?1 ORDER BY due_at ASC, id ASC"
            ))
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![board_id], study_from_row)
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    /// Cards due at or before `now_ts` (epoch seconds), most overdue first.
    pub fn list_due_cards(&self, board_id: i64, now_ts: i64) -> Result<Vec<StudyCard>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(&format!(
                "SELECT {STUDY_CARD_COLS} FROM study_cards WHERE board_id = ?1 AND due_at <= ?2 \
                 ORDER BY due_at ASC, id ASC"
            ))
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![board_id, now_ts], study_from_row)
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    /// Insert cards, skipping (board, front) duplicates. Returns how many
    /// were actually inserted (migration/backup re-runs are idempotent).
    pub fn save_study_cards(&self, board_id: i64, cards: &[StudyCardInput]) -> Result<i64, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut inserted = 0i64;
        for c in cards {
            let topic = if c.topic.trim().is_empty() { "General" } else { c.topic.trim() };
            let n = conn
                .execute(
                    "INSERT INTO study_cards (board_id, front, back, citation, topic, due_at, interval_d, ease, reps) \
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9) \
                     ON CONFLICT(board_id, front) DO NOTHING",
                    params![
                        board_id,
                        c.front,
                        c.back,
                        c.citation,
                        topic,
                        c.due_at,
                        c.interval_d,
                        c.ease,
                        c.reps
                    ],
                )
                .map_err(|e| e.to_string())?;
            inserted += n as i64;
        }
        Ok(inserted)
    }

    pub fn update_study_card_schedule(
        &self,
        board_id: i64,
        front: &str,
        due_at: i64,
        interval_d: f64,
        ease: f64,
        reps: i64,
    ) -> Result<StudyCard, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let n = conn
            .execute(
                "UPDATE study_cards SET due_at = ?3, interval_d = ?4, ease = ?5, reps = ?6, \
                 updated_at = strftime('%s','now') WHERE board_id = ?1 AND front = ?2",
                params![board_id, front, due_at, interval_d, ease, reps],
            )
            .map_err(|e| e.to_string())?;
        if n == 0 {
            return Err("no study card with that front".into());
        }
        conn.query_row(
            &format!("SELECT {STUDY_CARD_COLS} FROM study_cards WHERE board_id = ?1 AND front = ?2"),
            params![board_id, front],
            study_from_row,
        )
        .map_err(|e| e.to_string())
    }

    pub fn list_study_topics(&self, board_id: i64) -> Result<Vec<StudyTopic>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT board_id, topic, misses FROM study_topics WHERE board_id = ?1 \
                 ORDER BY misses DESC, topic ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![board_id], topic_from_row)
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    /// Bulk-set topic miss counts (legacy migration / backup import). Keeps
    /// the larger of stored vs incoming so imports never erase local misses.
    pub fn save_study_topics(&self, board_id: i64, topics: &[StudyTopicInput]) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        for t in topics {
            let topic = t.topic.trim();
            if topic.is_empty() {
                continue;
            }
            conn.execute(
                "INSERT INTO study_topics (board_id, topic, misses) VALUES (?1, ?2, ?3) \
                 ON CONFLICT(board_id, topic) DO UPDATE SET \
                 misses = MAX(study_topics.misses, excluded.misses)",
                params![board_id, topic, t.misses],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn record_topic_miss(&self, board_id: i64, topic: &str) -> Result<StudyTopic, String> {
        let topic = topic.trim();
        if topic.is_empty() {
            return Err("topic is empty".into());
        }
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO study_topics (board_id, topic, misses) VALUES (?1, ?2, 1) \
             ON CONFLICT(board_id, topic) DO UPDATE SET misses = study_topics.misses + 1",
            params![board_id, topic],
        )
        .map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT board_id, topic, misses FROM study_topics WHERE board_id = ?1 AND topic = ?2",
            params![board_id, topic],
            topic_from_row,
        )
        .map_err(|e| e.to_string())
    }

    pub fn list_conversations(&self, board_id: i64) -> Result<Vec<ChatConversation>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, board_id, title, mode, skill_id, apply_mode, summary, \
                 summary_upto_msg_id, created_at, updated_at FROM chat_conversations \
                 WHERE board_id = ?1 ORDER BY updated_at DESC, id DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![board_id], conv_from_row)
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn create_conversation(
        &self,
        board_id: i64,
        title: &str,
        mode: &str,
        skill_id: Option<&str>,
        apply_mode: &str,
    ) -> Result<ChatConversation, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO chat_conversations (board_id, title, mode, skill_id, apply_mode) \
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![board_id, title, mode, skill_id, apply_mode],
        )
        .map_err(|e| e.to_string())?;
        let id = conn.last_insert_rowid();
        drop(conn);
        self.get_conversation(id)
    }

    fn get_conversation(&self, id: i64) -> Result<ChatConversation, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT id, board_id, title, mode, skill_id, apply_mode, summary, \
             summary_upto_msg_id, created_at, updated_at FROM chat_conversations WHERE id = ?1",
            params![id],
            conv_from_row,
        )
        .map_err(|e| e.to_string())
    }

    pub fn get_messages(&self, conversation_id: i64) -> Result<Vec<ChatMessage>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, conversation_id, role, content, meta_json, badge, created_at \
                 FROM chat_messages WHERE conversation_id = ?1 ORDER BY id ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![conversation_id], msg_from_row)
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn append_message(
        &self,
        conversation_id: i64,
        role: &str,
        content: &str,
        meta_json: Option<&str>,
        badge: Option<&str>,
    ) -> Result<ChatMessage, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO chat_messages (conversation_id, role, content, meta_json, badge) \
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![conversation_id, role, content, meta_json, badge],
        )
        .map_err(|e| e.to_string())?;
        let id = conn.last_insert_rowid();
        conn.execute(
            "UPDATE chat_conversations SET updated_at = strftime('%s','now') WHERE id = ?1",
            params![conversation_id],
        )
        .map_err(|e| e.to_string())?;
        // Auto-title an untitled conversation from its first user message.
        if role == "user" {
            let title: Option<String> = conn
                .query_row(
                    "SELECT title FROM chat_conversations WHERE id = ?1",
                    params![conversation_id],
                    |r| r.get(0),
                )
                .ok();
            let msg_count: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM chat_messages WHERE conversation_id = ?1 AND role = 'user'",
                    params![conversation_id],
                    |r| r.get(0),
                )
                .unwrap_or(0);
            if title.as_deref() == Some("New chat") && msg_count <= 1 {
                let flat: String = content.split_whitespace().collect::<Vec<_>>().join(" ");
                let auto_title: String = flat.chars().take(60).collect();
                if !auto_title.is_empty() {
                    let _ = conn.execute(
                        "UPDATE chat_conversations SET title = ?1 WHERE id = ?2",
                        params![auto_title, conversation_id],
                    );
                }
            }
        }
        conn.query_row(
            "SELECT id, conversation_id, role, content, meta_json, badge, created_at \
             FROM chat_messages WHERE id = ?1",
            params![id],
            msg_from_row,
        )
        .map_err(|e| e.to_string())
    }

    /// Full-field update of the mutable conversation settings (the frontend
    /// always holds the whole row, so no partial-update semantics needed).
    pub fn update_conversation(
        &self,
        id: i64,
        title: &str,
        mode: &str,
        skill_id: Option<&str>,
        apply_mode: &str,
    ) -> Result<ChatConversation, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE chat_conversations SET title = ?1, mode = ?2, skill_id = ?3, \
             apply_mode = ?4, updated_at = strftime('%s','now') WHERE id = ?5",
            params![title, mode, skill_id, apply_mode, id],
        )
        .map_err(|e| e.to_string())?;
        drop(conn);
        self.get_conversation(id)
    }

    pub fn set_conversation_summary(
        &self,
        id: i64,
        summary: Option<&str>,
        summary_upto_msg_id: Option<i64>,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE chat_conversations SET summary = ?1, summary_upto_msg_id = ?2 WHERE id = ?3",
            params![summary, summary_upto_msg_id, id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn update_message_meta(
        &self,
        message_id: i64,
        meta_json: Option<&str>,
        badge: Option<&str>,
    ) -> Result<ChatMessage, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE chat_messages SET meta_json = ?1, badge = ?2 WHERE id = ?3",
            params![meta_json, badge, message_id],
        )
        .map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT id, conversation_id, role, content, meta_json, badge, created_at \
             FROM chat_messages WHERE id = ?1",
            params![message_id],
            msg_from_row,
        )
        .map_err(|e| e.to_string())
    }

    pub fn clear_conversation_history(&self, id: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM chat_messages WHERE conversation_id = ?1",
            params![id],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE chat_conversations SET summary = NULL, summary_upto_msg_id = NULL, \
             updated_at = strftime('%s','now') WHERE id = ?1",
            params![id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_conversation(&self, id: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM chat_conversations WHERE id = ?1",
            params![id],
        )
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
            let raw: String = row.get(0).map_err(|e| e.to_string())?;
            Ok(Some(rehydrate_images(&conn, &raw)?))
        } else {
            Ok(None)
        }
    }

    pub fn save_canvas(&self, board_id: i64, json: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let stored = extract_images(&conn, json)?;
        conn.execute(
            "INSERT INTO canvas_snapshots (board_id, json) VALUES (?1, ?2)
             ON CONFLICT(board_id) DO UPDATE SET json=excluded.json, updated_at=strftime('%s','now')",
            params![board_id, stored],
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
        let row = conn
            .query_row(
                "SELECT canvas_json, note_text, canvas_z, note_z, created_at FROM board_history \
                 WHERE board_id=?1 ORDER BY id DESC LIMIT 1",
                params![board_id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, Option<Vec<u8>>>(2)?,
                        r.get::<_, Option<Vec<u8>>>(3)?,
                        r.get::<_, i64>(4)?,
                    ))
                },
            )
            .ok()?;
        let canvas = match &row.2 {
            Some(z) => decompress_str(z).ok()?,
            None => row.0.clone(),
        };
        let note = match &row.3 {
            Some(z) => decompress_str(z).ok()?,
            None => row.1.clone(),
        };
        Some((canvas, note, row.4))
    }

    fn insert_history(conn: &Connection, board_id: i64, label: &str, canvas: &str, note: &str) -> i64 {
        let _ = conn.execute(
            "INSERT INTO board_history (board_id, canvas_z, note_z, canvas_len, note_len, label) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                board_id,
                compress_str(canvas),
                compress_str(note),
                canvas.len() as i64,
                note.len() as i64,
                label
            ],
        );
        let id = conn.last_insert_rowid();
        Self::prune_board_history(conn, board_id);
        id
    }

    /// Enforce both history caps for one board (newest `HISTORY_KEEP_PER_BOARD`
    /// snapshots and at most `HISTORY_MAX_BYTES_PER_BOARD` stored bytes):
    /// walks newest-first, always keeps the newest snapshot, deletes the rest
    /// once either cap would be exceeded. Returns (deleted rows, bytes freed).
    fn prune_board_history(conn: &Connection, board_id: i64) -> (i64, i64) {
        let sql = format!(
            "SELECT id, {} FROM board_history WHERE board_id=?1 ORDER BY id DESC",
            history_row_bytes_sql()
        );
        let Ok(mut stmt) = conn.prepare(&sql) else { return (0, 0) };
        let Ok(mapped) = stmt.query_map(params![board_id], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))
        }) else {
            return (0, 0);
        };
        let rows: Vec<(i64, i64)> = mapped.filter_map(|r| r.ok()).collect();
        drop(stmt);
        let mut deleted_ids: Vec<i64> = Vec::new();
        let mut freed: i64 = 0;
        let mut kept: i64 = 0;
        let mut total: i64 = 0;
        for (id, size) in rows {
            if kept == 0 || (kept < HISTORY_KEEP_PER_BOARD && total + size <= HISTORY_MAX_BYTES_PER_BOARD) {
                kept += 1;
                total += size;
            } else {
                deleted_ids.push(id);
                freed += size;
            }
        }
        let mut n: i64 = 0;
        for id in deleted_ids {
            if conn.execute("DELETE FROM board_history WHERE id=?1", params![id]).is_ok() {
                n += 1;
            }
        }
        (n, freed)
    }

    /// Total stored history across all boards, for Settings (#15).
    pub fn history_stats(&self) -> Result<HistoryStats, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let sql = format!(
            "SELECT COUNT(*), COALESCE(SUM({}), 0) FROM board_history",
            history_row_bytes_sql()
        );
        conn.query_row(&sql, [], |r| {
            Ok(HistoryStats { snapshots: r.get(0)?, total_bytes: r.get(1)? })
        })
        .map_err(|e| e.to_string())
    }

    /// Apply the per-board caps everywhere (Settings "Prune" button). Normally
    /// a no-op because inserts self-prune; frees rows after cap changes or
    /// legacy bloat.
    pub fn prune_history(&self) -> Result<PruneResult, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let boards: Vec<i64> = {
            let mut stmt = conn
                .prepare("SELECT DISTINCT board_id FROM board_history")
                .map_err(|e| e.to_string())?;
            let mapped = stmt
                .query_map([], |r| r.get::<_, i64>(0))
                .map_err(|e| e.to_string())?;
            let mut v = Vec::new();
            for r in mapped {
                v.push(r.map_err(|e| e.to_string())?);
            }
            v
        };
        let mut deleted = 0;
        let mut freed = 0;
        for b in boards {
            let (n, f) = Self::prune_board_history(&conn, b);
            deleted += n;
            freed += f;
        }
        Ok(PruneResult { deleted, freed_bytes: freed })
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
                "SELECT id, board_id, created_at, label, \
                 COALESCE(canvas_len, LENGTH(canvas_json)), COALESCE(note_len, LENGTH(note_text)) \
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
        let (hid, board_id, created_at, label, canvas_text, note_text, canvas_z, note_z) = conn
            .query_row(
                "SELECT id, board_id, created_at, label, canvas_json, note_text, canvas_z, note_z \
                 FROM board_history WHERE id=?1",
                params![id],
                |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, i64>(1)?,
                        r.get::<_, i64>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, String>(5)?,
                        r.get::<_, Option<Vec<u8>>>(6)?,
                        r.get::<_, Option<Vec<u8>>>(7)?,
                    ))
                },
            )
            .map_err(|e| e.to_string())?;
        let canvas_json = match &canvas_z {
            Some(z) => decompress_str(z)?,
            None => canvas_text,
        };
        let note_text = match &note_z {
            Some(z) => decompress_str(z)?,
            None => note_text,
        };
        Ok(HistorySnapshot { id: hid, board_id, created_at, label, canvas_json, note_text })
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
        refresh_board_links(&conn, snap.board_id);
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
        refresh_board_links(&conn, board_id);
        Self::maybe_auto_snapshot(&conn, board_id);
        Ok(())
    }

    /// Link neighbourhood of a board (v4) for the backlinks panel. Stored
    /// target IDs win while the target board is live; unresolved/missing
    /// rows fall back to live name resolution, then report as missing.
    /// Self-links are omitted (matching the pre-v4 panel semantics).
    pub fn links_for_board(&self, board_id: i64) -> Result<BoardLinks, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let live = live_boards(&conn);
        let stored_rows: Vec<(String, Option<i64>)> = {
            let mut stmt = conn
                .prepare("SELECT raw_name, target_id FROM board_links WHERE source_id=?1 ORDER BY raw_name")
                .map_err(|e| e.to_string())?;
            let mapped = stmt
                .query_map(params![board_id], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, Option<i64>>(1)?))
                })
                .map_err(|e| e.to_string())?;
            let mut v = Vec::new();
            for r in mapped {
                v.push(r.map_err(|e| e.to_string())?);
            }
            v
        };
        let mut out: Vec<LinkOut> = Vec::new();
        for (raw, stored_id) in stored_rows {
            let resolved = stored_id
                .and_then(|tid| live.iter().find(|(id, _)| *id == tid).cloned())
                .or_else(|| resolve_name_live(&live, &raw));
            match resolved {
                Some((tid, tname)) if tid != board_id => {
                    out.push(LinkOut { raw_name: raw, target_id: Some(tid), target_name: Some(tname) });
                }
                Some(_) => {} // self-link: omitted like the pre-v4 panel
                None => out.push(LinkOut { raw_name: raw, target_id: None, target_name: None }),
            }
        }
        let mut incoming: Vec<LinkedFrom> = Vec::new();
        let mut seen: Vec<i64> = Vec::new();
        // A trashed board vanishes from shelves: no backlinks reported.
        let self_trashed: bool = conn
            .query_row("SELECT deleted_at FROM boards WHERE id=?1", params![board_id], |r| {
                r.get::<_, Option<i64>>(0)
            })
            .ok()
            .flatten()
            .is_some();
        let push_in = |incoming: &mut Vec<LinkedFrom>, seen: &mut Vec<i64>, id: i64, name: String| {
            if id != board_id && !seen.contains(&id) {
                seen.push(id);
                incoming.push(LinkedFrom { board_id: id, name });
            }
        };
        if !self_trashed {
            {
                let mut stmt = conn
                    .prepare(
                        "SELECT l.source_id, b.name FROM board_links l \
                         JOIN boards b ON b.id = l.source_id \
                         WHERE l.target_id=?1 AND b.deleted_at IS NULL ORDER BY b.name",
                    )
                    .map_err(|e| e.to_string())?;
                let mapped = stmt
                    .query_map(params![board_id], |r| {
                        Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
                    })
                    .map_err(|e| e.to_string())?;
                for r in mapped {
                    let (id, name) = r.map_err(|e| e.to_string())?;
                    push_in(&mut incoming, &mut seen, id, name);
                }
            }
        // Rows saved while this board was trashed/missing have NULL target;
        // include them when the raw name now resolves here.
        let null_rows: Vec<(i64, String)> = {
            let mut stmt = conn
                .prepare("SELECT source_id, raw_name FROM board_links WHERE target_id IS NULL")
                .map_err(|e| e.to_string())?;
            let mapped = stmt
                .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))
                .map_err(|e| e.to_string())?;
            let mut v = Vec::new();
            for r in mapped {
                v.push(r.map_err(|e| e.to_string())?);
            }
            v
        };
        for (src, raw) in null_rows {
            if let Some((tid, _)) = resolve_name_live(&live, &raw)
                && tid == board_id
                && let Some((_, sname)) = live.iter().find(|(id, _)| *id == src)
            {
                push_in(&mut incoming, &mut seen, src, sname.clone());
            }
        }
        }
        incoming.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(BoardLinks { out, incoming })
    }

    /// Resolve a `[[raw]]` click in `source_id`'s note to a board ID (v4):
    /// stored mapping first (rename-proof), live name lookup as fallback.
    pub fn resolve_wikilink(&self, source_id: i64, raw_name: &str) -> Result<Option<i64>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let live = live_boards(&conn);
        let key = raw_name.trim().to_lowercase();
        let mut stmt = conn
            .prepare("SELECT raw_name, target_id FROM board_links WHERE source_id=?1")
            .map_err(|e| e.to_string())?;
        let mapped = stmt
            .query_map(params![source_id], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, Option<i64>>(1)?))
            })
            .map_err(|e| e.to_string())?;
        let mut stored_target: Option<i64> = None;
        for r in mapped {
            let (raw, tid) = r.map_err(|e| e.to_string())?;
            if raw.trim().to_lowercase() == key {
                stored_target = tid;
                break;
            }
        }
        drop(stmt);
        if let Some(tid) = stored_target
            && live.iter().any(|(id, _)| *id == tid)
        {
            return Ok(Some(tid));
        }
        Ok(resolve_name_live(&live, raw_name).map(|(id, _)| id))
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

    fn canvas_with_image(file_id: &str, data_url: &str) -> String {
        format!(
            "{{\"elements\":[{{\"id\":\"e1\",\"type\":\"image\",\"fileId\":\"{file_id}\"}}],\"files\":{{\"{file_id}\":{{\"id\":\"{file_id}\",\"mimeType\":\"image/png\",\"created\":1,\"dataURL\":\"{data_url}\"}}}}}}"
        )
    }

    #[test]
    fn images_extracted_deduped_and_rehydrated() {
        // v2: save_canvas moves data URLs into hash-keyed rows; identical
        // bytes (even under different file ids/boards) store once; reads
        // hand the frontend its data URLs back unchanged.
        let (db, _p) = temp_db("img");
        let payload = b64_encode(b"hello-image-bytes");
        let url = format!("data:image/png;base64,{payload}");
        let a = db.create_board("ImgA").unwrap();
        let b = db.create_board("ImgB").unwrap();
        db.save_canvas(a.id, &canvas_with_image("f1", &url)).unwrap();
        db.save_canvas(b.id, &canvas_with_image("f2", &url)).unwrap();
        let conn = db.conn.lock().unwrap();
        let n_images: i64 = conn.query_row("SELECT COUNT(*) FROM images", [], |r| r.get(0)).unwrap();
        assert_eq!(n_images, 1, "identical images dedupe to one row");
        let expect_hash = sha256_hex(b"hello-image-bytes");
        let stored: String = conn
            .query_row("SELECT json FROM canvas_snapshots WHERE board_id=?1", params![a.id], |r| r.get(0))
            .unwrap();
        assert!(!stored.contains("data:image"), "data URL not stored inline: {stored}");
        assert!(stored.contains(&expect_hash), "wbHash reference stored: {stored}");
        drop(conn);
        for id in [a.id, b.id] {
            let got = db.get_canvas(id).unwrap().unwrap();
            assert!(got.contains(&url), "rehydrated data URL identical: {got}");
        }
        // distinct bytes add a second row
        let url2 = format!("data:image/png;base64,{}", b64_encode(b"other-bytes"));
        db.save_canvas(a.id, &canvas_with_image("f1", &url2)).unwrap();
        let conn = db.conn.lock().unwrap();
        let n2: i64 = conn.query_row("SELECT COUNT(*) FROM images", [], |r| r.get(0)).unwrap();
        assert_eq!(n2, 2);
    }

    #[test]
    fn images_keyed_by_data_url_are_remapped_to_hash() {
        // Legacy canvases used the data URL itself as fileId/files key.
        // Extraction must erase every copy of the payload from stored JSON.
        let (db, _p) = temp_db("imgkey");
        let url = format!("data:image/png;base64,{}", b64_encode(b"keyed-image"));
        let b = db.create_board("ImgKey").unwrap();
        let json = format!(
            "{{\"elements\":[{{\"id\":\"e1\",\"type\":\"image\",\"fileId\":\"{url}\"}}],\"files\":{{\"{url}\":{{\"id\":\"{url}\",\"mimeType\":\"image/png\",\"created\":1,\"dataURL\":\"{url}\"}}}}}}"
        );
        db.save_canvas(b.id, &json).unwrap();
        let hash = sha256_hex(b"keyed-image");
        let conn = db.conn.lock().unwrap();
        let stored: String = conn
            .query_row("SELECT json FROM canvas_snapshots WHERE board_id=?1", params![b.id], |r| r.get(0))
            .unwrap();
        drop(conn);
        assert!(!stored.contains("data:image"), "no payload copy remains: {stored}");
        assert!(stored.contains(&format!("\"fileId\":\"{hash}\"")), "element fileId remapped: {stored}");
        let got = db.get_canvas(b.id).unwrap().unwrap();
        assert!(got.contains(&url), "rehydrated: {got}");
    }

    /// Pseudo-random lowercase+digits text: poor zlib ratio (~5 bits/char),
    /// so byte-cap tests control stored size predictably.
    fn noise_text(seed: u64, len: usize) -> String {
        let alphabet: &[u8] = b"abcdefghijklmnopqrstuvwxyz0123456789";
        let mut state = seed|1;
        let mut s = String::with_capacity(len);
        for _ in 0..len {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            s.push(alphabet[(state as usize) % alphabet.len()] as char);
        }
        s
    }

    #[test]
    fn history_compressed_restore_and_stats() {
        let (db, _p) = temp_db("histz");
        let b = db.create_board("HistZ").unwrap();
        let big_note = noise_text(42, 200_000);
        db.save_note(b.id, &big_note).unwrap();
        db.save_canvas(b.id, "{\"elements\":[1]}").unwrap();
        let snap_id = db.snapshot_board(b.id, "manual").unwrap();
        assert!(snap_id > 0);
        let snap = db.get_history(snap_id).unwrap();
        assert_eq!(snap.note_text, big_note, "restore payload decompresses exactly");
        let conn = db.conn.lock().unwrap();
        let (zlen, tlen): (i64, i64) = conn
            .query_row(
                "SELECT LENGTH(canvas_z), LENGTH(note_text) FROM board_history WHERE id=?1",
                params![snap_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert!(zlen > 0 && tlen == 0, "stored compressed, plaintext emptied");
        let note_zlen: i64 = conn
            .query_row("SELECT LENGTH(note_z) FROM board_history WHERE id=?1", params![snap_id], |r| r.get(0))
            .unwrap();
        assert!(note_zlen < (big_note.len() * 3 / 4) as i64, "noise note compresses well below plaintext: {note_zlen}");
        drop(conn);
        let stats = db.history_stats().unwrap();
        assert!(stats.snapshots >= 1 && stats.total_bytes > 0);
        // list sizes report decompressed lengths for the UI
        let entries = db.list_history(b.id).unwrap();
        assert_eq!(entries[0].note_chars, big_note.len() as i64);
        // restore still works end-to-end (existing behaviour preserved)
        db.save_note(b.id, "changed").unwrap();
        db.restore_history(snap_id).unwrap();
        assert_eq!(db.get_note(b.id).unwrap(), big_note);
    }

    #[test]
    fn history_count_cap_keeps_newest_50() {
        let (db, _p) = temp_db("histcount");
        let b = db.create_board("HistCount").unwrap();
        let conn = db.conn.lock().unwrap();
        for i in 0..55 {
            Db::insert_history(&conn, b.id, "auto", "{\"elements\":[]}", &format!("note-{i}"));
        }
        drop(conn);
        let entries = db.list_history(b.id).unwrap();
        assert_eq!(entries.len(), 50);
        assert_eq!(db.get_history(entries[0].id).unwrap().note_text, "note-54");
    }

    #[test]
    fn history_byte_cap_prunes_oldest_and_prune_history_reports() {
        let (db, _p) = temp_db("histbytes");
        let b = db.create_board("HistBytes").unwrap();
        // Each note is ~2 MiB of noise -> ~1.3 MiB compressed; 10 inserts
        // would be ~13 MiB stored, over the 8 MiB per-board cap.
        let conn = db.conn.lock().unwrap();
        let mut ids = Vec::new();
        for i in 0..10u64 {
            ids.push(Db::insert_history(&conn, b.id, "auto", "{}", &noise_text(100 + i, 2 * 1024 * 1024)));
        }
        drop(conn);
        let stats = db.history_stats().unwrap();
        assert!(stats.total_bytes <= HISTORY_MAX_BYTES_PER_BOARD + 2 * 1024 * 1024, "insert-time pruning bounds size: {}", stats.total_bytes);
        assert!(db.get_history(*ids.last().unwrap()).is_ok(), "newest kept");
        assert!(db.get_history(ids[0]).is_err(), "oldest pruned");
        // prune_history on an already-pruned history is a no-op report
        let res = db.prune_history().unwrap();
        assert_eq!(res.deleted, 0);
        // Bypass insert-time pruning with raw rows, then prune explicitly.
        let conn = db.conn.lock().unwrap();
        for i in 0..4u64 {
            conn.execute(
                "INSERT INTO board_history (board_id, note_z, label) VALUES (?1, ?2, 'raw')",
                params![b.id, vec![7u8; 1024 * 1024]],
            )
            .unwrap();
            let _ = i;
        }
        drop(conn);
        let res = db.prune_history().unwrap();
        assert!(res.deleted >= 1 && res.freed_bytes >= 1024 * 1024, "prune freed: {res:?}");
        let stats2 = db.history_stats().unwrap();
        assert!(stats2.total_bytes <= HISTORY_MAX_BYTES_PER_BOARD + 2 * 1024 * 1024);
    }

    #[test]
    fn migrates_v2_plaintext_history_to_v3_compressed() {
        let path = std::env::temp_dir().join(format!("whiteboard-test-{}-v2hist.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("db-wal"));
        let _ = std::fs::remove_file(path.with_extension("db-shm"));
        let legacy_id;
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(
                r#"
                CREATE TABLE boards (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL,
                    created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
                    updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
                    tags TEXT NOT NULL DEFAULT '[]', deleted_at INTEGER
                );
                CREATE TABLE canvas_snapshots (
                    board_id INTEGER PRIMARY KEY, json TEXT NOT NULL,
                    updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
                );
                CREATE TABLE notes (
                    board_id INTEGER PRIMARY KEY, content TEXT NOT NULL DEFAULT '',
                    updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
                );
                CREATE VIRTUAL TABLE search_fts USING fts5(
                    board_id UNINDEXED, board_name, note_text, tokenize='porter'
                );
                CREATE TABLE board_history (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, board_id INTEGER NOT NULL,
                    canvas_json TEXT NOT NULL DEFAULT '', note_text TEXT NOT NULL DEFAULT '',
                    label TEXT NOT NULL DEFAULT 'auto',
                    created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
                );
                CREATE TABLE images (
                    hash TEXT PRIMARY KEY, mime TEXT NOT NULL, data BLOB NOT NULL,
                    created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
                );
                PRAGMA user_version = 2;
                "#,
            )
            .unwrap();
            conn.execute("INSERT INTO boards (name) VALUES ('LegacyHist')", []).unwrap();
            legacy_id = conn.last_insert_rowid();
            conn.execute("INSERT INTO notes (board_id, content) VALUES (?1, 'n')", params![legacy_id]).unwrap();
            conn.execute(
                "INSERT INTO board_history (board_id, canvas_json, note_text, label) VALUES (?1, '{\"elements\":[9]}', 'plain note', 'auto')",
                params![legacy_id],
            )
            .unwrap();
        }
        let db = Db::new(path.clone()).unwrap();
        let conn = db.conn.lock().unwrap();
        let v: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, SCHEMA_VERSION);
        let (zlen, tlen): (i64, i64) = conn
            .query_row("SELECT LENGTH(canvas_z), LENGTH(canvas_json) FROM board_history", [], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert!(zlen > 0 && tlen == 0, "plaintext compressed and emptied");
        drop(conn);
        let entries = db.list_history(legacy_id).unwrap();
        assert_eq!(entries[0].note_chars, 10);
        let snap = db.get_history(entries[0].id).unwrap();
        assert_eq!(snap.canvas_json, "{\"elements\":[9]}");
        assert_eq!(snap.note_text, "plain note");
        db.delete_board(legacy_id).unwrap();
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn migrates_v1_db_with_inline_images_to_v2() {
        // Pre-v2 database: canvas + history rows carry inline data URLs,
        // user_version = 1. Opening it must extract every image and stamp v2.
        let path = std::env::temp_dir().join(format!("whiteboard-test-{}-v1images.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("db-wal"));
        let _ = std::fs::remove_file(path.with_extension("db-shm"));
        let url = format!("data:image/png;base64,{}", b64_encode(b"legacy-image"));
        let canvas = canvas_with_image("oldf", &url);
        let legacy_id;
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(
                r#"
                CREATE TABLE boards (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL,
                    created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
                    updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
                    tags TEXT NOT NULL DEFAULT '[]',
                    deleted_at INTEGER
                );
                CREATE TABLE canvas_snapshots (
                    board_id INTEGER PRIMARY KEY,
                    json TEXT NOT NULL,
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
                CREATE TABLE board_history (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    board_id INTEGER NOT NULL,
                    canvas_json TEXT NOT NULL DEFAULT '',
                    note_text TEXT NOT NULL DEFAULT '',
                    label TEXT NOT NULL DEFAULT 'auto',
                    created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
                );
                PRAGMA user_version = 1;
                "#,
            )
            .unwrap();
            conn.execute("INSERT INTO boards (name) VALUES ('LegacyImg')", []).unwrap();
            legacy_id = conn.last_insert_rowid();
            conn.execute("INSERT INTO notes (board_id, content) VALUES (?1, '')", params![legacy_id]).unwrap();
            conn.execute(
                "INSERT INTO canvas_snapshots (board_id, json) VALUES (?1, ?2)",
                params![legacy_id, canvas],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO board_history (board_id, canvas_json, note_text, label) VALUES (?1, ?2, '', 'auto')",
                params![legacy_id, canvas],
            )
            .unwrap();
        }
        let db = Db::new(path.clone()).unwrap();
        let conn = db.conn.lock().unwrap();
        let v: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, SCHEMA_VERSION, "user_version stamped to current schema");
        let n_images: i64 = conn.query_row("SELECT COUNT(*) FROM images", [], |r| r.get(0)).unwrap();
        assert_eq!(n_images, 1, "legacy image extracted once (canvas + history dedupe)");
        let stored: String = conn
            .query_row("SELECT json FROM canvas_snapshots WHERE board_id=?1", params![legacy_id], |r| r.get(0))
            .unwrap();
        assert!(!stored.contains("data:image"), "stored canvas no longer inline: {stored}");
        drop(conn);
        assert!(db.get_canvas(legacy_id).unwrap().unwrap().contains(&url));
        db.delete_board(legacy_id).unwrap();
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn wikilinks_stored_by_id_survive_rename_and_trash() {
        let (db, _p) = temp_db("wikilink");
        let a = db.create_board("LinkSrc").unwrap();
        let b = db.create_board("LinkDst").unwrap();
        db.save_note(a.id, "go to [[LinkDst]] and [[Ghost Board]]").unwrap();
        let links = db.links_for_board(a.id).unwrap();
        assert_eq!(links.out.len(), 2);
        let dst = links.out.iter().find(|l| l.raw_name == "LinkDst").unwrap();
        assert_eq!(dst.target_id, Some(b.id));
        assert_eq!(dst.target_name.as_deref(), Some("LinkDst"));
        let ghost = links.out.iter().find(|l| l.raw_name == "Ghost Board").unwrap();
        assert_eq!(ghost.target_id, None);
        let inbound = db.links_for_board(b.id).unwrap();
        assert_eq!(inbound.incoming.len(), 1);
        assert_eq!(inbound.incoming[0].board_id, a.id);
        assert_eq!(db.resolve_wikilink(a.id, "linkdst").unwrap(), Some(b.id));
        // Rename the target: stored ID keeps the link (and click) working
        // even though the note text still says the old name.
        db.rename_board(b.id, "LinkDst Renamed").unwrap();
        assert_eq!(db.resolve_wikilink(a.id, "LinkDst").unwrap(), Some(b.id));
        let links = db.links_for_board(a.id).unwrap();
        let dst = links.out.iter().find(|l| l.raw_name == "LinkDst").unwrap();
        assert_eq!(dst.target_id, Some(b.id));
        assert_eq!(dst.target_name.as_deref(), Some("LinkDst Renamed"));
        let back = db.links_for_board(b.id).unwrap();
        assert_eq!(back.incoming.len(), 1);
        assert_eq!(back.incoming[0].board_id, a.id);
        // Trash the target: link reports missing; restore brings it back
        // without touching the source note.
        db.trash_board(b.id).unwrap();
        let links = db.links_for_board(a.id).unwrap();
        let dst = links.out.iter().find(|l| l.raw_name == "LinkDst").unwrap();
        assert_eq!(dst.target_id, None);
        assert_eq!(db.resolve_wikilink(a.id, "LinkDst").unwrap(), None);
        assert!(db.links_for_board(b.id).unwrap().incoming.is_empty());
        db.restore_board(b.id).unwrap();
        assert_eq!(db.resolve_wikilink(a.id, "LinkDst").unwrap(), Some(b.id));
        // Editing the source note rewrites its mapping.
        db.save_note(a.id, "no links anymore").unwrap();
        assert!(db.links_for_board(a.id).unwrap().out.is_empty());
        assert!(db.links_for_board(b.id).unwrap().incoming.is_empty());
    }

    #[test]
    fn migrates_v3_db_links_to_v4_by_id() {
        // Pre-v4 database: notes carry [[Name]] text, no board_links table.
        let path = std::env::temp_dir().join(format!("whiteboard-test-{}-v3links.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("db-wal"));
        let _ = std::fs::remove_file(path.with_extension("db-shm"));
        let (src_id, dst_id);
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(
                r#"
                CREATE TABLE boards (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL,
                    created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
                    updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
                    tags TEXT NOT NULL DEFAULT '[]', deleted_at INTEGER
                );
                CREATE TABLE canvas_snapshots (
                    board_id INTEGER PRIMARY KEY, json TEXT NOT NULL,
                    updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
                );
                CREATE TABLE notes (
                    board_id INTEGER PRIMARY KEY, content TEXT NOT NULL DEFAULT '',
                    updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
                );
                CREATE VIRTUAL TABLE search_fts USING fts5(
                    board_id UNINDEXED, board_name, note_text, tokenize='porter'
                );
                CREATE TABLE board_history (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, board_id INTEGER NOT NULL,
                    canvas_json TEXT NOT NULL DEFAULT '', note_text TEXT NOT NULL DEFAULT '',
                    label TEXT NOT NULL DEFAULT 'auto',
                    created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
                    canvas_z BLOB, note_z BLOB, canvas_len INTEGER, note_len INTEGER
                );
                CREATE TABLE images (
                    hash TEXT PRIMARY KEY, mime TEXT NOT NULL, data BLOB NOT NULL,
                    created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
                );
                PRAGMA user_version = 3;
                "#,
            )
            .unwrap();
            conn.execute("INSERT INTO boards (name) VALUES ('OldSrc')", []).unwrap();
            src_id = conn.last_insert_rowid();
            conn.execute("INSERT INTO boards (name) VALUES ('OldDst')", []).unwrap();
            dst_id = conn.last_insert_rowid();
            for (id, text) in [(src_id, "see [[OldDst]]"), (dst_id, "")] {
                conn.execute(
                    "INSERT INTO notes (board_id, content) VALUES (?1, ?2)",
                    params![id, text],
                )
                .unwrap();
            }
        }
        let db = Db::new(path.clone()).unwrap();
        let conn = db.conn.lock().unwrap();
        let v: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, SCHEMA_VERSION, "v3 db migrated through v4/v5 to current schema");
        let n: i64 = conn.query_row("SELECT COUNT(*) FROM board_links", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 1, "existing wikilink migrated");
        drop(conn);
        assert_eq!(db.resolve_wikilink(src_id, "OldDst").unwrap(), Some(dst_id));
        db.rename_board(dst_id, "OldDst Renamed").unwrap();
        assert_eq!(db.resolve_wikilink(src_id, "OldDst").unwrap(), Some(dst_id));
        db.delete_board(src_id).unwrap();
        db.delete_board(dst_id).unwrap();
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn chat_conversations_crud_autotitle_and_cascade() {
        let (db, _p) = temp_db("chat");
        let b = db.create_board("ChatBoard").unwrap();
        let conv = db
            .create_conversation(b.id, "New chat", "do", None, "ask")
            .unwrap();
        assert_eq!(conv.board_id, b.id);
        assert_eq!(conv.title, "New chat");
        let m1 = db
            .append_message(conv.id, "user", "Explain fractions simply please", None, None)
            .unwrap();
        assert_eq!(m1.role, "user");
        // First user message auto-titles an untitled conversation.
        let convs = db.list_conversations(b.id).unwrap();
        assert_eq!(convs.len(), 1);
        assert_eq!(convs[0].title, "Explain fractions simply please");
        let m2 = db
            .append_message(conv.id, "assistant", "Sure — a fraction is a part of a whole.", None, Some("UNVERIFIED"))
            .unwrap();
        assert_eq!(m2.badge.as_deref(), Some("UNVERIFIED"));
        let msgs = db.get_messages(conv.id).unwrap();
        assert_eq!(msgs.len(), 2);
        assert_eq!(msgs[1].content, "Sure — a fraction is a part of a whole.");
        // Update + summary round-trip.
        let upd = db
            .update_conversation(conv.id, "Fractions", "explain", Some("study"), "auto")
            .unwrap();
        assert_eq!(upd.mode, "explain");
        assert_eq!(upd.skill_id.as_deref(), Some("study"));
        assert_eq!(upd.apply_mode, "auto");
        db.set_conversation_summary(conv.id, Some("discussed fractions"), Some(m2.id))
            .unwrap();
        let convs = db.list_conversations(b.id).unwrap();
        assert_eq!(convs[0].summary.as_deref(), Some("discussed fractions"));
        assert_eq!(convs[0].summary_upto_msg_id, Some(m2.id));
        // Message meta/badge rewrite (proposal accept/reject persistence).
        let upd_msg = db
            .update_message_meta(m2.id, Some("{\"proposals\":[]}"), Some("VERIFIED"))
            .unwrap();
        assert_eq!(upd_msg.badge.as_deref(), Some("VERIFIED"));
        assert_eq!(upd_msg.meta_json.as_deref(), Some("{\"proposals\":[]}"));
        // Clear history empties messages + summary but keeps the conversation.
        db.clear_conversation_history(conv.id).unwrap();
        assert!(db.get_messages(conv.id).unwrap().is_empty());
        let convs = db.list_conversations(b.id).unwrap();
        assert_eq!(convs[0].summary, None);
        // Delete conversation removes it; board permanent-delete cascades.
        let conv2 = db
            .create_conversation(b.id, "Second", "do", None, "ask")
            .unwrap();
        db.append_message(conv2.id, "user", "hello", None, None).unwrap();
        db.delete_conversation(conv.id).unwrap();
        let convs = db.list_conversations(b.id).unwrap();
        assert_eq!(convs.len(), 1);
        assert_eq!(convs[0].id, conv2.id);
        db.delete_board(b.id).unwrap();
        assert!(db.list_conversations(b.id).unwrap().is_empty());
        assert!(db.get_messages(conv2.id).unwrap().is_empty());
    }

    #[test]
    fn migrates_v4_db_adds_chat_tables() {
        let path = std::env::temp_dir().join(format!("whiteboard-test-{}-v4chat.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("db-wal"));
        let _ = std::fs::remove_file(path.with_extension("db-shm"));
        let board_id;
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(
                r#"
                CREATE TABLE boards (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL,
                    created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
                    updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
                    tags TEXT NOT NULL DEFAULT '[]', deleted_at INTEGER
                );
                CREATE TABLE canvas_snapshots (
                    board_id INTEGER PRIMARY KEY, json TEXT NOT NULL,
                    updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
                );
                CREATE TABLE notes (
                    board_id INTEGER PRIMARY KEY, content TEXT NOT NULL DEFAULT '',
                    updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
                );
                CREATE VIRTUAL TABLE search_fts USING fts5(
                    board_id UNINDEXED, board_name, note_text, tokenize='porter'
                );
                CREATE TABLE board_history (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, board_id INTEGER NOT NULL,
                    canvas_json TEXT NOT NULL DEFAULT '', note_text TEXT NOT NULL DEFAULT '',
                    label TEXT NOT NULL DEFAULT 'auto',
                    created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
                    canvas_z BLOB, note_z BLOB, canvas_len INTEGER, note_len INTEGER
                );
                CREATE TABLE images (
                    hash TEXT PRIMARY KEY, mime TEXT NOT NULL, data BLOB NOT NULL,
                    created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
                );
                CREATE TABLE board_links (
                    source_id INTEGER NOT NULL, target_id INTEGER,
                    raw_name TEXT NOT NULL, PRIMARY KEY (source_id, raw_name)
                );
                PRAGMA user_version = 4;
                "#,
            )
            .unwrap();
            conn.execute("INSERT INTO boards (name) VALUES ('V4Board')", []).unwrap();
            board_id = conn.last_insert_rowid();
            conn.execute(
                "INSERT INTO notes (board_id, content) VALUES (?1, 'keep me')",
                params![board_id],
            )
            .unwrap();
        }
        let db = Db::new(path.clone()).unwrap();
        let conn = db.conn.lock().unwrap();
        let v: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, SCHEMA_VERSION, "v4 db migrated through v5/v6 to current schema");
        drop(conn);
        let conv = db
            .create_conversation(board_id, "New chat", "do", None, "ask")
            .unwrap();
        db.append_message(conv.id, "user", "hi", None, None).unwrap();
        assert_eq!(db.get_messages(conv.id).unwrap().len(), 1);
        db.delete_board(board_id).unwrap();
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn ink_transcriptions_save_correct_cascade() {
        let (db, _p) = temp_db("ink");
        let b = db.create_board("InkBoard").unwrap();
        let saved = db
            .save_ink_transcription("gh1", b.id, "sh1", "velocity", Some("v = d/t"), Some(0.72))
            .unwrap();
        assert_eq!(saved.text, "velocity");
        assert_eq!(saved.confidence, Some(0.72));
        assert_eq!(saved.corrected_text, None);
        // Correction sticks and survives a re-transcription upsert.
        let fixed = db.correct_ink_transcription("gh1", "Velocity").unwrap();
        assert_eq!(fixed.corrected_text.as_deref(), Some("Velocity"));
        let again = db
            .save_ink_transcription("gh1", b.id, "sh1", "vel0city", None, Some(0.8))
            .unwrap();
        assert_eq!(again.text, "vel0city");
        assert_eq!(again.corrected_text.as_deref(), Some("Velocity"), "correction preserved");
        let list = db.list_ink_transcriptions(b.id).unwrap();
        assert_eq!(list.len(), 1);
        assert!(db.correct_ink_transcription("missing", "x").is_err());
        // Permanent board delete cascades transcriptions away.
        db.delete_board(b.id).unwrap();
        assert!(db.list_ink_transcriptions(b.id).unwrap().is_empty());
    }

    fn study_input(front: &str, topic: &str, due_at: i64) -> StudyCardInput {
        StudyCardInput {
            front: front.to_string(),
            back: "answer".to_string(),
            citation: "passage".to_string(),
            topic: topic.to_string(),
            due_at,
            interval_d: 0.0,
            ease: 2.5,
            reps: 0,
        }
    }

    #[test]
    fn study_cards_save_due_schedule_topics_cascade() {
        let (db, _p) = temp_db("study");
        let b = db.create_board("StudyBoard").unwrap();
        // Insert two cards; re-saving the same fronts inserts nothing.
        let n = db
            .save_study_cards(b.id, &[study_input("Q1?", "Bio", 100), study_input("Q2?", "Chem", 9_999_999_999)])
            .unwrap();
        assert_eq!(n, 2);
        let n = db.save_study_cards(b.id, &[study_input("Q1?", "Bio", 100)]).unwrap();
        assert_eq!(n, 0, "duplicate front skipped");
        assert_eq!(db.list_study_cards(b.id).unwrap().len(), 2);
        // Due list: only the overdue card, most overdue first.
        let due = db.list_due_cards(b.id, 1000).unwrap();
        assert_eq!(due.len(), 1);
        assert_eq!(due[0].front, "Q1?");
        // Schedule update moves it out of the due list.
        let updated = db.update_study_card_schedule(b.id, "Q1?", 9_999_999_999, 6.0, 2.6, 3).unwrap();
        assert_eq!(updated.reps, 3);
        assert_eq!(updated.interval_d, 6.0);
        assert!(db.list_due_cards(b.id, 1000).unwrap().is_empty());
        assert!(db.update_study_card_schedule(b.id, "missing", 0, 0.0, 2.5, 0).is_err());
        // Weak-topic misses accumulate; bulk save keeps the max (never erases).
        assert_eq!(db.record_topic_miss(b.id, "Bio").unwrap().misses, 1);
        assert_eq!(db.record_topic_miss(b.id, "Bio").unwrap().misses, 2);
        db.save_study_topics(b.id, &[StudyTopicInput { topic: "Bio".into(), misses: 1 }]).unwrap();
        assert_eq!(db.list_study_topics(b.id).unwrap()[0].misses, 2);
        db.save_study_topics(b.id, &[StudyTopicInput { topic: "Bio".into(), misses: 5 }]).unwrap();
        assert_eq!(db.list_study_topics(b.id).unwrap()[0].misses, 5);
        // Permanent board delete cascades cards + topics away.
        db.delete_board(b.id).unwrap();
        assert!(db.list_study_cards(b.id).unwrap().is_empty());
        assert!(db.list_study_topics(b.id).unwrap().is_empty());
    }

    #[test]
    fn migrates_v6_db_adds_study_tables() {
        let path = std::env::temp_dir().join(format!("whiteboard-test-{}-v6study.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("db-wal"));
        let _ = std::fs::remove_file(path.with_extension("db-shm"));
        let board_id;
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(
                r#"
                CREATE TABLE boards (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL,
                    created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
                    updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
                    tags TEXT NOT NULL DEFAULT '[]', deleted_at INTEGER
                );
                CREATE TABLE canvas_snapshots (
                    board_id INTEGER PRIMARY KEY, json TEXT NOT NULL,
                    updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
                );
                CREATE TABLE notes (
                    board_id INTEGER PRIMARY KEY, content TEXT NOT NULL DEFAULT '',
                    updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
                );
                CREATE VIRTUAL TABLE search_fts USING fts5(
                    board_id UNINDEXED, board_name, note_text, tokenize='porter'
                );
                CREATE TABLE board_history (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, board_id INTEGER NOT NULL,
                    canvas_json TEXT NOT NULL DEFAULT '', note_text TEXT NOT NULL DEFAULT '',
                    label TEXT NOT NULL DEFAULT 'auto',
                    canvas_z BLOB, note_z BLOB, canvas_len INTEGER, note_len INTEGER
                );
                CREATE TABLE images (
                    hash TEXT PRIMARY KEY, mime TEXT NOT NULL, data BLOB NOT NULL,
                    created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
                );
                CREATE TABLE board_links (
                    source_id INTEGER NOT NULL, target_id INTEGER,
                    raw_name TEXT NOT NULL, PRIMARY KEY (source_id, raw_name)
                );
                CREATE TABLE chat_conversations (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, board_id INTEGER NOT NULL,
                    title TEXT NOT NULL DEFAULT 'New chat', mode TEXT NOT NULL DEFAULT 'do',
                    skill_id TEXT, apply_mode TEXT NOT NULL DEFAULT 'ask',
                    summary TEXT, summary_upto_msg_id INTEGER,
                    created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
                    updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
                );
                CREATE TABLE chat_messages (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id INTEGER NOT NULL,
                    role TEXT NOT NULL, content TEXT NOT NULL DEFAULT '',
                    meta_json TEXT, badge TEXT,
                    created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
                );
                CREATE TABLE ink_transcriptions (
                    group_hash TEXT PRIMARY KEY, board_id INTEGER NOT NULL,
                    strokes_hash TEXT NOT NULL, text TEXT NOT NULL, latex TEXT,
                    confidence REAL, corrected_text TEXT,
                    created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
                    updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
                );
                PRAGMA user_version = 6;
                "#,
            )
            .unwrap();
            conn.execute("INSERT INTO boards (name) VALUES ('V6Board')", []).unwrap();
            board_id = conn.last_insert_rowid();
            conn.execute(
                "INSERT INTO notes (board_id, content) VALUES (?1, 'keep me')",
                params![board_id],
            )
            .unwrap();
        }
        let db = Db::new(path.clone()).unwrap();
        let conn = db.conn.lock().unwrap();
        let v: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, SCHEMA_VERSION, "v6 db migrated through v7 to current schema");
        drop(conn);
        let n = db.save_study_cards(board_id, &[study_input("Q?", "T", 0)]).unwrap();
        assert_eq!(n, 1);
        assert_eq!(db.list_study_cards(board_id).unwrap().len(), 1);
        db.delete_board(board_id).unwrap();
        let _ = std::fs::remove_file(&path);
    }
}
