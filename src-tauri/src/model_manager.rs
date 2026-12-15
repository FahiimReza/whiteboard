use reqwest::blocking::Client;
use reqwest::header::RANGE;
use sha2::{Digest, Sha256};
use std::fs::File;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

pub const MODEL_URL: &str = "https://huggingface.co/bartowski/Qwen_Qwen3-4B-Instruct-2507-GGUF/resolve/main/Qwen_Qwen3-4B-Instruct-2507-Q4_K_M.gguf";
pub const MODEL_SHA256: &str = "2fde00ce69dd4899c70d020845e2638353015bba0fdf161b3eb965f2bca4464e";
pub const MODEL_FILE: &str = "Qwen_Qwen3-4B-Instruct-2507-Q4_K_M.gguf";
/// Exact size of the model file (for resume/space maths).
pub const MODEL_BYTES: u64 = 2_497_280_736;

/// One downloadable file of a model (language model, then optional mmproj).
pub struct ModelFileSpec {
    pub url: &'static str,
    pub file: &'static str,
    pub bytes: u64,
    pub sha256: &'static str,
}

/// A downloadable/switchable model in the catalog. `files[0]` is the
/// language model; `files[1]`, when present, is the vision projector
/// (mmproj) required for image input.
pub struct ModelSpec {
    pub id: &'static str,
    pub name: &'static str,
    pub description: &'static str,
    pub vision: bool,
    pub files: &'static [ModelFileSpec],
}

impl ModelSpec {
    pub fn total_bytes(&self) -> u64 {
        self.files.iter().map(|f| f.bytes).sum()
    }
    pub fn main_file(&self) -> &'static ModelFileSpec {
        &self.files[0]
    }
}

const QWEN3_FILE: ModelFileSpec = ModelFileSpec {
    url: MODEL_URL,
    file: MODEL_FILE,
    bytes: MODEL_BYTES,
    sha256: MODEL_SHA256,
};

