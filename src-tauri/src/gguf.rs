//! GGUF header parser + compatibility gate (Stage 1).
//!
//! Reads only the header (metadata KVs + tensor infos) of a GGUF file and
//! decides whether the bundled llama-server (b13269) can load it. The gate
//! exists because some vendors ship tensor types / MTP draft tensors that
//! stock llama.cpp cannot load; those must be rejected in the UI with a
//! plain reason BEFORE any launch attempt, never discovered via a crash.
//!
//! Compatibility rule (empirical, calibrated on the installed Bonsai 2
//! files: arch `qwen35`, tensor types {42=Q2_0, 30=BF16, 0=F32} main,
//! {0, 8=Q8_0, 1=F16} mmproj):
//! - every tensor's ggml type id must be in the stock allowlist below;
//! - no tensor name may reference MTP/nextn draft layers;
//! - the file must parse as a structurally valid GGUF v2/v3 header.
//!
//! Anything else is rejected with the offending type/name in the reason.

use serde::Serialize;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

#[derive(Debug, Clone, Serialize)]
pub struct GgufInfo {
    pub version: u32,
    pub tensor_count: u64,
    pub architecture: Option<String>,
    pub quantization_version: Option<u64>,
    pub file_type: Option<u64>,
    pub context_length: Option<u64>,
    /// Dominant quantization label (e.g. "Q2_0"), best-effort from tensor types.
    pub quant_label: String,
    /// (ggml type id, tensor count) histogram, sorted by count desc.
    pub tensor_types: Vec<(u32, u64)>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CompatVerdict {
    pub compatible: bool,
    pub reason: String,
}

/// Stock ggml tensor type ids supported by llama.cpp b13269 (legacy + K-quants
/// + i-quants + ternary TQ + MXFP4 + Q2_0). Fork-only types (PrismML PTQ/PQ
///   families) fall outside this set and are rejected.
const ALLOWED_TENSOR_TYPES: &[u32] = &[
    0,  // F32
    1,  // F16
    2,  // Q4_0
    3,  // Q4_1
    4,  // Q4_2
    5,  // Q4_3
    6,  // Q5_0
    7,  // Q5_1
    8,  // Q8_0
    9,  // Q8_1
    10, // Q2_K
    11, // Q3_K
    12, // Q4_K
    13, // Q5_K
    14, // Q6_K
    15, // Q8_K
    16, // IQ2_XXS
    17, // IQ2_XS
    18, // IQ3_XXS
    19, // IQ1_S
    20, // IQ1_M
    21, // IQ2_S
    22, // IQ3_S
    23, // IQ4_NL
    24, // IQ4_XS
    25, // I8
    28, // I16 (some builds)
    30, // BF16
    31, // Q4_0_4_4 (ARM) / F32 variant bytes in some builds — kept, harmless on x86 stacks
    34, // TQ1_0
    35, // TQ2_0
    39, // MXFP4
    42, // Q2_0 (ternary; confirmed on installed Bonsai 2 files)
];

pub fn tensor_type_name(id: u32) -> &'static str {
    match id {
        0 => "F32",
        1 => "F16",
        2 => "Q4_0",
        3 => "Q4_1",
        6 => "Q5_0",
        7 => "Q5_1",
        8 => "Q8_0",
        9 => "Q8_1",
        10 => "Q2_K",
        11 => "Q3_K",
        12 => "Q4_K",
        13 => "Q5_K",
        14 => "Q6_K",
        15 => "Q8_K",
        16 => "IQ2_XXS",
        17 => "IQ2_XS",
        19 => "IQ1_S",
        20 => "IQ1_M",
        30 => "BF16",
        34 => "TQ1_0",
        35 => "TQ2_0",
        39 => "MXFP4",
        42 => "Q2_0",
        _ => "unknown",
    }
}

const MAX_STRING_BYTES: u64 = 8 * 1024 * 1024;

struct Reader<R: Read + Seek> {
    inner: R,
}

