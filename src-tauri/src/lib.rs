mod db;
mod enc;
mod gguf;
mod hardware;
mod hf;
mod llm_sidecar;
mod model_manager;
mod model_store;
mod settings;

use db::Db;
use llm_sidecar::{emit_status, free_port, random_token, Sidecar};
use serde::Serialize;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, RunEvent};

type SharedSidecar = Arc<Mutex<Sidecar>>;

/// Lockable DB handle (#18): `db` is None while the encrypted database is
/// locked (before unlock at startup). When encryption is enabled the DB
/// runs in memory (`in_memory`): the decrypted bytes are never written to
/// disk, so a crash cannot leave plaintext behind — the encrypted file is
/// rewritten on clean exit and at most every PERSIST_INTERVAL_SECS after
/// successful commands. `passphrase` is held only in memory; never persisted.
struct DbState {
    db: Option<Db>,
    passphrase: Option<String>,
    in_memory: bool,
    dir: Option<std::path::PathBuf>,
    last_persist: Option<std::time::Instant>,
}
type SharedDb = Arc<Mutex<DbState>>;

const LOCKED_ERROR: &str = "database is locked: enter your encryption passphrase to unlock";
const PERSIST_INTERVAL_SECS: u64 = 30;

fn with_db<T>(state: &SharedDb, f: impl FnOnce(&Db) -> Result<T, String>) -> Result<T, String> {
    let mut guard = state.lock().map_err(|e| e.to_string())?;
    let result = match &guard.db {
        Some(db) => f(db),
        None => Err(LOCKED_ERROR.to_string()),
    };
    // Encrypted in-memory DB: periodically persist the encrypted file so a
    // crash loses at most ~PERSIST_INTERVAL_SECS of work (never plaintext).
    if result.is_ok() && guard.passphrase.is_some() && guard.in_memory {
        let due = guard
            .last_persist
            .is_none_or(|t| t.elapsed() >= std::time::Duration::from_secs(PERSIST_INTERVAL_SECS));
        if due
            && let Some(dir) = guard.dir.clone()
            && let Err(e) = persist_encrypted(&mut guard, &dir)
        {
            eprintln!("whiteboard: encrypted DB persist failed: {e}");
        }
    }
    result
}

fn db_paths(dir: &std::path::Path) -> (std::path::PathBuf, std::path::PathBuf) {
    let plain = dir.join("whiteboard.db");
    let encrypted = dir.join("whiteboard.db.enc");
    (plain, encrypted)
}

/// Remove every plaintext database artefact (main file, WAL sidecars, temps).
fn remove_plain_files(dir: &std::path::Path) {
    for name in [
        "whiteboard.db",
        "whiteboard.db-wal",
        "whiteboard.db-shm",
        "whiteboard.db-journal",
        "whiteboard.db.tmp",
        "whiteboard.db.enc.tmp",
        "whiteboard.db.enc.bak.tmp",
    ] {
        let _ = std::fs::remove_file(dir.join(name));
    }
}

/// Encrypt `bytes` to `whiteboard.db.enc` atomically: write the new
/// ciphertext to a temp file (fsynced), rotate the previous `.enc` to
/// `.enc.bak` (also via temp + rename), then rename the temp over `.enc`.
/// A crash at any point leaves either the old or the new copy intact —
/// never a torn file — and the previous copy survives as `.enc.bak`.
fn write_encrypted_db(
    dir: &std::path::Path,
    passphrase: &str,
    salt: &[u8],
    bytes: &[u8],
) -> Result<(), String> {
    use std::io::Write;
    let cipher = enc::encrypt_bytes(passphrase, salt, bytes)?;
    let enc_path = dir.join("whiteboard.db.enc");
    let tmp = dir.join("whiteboard.db.enc.tmp");
    {
        let mut f = std::fs::File::create(&tmp).map_err(|e| e.to_string())?;
        f.write_all(&cipher).map_err(|e| e.to_string())?;
        f.sync_all().map_err(|e| e.to_string())?;
    }
    if enc_path.is_file() {
        let bak_tmp = dir.join("whiteboard.db.enc.bak.tmp");
        std::fs::copy(&enc_path, &bak_tmp).map_err(|e| e.to_string())?;
        if let Ok(f) = std::fs::OpenOptions::new().write(true).open(&bak_tmp) {
            let _ = f.sync_all();
        }
        std::fs::rename(&bak_tmp, dir.join("whiteboard.db.enc.bak")).map_err(|e| e.to_string())?;
    }
    std::fs::rename(&tmp, &enc_path).map_err(|e| e.to_string())
}

/// The encrypted DB file to unlock from: the live copy, or its `.bak`
/// rotation if a crash removed the live copy mid-swap.
fn encrypted_db_path(dir: &std::path::Path) -> Option<std::path::PathBuf> {
    let (_plain, encrypted) = db_paths(dir);
    if encrypted.is_file() {
        Some(encrypted)
    } else {
        let bak = dir.join("whiteboard.db.enc.bak");
        bak.is_file().then_some(bak)
    }
}

/// Serialize the in-memory/file DB and write it encrypted. No-op without a
/// passphrase or stored salt. Caller must hold the state lock (guard).
fn persist_encrypted(guard: &mut DbState, dir: &std::path::Path) -> Result<(), String> {
    let (Some(passphrase), Some(db)) = (&guard.passphrase, &guard.db) else {
        return Ok(());
    };
    let settings = settings::load(dir);
    let Some(salt_hex) = &settings.enc_salt else {
        return Ok(());
    };
    let salt = enc::from_hex(salt_hex)?;
    let _ = db.checkpoint();
    let bytes = db.serialize_to_vec()?;
    write_encrypted_db(dir, passphrase, &salt, &bytes)?;
    guard.last_persist = Some(std::time::Instant::now());
    Ok(())
}

/// On clean exit with encryption enabled: persist the DB encrypted and
/// make sure no plaintext copy remains. With the in-memory design the
/// plaintext bytes never touched disk; stray legacy plaintext files are
/// removed. Best-effort: failures are logged.
fn encrypt_db_on_exit(app: &AppHandle) {
    let Some(state) = app.try_state::<SharedDb>() else { return };
    let Ok(mut guard) = state.lock() else { return };
    if guard.passphrase.is_none() {
        return;
    }
    let Some(dir) = guard.dir.clone().or_else(|| resolve_data_dir(app).ok()) else {
        return;
    };
    if let Err(e) = persist_encrypted(&mut guard, &dir) {
        eprintln!("whiteboard: database encryption at exit failed: {e}");
        return;
    }
    remove_plain_files(&dir);
    eprintln!("whiteboard: database encrypted at exit");
}

#[derive(Serialize, Clone)]
struct DownloadProgress {
    id: String,
    downloaded: u64,
    total: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    speed_bps: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    eta_secs: Option<f64>,
}

impl DownloadProgress {
    fn plain(id: String, downloaded: u64, total: u64) -> Self {
        Self { id, downloaded, total, speed_bps: None, eta_secs: None }
    }
}

fn app_data(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    app.path().app_data_dir().map_err(|e| e.to_string())
}

/// Effective data dir (#27): a custom `data_dir` from the settings file in
/// the default app-data dir wins; otherwise the default dir itself. Saving
/// settings mirrors the file into the default dir so this pointer survives.
fn resolve_data_dir(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    let default_dir = app_data(app)?;
    let pointer = settings::load(&default_dir);
    Ok(match pointer.data_dir {
        Some(d) if !d.trim().is_empty() => std::path::PathBuf::from(d),
        _ => default_dir,
    })
}

fn active_spec(settings: &settings::Settings) -> &'static model_manager::ModelSpec {
    model_manager::active_spec(&settings.active_model)
}

/// A model resolved for spawn: registry entry when present (the norm after
/// migration), compile-time catalog spec as fallback.
struct ResolvedModel {
    id: String,
    vision: bool,
    main: std::path::PathBuf,
    mmproj: Option<std::path::PathBuf>,
    main_sha256: Option<String>,
    entry: Option<model_store::ModelEntry>,
}