pub const MODELS: &[ModelSpec] = &[
    ModelSpec {
        id: "qwen3-4b",
        name: "Qwen3 4B Instruct (text)",
        description: "Original bundled text model. Fast, proven with all skills; no image input.",
        vision: false,
        files: &[QWEN3_FILE],
    },
    ModelSpec {
        id: "bonsai-2-27b",
        name: "Bonsai 2 27B Vision (best quality)",
        description: "PrismML ternary vision-language flagship (Qwen3.8-27B class, Q2_0 GGUF + Q8_0 projector). Best canvas-vision/reasoning quality; ~8.3 GB on disk, needs ~10 GB RAM/VRAM (fits RTX 3060 12 GB).",
        vision: true,
        files: &[
            ModelFileSpec {
                url: "https://huggingface.co/prism-ml/Ternary-Bonsai-2-27B-gguf/resolve/main/Ternary-Bonsai-2-27B-Q2_0.gguf",
                file: "Ternary-Bonsai-2-27B-Q2_0.gguf",
                bytes: 7_626_008_928,
                sha256: "4f99aed01b8a877e153f9aa6569a4440fe17c59701cc0953e36d7f460549e70e",
            },
            ModelFileSpec {
                url: "https://huggingface.co/prism-ml/Ternary-Bonsai-2-27B-gguf/resolve/main/Ternary-Bonsai-2-27B-mmproj-Q8_0.gguf",
                file: "Ternary-Bonsai-2-27B-mmproj-Q8_0.gguf",
                bytes: 629_246_976,
                sha256: "6807ede61d570bb86ba34b756a0fa109edc33668604de867c6ea6d8f1d631903",
            },
        ],
    },
    ModelSpec {
        id: "bonsai-25-27b",
        name: "Bonsai 2.5 27B Vision (latest)",
        description: "PrismML Bonsai 2.5 ternary vision-language flagship (qwen35 arch, 262144 ctx, stock Q2_0 GGUF + Q8_0 projector). Current best Bonsai; needs ~10 GB RAM/VRAM. Sizes/SHAs verified against the HF blobs API 2026-12-15.",
        vision: true,
        files: &[
            ModelFileSpec {
                url: "https://huggingface.co/prism-ml/Ternary-Bonsai-2.5-27B-GGUF/resolve/main/Ternary-Bonsai-2.5-27B-Q2_0.gguf",
                file: "Ternary-Bonsai-2.5-27B-Q2_0.gguf",
                bytes: 7_673_194_848,
                sha256: "84496171ca79d4d33fb45612a2afd8303ec494baf916281023b7dc9cb3b3b9fa",
            },
            ModelFileSpec {
                url: "https://huggingface.co/prism-ml/Ternary-Bonsai-2.5-27B-GGUF/resolve/main/Ternary-Bonsai-2.5-27B-mmproj-Q8_0.gguf",
                file: "Ternary-Bonsai-2.5-27B-mmproj-Q8_0.gguf",
                bytes: 629_246_976,
                sha256: "6807ede61d570bb86ba34b756a0fa109edc33668604de867c6ea6d8f1d631903",
            },
        ],
    },
    ModelSpec {
        id: "bonsai-2-4b",
        name: "Bonsai 2 4B Vision (recommended)",
        description: "PrismML ternary vision-language model (Qwen3.5-4B class, Q2_0 GGUF + Q8_0 projector). Sees canvas screenshots and images; smallest good vision option.",
        vision: true,
        files: &[
            ModelFileSpec {
                url: "https://huggingface.co/prism-ml/Ternary-Bonsai-2-4B-gguf/resolve/main/Ternary-Bonsai-2-4B-Q2_0.gguf",
                file: "Ternary-Bonsai-2-4B-Q2_0.gguf",
                bytes: 1_212_103_520,
                sha256: "64a5183b44921bdb5ac4a6f5f92007821d6ebe5c66997d3c147fd214ab9433d4",
            },
            ModelFileSpec {
                url: "https://huggingface.co/prism-ml/Ternary-Bonsai-2-4B-gguf/resolve/main/Ternary-Bonsai-2-4B-mmproj-Q8_0.gguf",
                file: "Ternary-Bonsai-2-4B-mmproj-Q8_0.gguf",
                bytes: 366_894_624,
                sha256: "db939d5f9b7014137810205e91d05e5f54afd72b0b3af9d33bd7d82f7906a55d",
            },
        ],
    },
    ModelSpec {
        id: "bonsai-2-9b",
        name: "Bonsai 2 9B Vision",
        description: "PrismML ternary vision-language model (Qwen3.5-9B class). Sharper vision/reasoning than the 4B, about 2x the download and RAM.",
        vision: true,
        files: &[
            ModelFileSpec {
                url: "https://huggingface.co/prism-ml/Ternary-Bonsai-2-9B-gguf/resolve/main/Ternary-Bonsai-2-9B-Q2_0.gguf",
                file: "Ternary-Bonsai-2-9B-Q2_0.gguf",
                bytes: 2_556_640_128,
                sha256: "1f884aa56aacd2bbbb2e4b7abaead2b1102b74a9c75a23fc33dab916813a384d",
            },
            ModelFileSpec {
                url: "https://huggingface.co/prism-ml/Ternary-Bonsai-2-9B-gguf/resolve/main/Ternary-Bonsai-2-9B-mmproj-Q8_0.gguf",
                file: "Ternary-Bonsai-2-9B-mmproj-Q8_0.gguf",
                bytes: 624_229_664,
                sha256: "e0cb6f6988cea323ef798cd77d019bbb819af75582f034eaab0e7232314953db",
            },
        ],
    },
    ModelSpec {
        id: "bonsai-2-2b",
        name: "Bonsai 2 2B Vision (smallest)",
        description: "PrismML ternary vision-language model (Qwen3.5-2B class). Tiny download; basic vision skills.",
        vision: true,
        files: &[
            ModelFileSpec {
                url: "https://huggingface.co/prism-ml/Ternary-Bonsai-2-2B-gguf/resolve/main/Ternary-Bonsai-2-2B-Q2_0.gguf",
                file: "Ternary-Bonsai-2-2B-Q2_0.gguf",
                bytes: 546_689_504,
                sha256: "c2893fa6f951daee8b7263d5f49b455e57989ef56417a22125b03566dc560650",
            },
            ModelFileSpec {
                url: "https://huggingface.co/prism-ml/Ternary-Bonsai-2-2B-gguf/resolve/main/Ternary-Bonsai-2-2B-mmproj-Q8_0.gguf",
                file: "Ternary-Bonsai-2-2B-mmproj-Q8_0.gguf",
                bytes: 364_664_352,
                sha256: "ac9934e8d7966d0d62442c202ec8fdad99a045dea79366c1a4a246a46f5c0533",
            },
        ],
    },
    ModelSpec {
        id: "qwen25-vl-3b",
        name: "Qwen2.5-VL 3B Vision (alternative)",
        description: "Alibaba Qwen2.5-VL-3B-Instruct Q4_K_M + Q8_0 projector. Non-ternary vision option if Bonsai quality is disappointing.",
        vision: true,
        files: &[
            ModelFileSpec {
                url: "https://huggingface.co/ggml-org/Qwen2.5-VL-3B-Instruct-GGUF/resolve/main/Qwen2.5-VL-3B-Instruct-Q4_K_M.gguf",
                file: "Qwen2.5-VL-3B-Instruct-Q4_K_M.gguf",
                bytes: 1_929_901_056,
                sha256: "d02fe9b69ad8cadbbd228e387667af66612c44bed29ffc8eb1e7caf9ac486c12",
            },
            ModelFileSpec {
                url: "https://huggingface.co/ggml-org/Qwen2.5-VL-3B-Instruct-GGUF/resolve/main/mmproj-Qwen2.5-VL-3B-Instruct-Q8_0.gguf",
                file: "mmproj-Qwen2.5-VL-3B-Instruct-Q8_0.gguf",
                bytes: 844_757_728,
                sha256: "980c9b2f78c04e6cff93d277ada09e768394f112d75db3b4e9dea8a69f9fb904",
            },
        ],
    },
];

