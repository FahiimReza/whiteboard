mod db;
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

#[derive(Serialize, Clone)]
struct DownloadProgress {
    downloaded: u64,
    total: u64,
}

fn app_data(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    app.path().app_data_dir().map_err(|e| e.to_string())
}

fn model_file(dir: &std::path::Path) -> std::path::PathBuf {
    model_manager::model_path(dir.to_path_buf())
}

/// (Re)spawn the sidecar with the given settings, replacing any running
/// child. Returns Err (without killing a working sidecar if the new spawn
/// target is invalid is avoided by checking inputs first via spawn()).
fn restart_sidecar(app: &AppHandle, settings: &settings::Settings) -> Result<(), String> {
    let dir = app_data(app)?;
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
fn list_boards(state: tauri::State<'_, Db>) -> Result<Vec<db::Board>, String> { state.list_boards() }
#[tauri::command]
fn create_board(state: tauri::State<'_, Db>, name: String) -> Result<db::Board, String> { state.create_board(&name) }
#[tauri::command]
fn rename_board(state: tauri::State<'_, Db>, id: i64, name: String) -> Result<(), String> { state.rename_board(id, &name) }
#[tauri::command]
fn delete_board(state: tauri::State<'_, Db>, id: i64) -> Result<(), String> { state.delete_board(id) }
#[tauri::command]
fn get_canvas(state: tauri::State<'_, Db>, board_id: i64) -> Result<Option<String>, String> { state.get_canvas(board_id) }
#[tauri::command]
fn save_canvas(state: tauri::State<'_, Db>, board_id: i64, json: String) -> Result<(), String> { state.save_canvas(board_id, &json) }
#[tauri::command]
fn get_note(state: tauri::State<'_, Db>, board_id: i64) -> Result<String, String> { state.get_note(board_id) }
#[tauri::command]
fn save_note(state: tauri::State<'_, Db>, board_id: i64, content: String) -> Result<(), String> { state.save_note(board_id, &content) }
#[tauri::command]
fn search(state: tauri::State<'_, Db>, query: String) -> Result<Vec<(i64, String)>, String> { state.search(&query) }

#[tauri::command]
fn llm_info(state: tauri::State<'_, SharedSidecar>) -> Result<(u16, String), String> {
    let sc = state.lock().map_err(|e| e.to_string())?;
    Ok((sc.port, sc.token.clone()))
}

#[tauri::command]
fn get_settings(app: AppHandle) -> Result<settings::Settings, String> {
    Ok(settings::load(&app_data(&app)?))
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
    let settings = settings.clamped();
    let dir = app_data(&app)?;
    settings::save(&dir, &settings)?;
    let restart_error = restart_sidecar(&app, &settings).err();
    Ok(SaveSettingsResult { settings, restart_error })
}

#[tauri::command]
async fn download_model(app: AppHandle) -> Result<(), String> {
    let dir = app_data(&app)?;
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
    let s = settings::load(&app_data(&app)?);
    if let Err(e) = restart_sidecar(&app, &s) {
        eprintln!("whiteboard: sidecar start after model download failed: {e}");
    }
    Ok(())
}

#[tauri::command]
fn model_exists(app: AppHandle) -> bool {
    match app_data(&app) {
        Ok(dir) => model_manager::exists(dir),
        Err(_) => false,
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_shell::init())
        .setup(|app| {
            let handle = app.handle().clone();
            let dir = app_data(&handle)?;
            let db = Db::new(dir.join("whiteboard.db"))?;
            app.manage(db);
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
            get_canvas, save_canvas, get_note, save_note, search,
            llm_info, download_model, model_exists, get_settings, save_settings
        ])
        .build(tauri::generate_context!())
        .expect("error while running tauri application");
    app.run(|handle, event| {
        if matches!(event, RunEvent::ExitRequested { .. } | RunEvent::Exit)
            && let Some(state) = handle.try_state::<SharedSidecar>()
            && let Ok(sc) = state.lock()
        {
            sc.kill_child();
        }
    });
}