fn resolve_model(dir: &std::path::Path, settings: &settings::Settings) -> ResolvedModel {
    let reg = model_store::load_or_migrate(dir);
    if let Some(entry) = reg.get(&settings.active_model).cloned() {
        let main_file = entry.main_file().cloned();
        let main = main_file
            .as_ref()
            .map(|f| model_store::file_abs(dir, f))
            .unwrap_or_else(|| dir.join("models"));
        // Per-model mmproj override wins; otherwise the registered mmproj
        // file when present at its recorded size (presence-only when 0).
        let mmproj = match &entry.settings.mmproj_path {
            Some(p) if !p.trim().is_empty() => {
                let pp = std::path::PathBuf::from(p);
                let abs = if pp.is_absolute() { pp } else { dir.join("models").join(pp) };
                abs.is_file().then_some(abs)
            }
            _ => entry.mmproj_file().and_then(|f| {
                let abs = model_store::file_abs(dir, f);
                let ok = std::fs::metadata(&abs)
                    .map(|m| f.size == 0 || m.len() == f.size)
                    .unwrap_or(false);
                ok.then_some(abs)
            }),
        };
        return ResolvedModel {
            id: entry.id.clone(),
            vision: entry.capabilities.vision,
            main,
            mmproj,
            main_sha256: main_file.and_then(|f| f.sha256),
            entry: Some(entry),
        };
    }
    let spec = active_spec(settings);
    ResolvedModel {
        id: spec.id.to_string(),
        vision: spec.vision,
        main: model_manager::file_path(dir, spec.main_file()),
        mmproj: model_manager::mmproj_path(dir, spec),
        main_sha256: Some(spec.main_file().sha256.to_string()),
        entry: None,
    }
}

/// Global settings with per-model ngl/threads/ctx overrides applied.
fn effective_settings(global: &settings::Settings, entry: Option<&model_store::ModelEntry>) -> settings::Settings {
    let mut s = global.clone();
    if let Some(e) = entry {
        if let Some(v) = e.settings.ngl { s.ngl = v; }
        if let Some(v) = e.settings.threads { s.threads = v; }
        if let Some(v) = e.settings.ctx { s.ctx = v; }
    }
    s
}

fn spawn_opts_for(entry: Option<&model_store::ModelEntry>) -> llm_sidecar::SpawnOpts {
    let Some(e) = entry else { return llm_sidecar::SpawnOpts::default() };
    let ms = &e.settings;
    llm_sidecar::SpawnOpts {
        flash_attn: ms.flash_attn.clone(),
        temperature: ms.temperature,
        top_p: ms.top_p,
        top_k: ms.top_k,
        min_p: ms.min_p,
        presence_penalty: ms.presence_penalty,
        thinking: ms.thinking.clone(),
        reasoning_budget: ms.reasoning_budget,
    }
}

/// Record a failed sidecar start in managed state (placeholder when none
/// exists yet, otherwise patch port/token so llm_info stays answerable).
fn sidecar_failed(app: &AppHandle, port: u16, token: String) {
    if app.try_state::<SharedSidecar>().is_none() {
        app.manage(Arc::new(Mutex::new(llm_sidecar::placeholder(port, token))) as SharedSidecar);
    } else if let Some(state) = app.try_state::<SharedSidecar>()
        && let Ok(mut g) = state.lock()
    {
        g.port = port;
        g.token = token;
    }
}

/// (Re)spawn the sidecar with the given settings, replacing any running
/// child. Non-transactional path used at startup and by plain settings
/// saves; model SWITCHING goes through `switch_model_transactional`.
fn restart_sidecar(app: &AppHandle, settings: &settings::Settings) -> Result<(), String> {
    let dir = resolve_data_dir(app)?;
    let resolved = resolve_model(&dir, settings);
    let model = resolved.main.clone();
    let mmproj = resolved.mmproj.clone();
    let port = free_port();
    let token = random_token();
    // Verify the model before spawning (cached by size+mtime, so this is
    // free after the first check in this process). On mismatch, do not
    // start the sidecar; the UI offers a re-download.
    if model.is_file() {
        if let Some(expected) = &resolved.main_sha256 {
            match model_manager::verify_model(&model, expected) {
                Ok(true) => {}
                Ok(false) => {
                    let msg = "The downloaded model failed its SHA-256 integrity check and was not started. Delete and re-download it in Settings → AI models.";
                    emit_status(app, "missing-model", port, Some(msg.to_string()));
                    sidecar_failed(app, port, token);
                    return Err("model-sha-mismatch".to_string());
                }
                Err(e) => eprintln!("whiteboard: model verification skipped ({e})"),
            }
        }
        // GGUF compatibility gate (Stage 1): fork-only quants / MTP drafts
        // are rejected with a plain reason BEFORE any launch attempt.
        let verdict = gguf::check_compatible(&model);
        if !verdict.compatible {
            emit_status(app, "error", port, Some(verdict.reason.clone()));
            sidecar_failed(app, port, token);
            return Err(verdict.reason);
        }
    }
    // kill existing child before replacing so ports/GPU memory are freed
    if let Some(state) = app.try_state::<SharedSidecar>() {
        state.lock().map_err(|e| e.to_string())?.kill_child();
    }
    let eff = effective_settings(settings, resolved.entry.as_ref());
    let opts = spawn_opts_for(resolved.entry.as_ref());
    match llm_sidecar::spawn(app.clone(), port, token.clone(), model, mmproj, &eff, opts) {
        Ok(sc) => {
            if let Some(state) = app.try_state::<SharedSidecar>() {
                *state.lock().map_err(|e| e.to_string())? = sc;
            } else {
                app.manage(Arc::new(Mutex::new(sc)) as SharedSidecar);
            }
            Ok(())
        }
        Err(e) => {
            let state_name = if e.starts_with("model-not-downloaded") { "missing-model" } else { "error" };
            emit_status(app, state_name, port, Some(e.clone()));
            sidecar_failed(app, port, token);
            Err(e)
        }
    }
}

/// Pure preflight for a model switch (Stage 7): resolve the entry's main file, require it present, verify SHA-256 when recorded, and require GGUF compatibility with the bundled engine.
/// Returns the model path to spawn; anything failing here must leave the running sidecar untouched.
fn preflight_switch(dir: &std::path::Path, entry: &model_store::ModelEntry) -> Result<std::path::PathBuf, String> {
    let main_file = entry.main_file().cloned().ok_or("model entry has no files")?;
    let model = model_store::file_abs(dir, &main_file);
    if !model.is_file() {
        return Err("model-not-downloaded: download this model first, then switch to it.".to_string());
    }
    if let Some(expected) = &main_file.sha256
        && !model_manager::verify_model(&model, expected).unwrap_or(false)
    {
        return Err("The downloaded model failed its SHA-256 integrity check, so it was not started. Delete and re-download it.".to_string());
    }
    let verdict = gguf::check_compatible(&model);
    if !verdict.compatible {
        return Err(verdict.reason);
    }
    Ok(model)
}

/// Transactional model switch (Stage 1): verify the candidate (GGUF compat
/// + SHA when known), spawn it on a fresh port, wait until healthy — only
///   then commit `active_model` and swap it in. Any failure leaves the
///   previous model, settings, and running sidecar untouched.
fn switch_model_transactional(app: &AppHandle, id: &str) -> Result<settings::Settings, String> {
    let dir = resolve_data_dir(app)?;
    let entry = model_store::load_or_migrate(&dir)
        .get(id)
        .cloned()
        .ok_or_else(|| format!("unknown model id: {id}"))?;
    let model = preflight_switch(&dir, &entry)?;

    let global = settings::load(&dir);
    let eff = effective_settings(&global, Some(&entry));
    let opts = spawn_opts_for(Some(&entry));
    let mmproj = match &entry.settings.mmproj_path {
        Some(p) if !p.trim().is_empty() => {
            let pp = std::path::PathBuf::from(p);
            let abs = if pp.is_absolute() { pp } else { dir.join("models").join(pp) };
            abs.is_file().then_some(abs)
        }
        _ => entry.mmproj_file().and_then(|f| {
            let abs = model_store::file_abs(&dir, f);
            (f.size == 0 || std::fs::metadata(&abs).map(|m| m.len() == f.size).unwrap_or(false))
                .then_some(abs)
        }),
    };

    let port = free_port();
    let token = random_token();
    let candidate = llm_sidecar::spawn(app.clone(), port, token.clone(), model, mmproj, &eff, opts)
        .map_err(|e| format!("New model failed to start ({e}). Your previous model is still active."))?;
    if let Err(e) = llm_sidecar::wait_until_healthy(port, &candidate.child, 180) {
        candidate.kill_child();
        return Err(format!("New model failed to become ready ({e}). Your previous model is still active."));
    }

    // Commit: persist active_model (global fields unchanged), then swap.
    let mut persisted = global.clone();
    persisted.active_model = id.to_string();
    settings::save(&dir, &persisted)?;
    if let Ok(default_dir) = app_data(app)
        && default_dir != dir
    {
        let _ = settings::save(&default_dir, &persisted);
    }
    // Capture the candidate pid before the swap (the old Sidecar's Drop
    // removes the shared pidfile; rewrite it for the candidate after).
    let pid_path = candidate.pid_path.clone();
    let pid = candidate.child.lock().ok().and_then(|g| g.as_ref().map(|c| c.id()));
    if let Some(state) = app.try_state::<SharedSidecar>() {
        *state.lock().map_err(|e| e.to_string())? = candidate;
    } else {
        app.manage(Arc::new(Mutex::new(candidate)) as SharedSidecar);
    }
    if let (Some(p), Some(pid)) = (pid_path, pid) {
        let _ = std::fs::write(&p, pid.to_string());
    }

    // Record last-used on the registry entry.
    let mut reg = model_store::load_or_migrate(&dir);
    if let Some(e) = reg.get_mut(id) {
        e.last_used = Some(model_store::now_iso());
    }
    let _ = model_store::save(&dir, &reg);
    Ok(persisted)
}

