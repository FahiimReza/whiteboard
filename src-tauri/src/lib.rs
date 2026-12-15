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
/// child. Returns Err (without killing a working sidecar if the new spawn
/// target is invalid is avoided by checking inputs first via spawn()).
fn restart_sidecar(app: &AppHandle, settings: &settings::Settings) -> Result<(), String> {
    let dir = resolve_data_dir(app)?;
    let spec = active_spec(settings);
    let model = model_manager::file_path(&dir, spec.main_file());
    let mmproj = model_manager::mmproj_path(&dir, spec);
    let port = free_port();
    let token = random_token();
    // Verify the model before spawning (cached by size+mtime, so this is
    // free after the first check in this process). On mismatch, do not
    // start the sidecar; the UI offers a re-download.
    if model.is_file() {
        match model_manager::verify_model(&model, spec.main_file().sha256) {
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
    // kill existing child before replacing so ports/GPU memory are freed
    if let Some(state) = app.try_state::<SharedSidecar>() {
        state.lock().map_err(|e| e.to_string())?.kill_child();
    }
    match llm_sidecar::spawn(app.clone(), port, token.clone(), model, mmproj, settings) {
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
    // Active-model capability comes from settings (valid even when the
    // sidecar is down): id + whether image input is supported.
    let settings = settings::load(&resolve_data_dir(&app)?);
    let spec = active_spec(&settings);
    Ok((sc.port, sc.token.clone(), spec.id.to_string(), spec.vision))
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
                let _ = app2.emit("model:download-progress", DownloadProgress { id: pid.clone(), downloaded, total });
            }
        })
    })
    .await
    .map_err(|e| e.to_string())??;
    let _ = app.emit("model:download-progress", DownloadProgress { id: id.clone(), downloaded: 1, total: 1 });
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
}

#[tauri::command]
fn list_models(app: AppHandle) -> Result<Vec<ModelListItem>, String> {
    let dir = resolve_data_dir(&app)?;
    let settings = settings::load(&dir);
    Ok(model_manager::MODELS
        .iter()
        .map(|m| ModelListItem {
            id: m.id.to_string(),
            name: m.name.to_string(),
            description: m.description.to_string(),
            vision: m.vision,
            downloaded: model_manager::spec_downloaded(&dir, m),
            active: settings.active_model == m.id,
            size_bytes: m.total_bytes(),
            part_bytes: m.files.iter().map(|f| model_manager::part_len_for(&dir, f)).sum(),
        })
        .collect())
}

#[tauri::command]
fn delete_model(app: AppHandle, id: String) -> Result<(), String> {
    let spec = model_manager::spec(&id).ok_or_else(|| format!("unknown model id: {id}"))?;
    let dir = resolve_data_dir(&app)?;
    model_manager::delete_spec_files(&dir, spec)
}

#[tauri::command]
fn set_active_model(app: AppHandle, id: String) -> Result<SaveSettingsResult, String> {
    if model_manager::spec(&id).is_none() {
        return Err(format!("unknown model id: {id}"));
    }
    let dir = resolve_data_dir(&app)?;
    let mut settings = settings::load(&dir);
    settings.active_model = id;
    settings::save(&dir, &settings)?;
    if let Ok(default_dir) = app_data(&app)
        && default_dir != dir
    {
        let _ = settings::save(&default_dir, &settings);
    }
    let restart_error = restart_sidecar(&app, &settings).err();
    Ok(SaveSettingsResult { settings, restart_error })
}

#[tauri::command]
fn model_exists(app: AppHandle) -> bool {
    match resolve_data_dir(&app) {
        Ok(dir) => {
            let s = settings::load(&dir);
            model_manager::spec_downloaded(&dir, active_spec(&s))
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
    let spec = active_spec(&s);
    let path = model_manager::file_path(&dir, spec.main_file());
    let exists = model_manager::spec_downloaded(&dir, spec);
    let verified = exists && model_manager::verify_model(&path, spec.main_file().sha256).unwrap_or(false);
    Ok(ModelInfo {
        exists,
        verified,
        file: spec.main_file().file.to_string(),
        path: path.display().to_string(),
        part_bytes: model_manager::part_len_for(&dir, spec.main_file()),
        id: spec.id.to_string(),
        vision: spec.vision,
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
            llm_info, download_model, model_exists, model_info, list_models, delete_model, set_active_model, get_settings, save_settings, set_theme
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
}
