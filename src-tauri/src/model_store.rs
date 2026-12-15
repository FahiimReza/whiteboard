//! Persistent model registry (Stage 1): `models.json` in the data dir.
//!
//! Replaces the compile-time catalog as the source of truth at runtime:
//! the six legacy catalog specs (plus Bonsai 2.5) are migrated into the
//! registry on first run, and user-added models (Hugging Face downloads,
//! local imports) append entries. `settings.active_model` remains the
//! active-model pointer; this file holds everything else per model.
//!
//! Location convention: the resolved data dir (same place as the DB), NOT
//! the default-dir mirror — a custom data dir is a deliberate user choice
//! and models live beside the database there.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub const REGISTRY_FILE: &str = "models.json";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RegFile {
    /// File name inside the `models/` subdir.
    pub path: String,
    /// "model" | "mmproj"
    pub role: String,
    #[serde(default)]
    pub size: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sha256: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RegSource {
    /// "catalog" | "hf" | "local"
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repo: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Capabilities {
    #[serde(default)]
    pub vision: bool,
    #[serde(default)]
    pub reasoning: bool,
    #[serde(default)]
    pub tool_calling: bool,
}

/// Per-model spawn + sampling settings. Every field optional: unset fields
/// fall back to the global Settings (ngl/threads/ctx) or engine defaults
/// (sampling knobs are passed as server default args only when set here).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ModelSettings {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ctx: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ngl: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub threads: Option<i32>,
    /// "on" | "off" | "auto" (-fa)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub flash_attn: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub temperature: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub top_p: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub top_k: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_p: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub presence_penalty: Option<f64>,
    /// "on" | "off" | "auto" (--reasoning)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thinking: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning_budget: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mmproj_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TestResult {
    /// "ok" | "garbage output" | "incompatible" | "error"
    pub status: String,
    pub detail: String,
    /// ISO-8601 UTC timestamp.
    pub at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelEntry {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub source: RegSource,
    pub files: Vec<RegFile>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub license: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ctx: Option<u64>,
    #[serde(default)]
    pub capabilities: Capabilities,
    #[serde(default)]
    pub settings: ModelSettings,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_used: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_test: Option<TestResult>,
}

impl ModelEntry {
    pub fn main_file(&self) -> Option<&RegFile> {
        self.files.iter().find(|f| f.role == "model").or_else(|| self.files.first())
    }
    pub fn mmproj_file(&self) -> Option<&RegFile> {
        self.files.iter().find(|f| f.role == "mmproj")
    }
    pub fn total_bytes(&self) -> u64 {
        self.files.iter().map(|f| f.size).sum()
    }
    pub fn is_catalog(&self) -> bool {
        self.source.kind == "catalog"
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Registry {
    pub models: Vec<ModelEntry>,
}

pub fn registry_path(dir: &Path) -> PathBuf {
    dir.join(REGISTRY_FILE)
}

/// ISO-8601 UTC now (no chrono dependency; civil-from-days conversion).
pub fn now_iso() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    iso_from_unix(secs)
}

pub fn iso_from_unix(secs: i64) -> String {
    let days = secs.div_euclid(86_400);
    let tod = secs.rem_euclid(86_400);
    let (h, m, s) = (tod / 3600, (tod % 3600) / 60, tod % 60);
    // Howard Hinnant's civil-from-days algorithm.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let mo = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if mo <= 2 { y + 1 } else { y };
    format!("{year:04}-{mo:02}-{d:02}T{h:02}:{m:02}:{s:02}Z")
}

/// Build the initial registry from the compile-time catalog.
pub fn migrated_from_catalog() -> Registry {
    let models = crate::model_manager::MODELS
        .iter()
        .map(|spec| {
            let files = spec
                .files
                .iter()
                .enumerate()
                .map(|(i, f)| RegFile {
                    path: f.file.to_string(),
                    role: if i == 0 { "model".into() } else { "mmproj".into() },
                    size: f.bytes,
                    sha256: Some(f.sha256.to_string()),
                    url: Some(f.url.to_string()),
                })
                .collect();
            // repo from the first file URL (informational).
            let repo = spec
                .files
                .first()
                .and_then(|f| f.url.strip_prefix("https://huggingface.co/"))
                .and_then(|rest| rest.split("/resolve/").next())
                .map(|s| s.to_string());
            ModelEntry {
                id: spec.id.to_string(),
                name: spec.name.to_string(),
                description: spec.description.to_string(),
                source: RegSource { kind: "catalog".into(), repo, url: None },
                files,
                license: Some("Apache-2.0".into()),
                ctx: crate::model_manager::spec_ctx(spec.id),
                capabilities: Capabilities {
                    vision: spec.vision,
                    reasoning: spec.id.starts_with("bonsai-25"),
                    tool_calling: false,
                },
                settings: ModelSettings::default(),
                last_used: None,
                last_test: None,
            }
        })
        .collect();
    Registry { models }
}

/// Load the registry, migrating from the catalog on first run (or if the
/// file is corrupt — the corrupt copy is kept as `models.json.bak`).
/// Catalog entries added in later app versions are appended when missing.
pub fn load_or_migrate(dir: &Path) -> Registry {
    let path = registry_path(dir);
    if let Ok(bytes) = std::fs::read(&path) {
        match serde_json::from_slice::<Registry>(&bytes) {
            Ok(mut reg) => {
                // Append any catalog entries this build knows that the
                // persisted registry predates (e.g. Bonsai 2.5).
                let known: Vec<String> = reg.models.iter().map(|m| m.id.clone()).collect();
                let fresh = migrated_from_catalog();
                let mut added = false;
                for entry in fresh.models {
                    if !known.contains(&entry.id) {
                        reg.models.push(entry);
                        added = true;
                    }
                }
                if added {
                    let _ = save(dir, &reg);
                }
                return reg;
            }
            Err(_) => {
                let _ = std::fs::copy(&path, dir.join("models.json.bak"));
            }
        }
    }
    let reg = migrated_from_catalog();
    let _ = save(dir, &reg);
    reg
}

pub fn save(dir: &Path, reg: &Registry) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let json = serde_json::to_string_pretty(reg).map_err(|e| e.to_string())?;
    std::fs::write(registry_path(dir), json).map_err(|e| e.to_string())
}

impl Registry {
    pub fn get(&self, id: &str) -> Option<&ModelEntry> {
        self.models.iter().find(|m| m.id == id)
    }
    pub fn get_mut(&mut self, id: &str) -> Option<&mut ModelEntry> {
        self.models.iter_mut().find(|m| m.id == id)
    }
}

/// Filesystem path of a registry file inside `<dir>/models/`.
pub fn file_abs(dir: &Path, f: &RegFile) -> PathBuf {
    dir.join("models").join(&f.path)
}

/// True when every registered file is present with its recorded size
/// (size 0 = unknown: presence only).
pub fn entry_downloaded(dir: &Path, entry: &ModelEntry) -> bool {
    !entry.files.is_empty()
        && entry.files.iter().all(|f| {
            let p = file_abs(dir, f);
            std::fs::metadata(&p)
                .map(|m| f.size == 0 || m.len() == f.size)
                .unwrap_or(false)
        })
}

/// Bytes actually on disk for an entry (present files + `.part` leftovers).
pub fn entry_disk_bytes(dir: &Path, entry: &ModelEntry) -> u64 {
    entry
        .files
        .iter()
        .map(|f| {
            let p = file_abs(dir, f);
            let main = std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
            let part = std::fs::metadata(format!("{}.part", p.display())).map(|m| m.len()).unwrap_or(0);
            main + part
        })
        .sum()
}

/// Slugify a display/file name into a registry id stem.
pub fn slugify(name: &str) -> String {
    let mut out = String::new();
    for c in name.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    let trimmed = out.trim_matches('-');
    if trimmed.is_empty() {
        return "model".to_string();
    }
    trimmed[..trimmed.len().min(48)].trim_end_matches('-').to_string()
}

/// Unique id: slug, suffixed `-2`, `-3`, … until unused.
pub fn unique_id(reg: &Registry, stem: &str) -> String {
    let base = slugify(stem);
    if reg.get(&base).is_none() {
        return base;
    }
    for n in 2..1000 {
        let cand = format!("{base}-{n}");
        if reg.get(&cand).is_none() {
            return cand;
        }
    }
    format!("{base}-{}", std::process::id())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("wb-reg-test-{}-{tag}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn migration_includes_catalog_and_bonsai25() {
        let d = temp_dir("migrate");
        let reg = load_or_migrate(&d);
        assert!(reg.get("qwen3-4b").is_some());
        assert!(reg.get("bonsai-2-27b").is_some());
        assert!(reg.get("bonsai-25-27b").is_some(), "Bonsai 2.5 entry must migrate in");
        let e = reg.get("bonsai-25-27b").unwrap();
        assert!(e.capabilities.vision);
        assert!(e.capabilities.reasoning);
        assert_eq!(e.ctx, Some(262144));
        assert_eq!(e.main_file().unwrap().size, 7_673_194_848);
        // Second load reads back the persisted file (and appends nothing).
        let reg2 = load_or_migrate(&d);
        assert_eq!(reg2.models.len(), reg.models.len());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn corrupt_registry_is_backed_up_and_remigrated() {
        let d = temp_dir("corrupt");
        std::fs::write(registry_path(&d), b"{not json").unwrap();
        let reg = load_or_migrate(&d);
        assert!(reg.get("qwen3-4b").is_some());
        assert!(d.join("models.json.bak").is_file());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn save_load_roundtrip_preserves_settings() {
        let d = temp_dir("rt");
        let mut reg = load_or_migrate(&d);
        {
            let e = reg.get_mut("bonsai-2-27b").unwrap();
            e.settings.ctx = Some(16384);
            e.settings.min_p = Some(0.0);
            e.settings.thinking = Some("off".into());
            e.last_test = Some(TestResult { status: "ok".into(), detail: "42".into(), at: now_iso() });
        }
        save(&d, &reg).unwrap();
        let reg2 = load_or_migrate(&d);
        let e = reg2.get("bonsai-2-27b").unwrap();
        assert_eq!(e.settings.ctx, Some(16384));
        assert_eq!(e.settings.thinking.as_deref(), Some("off"));
        assert_eq!(e.last_test.as_ref().unwrap().status, "ok");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn slug_and_unique_ids() {
        assert_eq!(slugify("Ternary Bonsai 2.5 (Q2_0)"), "ternary-bonsai-2-5-q2-0");
        assert_eq!(slugify("!!!"), "model");
        let reg = migrated_from_catalog();
        let id = unique_id(&reg, "Bonsai 2 27B");
        assert_ne!(id, "bonsai-2-27b");
    }

    #[test]
    fn iso_from_unix_known_values() {
        assert_eq!(iso_from_unix(0), "1970-01-01T00:00:00Z");
        assert_eq!(iso_from_unix(1_735_689_600), "2025-01-01T00:00:00Z");
    }
}
