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

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("whiteboard-test-{}-{tag}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn clamped_bounds() {
        let s = Settings { ngl: 5000, threads: -3, ctx: 10 }.clamped();
        assert_eq!(s.ngl, 999);
        assert_eq!(s.threads, 0);
        assert_eq!(s.ctx, 512);
        let s = Settings { ngl: -1, threads: 100, ctx: 999_999 }.clamped();
        assert_eq!(s.ngl, 0);
        assert_eq!(s.threads, 64);
        assert_eq!(s.ctx, 131072);
    }

    #[test]
    fn save_load_roundtrip_and_default() {
        let dir = temp_dir("settings");
        // missing file -> defaults
        let d = load(&dir);
        assert_eq!(d.ctx, 8192);
        let s = Settings { ngl: 42, threads: 8, ctx: 4096 };
        save(&dir, &s).unwrap();
        let loaded = load(&dir);
        assert_eq!(loaded.ngl, 42);
        assert_eq!(loaded.threads, 8);
        assert_eq!(loaded.ctx, 4096);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