pub fn spec(id: &str) -> Option<&'static ModelSpec> {
    MODELS.iter().find(|m| m.id == id)
}

/// Catalog spec for an id, falling back to the default (first) model.
pub fn active_spec(active_model: &str) -> &'static ModelSpec {
    spec(active_model).unwrap_or(&MODELS[0])
}

/// Native context length for catalog ids where it is known (GGUF header /
/// model card); used as the registry `ctx` + UI badge, not a spawn arg.
pub fn spec_ctx(id: &str) -> Option<u64> {
    match id {
        "bonsai-25-27b" => Some(262144),
        "bonsai-2-27b" | "bonsai-2-9b" | "bonsai-2-4b" | "bonsai-2-2b" => Some(262144),
        _ => None,
    }
}

/// Cancel flag for the in-flight download (catalog or HF pack). Set by the
/// `cancel_download` command; checked between chunks; `.part` is kept so a
/// later download resumes.
pub static DOWNLOAD_CANCEL: AtomicBool = AtomicBool::new(false);

pub fn cancel_download() {
    DOWNLOAD_CANCEL.store(true, Ordering::SeqCst);
}

pub fn reset_cancel() {
    DOWNLOAD_CANCEL.store(false, Ordering::SeqCst);
}

/// One file to download (catalog or user-chosen HF pack member).
pub struct DownloadJobFile {
    pub url: String,
    /// Destination file name inside `models/`.
    pub file: String,
    pub bytes: u64,
    pub sha256: Option<String>,
}

pub fn models_dir(dir: &Path) -> PathBuf {
    dir.join("models")
}

pub fn part_path_in(dir: &Path, file: &str) -> PathBuf {
    dir.join("models").join(format!("{file}.part"))
}

pub fn part_len_in(dir: &Path, file: &str) -> u64 {
    std::fs::metadata(part_path_in(dir, file)).map(|m| m.len()).unwrap_or(0)
}

pub fn file_path(dir: &Path, f: &ModelFileSpec) -> PathBuf {
    dir.join("models").join(f.file)
}

fn part_path_for(dir: &Path, f: &ModelFileSpec) -> PathBuf {
    dir.join("models").join(format!("{}.part", f.file))
}

