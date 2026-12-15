//! Hugging Face API client (Stage 1) — runs ONLY in Rust: the webview CSP
//! allows loopback connect-src only, so any HF traffic from JS would be
//! silently blocked. Search + file listing are anonymous-friendly; an
//! optional personal token (stored in the OS credential store via keyring,
//! never in settings.json, never returned to the webview) unlocks gated
//! repos.

use serde::Serialize;

const SERVICE: &str = "com.diego.whiteboard";
const HF_USER: &str = "huggingface-token";

fn entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, HF_USER).map_err(|e| e.to_string())
}

pub fn set_hf_token(token: &str) -> Result<(), String> {
    let t = token.trim();
    if t.is_empty() {
        return clear_hf_token();
    }
    entry()?.set_password(t).map_err(|e| e.to_string())
}

pub fn get_hf_token() -> Option<String> {
    entry().ok()?.get_password().ok().filter(|s| !s.is_empty())
}

pub fn has_hf_token() -> bool {
    get_hf_token().is_some()
}

pub fn clear_hf_token() -> Result<(), String> {
    match entry()?.delete_credential() {
        Ok(()) => Ok(()),
        Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

fn client() -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .user_agent("whiteboard-app/0.1")
        .build()
        .map_err(|e| e.to_string())
}

#[derive(Debug, Serialize)]
pub struct HfSearchHit {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub downloads: Option<u64>,
    pub gated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pipeline_tag: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct HfFile {
    pub name: String,
    pub size: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sha256: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct HfRepo {
    pub id: String,
    pub gated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub license: Option<String>,
    pub files: Vec<HfFile>,
}

/// GET /api/models?search=… (GGUF repos surface via the search term; the
/// file list of a chosen repo is the real compatibility authority).
pub fn search(query: &str) -> Result<Vec<HfSearchHit>, String> {
    let q = query.trim();
    let url = if q.is_empty() {
        "https://huggingface.co/api/models?sort=downloads&direction=-1&limit=24".to_string()
    } else {
        format!(
            "https://huggingface.co/api/models?search={}&sort=downloads&direction=-1&limit=24",
            urlencode(q)
        )
    };
    let mut req = client()?.get(&url);
    if let Some(t) = get_hf_token() {
        req = req.header("Authorization", format!("Bearer {t}"));
    }
    let resp = req.send().map_err(|e| e.to_string())?;
    let status = resp.status();
    let body: serde_json::Value = resp
        .json()
        .map_err(|e| format!("Hugging Face search failed (HTTP {status}): {e}"))?;
    let mut hits = Vec::new();
    if let Some(arr) = body.as_array() {
        for item in arr {
            let id = item.get("id").and_then(|v| v.as_str()).unwrap_or_default().to_string();
            if id.is_empty() {
                continue;
            }
            hits.push(HfSearchHit {
                id,
                downloads: item.get("downloads").and_then(|v| v.as_u64()),
                gated: item.get("gated").and_then(|v| v.as_bool()).unwrap_or(false),
                pipeline_tag: item.get("pipeline_tag").and_then(|v| v.as_str()).map(|s| s.to_string()),
            });
        }
    }
    Ok(hits)
}

/// GET /api/models/{repo}?blobs=true — file names, sizes, and LFS SHAs.
pub fn repo_files(repo: &str) -> Result<HfRepo, String> {
    let repo = repo.trim().trim_matches('/');
    if repo.is_empty() || repo.contains("..") {
        return Err("enter a repository like prism-ml/Ternary-Bonsai-2.5-27B-GGUF".into());
    }
    let url = format!("https://huggingface.co/api/models/{repo}?blobs=true");
    let mut req = client()?.get(&url);
    if let Some(t) = get_hf_token() {
        req = req.header("Authorization", format!("Bearer {t}"));
    }
    let resp = req.send().map_err(|e| e.to_string())?;
    let status = resp.status().as_u16();
    if status == 401 || status == 403 {
        return Err("Hugging Face refused this repository (401/403) — it may be gated: accept the license on the repo page and/or paste an access token above, then retry.".into());
    }
    if status == 404 {
        return Err(format!("repository not found: {repo}"));
    }
    let body: serde_json::Value = resp
        .json()
        .map_err(|e| format!("Hugging Face repo request failed (HTTP {status}): {e}"))?;
    let gated = body.get("gated").and_then(|v| v.as_bool()).unwrap_or(false);
    let license = body
        .get("cardData")
        .and_then(|c| c.get("license"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let mut files = Vec::new();
    if let Some(arr) = body.get("siblings").and_then(|v| v.as_array()) {
        for s in arr {
            let Some(name) = s.get("rfilename").and_then(|v| v.as_str()) else { continue };
            files.push(HfFile {
                name: name.to_string(),
                size: s.get("size").and_then(|v| v.as_u64()).unwrap_or(0),
                sha256: s
                    .get("lfs")
                    .and_then(|l| l.get("oid"))
                    .or_else(|| s.get("lfs").and_then(|l| l.get("sha256")))
                    .and_then(|v| v.as_str())
                    .map(|x| x.to_string()),
            });
        }
    }
    files.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(HfRepo { id: repo.to_string(), gated, license, files })
}

pub fn resolve_url(repo: &str, file: &str) -> String {
    format!("https://huggingface.co/{}/resolve/main/{}", repo.trim().trim_matches('/'), file)
}

/// Minimal percent-encoding for a query value (unreserved set kept).
fn urlencode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn urlencode_basics() {
        assert_eq!(urlencode("bonsai 2.5 gguf"), "bonsai%202.5%20gguf");
        assert_eq!(urlencode("a/b"), "a%2Fb");
    }

    #[test]
    fn token_roundtrip_via_keyring() {
        // Real OS keyring on the dev machine; cleaned up afterwards.
        let _ = clear_hf_token();
        set_hf_token("hf_test_token_value").unwrap();
        assert!(has_hf_token());
        assert_eq!(get_hf_token().as_deref(), Some("hf_test_token_value"));
        clear_hf_token().unwrap();
        assert!(!has_hf_token());
    }
}
