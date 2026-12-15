use serde::{Deserialize, Serialize};
use std::path::PathBuf;

fn default_theme() -> String {
    "system".to_string()
}

fn default_ngl() -> i32 {
    crate::hardware::choose_ngl()
}

fn default_threads() -> i32 {
    0
}

fn default_ctx() -> i32 {
    8192
}

fn default_active_model() -> String {
    "qwen3-4b".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Settings {
    // Per-field defaults: a partial settings.json keeps its valid fields
    // instead of failing the whole parse (Phase 0 hardening step 3).
    #[serde(default = "default_ngl")]
    pub ngl: i32,
    #[serde(default = "default_threads")]
    pub threads: i32,
    #[serde(default = "default_ctx")]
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
    /// Active model id from the model_manager catalog (e.g. "bonsai-2-4b").
    #[serde(default = "default_active_model")]
    pub active_model: String,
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
            active_model: default_active_model(),
        }
    }
}

impl Settings {
    /// Catalog-only clamp (kept for tests); runtime loads use `clamp_with`
    /// so registry (user-added) model ids survive.
    #[allow(dead_code)]
    pub fn clamped(self) -> Self {
        self.clamp_with(|id| crate::model_manager::spec(id).is_some())
    }

    /// Like `clamped`, but the active-model check also accepts registry ids
    /// (user-added HF/local models are not in the compile-time catalog).
    pub fn clamp_with<F: Fn(&str) -> bool>(mut self, known_model: F) -> Self {
        self.ngl = self.ngl.clamp(0, 999);
        self.threads = self.threads.clamp(0, 64);
        self.ctx = self.ctx.clamp(512, 131072);
        if !matches!(self.theme.as_str(), "light" | "dark" | "system") {
            self.theme = default_theme();
        }
        if let Some(d) = &self.data_dir
            && d.trim().is_empty() {
                self.data_dir = None;
            }
        if !known_model(&self.active_model) {
            self.active_model = default_active_model();
        }
        self
    }
}

/// Normalize a theme setting; unknown values fall back to the default.
pub fn normalized_theme(theme: &str) -> String {
    if matches!(theme, "light" | "dark" | "system") {
        theme.to_string()
    } else {
        default_theme()
    }
}

pub fn settings_path(dir: &std::path::Path) -> PathBuf {
    dir.join("settings.json")
}

pub fn load(dir: &std::path::Path) -> Settings {
    match std::fs::read(settings_path(dir)) {
        Ok(bytes) => serde_json::from_slice::<Settings>(&bytes)
            .map(|s| {
                s.clamp_with(|id| {
                    crate::model_manager::spec(id).is_some()
                        || crate::model_store::load_or_migrate(dir).get(id).is_some()
                })
            })
            .unwrap_or_default(),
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
        let s = Settings { ngl: 5000, threads: -3, ctx: 10, theme: "bogus".into(), data_dir: Some("  ".into()), enc_salt: Some("00".into()), enc_verifier: None, active_model: "qwen3-4b".into() }.clamped();
        assert_eq!(s.ngl, 999);
        assert_eq!(s.threads, 0);
        assert_eq!(s.ctx, 512);
        assert_eq!(s.theme, "system");
        assert_eq!(s.data_dir, None);
        let s = Settings { ngl: -1, threads: 100, ctx: 999_999, theme: "dark".into(), data_dir: None, enc_salt: None, enc_verifier: None, active_model: "qwen3-4b".into() }.clamped();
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
        let s = Settings { ngl: 42, threads: 8, ctx: 4096, theme: "light".into(), data_dir: Some("C:\\data".into()), enc_salt: None, enc_verifier: None, active_model: "qwen3-4b".into() };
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

    #[test]
    fn partial_settings_keep_valid_fields() {
        let dir = temp_dir("settings-partial");
        // Only some fields present: present ones survive, missing ones default.
        std::fs::write(settings_path(&dir), r#"{"theme":"dark","ctx":4096}"#).unwrap();
        let s = load(&dir);
        assert_eq!(s.theme, "dark");
        assert_eq!(s.ctx, 4096);
        assert_eq!(s.ngl, crate::hardware::choose_ngl());
        assert_eq!(s.threads, 0);
        std::fs::write(settings_path(&dir), r#"{"ngl":7}"#).unwrap();
        let s = load(&dir);
        assert_eq!(s.ngl, 7);
        assert_eq!(s.ctx, 8192);
        assert_eq!(s.theme, "system");
        // Empty object parses to defaults rather than failing wholesale.
        std::fs::write(settings_path(&dir), r#"{}"#).unwrap();
        let s = load(&dir);
        assert_eq!(s.ctx, 8192);
        assert_eq!(s.threads, 0);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn normalized_theme_values() {
        assert_eq!(normalized_theme("light"), "light");
        assert_eq!(normalized_theme("dark"), "dark");
        assert_eq!(normalized_theme("system"), "system");
        assert_eq!(normalized_theme("bogus"), "system");
        assert_eq!(normalized_theme(""), "system");
    }
}