impl<R: Read + Seek> Reader<R> {
    fn read_exact(&mut self, n: usize) -> Result<Vec<u8>, String> {
        let mut buf = vec![0u8; n];
        self.inner
            .read_exact(&mut buf)
            .map_err(|e| format!("truncated GGUF header: {e}"))?;
        Ok(buf)
    }
    fn u32(&mut self) -> Result<u32, String> {
        Ok(u32::from_le_bytes(self.read_exact(4)?.try_into().unwrap()))
    }
    fn u64(&mut self) -> Result<u64, String> {
        Ok(u64::from_le_bytes(self.read_exact(8)?.try_into().unwrap()))
    }
    fn skip(&mut self, n: u64) -> Result<(), String> {
        self.inner
            .seek(SeekFrom::Current(n as i64))
            .map_err(|e| format!("seek failed in GGUF header: {e}"))?;
        Ok(())
    }
    fn string(&mut self) -> Result<String, String> {
        let len = self.u64()?;
        if len > MAX_STRING_BYTES {
            return Err(format!("GGUF string too long ({len} bytes) — corrupt header"));
        }
        let bytes = self.read_exact(len as usize)?;
        Ok(String::from_utf8_lossy(&bytes).into_owned())
    }
    /// Skip a metadata value of the given GGUF type, returning a lossy
    /// rendering for the few keys we surface (strings/numbers only).
    fn skip_value(&mut self, ty: u32) -> Result<Option<String>, String> {
        match ty {
            0 | 1 | 7 => {
                self.skip(1)?;
                Ok(None)
            }
            2 | 3 => {
                self.skip(2)?;
                Ok(None)
            }
            4..=6 => {
                let b = self.read_exact(4)?;
                Ok(Some(match ty {
                    4 => u32::from_le_bytes(b.try_into().unwrap()).to_string(),
                    5 => i32::from_le_bytes(b.try_into().unwrap()).to_string(),
                    _ => f32::from_le_bytes(b.try_into().unwrap()).to_string(),
                }))
            }
            8 => Ok(Some(self.string()?)),
            9 => {
                let elem_ty = self.u32()?;
                let count = self.u64()?;
                if elem_ty == 8 {
                    for _ in 0..count {
                        let len = self.u64()?;
                        if len > MAX_STRING_BYTES {
                            return Err("GGUF string array element too long — corrupt header".into());
                        }
                        self.skip(len)?;
                    }
                } else {
                    let elem_size = match elem_ty {
                        0 | 1 | 7 => 1,
                        2 | 3 => 2,
                        4..=6 => 4,
                        10..=12 => 8,
                        other => return Err(format!("unknown GGUF metadata array element type {other}")),
                    };
                    self.skip(count.saturating_mul(elem_size))?;
                }
                Ok(None)
            }
            10..=12 => Ok(Some(self.u64()?.to_string())),
            other => Err(format!("unknown GGUF metadata type {other} — corrupt or newer-than-supported header")),
        }
    }
}

/// Parse the GGUF header at `path`. Reads metadata + tensor infos only
/// (streaming seeks over large tokenizer arrays).
pub fn parse_gguf(path: &Path) -> Result<GgufInfo, String> {
    let file = std::fs::File::open(path).map_err(|e| format!("cannot open model file: {e}"))?;
    let mut r = Reader { inner: file };
    let magic = r.read_exact(4)?;
    if magic != b"GGUF" {
        return Err("not a GGUF file (bad magic)".into());
    }
    let version = r.u32()?;
    if !(2..=3).contains(&version) {
        return Err(format!("unsupported GGUF version {version}"));
    }
    let tensor_count = r.u64()?;
    let kv_count = r.u64()?;

    let mut architecture = None;
    let mut quantization_version = None;
    let mut file_type = None;
    let mut context_length = None;
    for _ in 0..kv_count {
        let key = r.string()?;
        let ty = r.u32()?;
        let value = r.skip_value(ty)?;
        let is_ctx = key.ends_with(".context_length");
        match key.as_str() {
            "general.architecture" => architecture = value,
            "general.quantization_version" => quantization_version = value.and_then(|v| v.parse().ok()),
            "general.file_type" => file_type = value.and_then(|v| v.parse().ok()),
            _ if is_ctx && context_length.is_none() => {
                context_length = value.and_then(|v| v.parse().ok());
            }
            _ => {}
        }
    }

    let mut hist: Vec<(u32, u64)> = Vec::new();
    for _ in 0..tensor_count {
        let _name = r.string()?;
        let ndims = r.u32()?;
        r.skip(ndims.saturating_mul(8) as u64)?;
        let ty = r.u32()?;
        r.skip(8)?; // offset
        match hist.iter_mut().find(|(t, _)| *t == ty) {
            Some((_, c)) => *c += 1,
            None => hist.push((ty, 1)),
        }
    }
    hist.sort_by_key(|a| std::cmp::Reverse(a.1));
    let quant_label = hist
        .iter()
        .find(|(t, _)| tensor_type_name(*t) != "unknown")
        .map(|(t, _)| tensor_type_name(*t).to_string())
        .unwrap_or_else(|| "unknown".into());

    Ok(GgufInfo {
        version,
        tensor_count,
        architecture,
        quantization_version,
        file_type,
        context_length,
        quant_label,
        tensor_types: hist,
    })
}