/// Vision projector path when the spec has one and it is downloaded.
pub fn mmproj_path(dir: &Path, spec: &ModelSpec) -> Option<PathBuf> {
    let f = spec.files.get(1)?;
    let p = file_path(dir, f);
    if std::fs::metadata(&p).map(|m| m.len() == f.bytes).unwrap_or(false) {
        Some(p)
    } else {
        None
    }
}

pub fn part_len_for(dir: &Path, f: &ModelFileSpec) -> u64 {
    std::fs::metadata(part_path_for(dir, f)).map(|m| m.len()).unwrap_or(0)
}

/// Free bytes on the volume containing `path` (best effort).
#[cfg(windows)]
pub fn free_space(path: &Path) -> Result<u64, String> {
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetDiskFreeSpaceExW(
            lp_directory_name: *const u16,
            lp_free_bytes_available_to_caller: *mut u64,
            lp_total_number_of_bytes: *mut u64,
            lp_total_number_of_free_bytes: *mut u64,
        ) -> i32;
    }
    let wide: Vec<u16> = OsString::from(path)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let mut available: u64 = 0;
    let ok = unsafe {
        GetDiskFreeSpaceExW(
            wide.as_ptr(),
            &mut available,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    if ok == 0 {
        return Err(format!(
            "could not determine free disk space ({})",
            std::io::Error::last_os_error()
        ));
    }
    Ok(available)
}

#[cfg(not(windows))]
pub fn free_space(_path: &Path) -> Result<u64, String> {
    // Non-Windows fallback: no check (the app targets Windows).
    Ok(u64::MAX)
}

pub fn check_free_space_for(dir: &Path, needed: u64) -> Result<(), String> {
    let free = free_space(dir)?;
    if free < needed {
        return Err(format!(
            "Not enough free disk space to download the model: about {:.1} GB is needed, but only {:.1} GB is free on this drive. Free up space, then retry.",
            needed as f64 / 1e9,
            free as f64 / 1e9
        ));
    }
    Ok(())
}

fn sha256_of(path: &Path) -> Result<String, String> {
    let mut f = File::open(path).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut b = [0u8; 65536];
    loop {
        let n = f.read(&mut b).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hasher.update(&b[..n]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

/// Cache of the last successful verification, keyed by (path, size, mtime):
/// hashing 2.5 GB on every spawn would stall startup, so an unchanged file
/// (same size+mtime) is not re-hashed within this process. Any rewrite of
/// the file changes the key and forces a re-check. Failures are not cached.
static VERIFY_CACHE: std::sync::Mutex<Option<(PathBuf, u64, std::time::SystemTime)>> =
    std::sync::Mutex::new(None);

fn cache_key(path: &Path) -> Option<(PathBuf, u64, std::time::SystemTime)> {
    let md = std::fs::metadata(path).ok()?;
    Some((path.to_path_buf(), md.len(), md.modified().ok()?))
}

/// True when the file at `path` matches the expected SHA-256
/// (from cache when the file is unchanged since the last good check).
pub fn verify_model(path: &Path, expected_sha256: &str) -> Result<bool, String> {
    let key = cache_key(path).ok_or_else(|| "model file not found".to_string())?;
    if let Ok(guard) = VERIFY_CACHE.lock()
        && guard.as_ref() == Some(&key)
    {
        return Ok(true);
    }
    let ok = sha256_of(path)? == expected_sha256;
    if ok
        && let Ok(mut guard) = VERIFY_CACHE.lock()
    {
        *guard = Some(key);
    }
    Ok(ok)
}

/// Prime the cache after a hash we just performed (e.g. a fresh download),
/// so the pre-spawn verification does not hash the file again.
pub fn remember_verified(path: &Path) {
    if let Some(key) = cache_key(path)
        && let Ok(mut guard) = VERIFY_CACHE.lock()
    {
        *guard = Some(key);
    }
}

/// SHA-256 hex of a file (public wrapper for import/HF flows).
pub fn file_sha256(path: &Path) -> Result<String, String> {
    sha256_of(path)
}

/// Download (resumably, cancellably) one file. `base`/`total_all` map this
/// file's progress onto the whole-pack progress reported to the UI.
/// Returns the file's SHA-256 (verified when `sha256` is known, computed
/// and returned otherwise so the caller can record it).
#[allow(clippy::too_many_arguments)]
pub fn download_one(
    dir: &Path,
    job: &DownloadJobFile,
    token: Option<&str>,
    cancel: &AtomicBool,
    base: u64,
    total_all: u64,
    progress: &dyn Fn(u64, u64),
) -> Result<String, String> {
    let target = models_dir(dir).join(&job.file);
    let size_matches = target.is_file()
        && std::fs::metadata(&target).map(|m| m.len() == job.bytes).unwrap_or(false);
    if size_matches {
        match &job.sha256 {
            Some(expected) if verify_model(&target, expected).unwrap_or(false) => {
                progress(base + job.bytes, total_all);
                return Ok(expected.clone());
            }
            Some(_) => {
                // Present but wrong hash: fall through and re-download.
                let _ = std::fs::remove_file(&target);
            }
            None => {
                let hex = sha256_of(&target)?;
                remember_verified(&target);
                progress(base + job.bytes, total_all);
                return Ok(hex);
            }
        }
    }
    if target.is_file() {
        let _ = std::fs::remove_file(&target);
    }

    // Resume support: keep a leftover `.part` and request the remainder.
    let part = part_path_in(dir, &job.file);
    let mut have = part_len_in(dir, &job.file);
    if have > job.bytes {
        let _ = std::fs::remove_file(&part);
        have = 0;
    }
    let mut downloaded = have;
    if have < job.bytes {
        let client = Client::new();
        let mut req = client.get(&job.url);
        if let Some(t) = token {
            // Sent only to the initial HF host; reqwest does not forward
            // Authorization across the redirect to the file CDN.
            req = req.header("Authorization", format!("Bearer {t}"));
        }
        if have > 0 {
            req = req.header(RANGE, format!("bytes={have}-"));
        }
        let resp = req
            .send()
            .map_err(|e| e.to_string())?
            .error_for_status()
            .map_err(|e| e.to_string())?;
        let resumed = have > 0 && resp.status().as_u16() == 206;
        if have > 0 && !resumed {
            // Server ignored the Range request: start over from scratch.
            downloaded = 0;
            have = 0;
        }
        let remaining = resp.content_length().unwrap_or(0);
        let total = if resumed {
            have + remaining
        } else if remaining > 0 {
            remaining
        } else {
            job.bytes
        };
        let mut file = if resumed {
            std::fs::OpenOptions::new()
                .append(true)
                .open(&part)
                .map_err(|e| e.to_string())?
        } else {
            File::create(&part).map_err(|e| e.to_string())?
        };
        if resumed {
            progress(base + downloaded, total_all);
        }
        let mut buf = [0u8; 65536];
        let mut reader = resp;
        loop {
            if cancel.load(Ordering::SeqCst) {
                drop(file);
                return Err("cancelled".to_string());
            }
            let n = reader.read(&mut buf).map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            file.write_all(&buf[..n]).map_err(|e| e.to_string())?;
            downloaded += n as u64;
            progress(base + downloaded, total_all);
        }
        drop(file);
        if downloaded < total {
            // Interrupted (network drop / app closed): keep `.part` so the
            // user can resume instead of starting over.
            return Err(format!(
                "Download interrupted at {:.0} of {:.0} MB in {}. Press Download again to continue from where it stopped.",
                downloaded as f64 / 1e6,
                total as f64 / 1e6,
                job.file
            ));
        }
    }
    let hex = sha256_of(&part)?;
    if let Some(expected) = &job.sha256
        && *expected != hex
    {
        let _ = std::fs::remove_file(&part);
        return Err(format!(
            "{} failed its integrity check (SHA-256 mismatch) and the partial file was discarded. Press Download again.",
            job.file
        ));
    }
    std::fs::rename(&part, &target).map_err(|e| e.to_string())?;
    remember_verified(&target);
    progress(base + job.bytes, total_all);
    Ok(hex)
}

fn download_file(
    dir: &Path,
    f: &ModelFileSpec,
    base: u64,
    total_all: u64,
    progress: &dyn Fn(u64, u64),
) -> Result<(), String> {
    let job = DownloadJobFile {
        url: f.url.to_string(),
        file: f.file.to_string(),
        bytes: f.bytes,
        sha256: Some(f.sha256.to_string()),
    };
    download_one(dir, &job, None, &DOWNLOAD_CANCEL, base, total_all, progress)?;
    Ok(())
}

/// Download every file of a catalog model (language model + projector).
pub fn download_spec(
    dir: PathBuf,
    spec: &'static ModelSpec,
    progress: impl Fn(u64, u64),
) -> Result<(), String> {
    reset_cancel();
    let models_dir = dir.join("models");
    std::fs::create_dir_all(&models_dir).map_err(|e| e.to_string())?;
    // Needed: remaining bytes of every not-yet-complete file + headroom.
    let mut needed: u64 = 500_000_000;
    for f in spec.files {
        let t = file_path(&dir, f);
        let have_bytes = if t.is_file() {
            std::fs::metadata(&t).map(|m| m.len()).unwrap_or(0)
        } else {
            part_len_for(&dir, f)
        };
        needed += f.bytes.saturating_sub(have_bytes);
    }
    check_free_space_for(&models_dir, needed)?;

    let total_all = spec.total_bytes();
    let mut base: u64 = 0;
    for f in spec.files {
        download_file(&dir, f, base, total_all, &progress)?;
        base += f.bytes;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("wb-model-test-{}-{tag}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("models")).unwrap();
        d
    }

    #[test]
    fn free_space_reports_positive() {
        let d = temp_dir("free");
        let free = free_space(&d).unwrap();
        assert!(free > 0, "free space should be positive, got {free}");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn part_len_tracks_partial_file() {
        let d = temp_dir("part");
        let f = MODELS[0].main_file();
        assert_eq!(part_len_for(&d, f), 0);
        std::fs::write(part_path_for(&d, f), b"12345").unwrap();
        assert_eq!(part_len_for(&d, f), 5);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn free_space_check_passes_with_room() {
        // Modest headroom: must not spuriously fail on a nearly-full dev
        // disk (was 3 GB; the C: volume has been below that since the
        // release-build artifacts accumulated).
        let d = temp_dir("check");
        assert!(check_free_space_for(&d, 100_000_000).is_ok());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn catalog_specs_are_consistent() {
        // Every spec: unique id, at least the language model, vision specs
        // carry a projector, sizes/SHAs are non-empty.
        let mut ids = std::collections::HashSet::new();
        for m in MODELS {
            assert!(ids.insert(m.id), "duplicate model id {}", m.id);
            assert!(!m.files.is_empty());
            if m.vision {
                assert!(m.files.len() >= 2, "{} vision spec needs an mmproj file", m.id);
            }
            for f in m.files {
                assert!(f.bytes > 0 && f.sha256.len() == 64 && f.url.starts_with("https://"));
            }
        }
        assert_eq!(active_spec("bonsai-2-4b").id, "bonsai-2-4b");
        assert_eq!(active_spec("nonsense").id, MODELS[0].id);
    }

    #[test]
    fn verify_model_rejects_wrong_content() {
        let d = temp_dir("verify");
        let p = file_path(&d, MODELS[0].main_file());
        std::fs::write(&p, b"not the model").unwrap();
        assert!(!verify_model(&p, MODEL_SHA256).unwrap());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn verify_cache_key_changes_with_file() {
        let d = temp_dir("vkey");
        let p = file_path(&d, MODELS[0].main_file());
        std::fs::write(&p, b"12345").unwrap();
        let k1 = cache_key(&p).unwrap();
        std::fs::write(&p, b"123456").unwrap();
        let k2 = cache_key(&p).unwrap();
        assert_ne!(k1, k2, "size (and mtime) change must change the cache key");
        // A cached good key must not bless a tampered file afterwards.
        remember_verified(&p);
        std::fs::write(&p, b"tampered!").unwrap();
        assert!(!verify_model(&p, MODEL_SHA256).unwrap());
        let _ = std::fs::remove_dir_all(&d);
    }
}
