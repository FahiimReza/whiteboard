use serde::Serialize;
use sha2::{Digest, Sha256};
use std::process::{Child, Command};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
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
    /// Arc so the watchdog thread can observe child exit/replacement.
    pub child: Arc<Mutex<Option<Child>>>,
    pub port: u16,
    pub token: String,
    /// PID file written at spawn so the next launch can reap an orphan
    /// left behind by a force-killed parent (#19).
    pub pid_path: Option<std::path::PathBuf>,
}

impl Drop for Sidecar {
    fn drop(&mut self) {
        self.kill_child();
    }
}

impl Sidecar {
    pub fn kill_child(&self) {
        if let Ok(mut guard) = self.child.lock()
            && let Some(mut child) = guard.take()
        {
            let _ = child.kill();
            let _ = child.wait();
        }
        if let Some(p) = &self.pid_path {
            let _ = std::fs::remove_file(p);
        }
    }
}

pub const PID_FILE: &str = "llama-server.pid";

pub fn parse_pid_file(content: &str) -> Option<u32> {
    content.trim().parse::<u32>().ok().filter(|p| *p > 0)
}

/// True when `tasklist` output for a PID names a llama-server process.
/// The name check prevents killing an unrelated process that reused a
/// stale PID after a crash.
pub fn is_llama_tasklist_output(output: &str) -> bool {
    let lower = output.to_lowercase();
    lower.contains("llama-server")
}

fn pid_is_llama(pid: u32) -> bool {
    #[cfg(windows)]
    {
        let out = Command::new("tasklist")
            .args(["/FI", &format!("PID eq {pid}"), "/NH"])
            .output();
        match out {
            Ok(o) => is_llama_tasklist_output(&String::from_utf8_lossy(&o.stdout)),
            Err(_) => false,
        }
    }
    #[cfg(not(windows))]
    {
        let out = Command::new("ps").args(["-p", &pid.to_string(), "-o", "comm="]).output();
        match out {
            Ok(o) => is_llama_tasklist_output(&String::from_utf8_lossy(&o.stdout)),
            Err(_) => false,
        }
    }
}

fn force_kill_pid(pid: u32) {
    #[cfg(windows)]
    {
        let _ = Command::new("taskkill").args(["/PID", &pid.to_string(), "/F"]).output();
    }
    #[cfg(not(windows))]
    {
        let _ = Command::new("kill").args([pid.to_string()]).output();
    }
}

