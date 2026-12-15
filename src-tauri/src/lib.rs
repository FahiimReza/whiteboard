mod db;
mod enc;
mod hardware;
mod llm_sidecar;
mod model_manager;
mod settings;

use db::Db;
use llm_sidecar::{emit_status, free_port, random_token, Sidecar};
use serde::Serialize;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, RunEvent};

type SharedSidecar = Arc<Mutex<Sidecar>>;

/// Lockable DB handle (#18): `db` is None while the encrypted database is
/// locked (before unlock at startup). `passphrase` is held only in memory
/// so the file can be re-encrypted on clean exit; it is never persisted.
struct DbState {
    db: Option<Db>,
    passphrase: Option<String>,
}
type SharedDb = Arc<Mutex<DbState>>;

const LOCKED_ERROR: &str = "database is locked: enter your encryption passphrase to unlock";

fn with_db<T>(state: &SharedDb, f: impl FnOnce(&Db) -> Result<T, String>) -> Result<T, String> {
    let guard = state.lock().map_err(|e| e.to_string())?;
    match &guard.db {
        Some(db) => f(db),
        None => Err(LOCKED_ERROR.to_string()),
    }
}

fn db_paths(dir: &std::path::Path) -> (std::path::PathBuf, std::path::PathBuf) {
    let plain = dir.join("whiteboard.db");
    let encrypted = dir.join("whiteboard.db.enc");
    (plain, encrypted)
}

/// On clean exit with encryption enabled: checkpoint + close the DB,
/// encrypt the file to `.db.enc`, and delete the plaintext (+WAL/SHM).
/// Best-effort: any failure is logged and the plaintext is left in place
/// rather than risking data loss.
fn encrypt_db_on_exit(app: &AppHandle) {
    let Some(state) = app.try_state::<SharedDb>() else { return };
    let (passphrase, had_db) = {
        let Ok(mut guard) = state.lock() else { return };
        let had_db = guard.db.is_some();
        if had_db {
            if let Some(db) = &guard.db {
                let _ = db.checkpoint();
            }
            guard.db = None;
        }
        (guard.passphrase.clone(), had_db)
    };
    let Some(passphrase) = passphrase else { return };
    let Ok(dir) = resolve_data_dir(app) else { return };
    let settings = settings::load(&dir);
    let (Some(salt_hex), Some(_verifier)) = (&settings.enc_salt, &settings.enc_verifier) else {
        return;
    };
    let Ok(salt) = enc::from_hex(salt_hex) else { return };
    let (plain, encrypted) = db_paths(&dir);
    if !plain.is_file() {
        return;
    }
    match std::fs::read(&plain)
        .map_err(|e| e.to_string())
        .and_then(|bytes| enc::encrypt_bytes(&passphrase, &salt, &bytes))
    {
        Ok(cipher) => {
            let tmp = dir.join("whiteboard.db.enc.tmp");
            if std::fs::write(&tmp, cipher).is_ok() && std::fs::rename(&tmp, &encrypted).is_ok() {
                let _ = std::fs::remove_file(&plain);
                let _ = std::fs::remove_file(dir.join("whiteboard.db-wal"));
                let _ = std::fs::remove_file(dir.join("whiteboard.db-shm"));
                eprintln!("whiteboard: database encrypted at exit");
            } else {
                eprintln!("whiteboard: could not write encrypted database; plaintext left in place");
            }
        }
        Err(e) => eprintln!("whiteboard: database encryption failed ({e}); plaintext left in place"),
    }
    let _ = had_db;
}

