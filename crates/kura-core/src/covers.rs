//! Covers from the sites, kept on Kura's disk.
//!
//! AniWorld and SerienStream answer every cover slowly (behind DDoS-Guard, more than half a
//! second each) and forbid browsers to keep them (`no-store`), so a genre page loaded every
//! cover anew on each visit and while scrolling. Kura fetches a cover once, keeps it in
//! `<data>/covers`, and serves it to browsers that may keep it for a month. Covers of a list
//! of titles are fetched ahead, a few at a time, as soon as the list is read.

use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex, PoisonError},
    time::{Duration, SystemTime},
};

use sha2::{Digest, Sha256};
use tokio::sync::{Mutex as AsyncMutex, Semaphore};

use crate::{Core, CoreError, Result, auth::hex};

/// The hosts whose covers Kura keeps; any other address is refused, so this is no open proxy.
const HOSTS: [&str; 3] = ["aniworld.to", "serienstream.to", "s.to"];

/// A kept cover is fetched again after this long, in case the site changed it.
const KEEP_FOR: Duration = Duration::from_secs(30 * 24 * 60 * 60);

/// No cover is larger; anything bigger is not a cover.
const MOST_BYTES: usize = 5 * 1024 * 1024;

/// Covers fetched ahead at the same time, so the site is not flooded.
const AHEAD_AT_ONCE: usize = 24;

/// A cover as browsers get it.
pub struct Cover {
    pub bytes: Vec<u8>,
    pub content_type: &'static str,
}

/// Covers being fetched, and how many may be fetched ahead at once.
pub(crate) struct Covers {
    ahead: Semaphore,
    /// One fetch per cover: a browser asking for a cover that is on its way waits for it
    /// instead of fetching it a second time.
    fetching: Mutex<HashMap<String, Arc<AsyncMutex<()>>>>,
}

impl Default for Covers {
    fn default() -> Self {
        Self {
            ahead: Semaphore::new(AHEAD_AT_ONCE),
            fetching: Mutex::default(),
        }
    }
}

/// The image types a cover may have, by the file ending Kura keeps it under.
const TYPES: [(&str, &str); 5] = [
    ("webp", "image/webp"),
    ("jpg", "image/jpeg"),
    ("png", "image/png"),
    ("avif", "image/avif"),
    ("gif", "image/gif"),
];

impl Core {
    /// The cover at `url`, from the disk or else from the site.
    pub async fn cover(&self, url: &str) -> Result<Cover> {
        let wanted = allowed(url).ok_or(CoreError::Invalid("not a cover of a site"))?;
        if let Some(kept) = self.kept_cover(url) {
            return Ok(kept);
        }
        let lock = self.cover_lock(url);
        let fetched = async {
            let _one = lock.lock().await;
            // Fetched while this waited.
            if let Some(kept) = self.kept_cover(url) {
                return Ok(kept);
            }
            let (bytes, content_type) = fetch(&wanted).await?;
            self.keep_cover(url, &bytes, content_type);
            Ok(Cover {
                bytes,
                content_type,
            })
        }
        .await;
        self.drop_cover_lock(url, &lock);
        fetched
    }

    fn cover_lock(&self, url: &str) -> Arc<AsyncMutex<()>> {
        self.covers
            .fetching
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .entry(url.to_owned())
            .or_default()
            .clone()
    }

    /// Forgets a cover's lock once nobody else holds it.
    fn drop_cover_lock(&self, url: &str, lock: &Arc<AsyncMutex<()>>) {
        let mut fetching = self
            .covers
            .fetching
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        // This one, and the one in the map.
        if Arc::strong_count(lock) <= 2 {
            fetching.remove(url);
        }
    }

