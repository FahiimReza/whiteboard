use reqwest::blocking::Client;
use reqwest::header::RANGE;
use sha2::{Digest, Sha256};
use std::fs::File;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

pub const MODEL_URL: &str = "https://huggingface.co/bartowski/Qwen_Qwen3-4B-Instruct-2507-GGUF/resolve/main/Qwen_Qwen3-4B-Instruct-2507-Q4_K_M.gguf";
pub const MODEL_SHA256: &str = "2fde00ce69dd4899c70d020845e2638353015bba0fdf161b3eb965f2bca4464e";
pub const MODEL_FILE: &str = "Qwen_Qwen3-4B-Instruct-2507-Q4_K_M.gguf";
/// Exact size of the model file (for resume/space maths).
pub const MODEL_BYTES: u64 = 2_497_280_736;
/// Free space required before starting/resuming (~3 GB: model + headroom).
pub const REQUIRED_FREE_BYTES: u64 = 3_000_000_000;

pub fn model_path(dir: PathBuf) -> PathBuf {
    dir.join("models").join(MODEL_FILE)
}

pub fn part_path(dir: &Path) -> PathBuf {
    dir.join("models").join(format!("{MODEL_FILE}.part"))
}

pub fn exists(dir: PathBuf) -> bool {
    model_path(dir).exists()
}

/// Bytes of a previous interrupted download kept in `.part` (0 if none).
pub fn part_len(dir: &Path) -> u64 {
    std::fs::metadata(part_path(dir)).map(|m| m.len()).unwrap_or(0)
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

fn check_free_space(dir: &Path) -> Result<(), String> {
    let free = free_space(dir)?;
    if free < REQUIRED_FREE_BYTES {
        return Err(format!(
            "Not enough free disk space to download the model: about 3 GB is needed, but only {:.1} GB is free on this drive. Free up space, then retry.",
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

pub fn download(dir: PathBuf, progress: impl Fn(u64, u64)) -> Result<(), String> {
    let models_dir = dir.join("models");
    std::fs::create_dir_all(&models_dir).map_err(|e| e.to_string())?;
    check_free_space(&models_dir)?;

    let target = model_path(dir.clone());
    if target.is_file() && sha256_of(&target)? == MODEL_SHA256 {
        progress(1, 1);
        return Ok(());
    }
    if target.is_file() {
        std::fs::remove_file(&target).map_err(|e| e.to_string())?;
    }

    // Resume support: keep a leftover `.part` and request the remainder.
    // A `.part` that cannot be a prefix of the model (oversized) is dropped.
    let part = part_path(&dir);
    let mut have = part_len(&dir);
    if have > MODEL_BYTES {
        let _ = std::fs::remove_file(&part);
        have = 0;
    }
    let mut downloaded = have;
    if have < MODEL_BYTES {
        let client = Client::new();
        let mut req = client.get(MODEL_URL);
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
            MODEL_BYTES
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
            progress(downloaded, total);
        }
        let mut buf = [0u8; 65536];
        let mut reader = resp;
        loop {
            let n = reader.read(&mut buf).map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            file.write_all(&buf[..n]).map_err(|e| e.to_string())?;
            downloaded += n as u64;
            progress(downloaded, total);
        }
        drop(file);
        if downloaded < total {
            // Interrupted (network drop / app closed): keep `.part` so the
            // user can resume instead of starting over.
            return Err(format!(
                "Download interrupted at {:.0} of {:.0} MB. Press Resume to continue from where it stopped.",
                downloaded as f64 / 1e6,
                total as f64 / 1e6
            ));
        }
    }
    let hex = sha256_of(&part)?;
    if hex != MODEL_SHA256 {
        // Corrupt (e.g. stale `.part` from an unrelated file): discard so a
        // retry downloads cleanly, and say so.
        let _ = std::fs::remove_file(&part);
        return Err(format!(
            "Downloaded model failed its integrity check (SHA-256 mismatch) and the partial file was discarded. Press Retry to download again."
        ));
    }
    std::fs::rename(&part, &target).map_err(|e| e.to_string())?;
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
        assert_eq!(part_len(&d), 0);
        std::fs::write(part_path(&d), b"12345").unwrap();
        assert_eq!(part_len(&d), 5);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn free_space_check_passes_with_room() {
        // The dev machine has well over 3 GB free; the check must not
        // spuriously fail there.
        let d = temp_dir("check");
        assert!(check_free_space(&d).is_ok());
        let _ = std::fs::remove_dir_all(&d);
    }
}
