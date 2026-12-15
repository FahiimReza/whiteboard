use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Settings {
    pub ngl: i32,
    pub threads: i32,
    pub ctx: i32,
}

impl Default for Settings {
    fn default() -> Self {
        Settings { ngl: crate::hardware::choose_ngl(), threads: 0, ctx: 8192 }
    }
}

impl Settings {
    pub fn clamped(mut self) -> Self {
        self.ngl = self.ngl.clamp(0, 999);
        self.threads = self.threads.clamp(0, 64);
        self.ctx = self.ctx.clamp(512, 131072);
        self
    }
}

pub fn settings_path(dir: &std::path::Path) -> PathBuf {
    dir.join("settings.json")
}

pub fn load(dir: &std::path::Path) -> Settings {
    match std::fs::read(settings_path(dir)) {
        Ok(bytes) => serde_json::from_slice::<Settings>(&bytes).map(|s| s.clamped()).unwrap_or_default(),
        Err(_) => Settings::default(),
    }
}

pub fn save(dir: &std::path::Path, s: &Settings) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let json = serde_json::to_string_pretty(s).map_err(|e| e.to_string())?;
    std::fs::write(settings_path(dir), json).map_err(|e| e.to_string())
}