    /// Fetches the covers of a list ahead, in the background and in its order, so they are
    /// on the disk by the time the browser asks.
    pub fn fetch_covers_ahead<'a>(self: &Arc<Self>, urls: impl IntoIterator<Item = &'a str>) {
        let urls: Vec<String> = urls
            .into_iter()
            .filter(|url| allowed(url).is_some())
            .filter(|url| self.kept_cover(url).is_none())
            .map(str::to_owned)
            .collect();
        for url in urls {
            let core = self.clone();
            tokio::spawn(async move {
                let Ok(_turn) = core.covers.ahead.acquire().await else {
                    return;
                };
                if let Err(err) = core.cover(&url).await {
                    tracing::debug!("cover {url} could not be fetched: {err}");
                }
            });
        }
    }

    fn covers_dir(&self) -> Option<PathBuf> {
        let dir = self.data_dir.lock().unwrap_or_else(PoisonError::into_inner);
        dir.as_ref().map(|dir| dir.join("covers"))
    }

    /// Where a cover is kept, without its file ending.
    fn kept_cover_path(&self, url: &str) -> Option<PathBuf> {
        Some(
            self.covers_dir()?
                .join(hex(&Sha256::digest(url.as_bytes()))),
        )
    }

    fn kept_cover(&self, url: &str) -> Option<Cover> {
        let base = self.kept_cover_path(url)?;
        TYPES.iter().find_map(|(ending, content_type)| {
            let path = base.with_extension(ending);
            if !fresh(&path) {
                return None;
            }
            Some(Cover {
                bytes: std::fs::read(&path).ok()?,
                content_type,
            })
        })
    }

    /// Writes a cover to the disk, whole or not at all.
    fn keep_cover(&self, url: &str, bytes: &[u8], content_type: &str) {
        let (Some(base), Some((ending, _))) = (
            self.kept_cover_path(url),
            TYPES.iter().find(|(_, kind)| *kind == content_type),
        ) else {
            return;
        };
        let path = base.with_extension(ending);
        let kept = path
            .parent()
            .map_or(Ok(()), std::fs::create_dir_all)
            .and_then(|()| {
                let part = path.with_extension(format!("{ending}.part"));
                std::fs::write(&part, bytes)?;
                std::fs::rename(&part, &path)
            });
        if let Err(err) = kept {
            tracing::warn!("could not keep a cover at {}: {err}", path.display());
        }
    }
}

/// Whether a kept cover is there and young enough.
fn fresh(path: &std::path::Path) -> bool {
    path.metadata()
        .and_then(|meta| meta.modified())
        .is_ok_and(|at| {
            SystemTime::now()
                .duration_since(at)
                .is_ok_and(|age| age < KEEP_FOR)
        })
}

/// The address to fetch for a cover of a site, or nothing for any other address. AniWorld
/// hands out WebP, a quarter smaller than the JPEG its pages name, to anyone who asks.
fn allowed(url: &str) -> Option<reqwest::Url> {
    let mut parsed = reqwest::Url::parse(url).ok()?;
    let host = parsed.host_str()?.to_owned();
    if parsed.scheme() != "https" || !HOSTS.contains(&host.as_str()) {
        return None;
    }
    if host == "aniworld.to" {
        let query: Vec<(String, String)> = parsed
            .query_pairs()
            .map(|(key, value)| {
                let value = if key == "format" && value == "jpg" {
                    "webp".into()
                } else {
                    value.into_owned()
                };
                (key.into_owned(), value)
            })
            .collect();
        if !query.is_empty() {
            parsed.query_pairs_mut().clear().extend_pairs(query);
        }
    }
    Some(parsed)
}

async fn fetch(url: &reqwest::Url) -> Result<(Vec<u8>, &'static str)> {
    let failed = |err: reqwest::Error| CoreError::Site(kura_sites::SiteError::from(err));
    let http = kura_sites::http_client().map_err(failed)?;
    let answer = http
        .get(url.clone())
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(failed)?;
    let kind = answer
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|kind| kind.to_str().ok())
        .unwrap_or_default()
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    let content_type = TYPES
        .iter()
        .find(|(_, known)| *known == kind)
        .map(|(_, known)| *known)
        .ok_or(CoreError::Invalid("the site sent no image"))?;
    let bytes = answer.bytes().await.map_err(failed)?;
    if bytes.is_empty() || bytes.len() > MOST_BYTES {
        return Err(CoreError::Invalid("the site sent no image"));
    }
    Ok((bytes.to_vec(), content_type))
}

#[cfg(test)]
mod unit {
    use super::allowed;

    #[test]
    fn only_site_covers_are_fetched_and_aniworld_ones_as_webp() {
        assert_eq!(
            allowed("https://aniworld.to/media/images/channel/desktop/x-1?format=jpg")
                .unwrap()
                .as_str(),
            "https://aniworld.to/media/images/channel/desktop/x-1?format=webp"
        );
        assert_eq!(
            allowed("https://serienstream.to/public/img/cover/x.jpg")
                .unwrap()
                .as_str(),
            "https://serienstream.to/public/img/cover/x.jpg"
        );
        for refused in [
            "http://aniworld.to/x.jpg",
            "https://evil.example/x.jpg",
            "https://aniworld.to.evil.example/x.jpg",
            "https://127.0.0.1/x.jpg",
            "file:///etc/passwd",
            "not a url",
        ] {
            assert!(allowed(refused).is_none(), "{refused}");
        }
    }
}
