use sha2::{Digest, Sha256};
use std::fs::File;
use std::io::{Read, Write};
use std::path::PathBuf;

pub const MODEL_URL: &str = "https://huggingface.co/bartowski/Qwen_Qwen3-4B-Instruct-2507-GGUF/resolve/main/Qwen_Qwen3-4B-Instruct-2507-Q4_K_M.gguf";
pub const MODEL_SHA256: &str = "2fde00ce69dd4899c70d020845e2638353015bba0fdf161b3eb965f2bca4464e";
pub const MODEL_FILE: &str = "Qwen_Qwen3-4B-Instruct-2507-Q4_K_M.gguf";

pub fn model_path(dir: PathBuf) -> PathBuf {
    dir.join("models").join(MODEL_FILE)
}

pub fn exists(dir: PathBuf) -> bool {
    model_path(dir).exists()
}

pub fn download(dir: PathBuf, progress: impl Fn(u64, u64)) -> Result<(), String> {
    std::fs::create_dir_all(dir.join("models")).map_err(|e| e.to_string())?;
    let target = model_path(dir);
    if target.is_file() {
        let mut f = File::open(&target).map_err(|e| e.to_string())?;
        let mut hasher = Sha256::new();
        let mut b = [0u8; 65536];
        loop {
            let n = f.read(&mut b).map_err(|e| e.to_string())?;
            if n == 0 { break; }
            hasher.update(&b[..n]);
        }
        if format!("{:x}", hasher.finalize()) == MODEL_SHA256 {
            progress(1, 1);
            return Ok(());
        }
        std::fs::remove_file(&target).map_err(|e| e.to_string())?;
    }
    // Download to a .part file so an interrupted run never leaves a
    // corrupt model at the final path.
    let part = target.with_extension("gguf.part");
    let _ = std::fs::remove_file(&part);
    let resp = reqwest::blocking::get(MODEL_URL)
        .map_err(|e| e.to_string())?
        .error_for_status()
        .map_err(|e| e.to_string())?;
    let total = resp.content_length().unwrap_or(0);
    let mut file = File::create(&part).map_err(|e| e.to_string())?;
    let mut downloaded = 0u64;
    let mut buf = [0u8; 65536];
    let mut reader = resp;
    loop {
        let n = reader.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 { break; }
        file.write_all(&buf[..n]).map_err(|e| e.to_string())?;
        downloaded += n as u64;
        progress(downloaded, total);
    }
    drop(file);
    // verify sha
    let mut f = File::open(&part).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut b = [0u8; 65536];
    loop {
        let n = f.read(&mut b).map_err(|e| e.to_string())?;
        if n == 0 { break; }
        hasher.update(&b[..n]);
    }
    let hex = format!("{:x}", hasher.finalize());
    if hex != MODEL_SHA256 {
        let _ = std::fs::remove_file(&part);
        return Err(format!("SHA256 mismatch: {} != {}", hex, MODEL_SHA256));
    }
    std::fs::rename(&part, &target).map_err(|e| e.to_string())?;
    Ok(())
}