#[derive(Serialize, Clone)]
struct DownloadProgress {
    downloaded: u64,
    total: u64,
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

fn model_file(dir: &std::path::Path) -> std::path::PathBuf {
    model_manager::model_path(dir.to_path_buf())
}

/// (Re)spawn the sidecar with the given settings, replacing any running
/// child. Returns Err (without killing a working sidecar if the new spawn
/// target is invalid is avoided by checking inputs first via spawn()).
fn restart_sidecar(app: &AppHandle, settings: &settings::Settings) -> Result<(), String> {
    let dir = resolve_data_dir(app)?;
    let model = model_file(&dir);
    let port = free_port();
    let token = random_token();
    // kill existing child before replacing so ports/GPU memory are freed
    if let Some(state) = app.try_state::<SharedSidecar>() {
        state.lock().map_err(|e| e.to_string())?.kill_child();
    }
    match llm_sidecar::spawn(app.clone(), port, token.clone(), model, settings) {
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
            if app.try_state::<SharedSidecar>().is_none() {
                app.manage(Arc::new(Mutex::new(llm_sidecar::placeholder(port, token))) as SharedSidecar);
            } else if let Some(state) = app.try_state::<SharedSidecar>()
                && let Ok(mut g) = state.lock()
            {
                g.port = port;
                g.token = token;
            }
            Err(e)
        }
    }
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
fn create_snapshot(state: tauri::State<'_, SharedDb>, board_id: i64, label: String) -> Result<i64, String> { with_db(&state, |d| d.snapshot_board(board_id, &label)) }
#[tauri::command]
fn list_history(state: tauri::State<'_, SharedDb>, board_id: i64) -> Result<Vec<db::HistoryEntry>, String> { with_db(&state, |d| d.list_history(board_id)) }
#[tauri::command]
fn get_history(state: tauri::State<'_, SharedDb>, id: i64) -> Result<db::HistorySnapshot, String> { with_db(&state, |d| d.get_history(id)) }
#[tauri::command]
fn restore_history(state: tauri::State<'_, SharedDb>, id: i64) -> Result<i64, String> { with_db(&state, |d| d.restore_history(id)) }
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
    let (plain, encrypted) = db_paths(&dir);
    if !encrypted.is_file() {
        return Err("no encrypted database found".into());
    }
    let cipher = std::fs::read(&encrypted).map_err(|e| e.to_string())?;
    let plain_bytes = enc::decrypt_bytes(&passphrase, &cipher)?;
    let tmp = dir.join("whiteboard.db.tmp");
    std::fs::write(&tmp, &plain_bytes).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &plain).map_err(|e| e.to_string())?;
    let _ = std::fs::remove_file(&encrypted);
    let db = Db::new(plain)?;
    let state = app.state::<SharedDb>();
    let mut guard = state.lock().map_err(|e| e.to_string())?;
    guard.db = Some(db);
    guard.passphrase = Some(passphrase);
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
    let salt = enc::random_salt()?;
    let verifier = enc::verifier_hex(&passphrase, &salt);
    let mut current = settings::load(&resolve_data_dir(&app)?);
    current.enc_salt = Some(enc::to_hex(&salt));
    current.enc_verifier = Some(verifier);
    persist_settings_both(&app, &current)?;
    state.lock().map_err(|e| e.to_string())?.passphrase = Some(passphrase);
    Ok(current)
}

#[tauri::command]
fn disable_encryption(app: AppHandle, state: tauri::State<'_, SharedDb>) -> Result<settings::Settings, String> {
    let mut current = settings::load(&resolve_data_dir(&app)?);
    current.enc_salt = None;
    current.enc_verifier = None;
    persist_settings_both(&app, &current)?;
    state.lock().map_err(|e| e.to_string())?.passphrase = None;
    Ok(current)
}

#[tauri::command]
fn restart_llm(app: AppHandle) -> Result<(), String> {
    let s = settings::load(&resolve_data_dir(&app)?);
    restart_sidecar(&app, &s)
}

#[tauri::command]
fn llm_info(state: tauri::State<'_, SharedSidecar>) -> Result<(u16, String), String> {
    let sc = state.lock().map_err(|e| e.to_string())?;
    Ok((sc.port, sc.token.clone()))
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
    let mut settings = settings.clamped();
    // Ordinary saves must not silently clear encryption (#18): carry over
    // stored enc fields when the client did not send them.
    if settings.enc_verifier.is_none() {
        let stored = settings::load(&resolve_data_dir(&app)?);
        if stored.enc_verifier.is_some() {
            settings.enc_salt = stored.enc_salt;
            settings.enc_verifier = stored.enc_verifier;
        }
    }
    let dir = resolve_data_dir(&app)?;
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

#[tauri::command]
async fn download_model(app: AppHandle) -> Result<(), String> {
    let dir = resolve_data_dir(&app)?;
    let app2 = app.clone();
    let last_emit = Arc::new(Mutex::new(std::time::Instant::now()));
    tauri::async_runtime::spawn_blocking(move || {
        model_manager::download(dir.clone(), |downloaded, total| {
            let should = last_emit.lock().map(|mut t| {
                if t.elapsed() >= std::time::Duration::from_millis(200) {
                    *t = std::time::Instant::now();
                    true
                } else {
                    false
                }
            }).unwrap_or(false);
            if should {
                let _ = app2.emit("model:download-progress", DownloadProgress { downloaded, total });
            }
        })
    })
    .await
    .map_err(|e| e.to_string())??;
    let _ = app.emit("model:download-progress", DownloadProgress { downloaded: 1, total: 1 });
    // Model is now present: start the sidecar with saved settings.
    let s = settings::load(&resolve_data_dir(&app)?);
    if let Err(e) = restart_sidecar(&app, &s) {
        eprintln!("whiteboard: sidecar start after model download failed: {e}");
    }
    Ok(())
}

#[tauri::command]
fn model_exists(app: AppHandle) -> bool {
    match resolve_data_dir(&app) {
        Ok(dir) => model_manager::exists(dir),
        Err(_) => false,
    }
}

#[derive(Serialize)]
struct ModelInfo {
    path: String,
    exists: bool,
    file: String,
}

#[tauri::command]
fn model_info(app: AppHandle) -> Result<ModelInfo, String> {
    let dir = resolve_data_dir(&app)?;
    let path = model_file(&dir);
    Ok(ModelInfo {
        exists: path.is_file(),
        file: model_manager::MODEL_FILE.to_string(),
        path: path.display().to_string(),
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_shell::init())
        .setup(|app| {
            let handle = app.handle().clone();
            let dir = resolve_data_dir(&handle)?;
            let (plain, encrypted) = db_paths(&dir);
            // Encrypted DB present (#18): start locked; the UI prompts for
            // the passphrase and calls unlock_database before any board use.
            let initial = if encrypted.is_file() {
                DbState { db: None, passphrase: None }
            } else {
                DbState { db: Some(Db::new(plain)?), passphrase: None }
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
            trash_board, restore_board, list_trash, set_board_tags, list_note_texts,
            create_snapshot, list_history, get_history, restore_history,
            get_canvas, save_canvas, get_note, save_note, search,
            db_locked, unlock_database, set_encryption, disable_encryption, restart_llm,
            llm_info, download_model, model_exists, model_info, get_settings, save_settings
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