/// Reap a sidecar orphaned by a force-killed previous run (#19). Checks
/// the PID files in the resolved data dir and the default app-data dir;
/// only kills PIDs that still belong to a llama-server process.
pub fn cleanup_orphan(app: &AppHandle, data_dir: &std::path::Path) {
    let mut candidates = vec![data_dir.join(PID_FILE)];
    if let Ok(default_dir) = app.path().app_data_dir() {
        let p = default_dir.join(PID_FILE);
        if !candidates.contains(&p) {
            candidates.push(p);
        }
    }
    for path in candidates {
        let Ok(content) = std::fs::read_to_string(&path) else { continue };
        if let Some(pid) = parse_pid_file(&content)
            && pid_is_llama(pid)
        {
            eprintln!("whiteboard: killing orphaned llama-server pid {pid}");
            force_kill_pid(pid);
        }
        let _ = std::fs::remove_file(path);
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
    if let Ok(exe) = std::env::current_exe()
        && let Some(dir) = exe.parent()
    {
        dirs.push(dir.join("binaries"));
        dirs.push(dir.to_path_buf());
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
    cmd.args(["--host", "127.0.0.1", "--port", &port.to_string(), "--api-key", &token, "-m", &model.to_string_lossy(), "-c", &settings.ctx.to_string(), "--parallel", "1", "--jinja", "--metrics", "-ngl", &settings.ngl.to_string()]);
    if settings.threads > 0 {
        cmd.args(["--threads", &settings.threads.to_string()]);
    }
    if !exe_dir.as_os_str().is_empty() {
        // llama.cpp scans the CURRENT directory for ggml backend DLLs, so
        // run from whichever dir actually contains them: beside the exe
        // (dev), or resources/ (NSIS/MSI installs put DLLs there while
        // the stub exe sits at the install root).
        let has_dlls = |d: &std::path::Path| d.join("ggml.dll").is_file();
        let mut dll_dir = exe_dir.clone();
        if !has_dlls(&dll_dir) {
            let mut options = vec![exe_dir.join("resources")];
            if let Ok(rd) = app.path().resource_dir() {
                options.push(rd.clone());
                options.push(rd.join("resources"));
                options.push(rd.join("binaries"));
            }
            options.push(std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("binaries"));
            if let Some(found) = options.iter().find(|d| has_dlls(d)) {
                dll_dir = found.clone();
            }
        }
        cmd.current_dir(&dll_dir);
        let path = std::env::var_os("PATH").unwrap_or_default();
        // PATH must cover every layout where the backend DLLs may live:
        // beside the exe (dev binaries/), in a resources/ subdir (NSIS/MSI
        // installs put DLLs there while the stub exe is at the root), and
        // Tauri's resource dir. The stub loads llama-server-impl.dll via
        // the normal DLL search, and ggml scans the impl's directory.
        let mut paths = vec![
            exe_dir.clone(),
            dll_dir.clone(),
            exe_dir.join("resources"),
            std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("binaries"),
        ];
        if let Ok(rd) = app.path().resource_dir() {
            paths.push(rd.clone());
            paths.push(rd.join("resources"));
            paths.push(rd.join("binaries"));
        }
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
    let pid_path = app.path().app_data_dir().ok().map(|d| d.join(PID_FILE));
    if let Some(p) = &pid_path {
        let _ = std::fs::write(p, child.id().to_string());
    }
    let sc = Sidecar { child: Arc::new(Mutex::new(Some(child))), port, token: token.clone(), pid_path };
    let app2 = app.clone();
    let child_ref = sc.child.clone();
    std::thread::spawn(move || watchdog(app2, child_ref, port, token));
    let _ = app.emit("llm:status", LlmStatus { state: "loading".into(), port, tokens_per_sec: None, message: None });
    Ok(sc)
}

/// Parse `llamacpp:predicted_tokens_seconds` gauge from /metrics output.
pub fn parse_predicted_tokens_seconds(metrics: &str) -> Option<f64> {
    metrics.lines().find_map(|l| {
        let v = l.strip_prefix("llamacpp:predicted_tokens_seconds ")?;
        v.trim().parse::<f64>().ok().filter(|n| *n > 0.0)
    })
}

enum ChildState {
    Alive,
    Exited(Option<i32>),
    Gone,
}

fn child_state(child: &Arc<Mutex<Option<Child>>>) -> ChildState {
    let mut guard = match child.lock() {
        Ok(g) => g,
        Err(_) => return ChildState::Gone,
    };
    match guard.as_mut() {
        None => ChildState::Gone,
        Some(ch) => match ch.try_wait() {
            Ok(Some(status)) => ChildState::Exited(status.code()),
            Ok(None) => ChildState::Alive,
            Err(_) => ChildState::Gone,
        },
    }
}

/// Polls health until ready (emitting loading/ready), then keeps watching:
/// reports generation tok/s from /metrics and errors if the child exits or
/// stops responding. Exits silently when the child slot is cleared
/// (kill/restart replaced this sidecar).
fn watchdog(app: AppHandle, child: Arc<Mutex<Option<Child>>>, port: u16, token: String) {
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(2))
        .build()
        .unwrap_or_else(|_| reqwest::blocking::Client::new());
    let mut ready = false;
    let mut waited_secs = 0u32;
    let mut health_fails = 0u32;
    let mut last_tps: Option<f64> = None;
    loop {
        match child_state(&child) {
            ChildState::Gone => return,
            ChildState::Exited(code) => {
                emit_status(&app, "error", port, Some(format!(
                    "llama-server exited unexpectedly (code {}). Common causes: out of GPU/CPU memory (lower GPU layers or context in Settings), or the port was taken. See llama-server.log in the data folder.",
                    code.map(|c| c.to_string()).unwrap_or_else(|| "unknown".into())
                )));
                return;
            }
            ChildState::Alive => {}
        }
        if !ready {
            waited_secs += 1;
            let healthy = client
                .get(format!("http://127.0.0.1:{port}/health"))
                .timeout(std::time::Duration::from_secs(2))
                .send()
                .map(|r| r.status().is_success())
                .unwrap_or(false);
            if healthy {
                ready = true;
                let _ = app.emit("llm:status", LlmStatus { state: "ready".into(), port, tokens_per_sec: last_tps, message: None });
            } else if waited_secs >= 120 {
                emit_status(&app, "error", port, Some("llama-server did not become healthy within 120s".into()));
                return;
            } else {
                let _ = app.emit("llm:status", LlmStatus { state: "loading".into(), port, tokens_per_sec: None, message: None });
            }
            std::thread::sleep(std::time::Duration::from_secs(1));
            continue;
        }
        // Ready: poll metrics every 5s for tok/s and responsiveness.
        std::thread::sleep(std::time::Duration::from_secs(5));
        match client
            .get(format!("http://127.0.0.1:{port}/metrics"))
            .bearer_auth(&token)
            .timeout(std::time::Duration::from_secs(2))
            .send()
        {
            Ok(resp) if resp.status().is_success() => {
                health_fails = 0;
                if let Ok(text) = resp.text()
                    && let Some(tps) = parse_predicted_tokens_seconds(&text)
                {
                    last_tps = Some(tps);
                }
                let _ = app.emit("llm:status", LlmStatus { state: "ready".into(), port, tokens_per_sec: last_tps, message: None });
            }
            _ => {
                health_fails += 1;
                if health_fails >= 3 {
                    emit_status(&app, "error", port, Some("llama-server stopped responding".into()));
                    return;
                }
            }
        }
    }
}

pub fn placeholder(port: u16, token: String) -> Sidecar {
    Sidecar { child: Arc::new(Mutex::new(None)), port, token, pid_path: None }
}

pub fn emit_status(app: &AppHandle, state: &str, port: u16, message: Option<String>) {
    let _ = app.emit("llm:status", LlmStatus { state: state.to_string(), port, tokens_per_sec: None, message });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_is_64hex_and_unique() {
        let a = random_token();
        let b = random_token();
        assert_eq!(a.len(), 64);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b);
    }

    #[test]
    fn free_port_nonzero() {
        assert_ne!(free_port(), 0);
    }

    #[test]
    fn orphan_pid_parsing_and_name_check() {
        assert_eq!(parse_pid_file("12345\n"), Some(12345));
        assert_eq!(parse_pid_file("abc"), None);
        assert_eq!(parse_pid_file("0"), None);
        assert_eq!(parse_pid_file(""), None);
        assert!(is_llama_tasklist_output("llama-server.exe 12345 Console 1 500,000 K"));
        assert!(is_llama_tasklist_output("LLAMA-SERVER-X86_64-PC-WINDOWS-MSVC.EXE 1"));
        assert!(!is_llama_tasklist_output("INFO: No tasks are running which match the specified criteria."));
        assert!(!is_llama_tasklist_output("notepad.exe 999 Console"));
    }

    #[test]
    fn parses_predicted_tokens_seconds() {
        let metrics = "# HELP llamacpp:predicted_tokens_seconds Average generation throughput in tokens/s\nllamacpp:predicted_tokens_seconds 42.5\nllamacpp:prompt_tokens_seconds 100\n";
        assert_eq!(parse_predicted_tokens_seconds(metrics), Some(42.5));
        assert_eq!(parse_predicted_tokens_seconds("llamacpp:predicted_tokens_seconds 0\n"), None);
        assert_eq!(parse_predicted_tokens_seconds("no gauges here\n"), None);
    }
}