/// Re-scan tensor names for MTP markers. Called by `check_compatible` via a
/// second lightweight pass so the hot parse stays allocation-light.
fn has_mtp_tensors(path: &Path) -> Result<Option<String>, String> {
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut r = Reader { inner: file };
    r.skip(4 + 4)?;
    let tensor_count = r.u64()?;
    let kv_count = r.u64()?;
    for _ in 0..kv_count {
        let _key = r.string()?;
        let ty = r.u32()?;
        r.skip_value(ty)?;
    }
    for _ in 0..tensor_count {
        let name = r.string()?;
        let lower = name.to_ascii_lowercase();
        if lower.contains("nextn") || lower.contains("mtp") {
            return Ok(Some(name));
        }
        let ndims = r.u32()?;
        r.skip(ndims.saturating_mul(8) as u64)?;
        r.skip(4 + 8)?;
    }
    Ok(None)
}

/// Compatibility verdict for a GGUF file against the bundled engine.
pub fn check_compatible(path: &Path) -> CompatVerdict {
    let info = match parse_gguf(path) {
        Ok(i) => i,
        Err(e) => {
            return CompatVerdict {
                compatible: false,
                reason: format!("This file is not a readable GGUF model ({e}). It cannot be loaded by the bundled engine."),
            };
        }
    };
    for (ty, count) in &info.tensor_types {
        if !ALLOWED_TENSOR_TYPES.contains(ty) {
            return CompatVerdict {
                compatible: false,
                reason: format!(
                    "This model uses tensor type {ty} (name {}, {count} tensors), which the bundled llama.cpp does not support — this is likely a fork-only quantization (e.g. PrismML PTQ/PQ) or an MTP draft variant. Pick a stock quantization (Q2_0, Q4_K_M, Q8_0, …) instead.",
                    tensor_type_name(*ty)
                ),
            };
        }
    }
    match has_mtp_tensors(path) {
        Ok(Some(name)) => CompatVerdict {
            compatible: false,
            reason: format!(
                "This is an MTP (multi-token-prediction) draft variant (tensor \"{name}\"); the bundled engine cannot load it. Download the non-MTP file instead."
            ),
        },
        Ok(None) => CompatVerdict {
            compatible: true,
            reason: format!(
                "Compatible: GGUF v{}, arch {}, quant {}.",
                info.version,
                info.architecture.as_deref().unwrap_or("?"),
                info.quant_label
            ),
        },
        Err(e) => CompatVerdict {
            compatible: false,
            reason: format!("Could not verify model compatibility ({e})."),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::path::PathBuf;

    fn write_gguf(dir: &Path, name: &str, tensor_types: &[u32], tensor_names: &[&str], magic: &[u8; 4]) -> PathBuf {
        let path = dir.join(name);
        let mut f = std::fs::File::create(&path).unwrap();
        f.write_all(magic).unwrap();
        f.write_all(&3u32.to_le_bytes()).unwrap();
        f.write_all(&(tensor_types.len() as u64).to_le_bytes()).unwrap();
        f.write_all(&3u64.to_le_bytes()).unwrap(); // kv count
        let kv = |f: &mut std::fs::File, k: &str, ty: u32, v: &[u8]| {
            f.write_all(&(k.len() as u64).to_le_bytes()).unwrap();
            f.write_all(k.as_bytes()).unwrap();
            f.write_all(&ty.to_le_bytes()).unwrap();
            f.write_all(v).unwrap();
        };
        kv(&mut f, "general.architecture", 8, &{
            let s = "qwen35";
            let mut b = (s.len() as u64).to_le_bytes().to_vec();
            b.extend_from_slice(s.as_bytes());
            b
        });
        kv(&mut f, "general.file_type", 4, &41u32.to_le_bytes());
        kv(&mut f, "qwen35.context_length", 4, &262144u32.to_le_bytes());
        for (i, &ty) in tensor_types.iter().enumerate() {
            let n = tensor_names.get(i).copied().unwrap_or("blk.0.attn_q.weight");
            f.write_all(&(n.len() as u64).to_le_bytes()).unwrap();
            f.write_all(n.as_bytes()).unwrap();
            f.write_all(&2u32.to_le_bytes()).unwrap(); // ndims
            f.write_all(&8u64.to_le_bytes()).unwrap();
            f.write_all(&8u64.to_le_bytes()).unwrap();
            f.write_all(&ty.to_le_bytes()).unwrap();
            f.write_all(&0u64.to_le_bytes()).unwrap();
        }
        path
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("wb-gguf-test-{}-{tag}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn parses_header_and_labels_quant() {
        let d = temp_dir("parse");
        let p = write_gguf(&d, "ok.gguf", &[42, 42, 0, 30], &["a", "b", "c", "d"], b"GGUF");
        let info = parse_gguf(&p).unwrap();
        assert_eq!(info.version, 3);
        assert_eq!(info.architecture.as_deref(), Some("qwen35"));
        assert_eq!(info.file_type, Some(41));
        assert_eq!(info.context_length, Some(262144));
        assert_eq!(info.quant_label, "Q2_0");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn stock_types_are_compatible() {
        let d = temp_dir("compat");
        let p = write_gguf(&d, "stock.gguf", &[42, 30, 0, 8, 12], &["a", "b", "c", "d", "e"], b"GGUF");
        let v = check_compatible(&p);
        assert!(v.compatible, "expected compatible, got: {}", v.reason);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn unknown_tensor_type_is_rejected_with_reason() {
        let d = temp_dir("unknown");
        let p = write_gguf(&d, "fork.gguf", &[99, 0], &["a", "b"], b"GGUF");
        let v = check_compatible(&p);
        assert!(!v.compatible);
        assert!(v.reason.contains("99"), "reason names the type: {}", v.reason);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn mtp_draft_tensors_are_rejected() {
        let d = temp_dir("mtp");
        let p = write_gguf(&d, "mtp.gguf", &[42, 0], &["blk.0.attn_q.weight", "blk.62.nextn.eh_proj.weight"], b"GGUF");
        let v = check_compatible(&p);
        assert!(!v.compatible);
        assert!(v.reason.contains("MTP"), "reason: {}", v.reason);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn bad_magic_is_rejected() {
        let d = temp_dir("magic");
        let p = write_gguf(&d, "bad.gguf", &[0], &["a"], b"NOPE");
        let v = check_compatible(&p);
        assert!(!v.compatible);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn empty_file_is_rejected() {
        let d = temp_dir("empty");
        let p = d.join("empty.gguf");
        std::fs::write(&p, []).unwrap();
        let v = check_compatible(&p);
        assert!(!v.compatible);
        assert!(v.reason.contains("not a readable GGUF"), "reason: {}", v.reason);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn truncated_valid_magic_is_rejected_without_panic() {
        let d = temp_dir("trunc");
        let p = write_gguf(&d, "trunc.gguf", &[42], &["a"], b"GGUF");
        let f = std::fs::OpenOptions::new().write(true).open(&p).unwrap();
        f.set_len(14).unwrap();
        let v = check_compatible(&p);
        assert!(!v.compatible);
        assert!(v.reason.contains("not a readable GGUF"), "reason: {}", v.reason);
        let _ = std::fs::remove_dir_all(&d);
    }
}
