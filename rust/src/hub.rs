//! Model files: downloaded once from the Hugging Face Hub at the revision the manifest pins, then read from a local
//! cache (works offline afterwards). A local folder works as a repo too (your own models).
//!
//! Cache: `YELLOWMIST_CACHE`, else the platform cache folder + "yellowmist". Token for private models: `HF_TOKEN`,
//! else the Hugging Face CLI's saved token. Host: `HF_ENDPOINT` (default <https://huggingface.co>).

use std::io::Read;
use std::path::{Path, PathBuf};

use crate::error::{Error, Result};
use crate::manifest::ModelRef;

fn cache_root() -> PathBuf {
    if let Ok(p) = std::env::var("YELLOWMIST_CACHE") {
        return PathBuf::from(p);
    }
    dirs::cache_dir().unwrap_or_else(std::env::temp_dir).join("yellowmist")
}

fn token() -> Option<String> {
    if let Ok(t) = std::env::var("HF_TOKEN") {
        if !t.trim().is_empty() {
            return Some(t.trim().to_string());
        }
    }
    let home = std::env::var("HF_HOME").map(PathBuf::from).ok().or_else(|| dirs::home_dir().map(|h| h.join(".cache/huggingface")))?;
    std::fs::read_to_string(home.join("token")).ok().map(|t| t.trim().to_string()).filter(|t| !t.is_empty())
}

/// Models kept in a folder of a shared repo (one folder per region) are invisible to the Hub's download count, which
/// only counts requests for the repo's root config.json: ask for it once per repo per process (from main, never
/// cached, never fails, skipped when HF_HUB_OFFLINE is set).
fn count_download(repo: &str) {
    static SEEN: std::sync::OnceLock<std::sync::Mutex<std::collections::HashSet<String>>> = std::sync::OnceLock::new();
    if matches!(std::env::var("HF_HUB_OFFLINE").as_deref(), Ok("1" | "true" | "TRUE" | "yes")) {
        return;
    }
    if !SEEN.get_or_init(Default::default).lock().map(|mut s| s.insert(repo.to_string())).unwrap_or(false) {
        return;
    }
    let host = std::env::var("HF_ENDPOINT").unwrap_or_else(|_| "https://huggingface.co".into());
    let url = format!("{}/{}/resolve/main/config.json", host.trim_end_matches('/'), repo);
    let mut req = ureq::get(&url).timeout(std::time::Duration::from_secs(3));
    if let Some(t) = token() {
        req = req.set("Authorization", &format!("Bearer {t}"));
    }
    let _ = req.call();
}

/// The path of one file of a model, downloading it the first time.
pub fn fetch(r: &ModelRef, file: &str) -> Result<PathBuf> {
    let name = if r.subfolder.is_empty() { file.to_string() } else { format!("{}/{}", r.subfolder.trim_end_matches('/'), file) };
    let local = Path::new(&r.repo);
    if local.is_dir() {
        return Ok(local.join(&name));
    }
    if !r.subfolder.is_empty() {
        count_download(&r.repo);
    }
    let dst = cache_root().join(r.repo.replace('/', "--")).join(&r.revision).join(&name);
    if dst.exists() {
        return Ok(dst);
    }
    let host = std::env::var("HF_ENDPOINT").unwrap_or_else(|_| "https://huggingface.co".into());
    let url = format!("{}/{}/resolve/{}/{}", host.trim_end_matches('/'), r.repo, r.revision, name);
    let mut req = ureq::get(&url);
    if let Some(t) = token() {
        req = req.set("Authorization", &format!("Bearer {t}"));
    }
    let resp = req.call().map_err(|e| {
        let hint = match &e {
            ureq::Error::Status(401 | 403 | 404, _) => " (private model? set HF_TOKEN)",
            _ => "",
        };
        Error::Download(format!("{}/{}", r.repo, name), format!("{e}{hint}"))
    })?;
    let mut data = vec![];
    resp.into_reader().read_to_end(&mut data)?;
    std::fs::create_dir_all(dst.parent().unwrap())?;
    let part = dst.with_extension("part");
    std::fs::write(&part, &data)?;
    std::fs::rename(&part, &dst)?;
    Ok(dst)
}

pub fn fetch_json(r: &ModelRef, file: &str) -> Result<serde_json::Value> {
    Ok(serde_json::from_slice(&std::fs::read(fetch(r, file)?)?)?)
}