#[tauri::command]
fn list_boards(state: tauri::State<'_, SharedDb>) -> Result<Vec<db::Board>, String> { with_db(&state, |d| d.list_boards()) }
#[tauri::command]
fn create_board(state: tauri::State<'_, SharedDb>, name: String) -> Result<db::Board, String> { with_db(&state, |d| d.create_board(&name)) }
#[tauri::command]
fn rename_board(state: tauri::State<'_, SharedDb>, id: i64, name: String) -> Result<(), String> { with_db(&state, |d| d.rename_board(id, &name)) }
#[tauri::command]
fn delete_board(state: tauri::State<'_, SharedDb>, id: i64) -> Result<(), String> { with_db(&state, |d| d.delete_board(id)) }
#[tauri::command]
fn trash_board(state: tauri::State<'_, SharedDb>, id: i64) -> Result<(), String> { with_db(&state, |d| d.trash_board(id)) }
#[tauri::command]
fn restore_board(state: tauri::State<'_, SharedDb>, id: i64) -> Result<(), String> { with_db(&state, |d| d.restore_board(id)) }
#[tauri::command]
fn list_trash(state: tauri::State<'_, SharedDb>) -> Result<Vec<db::Board>, String> { with_db(&state, |d| d.list_trash()) }
#[tauri::command]
fn set_board_tags(state: tauri::State<'_, SharedDb>, id: i64, tags: Vec<String>) -> Result<Vec<String>, String> { with_db(&state, |d| d.set_board_tags(id, &tags)) }
#[tauri::command]
fn list_note_texts(state: tauri::State<'_, SharedDb>) -> Result<Vec<db::NoteText>, String> { with_db(&state, |d| d.list_note_texts()) }
#[tauri::command]
fn board_links(state: tauri::State<'_, SharedDb>, board_id: i64) -> Result<db::BoardLinks, String> { with_db(&state, |d| d.links_for_board(board_id)) }
#[tauri::command]
fn resolve_wikilink(state: tauri::State<'_, SharedDb>, source_id: i64, raw_name: String) -> Result<Option<i64>, String> { with_db(&state, |d| d.resolve_wikilink(source_id, &raw_name)) }

// --- AI chat (v5, Stage 2) ---
#[tauri::command]
fn list_conversations(state: tauri::State<'_, SharedDb>, board_id: i64) -> Result<Vec<db::ChatConversation>, String> { with_db(&state, |d| d.list_conversations(board_id)) }
#[tauri::command]
fn create_conversation(state: tauri::State<'_, SharedDb>, board_id: i64, title: String, mode: String, skill_id: Option<String>, apply_mode: String) -> Result<db::ChatConversation, String> {
    with_db(&state, |d| d.create_conversation(board_id, &title, &mode, skill_id.as_deref(), &apply_mode))
}
#[tauri::command]
fn get_messages(state: tauri::State<'_, SharedDb>, conversation_id: i64) -> Result<Vec<db::ChatMessage>, String> { with_db(&state, |d| d.get_messages(conversation_id)) }
#[tauri::command]
fn append_message(state: tauri::State<'_, SharedDb>, conversation_id: i64, role: String, content: String, meta_json: Option<String>, badge: Option<String>) -> Result<db::ChatMessage, String> {
    if !matches!(role.as_str(), "user" | "assistant" | "system" | "tool") {
        return Err("invalid chat role".into());
    }
    with_db(&state, |d| d.append_message(conversation_id, &role, &content, meta_json.as_deref(), badge.as_deref()))
}
#[tauri::command]
fn update_conversation(state: tauri::State<'_, SharedDb>, id: i64, title: String, mode: String, skill_id: Option<String>, apply_mode: String) -> Result<db::ChatConversation, String> {
    with_db(&state, |d| d.update_conversation(id, &title, &mode, skill_id.as_deref(), &apply_mode))
}
#[tauri::command]
fn set_conversation_summary(state: tauri::State<'_, SharedDb>, id: i64, summary: Option<String>, summary_upto_msg_id: Option<i64>) -> Result<(), String> {
    with_db(&state, |d| d.set_conversation_summary(id, summary.as_deref(), summary_upto_msg_id))
}
#[tauri::command]
fn update_message_meta(state: tauri::State<'_, SharedDb>, message_id: i64, meta_json: Option<String>, badge: Option<String>) -> Result<db::ChatMessage, String> {
    with_db(&state, |d| d.update_message_meta(message_id, meta_json.as_deref(), badge.as_deref()))
}
#[tauri::command]
fn clear_conversation_history(state: tauri::State<'_, SharedDb>, id: i64) -> Result<(), String> { with_db(&state, |d| d.clear_conversation_history(id)) }
// --- Handwriting transcriptions (v6, Stage 3) ---
#[tauri::command]
fn get_ink_transcriptions(state: tauri::State<'_, SharedDb>, board_id: i64) -> Result<Vec<db::InkTranscription>, String> { with_db(&state, |d| d.list_ink_transcriptions(board_id)) }
#[tauri::command]
fn save_ink_transcription(state: tauri::State<'_, SharedDb>, group_hash: String, board_id: i64, strokes_hash: String, text: String, latex: Option<String>, confidence: Option<f64>) -> Result<db::InkTranscription, String> {
    with_db(&state, |d| d.save_ink_transcription(&group_hash, board_id, &strokes_hash, &text, latex.as_deref(), confidence))
}
#[tauri::command]
fn correct_ink_transcription(state: tauri::State<'_, SharedDb>, group_hash: String, corrected_text: String) -> Result<db::InkTranscription, String> {
    with_db(&state, |d| d.correct_ink_transcription(&group_hash, &corrected_text))
}
// --- Study cards (v7, Stage 6) ---
#[tauri::command]
fn get_study_cards(state: tauri::State<'_, SharedDb>, board_id: i64) -> Result<Vec<db::StudyCard>, String> { with_db(&state, |d| d.list_study_cards(board_id)) }
#[tauri::command]
fn get_due_cards(state: tauri::State<'_, SharedDb>, board_id: i64, now_ts: i64) -> Result<Vec<db::StudyCard>, String> { with_db(&state, |d| d.list_due_cards(board_id, now_ts)) }
#[tauri::command]
fn save_study_cards(state: tauri::State<'_, SharedDb>, board_id: i64, cards: Vec<db::StudyCardInput>) -> Result<i64, String> { with_db(&state, |d| d.save_study_cards(board_id, &cards)) }
#[tauri::command]
fn update_study_card_schedule(state: tauri::State<'_, SharedDb>, board_id: i64, front: String, due_at: i64, interval_d: f64, ease: f64, reps: i64) -> Result<db::StudyCard, String> {
    with_db(&state, |d| d.update_study_card_schedule(board_id, &front, due_at, interval_d, ease, reps))
}
#[tauri::command]
fn get_study_topics(state: tauri::State<'_, SharedDb>, board_id: i64) -> Result<Vec<db::StudyTopic>, String> { with_db(&state, |d| d.list_study_topics(board_id)) }
#[tauri::command]
fn save_study_topics(state: tauri::State<'_, SharedDb>, board_id: i64, topics: Vec<db::StudyTopicInput>) -> Result<(), String> { with_db(&state, |d| d.save_study_topics(board_id, &topics)) }
#[tauri::command]
fn record_topic_miss(state: tauri::State<'_, SharedDb>, board_id: i64, topic: String) -> Result<db::StudyTopic, String> { with_db(&state, |d| d.record_topic_miss(board_id, &topic)) }
#[tauri::command]
fn delete_conversation(state: tauri::State<'_, SharedDb>, id: i64) -> Result<(), String> { with_db(&state, |d| d.delete_conversation(id)) }
#[tauri::command]
fn create_snapshot(state: tauri::State<'_, SharedDb>, board_id: i64, label: String) -> Result<i64, String> { with_db(&state, |d| d.snapshot_board(board_id, &label)) }
#[tauri::command]
fn list_history(state: tauri::State<'_, SharedDb>, board_id: i64) -> Result<Vec<db::HistoryEntry>, String> { with_db(&state, |d| d.list_history(board_id)) }
#[tauri::command]
fn get_history(state: tauri::State<'_, SharedDb>, id: i64) -> Result<db::HistorySnapshot, String> { with_db(&state, |d| d.get_history(id)) }
#[tauri::command]
fn restore_history(state: tauri::State<'_, SharedDb>, id: i64) -> Result<i64, String> { with_db(&state, |d| d.restore_history(id)) }
#[tauri::command]
fn history_stats(state: tauri::State<'_, SharedDb>) -> Result<db::HistoryStats, String> { with_db(&state, |d| d.history_stats()) }
#[tauri::command]
fn prune_history(state: tauri::State<'_, SharedDb>) -> Result<db::PruneResult, String> { with_db(&state, |d| d.prune_history()) }
#[tauri::command]
fn get_canvas(state: tauri::State<'_, SharedDb>, board_id: i64) -> Result<Option<String>, String> { with_db(&state, |d| d.get_canvas(board_id)) }
#[tauri::command]
fn save_canvas(state: tauri::State<'_, SharedDb>, board_id: i64, json: String) -> Result<(), String> { with_db(&state, |d| d.save_canvas(board_id, &json)) }
#[tauri::command]
fn get_note(state: tauri::State<'_, SharedDb>, board_id: i64) -> Result<String, String> { with_db(&state, |d| d.get_note(board_id)) }
#[tauri::command]
fn save_note(state: tauri::State<'_, SharedDb>, board_id: i64, content: String) -> Result<(), String> { with_db(&state, |d| d.save_note(board_id, &content)) }
#[tauri::command]
fn search(state: tauri::State<'_, SharedDb>, query: String) -> Result<Vec<db::SearchHit>, String> { with_db(&state, |d| d.search(&query)) }

#[tauri::command]
fn db_locked(state: tauri::State<'_, SharedDb>) -> bool {
    state.lock().map(|g| g.db.is_none()).unwrap_or(false)
}

#[tauri::command]
fn unlock_database(app: AppHandle, passphrase: String) -> Result<(), String> {
    let dir = resolve_data_dir(&app)?;
    let Some(encrypted) = encrypted_db_path(&dir) else {
        return Err("no encrypted database found".into());
    };
    let cipher = std::fs::read(&encrypted).map_err(|e| e.to_string())?;
    let plain_bytes = enc::decrypt_bytes(&passphrase, &cipher)?;
    // Decrypted DB lives only in RAM from here on; the .enc file stays as
    // the on-disk copy until the next persist/exit overwrites it.
    let db = Db::new_in_memory_from_bytes(plain_bytes)?;
    remove_plain_files(&dir);
    let state = app.state::<SharedDb>();
    let mut guard = state.lock().map_err(|e| e.to_string())?;
    guard.db = Some(db);
    guard.passphrase = Some(passphrase);
    guard.in_memory = true;
    guard.dir = Some(dir);
    guard.last_persist = Some(std::time::Instant::now());
    Ok(())
}

fn persist_settings_both(app: &AppHandle, settings: &settings::Settings) -> Result<(), String> {
    let dir = resolve_data_dir(app)?;
    settings::save(&dir, settings)?;
    if let Ok(default_dir) = app_data(app)
        && default_dir != dir
    {
        let _ = settings::save(&default_dir, settings);
    }
    Ok(())
}

#[tauri::command]
fn set_encryption(app: AppHandle, passphrase: String, state: tauri::State<'_, SharedDb>) -> Result<settings::Settings, String> {
    if passphrase.chars().count() < 8 {
        return Err("passphrase must be at least 8 characters".into());
    }
    let dir = resolve_data_dir(&app)?;
    let mut guard = state.lock().map_err(|e| e.to_string())?;
    if guard.db.is_none() {
        return Err("unlock the database before changing encryption settings".into());
    }
    let salt = enc::random_salt()?;
    let verifier = enc::verifier_hex(&passphrase, &salt);
    // 1) Write the encrypted copy from the live DB first (no data-loss window).
    let bytes = {
        let db = guard.db.as_ref().unwrap();
        let _ = db.checkpoint();
        db.serialize_to_vec()?
    };
    write_encrypted_db(&dir, &passphrase, &salt, &bytes)?;
    // 2) Persist salt/verifier settings.
    let mut current = settings::load(&dir);
    current.enc_salt = Some(enc::to_hex(&salt));
    current.enc_verifier = Some(verifier);
    persist_settings_both(&app, &current)?;
    // 3) Move the live DB to memory-only and delete plaintext files.
    if !guard.in_memory {
        guard.db = Some(Db::new_in_memory_from_bytes(bytes)?);
        guard.in_memory = true;
        remove_plain_files(&dir);
    }
    guard.passphrase = Some(passphrase);
    guard.dir = Some(dir);
    guard.last_persist = Some(std::time::Instant::now());
    Ok(current)
}

#[tauri::command]
fn disable_encryption(app: AppHandle, passphrase: String, state: tauri::State<'_, SharedDb>) -> Result<settings::Settings, String> {
    let dir = resolve_data_dir(&app)?;
    let (_plain, encrypted) = db_paths(&dir);
    let mut guard = state.lock().map_err(|e| e.to_string())?;
    if guard.db.is_none() && encrypted_db_path(&dir).is_some() {
        return Err("unlock the database before changing encryption settings".into());
    }
    // Disabling encryption requires the current passphrase (#18): prove
    // knowledge against the stored verifier (or, failing that, the
    // passphrase this session unlocked with) before touching any files.
    let stored = settings::load(&dir);
    let encryption_enabled = stored.enc_verifier.is_some() || guard.passphrase.is_some();
    if encryption_enabled {
        let ok = match (&stored.enc_salt, &stored.enc_verifier) {
            (Some(salt_hex), Some(verifier)) => enc::verify_passphrase(&passphrase, salt_hex, verifier),
            _ => match &guard.passphrase {
                Some(current) => {
                    !passphrase.is_empty()
                        && enc::constant_time_eq(passphrase.as_bytes(), current.as_bytes())
                }
                None => false,
            },
        };
        if !ok {
            return Err("incorrect passphrase — encryption is still enabled".into());
        }
    }
    if let Some(db) = &guard.db {
        // Write the plaintext DB back out (consciously unencrypting).
        let bytes = db.serialize_to_vec()?;
        let tmp = dir.join("whiteboard.db.tmp");
        std::fs::write(&tmp, &bytes).map_err(|e| e.to_string())?;
        let (plain, _) = db_paths(&dir);
        std::fs::rename(&tmp, &plain).map_err(|e| e.to_string())?;
        if guard.in_memory {
            guard.db = Some(Db::new(plain)?);
            guard.in_memory = false;
        }
        let _ = std::fs::remove_file(&encrypted);
        let _ = std::fs::remove_file(dir.join("whiteboard.db.enc.bak"));
    }
    let mut current = settings::load(&dir);
    current.enc_salt = None;
    current.enc_verifier = None;
    persist_settings_both(&app, &current)?;
    guard.passphrase = None;
    guard.last_persist = None;
    Ok(current)
}

#[tauri::command]
fn restart_llm(app: AppHandle) -> Result<(), String> {
    let s = settings::load(&resolve_data_dir(&app)?);
    restart_sidecar(&app, &s)
}

#[tauri::command]
fn llm_info(app: AppHandle, state: tauri::State<'_, SharedSidecar>) -> Result<(u16, String, String, bool), String> {
    let sc = state.lock().map_err(|e| e.to_string())?;
    // Active-model capability comes from the registry resolution (valid even
    // when the sidecar is down): id + whether image input is supported.
    let dir = resolve_data_dir(&app)?;
    let settings = settings::load(&dir);
    let resolved = resolve_model(&dir, &settings);
    Ok((sc.port, sc.token.clone(), resolved.id, resolved.vision))
}

#[tauri::command]
fn get_settings(app: AppHandle) -> Result<settings::Settings, String> {
    Ok(settings::load(&resolve_data_dir(&app)?))
}

#[derive(Serialize)]
struct SaveSettingsResult {
    settings: settings::Settings,
    /// Set when the new settings were persisted but the sidecar restart
    /// failed (details also shown in the status pill).
    restart_error: Option<String>,
}

#[tauri::command]
fn save_settings(app: AppHandle, settings: settings::Settings) -> Result<SaveSettingsResult, String> {
    let dir = resolve_data_dir(&app)?;
    let reg = model_store::load_or_migrate(&dir);
    let mut settings = settings.clamp_with(|id| {
        model_manager::spec(id).is_some() || reg.get(id).is_some()
    });
    // Ordinary saves must not silently clear encryption (#18): carry over
    // stored enc fields when the client did not send them.
    if settings.enc_verifier.is_none() {
        let stored = settings::load(&dir);
        if stored.enc_verifier.is_some() {
            settings.enc_salt = stored.enc_salt;
            settings.enc_verifier = stored.enc_verifier;
        }
    }
    settings::save(&dir, &settings)?;
    // Mirror into the default dir so resolve_data_dir finds a new
    // data_dir pointer on the next launch (#27).
    if let Ok(default_dir) = app_data(&app)
        && default_dir != dir
    {
        let _ = settings::save(&default_dir, &settings);
    }
    let restart_error = restart_sidecar(&app, &settings).err();
    Ok(SaveSettingsResult { settings, restart_error })
}

/// Persist only the theme (sidebar cycle button). Unlike `save_settings`
/// this never restarts the sidecar, so cycling the theme does not reload
/// the model. Stored settings are loaded wholesale, so encryption fields
/// and every other setting are preserved untouched.
#[tauri::command]
fn set_theme(app: AppHandle, theme: String) -> Result<String, String> {
    let dir = resolve_data_dir(&app)?;
    let mut settings = settings::load(&dir);
    settings.theme = settings::normalized_theme(&theme);
    settings::save(&dir, &settings)?;
    if let Ok(default_dir) = app_data(&app)
        && default_dir != dir
    {
        let _ = settings::save(&default_dir, &settings);
    }
    Ok(settings.theme)
}

#[tauri::command]
async fn download_model(app: AppHandle, id: String) -> Result<(), String> {
    let spec = model_manager::spec(&id).ok_or_else(|| format!("unknown model id: {id}"))?;
    let dir = resolve_data_dir(&app)?;
    let app2 = app.clone();
    let last_emit = Arc::new(Mutex::new(std::time::Instant::now()));
    let pid = id.clone();
    tauri::async_runtime::spawn_blocking(move || {
        model_manager::download_spec(dir.clone(), spec, |downloaded, total| {
            let should = last_emit.lock().map(|mut t| {
                if t.elapsed() >= std::time::Duration::from_millis(200) {
                    *t = std::time::Instant::now();
                    true
                } else {
                    false
                }
            }).unwrap_or(false);
            if should {
                let _ = app2.emit("model:download-progress", DownloadProgress::plain(pid.clone(), downloaded, total));
            }
        })
    })
    .await
    .map_err(|e| e.to_string())??;
    let _ = app.emit("model:download-progress", DownloadProgress::plain(id.clone(), 1, 1));
    // Start/refresh the sidecar when the downloaded model is the active one.
    let s = settings::load(&resolve_data_dir(&app)?);
    if s.active_model == id
        && let Err(e) = restart_sidecar(&app, &s) {
        eprintln!("whiteboard: sidecar start after model download failed: {e}");
    }
    Ok(())
}

#[derive(Serialize)]
struct ModelListItem {
    id: String,
    name: String,
    description: String,
    vision: bool,
    downloaded: bool,
    active: bool,
    size_bytes: u64,
    part_bytes: u64,
    // Stage 1 registry extensions (old fields above stay for compatibility).
    source_type: String,
    source_repo: Option<String>,
    license: Option<String>,
    ctx: Option<u64>,
    quant: Option<String>,
    reasoning: bool,
    disk_bytes: u64,
    /// Absolute path of the main model file (for reveal-in-folder).
    path: String,
    last_used: Option<String>,
    last_test: Option<model_store::TestResult>,
    compat: Option<bool>,
    compat_reason: Option<String>,
    settings: model_store::ModelSettings,
    files: Vec<RegListFile>,
}

#[derive(Serialize)]
struct RegListFile {
    name: String,
    role: String,
    size: u64,
}

#[tauri::command]
fn list_models(app: AppHandle) -> Result<Vec<ModelListItem>, String> {
    let dir = resolve_data_dir(&app)?;
    let settings = settings::load(&dir);
    let reg = model_store::load_or_migrate(&dir);
    Ok(reg
        .models
        .iter()
        .map(|e| {
            let downloaded = model_store::entry_downloaded(&dir, e);
            let part_bytes: u64 = e.files.iter().map(|f| model_manager::part_len_in(&dir, &f.path)).sum();
            let main_path = e
                .main_file()
                .map(|f| model_store::file_abs(&dir, f))
                .unwrap_or_else(|| dir.join("models"));
            let (quant, compat, compat_reason) = if main_path.is_file() {
                match gguf::parse_gguf(&main_path) {
                    Ok(info) => {
                        let verdict = gguf::check_compatible(&main_path);
                        (Some(info.quant_label), Some(verdict.compatible), Some(verdict.reason))
                    }
                    Err(err) => (None, Some(false), Some(err)),
                }
            } else {
                (None, None, None)
            };
            ModelListItem {
                id: e.id.clone(),
                name: e.name.clone(),
                description: e.description.clone(),
                vision: e.capabilities.vision,
                downloaded,
                active: settings.active_model == e.id,
                size_bytes: e.total_bytes(),
                part_bytes,
                source_type: e.source.kind.clone(),
                source_repo: e.source.repo.clone(),
                license: e.license.clone(),
                ctx: e.ctx,
                quant,
                reasoning: e.capabilities.reasoning,
                disk_bytes: model_store::entry_disk_bytes(&dir, e),
                path: main_path.display().to_string(),
                last_used: e.last_used.clone(),
                last_test: e.last_test.clone(),
                compat,
                compat_reason,
                settings: e.settings.clone(),
                files: e
                    .files
                    .iter()
                    .map(|f| RegListFile { name: f.path.clone(), role: f.role.clone(), size: f.size })
                    .collect(),
            }
        })
        .collect())
}

#[tauri::command]
fn delete_model(app: AppHandle, id: String) -> Result<(), String> {
    let dir = resolve_data_dir(&app)?;
    let settings = settings::load(&dir);
    if settings.active_model == id {
        return Err("This is the active model — switch to another model first, then delete it.".to_string());
    }
    let mut reg = model_store::load_or_migrate(&dir);
    let Some(entry) = reg.get(&id).cloned() else {
        return Err(format!("unknown model id: {id}"));
    };
    for f in &entry.files {
        let _ = std::fs::remove_file(model_store::file_abs(&dir, f));
        let _ = std::fs::remove_file(model_manager::part_path_in(&dir, &f.path));
    }
    if !entry.is_catalog() {
        reg.models.retain(|m| m.id != id);
        model_store::save(&dir, &reg)?;
    }
    Ok(())
}

#[tauri::command]
async fn set_active_model(app: AppHandle, id: String) -> Result<SaveSettingsResult, String> {
    let app2 = app.clone();
    let persisted = tauri::async_runtime::spawn_blocking(move || switch_model_transactional(&app2, &id))
        .await
        .map_err(|e| e.to_string())??;
    Ok(SaveSettingsResult { settings: persisted, restart_error: None })
}

#[tauri::command]
fn rename_model(app: AppHandle, id: String, name: String) -> Result<(), String> {
    let dir = resolve_data_dir(&app)?;
    let name = name.trim().to_string();
    if name.is_empty() {
        return Err("name cannot be empty".into());
    }
    let mut reg = model_store::load_or_migrate(&dir);
    let entry = reg.get_mut(&id).ok_or_else(|| format!("unknown model id: {id}"))?;
    entry.name = name;
    model_store::save(&dir, &reg)
}

#[tauri::command]
fn update_model_settings(app: AppHandle, id: String, new_settings: model_store::ModelSettings) -> Result<(), String> {
    let dir = resolve_data_dir(&app)?;
    let mut reg = model_store::load_or_migrate(&dir);
    {
        let entry = reg.get_mut(&id).ok_or_else(|| format!("unknown model id: {id}"))?;
        entry.settings = new_settings;
    }
    model_store::save(&dir, &reg)?;
    // Applied on next load; reload now when this is the active model.
    let s = settings::load(&dir);
    if s.active_model == id {
        restart_sidecar(&app, &s)?;
    }
    Ok(())
}

#[tauri::command]
fn get_hardware() -> hardware::HardwareSnapshot {
    hardware::snapshot()
}

/// Measured ngl/ctx/threads recommendation for one registered model.
#[tauri::command]
fn recommended_defaults(app: AppHandle, id: String) -> Result<hardware::RecommendedDefaults, String> {
    let dir = resolve_data_dir(&app)?;
    let reg = model_store::load_or_migrate(&dir);
    let entry = reg.get(&id).ok_or_else(|| format!("unknown model id: {id}"))?;
    let model_bytes = entry.main_file().map(|f| f.size).unwrap_or(0);
    let mmproj_bytes = entry.mmproj_file().map(|f| f.size).unwrap_or(0);
    Ok(hardware::recommend_defaults(model_bytes, mmproj_bytes, &hardware::snapshot()))
}

#[tauri::command]
fn cancel_download() {
    model_manager::cancel_download();
}

#[tauri::command]
fn set_hf_token(token: String) -> Result<(), String> {
    hf::set_hf_token(&token)
}

#[tauri::command]
fn has_hf_token() -> bool {
    hf::has_hf_token()
}

#[tauri::command]
fn clear_hf_token() -> Result<(), String> {
    hf::clear_hf_token()
}

#[tauri::command]
async fn hf_search(query: String) -> Result<Vec<hf::HfSearchHit>, String> {
    tauri::async_runtime::spawn_blocking(move || hf::search(&query))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn hf_repo_files(repo: String) -> Result<hf::HfRepo, String> {
    tauri::async_runtime::spawn_blocking(move || hf::repo_files(&repo))
        .await
        .map_err(|e| e.to_string())?
}

#[derive(serde::Deserialize)]
struct HfPackFile {
    name: String,
    size: u64,
    sha256: Option<String>,
}

/// Download a user-chosen HF pack (one model file + optional mmproj),
/// register it, and verify GGUF compatibility. Progress reuses the
/// `model:download-progress` event (with speed/ETA); cancellable.
#[tauri::command]
async fn hf_download_pack(
    app: AppHandle,
    repo: String,
    name: String,
    license: Option<String>,
    files: Vec<HfPackFile>,
) -> Result<String, String> {
    let app2 = app.clone();
    tauri::async_runtime::spawn_blocking(move || download_hf_pack_blocking(&app2, repo, name, license, files))
        .await
        .map_err(|e| e.to_string())?
}

fn download_hf_pack_blocking(
    app: &AppHandle,
    repo: String,
    name: String,
    license: Option<String>,
    files: Vec<HfPackFile>,
) -> Result<String, String> {
    if files.is_empty() {
        return Err("no files chosen".into());
    }
    let dir = resolve_data_dir(app)?;
    let models_dir = model_manager::models_dir(&dir);
    std::fs::create_dir_all(&models_dir).map_err(|e| e.to_string())?;
    let needed: u64 = files.iter().map(|f| f.size).sum::<u64>().saturating_add(500_000_000);
    model_manager::check_free_space_for(&models_dir, needed)?;

    let mut reg = model_store::load_or_migrate(&dir);
    let stem = repo.rsplit('/').next().unwrap_or("model").to_string();
    let id = model_store::unique_id(&reg, &format!("{}-{}", stem, name));
    let reg_files: Vec<model_store::RegFile> = files
        .iter()
        .map(|f| model_store::RegFile {
            path: f.name.clone(),
            role: if f.name.to_lowercase().contains("mmproj") { "mmproj".into() } else { "model".into() },
            size: f.size,
            sha256: f.sha256.clone(),
            url: Some(hf::resolve_url(&repo, &f.name)),
        })
        .collect();
    let has_mmproj = reg_files.iter().any(|f| f.role == "mmproj");
    let entry = model_store::ModelEntry {
        id: id.clone(),
        name: if name.trim().is_empty() { repo.clone() } else { name.clone() },
        description: format!("Downloaded from Hugging Face ({repo})."),
        source: model_store::RegSource { kind: "hf".into(), repo: Some(repo.clone()), url: None },
        files: reg_files,
        license,
        ctx: None,
        capabilities: model_store::Capabilities { vision: has_mmproj, reasoning: false, tool_calling: false },
        settings: model_store::ModelSettings::default(),
        last_used: None,
        last_test: None,
    };
    reg.models.push(entry);
    model_store::save(&dir, &reg)?;

    model_manager::reset_cancel();
    let token = hf::get_hf_token();
    let total_all: u64 = files.iter().map(|f| f.size).sum();
    let last_emit = Arc::new(Mutex::new(std::time::Instant::now()));
    let last_bytes = Arc::new(Mutex::new(0u64));
    let pid = id.clone();
    let app3 = app.clone();
    let mut base: u64 = 0;
    let mut computed_shas: Vec<(String, String)> = Vec::new();
    for f in &files {
        let job = model_manager::DownloadJobFile {
            url: hf::resolve_url(&repo, &f.name),
            file: f.name.clone(),
            bytes: f.size,
            sha256: f.sha256.clone(),
        };
        let base0 = base;
        let le = last_emit.clone();
        let lb = last_bytes.clone();
        let pid2 = pid.clone();
        let app4 = app3.clone();
        let result = model_manager::download_one(&dir, &job, token.as_deref(), &model_manager::DOWNLOAD_CANCEL, base0, total_all, &|downloaded, total| {
            let (should, speed) = {
                let mut t = le.lock().unwrap();
                let mut b = lb.lock().unwrap();
                let dt = t.elapsed().as_secs_f64();
                let db = downloaded.saturating_sub(*b) as f64;
                let sp = if dt > 0.05 { Some(db / dt) } else { None };
                if t.elapsed() >= std::time::Duration::from_millis(200) {
                    *t = std::time::Instant::now();
                    *b = downloaded;
                    (true, sp)
                } else {
                    (false, sp)
                }
            };
            if should {
                let eta = speed.and_then(|sp| if sp > 0.0 { Some((total.saturating_sub(downloaded) as f64) / sp) } else { None });
                let _ = app4.emit("model:download-progress", DownloadProgress {
                    id: pid2.clone(),
                    downloaded,
                    total,
                    speed_bps: speed,
                    eta_secs: eta,
                });
            }
        });
        match result {
            Ok(sha) => {
                if f.sha256.is_none() {
                    computed_shas.push((f.name.clone(), sha));
                }
            }
            Err(e) => {
                // Persist any computed SHAs, keep the entry (resumable).
                if !computed_shas.is_empty() {
                    let mut reg = model_store::load_or_migrate(&dir);
                    if let Some(entry) = reg.get_mut(&id) {
                        for (fname, sha) in &computed_shas {
                            if let Some(rf) = entry.files.iter_mut().find(|rf| &rf.path == fname) {
                                rf.sha256 = Some(sha.clone());
                            }
                        }
                    }
                    let _ = model_store::save(&dir, &reg);
                }
                let _ = app.emit("model:download-progress", DownloadProgress::plain(id.clone(), 1, 1));
                if e == "cancelled" {
                    return Err("Download cancelled. The partial file is kept — download again to resume.".to_string());
                }
                return Err(e);
            }
        }
        base += f.size;
    }
    // Record computed SHAs + compat verdict.
    {
        let mut reg = model_store::load_or_migrate(&dir);
        if let Some(entry) = reg.get_mut(&id) {
            for (fname, sha) in &computed_shas {
                if let Some(rf) = entry.files.iter_mut().find(|rf| &rf.path == fname) {
                    rf.sha256 = Some(sha.clone());
                }
            }
            if let Some(mf) = entry.main_file().cloned() {
                let main_path = model_store::file_abs(&dir, &mf);
                let verdict = gguf::check_compatible(&main_path);
                if !verdict.compatible {
                    entry.last_test = Some(model_store::TestResult {
                        status: "incompatible".into(),
                        detail: verdict.reason.clone(),
                        at: model_store::now_iso(),
                    });
                    let _ = model_store::save(&dir, &reg);
                    return Err(verdict.reason);
                }
                if let Ok(info) = gguf::parse_gguf(&main_path) {
                    entry.ctx = info.context_length;
                }
            }
        }
        model_store::save(&dir, &reg)?;
    }
    let _ = app.emit("model:download-progress", DownloadProgress::plain(id.clone(), 1, 1));
    Ok(id)
}

/// Copy a user-picked local GGUF (+ optional mmproj) into `models/` and
/// register it. Compatibility is checked BEFORE copying.
#[tauri::command]
async fn import_local_model(app: AppHandle, model_path: String, mmproj_path: Option<String>) -> Result<String, String> {
    let dir = resolve_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || import_local_blocking(model_path, mmproj_path, dir))
        .await
        .map_err(|e| e.to_string())?
}

fn import_local_blocking(
    model_path: String,
    mmproj_path: Option<String>,
    dir: std::path::PathBuf,
) -> Result<String, String> {
    let src = std::path::PathBuf::from(&model_path);
    if !src.is_file() {
        return Err("model file not found".into());
    }
    let verdict = gguf::check_compatible(&src);
    if !verdict.compatible {
        return Err(verdict.reason);
    }
    let info = gguf::parse_gguf(&src).ok();
    let models_dir = model_manager::models_dir(&dir);
    std::fs::create_dir_all(&models_dir).map_err(|e| e.to_string())?;

    let copy_into = |srcp: &std::path::Path| -> Result<String, String> {
        let stem = srcp.file_stem().and_then(|s| s.to_str()).unwrap_or("model").to_string();
        let mut dest_name = format!("{}.gguf", model_store::slugify(&stem));
        // Hash-named safety: never clobber a different file at the same name.
        let mut n = 2;
        loop {
            let dest = models_dir.join(&dest_name);
            if !dest.exists() {
                break;
            }
            let same = std::fs::metadata(&dest).map(|m| m.len()).unwrap_or(0)
                == std::fs::metadata(srcp).map(|m| m.len()).unwrap_or(0)
                && model_manager::file_sha256(&dest).unwrap_or_default()
                    == model_manager::file_sha256(srcp).unwrap_or_default();
            if same {
                return Ok(dest_name);
            }
            dest_name = format!("{}-{}.gguf", model_store::slugify(&stem), n);
            n += 1;
            if n > 100 {
                return Err("too many files with the same name in the models folder".into());
            }
        }
        std::fs::copy(srcp, models_dir.join(&dest_name)).map_err(|e| e.to_string())?;
        Ok(dest_name)
    };

    let main_name = copy_into(&src)?;
    let main_sha = model_manager::file_sha256(&src)?;
    let main_size = std::fs::metadata(&src).map(|m| m.len()).unwrap_or(0);
    let mut files = vec![model_store::RegFile {
        path: main_name.clone(),
        role: "model".into(),
        size: main_size,
        sha256: Some(main_sha),
        url: None,
    }];
    let mut vision = false;
    if let Some(mp) = &mmproj_path
        && !mp.trim().is_empty()
    {
        let msrc = std::path::PathBuf::from(mp);
        if !msrc.is_file() {
            return Err("mmproj file not found".into());
        }
        let mname = copy_into(&msrc)?;
        let msha = model_manager::file_sha256(&msrc)?;
        let msize = std::fs::metadata(&msrc).map(|m| m.len()).unwrap_or(0);
        files.push(model_store::RegFile { path: mname, role: "mmproj".into(), size: msize, sha256: Some(msha), url: None });
        vision = true;
    }
    let stem = src.file_stem().and_then(|s| s.to_str()).unwrap_or("Imported model").to_string();
    let mut reg = model_store::load_or_migrate(&dir);
    let id = model_store::unique_id(&reg, &stem);
    reg.models.push(model_store::ModelEntry {
        id: id.clone(),
        name: stem,
        description: "Imported from a local file.".into(),
        source: model_store::RegSource { kind: "local".into(), repo: None, url: Some(model_path) },
        files,
        license: None,
        ctx: info.and_then(|i| i.context_length),
        capabilities: model_store::Capabilities { vision, reasoning: false, tool_calling: false },
        settings: model_store::ModelSettings::default(),
        last_used: None,
        last_test: None,
    });
    model_store::save(&dir, &reg)?;
    Ok(id)
}

const TINY_PNG_B64: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=";

fn coherence_chat(port: u16, token: &str, body: serde_json::Value) -> Result<String, String> {
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(240))
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client
        .post(format!("http://127.0.0.1:{port}/v1/chat/completions"))
        .bearer_auth(token)
        .json(&body)
        .send()
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status()));
    }
    let v: serde_json::Value = resp.json().map_err(|e| e.to_string())?;
    v.get("choices")
        .and_then(|c| c.get(0))
        .and_then(|c| c.get("message"))
        .and_then(|m| m.get("content"))
        .and_then(|c| c.as_str())
        .map(|s| s.to_string())
        .ok_or_else(|| "no content in response".to_string())
}

/// Coherence self-test (Stage 1) against the ACTIVE sidecar: factual probe,
/// strict-JSON probe, and a vision probe when the model supports images.
/// Result is recorded on the registry entry (`last_test`).
#[tauri::command]
async fn run_coherence_test(app: AppHandle, state: tauri::State<'_, SharedSidecar>) -> Result<model_store::TestResult, String> {
    let (port, token) = {
        let sc = state.lock().map_err(|e| e.to_string())?;
        (sc.port, sc.token.clone())
    };
    let dir = resolve_data_dir(&app)?;
    let settings = settings::load(&dir);
    let resolved = resolve_model(&dir, &settings);
    let vision = resolved.vision;
    let active_id = resolved.id.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let mut details: Vec<String> = Vec::new();
        let mut status = "ok";
        // 1) Factual.
        let factual = coherence_chat(port, &token, serde_json::json!({
            "model": "local",
            "messages": [{"role": "user", "content": "What is 17 + 25? Answer with just the number."}],
            "temperature": 0.7, "max_tokens": 1024
        }));
        match factual {
            Ok(text) if text.contains("42") => details.push(format!("factual ok ({})", text.trim().chars().take(40).collect::<String>())),
            Ok(text) => { status = "garbage output"; details.push(format!("factual probe answered {:?}, expected 42", text.trim().chars().take(80).collect::<String>())); }
            Err(e) => { status = "error"; details.push(format!("factual probe failed: {e}")); }
        }
        // 2) Strict JSON.
        if status == "ok" {
            let schema = serde_json::json!({"type":"object","properties":{"answer":{"type":"string"}},"required":["answer"],"additionalProperties":false});
            let js = coherence_chat(port, &token, serde_json::json!({
                "model": "local",
                "messages": [{"role": "user", "content": "Reply with JSON only: an object with one key \"answer\" containing the word ready."}],
                "temperature": 0.2, "max_tokens": 1024,
                "response_format": {"type": "json_schema", "json_schema": {"name": "probe", "schema": schema, "strict": true}}
            }));
            match js {
                Ok(text) => {
                    let ok = serde_json::from_str::<serde_json::Value>(&text)
                        .ok()
                        .and_then(|v| v.get("answer").and_then(|a| a.as_str()).map(|s| !s.trim().is_empty()))
                        .unwrap_or(false);
                    if ok {
                        details.push("strict-JSON ok".into());
                    } else {
                        status = "garbage output";
                        details.push(format!("strict-JSON probe not parseable: {:?}", text.trim().chars().take(80).collect::<String>()));
                    }
                }
                Err(e) => { status = "error"; details.push(format!("strict-JSON probe failed: {e}")); }
            }
        }
        // 3) Vision.
        if status == "ok" && vision {
            let img = format!("data:image/png;base64,{TINY_PNG_B64}");
            let vis = coherence_chat(port, &token, serde_json::json!({
                "model": "local",
                "messages": [{"role": "user", "content": [
                    {"type": "text", "text": "What colour is this image? Answer in one word."},
                    {"type": "image_url", "image_url": {"url": img}}
                ]}],
                "temperature": 0.4, "max_tokens": 1024
            }));
            match vis {
                Ok(text) if !text.trim().is_empty() => details.push(format!("vision ok ({})", text.trim().chars().take(40).collect::<String>())),
                Ok(_) => { status = "garbage output"; details.push("vision probe returned empty".into()); }
                Err(e) => { status = "error"; details.push(format!("vision probe failed: {e}")); }
            }
        }
        model_store::TestResult {
            status: status.to_string(),
            detail: details.join("; "),
            at: model_store::now_iso(),
        }
    })
    .await
    .map_err(|e| e.to_string())?;
    // Record on the entry.
    let mut reg = model_store::load_or_migrate(&dir);
    if let Some(entry) = reg.get_mut(&active_id) {
        entry.last_test = Some(result.clone());
    }
    let _ = model_store::save(&dir, &reg);
    Ok(result)
}

#[tauri::command]
fn model_exists(app: AppHandle) -> bool {
    match resolve_data_dir(&app) {
        Ok(dir) => {
            let s = settings::load(&dir);
            let resolved = resolve_model(&dir, &s);
            resolved.entry.as_ref().map(|e| model_store::entry_downloaded(&dir, e)).unwrap_or(false)
        }
        Err(_) => false,
    }
}

#[derive(Serialize)]
struct ModelInfo {
    path: String,
    exists: bool,
    /// Present AND passed the SHA-256 integrity check (cached by size+mtime).
    verified: bool,
    file: String,
    part_bytes: u64,
    id: String,
    vision: bool,
}

#[tauri::command]
fn model_info(app: AppHandle) -> Result<ModelInfo, String> {
    let dir = resolve_data_dir(&app)?;
    let s = settings::load(&dir);
    let resolved = resolve_model(&dir, &s);
    let exists = resolved
        .entry
        .as_ref()
        .map(|e| model_store::entry_downloaded(&dir, e))
        .unwrap_or(false);
    let verified = match (&resolved.main_sha256, exists) {
        (Some(expected), true) => model_manager::verify_model(&resolved.main, expected).unwrap_or(false),
        _ => exists,
    };
    let file = resolved
        .entry
        .as_ref()
        .and_then(|e| e.main_file())
        .map(|f| f.path.clone())
        .unwrap_or_else(|| resolved.main.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default());
    let part_bytes = model_manager::part_len_in(&dir, &file);
    Ok(ModelInfo {
        exists,
        verified,
        file,
        path: resolved.main.display().to_string(),
        part_bytes,
        id: resolved.id.clone(),
        vision: resolved.vision,
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init());
    // Updater plugin is compiled in only with `--features updater`
    // (docs/UPDATER.md); default builds have no update surface at all.
    #[cfg(feature = "updater")]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    let app = builder
        .setup(|app| {
            let handle = app.handle().clone();
            let dir = resolve_data_dir(&handle)?;
            let (plain, encrypted) = db_paths(&dir);
            // Encrypted DB present (#18): start locked; the UI prompts for
            // the passphrase and calls unlock_database before any board use.
            let initial = if encrypted.is_file() || dir.join("whiteboard.db.enc.bak").is_file() {
                DbState { db: None, passphrase: None, in_memory: false, dir: Some(dir.clone()), last_persist: None }
            } else {
                DbState { db: Some(Db::new(plain)?), passphrase: None, in_memory: false, dir: Some(dir.clone()), last_persist: None }
            };
            app.manage(Arc::new(Mutex::new(initial)) as SharedDb);
            // Reap a llama-server orphaned by a force-killed previous run (#19).
            llm_sidecar::cleanup_orphan(&handle, &dir);
            let s = settings::load(&dir);
            // Non-fatal: placeholder + status event if the sidecar binary
            // or model is missing, so the whiteboard itself always starts.
            if let Err(e) = restart_sidecar(&handle, &s) {
                eprintln!("whiteboard: llama sidecar unavailable: {e}");
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_boards, create_board, rename_board, delete_board,
            trash_board, restore_board, list_trash, set_board_tags, list_note_texts, board_links, resolve_wikilink,
            create_snapshot, list_history, get_history, restore_history, history_stats, prune_history,
            get_canvas, save_canvas, get_note, save_note, search,
            db_locked, unlock_database, set_encryption, disable_encryption, restart_llm,
            llm_info, download_model, model_exists, model_info, list_models, delete_model, set_active_model, get_settings, save_settings, set_theme,
            rename_model, update_model_settings, get_hardware, recommended_defaults, cancel_download,
            set_hf_token, has_hf_token, clear_hf_token, hf_search, hf_repo_files, hf_download_pack,
            import_local_model, run_coherence_test,
            list_conversations, create_conversation, get_messages, append_message,
            update_conversation, set_conversation_summary, update_message_meta,
            clear_conversation_history, delete_conversation,
            get_ink_transcriptions, save_ink_transcription, correct_ink_transcription,
            get_study_cards, get_due_cards, save_study_cards, update_study_card_schedule,
            get_study_topics, save_study_topics, record_topic_miss
        ])
        .build(tauri::generate_context!())
        .expect("error while running tauri application");
    app.run(|handle, event| {
        if matches!(event, RunEvent::ExitRequested { .. } | RunEvent::Exit) {
            encrypt_db_on_exit(handle);
            if let Some(state) = handle.try_state::<SharedSidecar>()
                && let Ok(sc) = state.lock()
            {
                sc.kill_child();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encrypted_db_write_rotates_previous_copy_to_bak() {
        let dir = std::env::temp_dir().join(format!("wb-enc-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let salt = enc::random_salt().unwrap();
        let enc_path = dir.join("whiteboard.db.enc");
        let bak_path = dir.join("whiteboard.db.enc.bak");

        write_encrypted_db(&dir, "correct horse battery", &salt, b"first-db-bytes").unwrap();
        assert!(enc_path.is_file());
        assert!(!bak_path.exists(), "no previous copy on first write");
        let first = std::fs::read(&enc_path).unwrap();
        assert_eq!(enc::decrypt_bytes("correct horse battery", &first).unwrap(), b"first-db-bytes");

        write_encrypted_db(&dir, "correct horse battery", &salt, b"second-db-bytes").unwrap();
        assert!(bak_path.is_file(), "previous copy kept as .bak after second write");
        let bak_bytes = std::fs::read(&bak_path).unwrap();
        assert_eq!(enc::decrypt_bytes("correct horse battery", &bak_bytes).unwrap(), b"first-db-bytes");
        let second = std::fs::read(&enc_path).unwrap();
        assert_eq!(enc::decrypt_bytes("correct horse battery", &second).unwrap(), b"second-db-bytes");
        assert!(!dir.join("whiteboard.db.enc.tmp").exists(), "temp file renamed away");

        assert_eq!(encrypted_db_path(&dir), Some(enc_path.clone()));
        std::fs::remove_file(&enc_path).unwrap();
        assert_eq!(encrypted_db_path(&dir), Some(bak_path), "missing live copy falls back to .bak");
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn preflight_entry(sha256: Option<String>) -> model_store::ModelEntry {
        model_store::ModelEntry {
            id: "test-model".to_string(),
            name: "Test".to_string(),
            description: String::new(),
            source: model_store::RegSource { kind: "local".to_string(), repo: None, url: None },
            files: vec![model_store::RegFile {
                path: "test.gguf".to_string(),
                role: "model".to_string(),
                size: 0,
                sha256,
                url: None,
            }],
            license: None,
            ctx: None,
            capabilities: Default::default(),
            settings: Default::default(),
            last_used: None,
            last_test: None,
        }
    }

    fn preflight_dir(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("wb-preflight-{}-{tag}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("models")).unwrap();
        dir
    }

    fn write_synth_gguf(dir: &std::path::Path) {
        use std::io::Write;
        let path = dir.join("models").join("test.gguf");
        let mut f = std::fs::File::create(&path).unwrap();
        f.write_all(b"GGUF").unwrap();
        f.write_all(&3u32.to_le_bytes()).unwrap();
        f.write_all(&1u64.to_le_bytes()).unwrap();
        f.write_all(&0u64.to_le_bytes()).unwrap();
        f.write_all(&1u64.to_le_bytes()).unwrap();
        f.write_all(b"a").unwrap();
        f.write_all(&0u32.to_le_bytes()).unwrap();
        f.write_all(&42u32.to_le_bytes()).unwrap();
        f.write_all(&0u64.to_le_bytes()).unwrap();
    }

    #[test]
    fn preflight_missing_file_is_model_not_downloaded() {
        let dir = preflight_dir("missing");
        let err = preflight_switch(&dir, &preflight_entry(None)).unwrap_err();
        assert!(err.starts_with("model-not-downloaded"), "err: {err}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn preflight_corrupt_gguf_is_rejected() {
        let dir = preflight_dir("corrupt");
        std::fs::write(dir.join("models").join("test.gguf"), b"NOPE not a gguf").unwrap();
        let err = preflight_switch(&dir, &preflight_entry(None)).unwrap_err();
        assert!(err.contains("GGUF"), "err: {err}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn preflight_wrong_sha_is_rejected() {
        let dir = preflight_dir("sha");
        write_synth_gguf(&dir);
        let wrong = "0".repeat(64);
        let err = preflight_switch(&dir, &preflight_entry(Some(wrong))).unwrap_err();
        assert!(err.contains("SHA-256"), "err: {err}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn preflight_valid_synthetic_gguf_passes() {
        let dir = preflight_dir("ok");
        write_synth_gguf(&dir);
        let model = preflight_switch(&dir, &preflight_entry(None)).unwrap();
        assert_eq!(model, dir.join("models").join("test.gguf"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
