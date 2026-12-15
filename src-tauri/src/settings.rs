use serde::{Deserialize, Serialize};
use std::path::PathBuf;

fn default_theme() -> String {
    "system".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Settings {
    pub ngl: i32,
    pub threads: i32,
    pub ctx: i32,
    /// "light" | "dark" | "system" (#10/#27)
    #[serde(default = "default_theme")]
    pub theme: String,
    /// Optional custom data folder; None = Tauri app-data dir (#27).
    #[serde(default)]
    pub data_dir: Option<String>,
    /// Hex-encoded encryption salt (#18); None = encryption disabled.
    #[serde(default)]
    pub enc_salt: Option<String>,
    /// Hex-encoded passphrase verifier (#18); never key material itself.
    #[serde(default)]
    pub enc_verifier: Option<String>,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            ngl: crate::hardware::choose_ngl(),
            threads: 0,
            ctx: 8192,
            theme: default_theme(),
            data_dir: None,
            enc_salt: None,
            enc_verifier: None,
        }
    }
}

impl Settings {
    pub fn clamped(mut self) -> Self {
        self.ngl = self.ngl.clamp(0, 999);
        self.threads = self.threads.clamp(0, 64);
        self.ctx = self.ctx.clamp(512, 131072);
        if !matches!(self.theme.as_str(), "light" | "dark" | "system") {
            self.theme = default_theme();
        }
        if let Some(d) = &self.data_dir {
            if d.trim().is_empty() {
                self.data_dir = None;
            }
        }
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
        let s = Settings { ngl: 5000, threads: -3, ctx: 10, theme: "bogus".into(), data_dir: Some("  ".into()), enc_salt: Some("00".into()), enc_verifier: None }.clamped();
        assert_eq!(s.ngl, 999);
        assert_eq!(s.threads, 0);
        assert_eq!(s.ctx, 512);
        assert_eq!(s.theme, "system");
        assert_eq!(s.data_dir, None);
        let s = Settings { ngl: -1, threads: 100, ctx: 999_999, theme: "dark".into(), data_dir: None, enc_salt: None, enc_verifier: None }.clamped();
        assert_eq!(s.ngl, 0);
        assert_eq!(s.threads, 64);
        assert_eq!(s.ctx, 131072);
        assert_eq!(s.theme, "dark");
    }

    #[test]
    fn save_load_roundtrip_and_default() {
        let dir = temp_dir("settings");
        // missing file -> defaults
        let d = load(&dir);
        assert_eq!(d.ctx, 8192);
        assert_eq!(d.theme, "system");
        let s = Settings { ngl: 42, threads: 8, ctx: 4096, theme: "light".into(), data_dir: Some("C:\\data".into()), enc_salt: None, enc_verifier: None };
        save(&dir, &s).unwrap();
        let loaded = load(&dir);
        assert_eq!(loaded.ngl, 42);
        assert_eq!(loaded.threads, 8);
        assert_eq!(loaded.ctx, 4096);
        assert_eq!(loaded.theme, "light");
        assert_eq!(loaded.data_dir.as_deref(), Some("C:\\data"));
        // legacy settings.json without new fields still loads
        std::fs::write(settings_path(&dir), r#"{"ngl":1,"threads":2,"ctx":2048}"#).unwrap();
        let legacy = load(&dir);
        assert_eq!(legacy.ctx, 2048);
        assert_eq!(legacy.theme, "system");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
