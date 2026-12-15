use serde::Serialize;
use sha2::{Digest, Sha256};
use std::process::{Child, Command};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};

use crate::settings::Settings;

#[derive(Serialize, Clone)]
pub struct LlmStatus {
    pub state: String,
    pub port: u16,
    pub tokens_per_sec: Option<f64>,
    pub message: Option<String>,
}

pub struct Sidecar {
    pub child: Mutex<Option<Child>>,
    pub port: u16,
    pub token: String,
}

impl Drop for Sidecar {
    fn drop(&mut self) {
        self.kill_child();
    }
}

impl Sidecar {
    pub fn kill_child(&self) {
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}

static TOKEN_COUNTER: AtomicU64 = AtomicU64::new(0);

pub fn random_token() -> String {
    // Preferred: OS CSPRNG. Fallback: SHA-256 of time+pid+counter.
    let mut buf = [0u8; 32];
    if getrandom::fill(&mut buf).is_ok() {
        return format!("{:x}", Sha256::digest(buf));
    }
    use std::time::{SystemTime, UNIX_EPOCH};
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let n = TOKEN_COUNTER.fetch_add(1, Ordering::SeqCst);
    format!("{:x}", Sha256::digest(format!("{}-{}-{}", nanos, std::process::id(), n)))
}

pub fn free_port() -> u16 {
    use std::net::TcpListener;
    TcpListener::bind("127.0.0.1:0")
        .ok()
        .and_then(|l| l.local_addr().ok())
        .map(|a| a.port())
        .unwrap_or(18080)
}

pub const SIDECAR_EXE: &str = "llama-server-x86_64-pc-windows-msvc.exe";

fn exe_candidates(app: &AppHandle) -> Vec<std::path::PathBuf> {
    // Tauri strips the target triple when copying externalBin files, so the
    // runtime name beside the app is `llama-server.exe`; in the project tree
    // (scripts/fetch-llama.ps1) it keeps the triple-suffixed name. Try both.
    let names = ["llama-server.exe", SIDECAR_EXE];
    let mut dirs: Vec<std::path::PathBuf> = Vec::new();
    // Prefer dirs where the backend DLLs are colocated with the exe
    // (scripts/fetch-llama.ps1 puts them in binaries/); a bare stripped
    // copy without DLLs fails with "no backends are loaded".
    dirs.push(std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("binaries"));
    if let Ok(dir) = app.path().resource_dir() {
        dirs.push(dir.join("binaries"));
        dirs.push(dir.clone());
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            dirs.push(dir.join("binaries"));
            dirs.push(dir.to_path_buf());
        }
    }
    let mut out = Vec::new();
    for d in dirs {
        for n in names {
            out.push(d.join(n));
        }
    }
    out
}

pub fn find_exe(app: &AppHandle) -> Option<std::path::PathBuf> {
    exe_candidates(app).into_iter().find(|p| {
        std::fs::metadata(p).map(|m| m.is_file() && m.len() > 0).unwrap_or(false)
    })
}

pub fn spawn(app: AppHandle, port: u16, token: String, model: std::path::PathBuf, settings: &Settings) -> Result<Sidecar, String> {
    if !model.is_file() {
        return Err(format!("model-not-downloaded:{}", model.display()));
    }
    let exe = find_exe(&app).ok_or_else(|| {
        "llama-server binary not found. Run scripts/fetch-llama.ps1 and restart the app.".to_string()
    })?;
    let exe_dir = exe.parent().map(|p| p.to_path_buf()).unwrap_or_default();
    let mut cmd = Command::new(&exe);
    cmd.args(["--host", "127.0.0.1", "--port", &port.to_string(), "--api-key", &token, "-m", &model.to_string_lossy(), "-c", &settings.ctx.to_string(), "--parallel", "1", "--jinja", "-ngl", &settings.ngl.to_string()]);
    if settings.threads > 0 {
        cmd.args(["--threads", &settings.threads.to_string()]);
    }
    if !exe_dir.as_os_str().is_empty() {
        cmd.current_dir(&exe_dir);
        let path = std::env::var_os("PATH").unwrap_or_default();
        // exe_dir first (bundled layout), then the project binaries dir
        // (dev layout where the stripped exe sits apart from its DLLs).
        let mut paths = vec![exe_dir.clone(), std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("binaries")];
        paths.extend(std::env::split_paths(&path));
        if let Ok(joined) = std::env::join_paths(paths) {
            cmd.env("PATH", joined);
        }
    }
    // Log sidecar output to <app-data>/llama-server.log for diagnosis;
    // fall back to null if the file can't be opened.
    let log_stdio = |append: bool| -> Option<std::process::Stdio> {
        let path = app.path().app_data_dir().ok()?.join("llama-server.log");
        let mut opts = std::fs::OpenOptions::new();
        opts.create(true).write(true);
        if append { opts.append(true); } else { opts.truncate(true); }
        let file = opts.open(path).ok()?;
        if append { file.try_clone().ok().map(std::process::Stdio::from) } else { Some(std::process::Stdio::from(file)) }
    };
    match (log_stdio(false), log_stdio(true)) {
        (Some(out), Some(err)) => { cmd.stdout(out).stderr(err); }
        _ => { cmd.stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()); }
    }
    cmd.stdin(std::process::Stdio::null());
    let child = cmd.spawn().map_err(|e| format!("failed to start llama-server: {e}"))?;
    let sc = Sidecar { child: Mutex::new(Some(child)), port, token };
    let app2 = app.clone();
    std::thread::spawn(move || {
        for _ in 0..120 {
            std::thread::sleep(std::time::Duration::from_secs(1));
            if let Ok(resp) = reqwest::blocking::get(format!("http://127.0.0.1:{port}/health")) {
                if resp.status().is_success() {
                    let _ = app2.emit("llm:status", LlmStatus { state: "ready".into(), port, tokens_per_sec: None, message: None });
                    return;
                }
            }
            let _ = app2.emit("llm:status", LlmStatus { state: "loading".into(), port, tokens_per_sec: None, message: None });
        }
        let _ = app2.emit("llm:status", LlmStatus { state: "error".into(), port, tokens_per_sec: None, message: Some("llama-server did not become healthy within 120s".into()) });
    });
    let _ = app.emit("llm:status", LlmStatus { state: "loading".into(), port, tokens_per_sec: None, message: None });
    Ok(sc)
}

pub fn placeholder(port: u16, token: String) -> Sidecar {
    Sidecar { child: Mutex::new(None), port, token }
}

pub fn emit_status(app: &AppHandle, state: &str, port: u16, message: Option<String>) {
    let _ = app.emit("llm:status", LlmStatus { state: state.to_string(), port, tokens_per_sec: None, message });
}
