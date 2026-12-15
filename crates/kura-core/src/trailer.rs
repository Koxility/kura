//! A title's trailer next to its episodes, where Jellyfin plays it under Trailers:
//! `<series folder>/trailers/<Title> - Trailer.<ext>`.
//!
//! Look up a real title ID on IMDb first, then use TMDB or MyAnimeList (YouTube).
//! The trailer starts as soon as a title is queued, into the folder its episodes will go
//! to; a saved episode tries again if that first try did not get one. A failed attempt
//! cannot publish a partial video or block another provider.

mod imdb;

use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, Mutex, PoisonError},
    time::{Duration, Instant},
};

use kura_domain::{Job, OutputFormat, Settings, SiteId};
use serde::Deserialize;
use tokio::process::Command;

use crate::{Core, safe_name};

/// Jikan, MyAnimeList's free API; tests point Kura elsewhere.
const JIKAN_URL: &str = "https://api.jikan.moe/v4";

/// The program that downloads the video, unless `KURA_YTDLP` names another.
const YTDLP: &str = "yt-dlp";

/// A trailer download stops after this long.
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(10 * 60);

/// After a try found no trailer, the same title is asked again only this much later.
const RETRY_AFTER: Duration = Duration::from_secs(6 * 60 * 60);

/// Files that count as a trailer already there.
const VIDEOS: [&str; 4] = ["mkv", "mp4", "webm", "m4v"];

/// What the trailer search keeps: series folders whose trailer is being fetched, so two
/// episodes finishing together start one download, and where to ask.
pub(crate) struct Trailers {
    busy: Mutex<HashSet<PathBuf>>,
    /// Folders whose last try found no trailer, and when.
    tried: Mutex<HashMap<PathBuf, Instant>>,
    imdb: Mutex<String>,
    jikan: Mutex<String>,
    program: Mutex<String>,
}

impl Default for Trailers {
    fn default() -> Self {
        Self {
            busy: Mutex::default(),
            tried: Mutex::default(),
            imdb: Mutex::new(imdb::BASE.to_owned()),
            jikan: Mutex::new(JIKAN_URL.to_owned()),
            program: Mutex::new(std::env::var("KURA_YTDLP").unwrap_or_else(|_| YTDLP.to_owned())),
        }
    }
}

impl Trailers {
    /// Marks a folder as being worked on; false when it already is.
    fn claim(&self, series: &Path) -> bool {
        self.busy
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(series.to_owned())
    }

    fn tried_lately(&self, series: &Path) -> bool {
        self.tried
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(series)
            .is_some_and(|at| at.elapsed() < RETRY_AFTER)
    }

    fn note_tried(&self, series: &Path) {
        let mut tried = self.tried.lock().unwrap_or_else(PoisonError::into_inner);
        tried.retain(|_, at| at.elapsed() < RETRY_AFTER);
        tried.insert(series.to_owned(), Instant::now());
    }

    fn release(&self, series: &Path) {
        self.busy
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(series);
    }

    fn jikan(&self) -> String {
        self.jikan
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    fn program(&self) -> String {
        self.program
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }
}

impl Core {
    /// After an episode was saved at `episode`: fetches the title's trailer, unless it came
    /// already when the title was queued. A safety net for that first try.
    pub(crate) fn fetch_trailer(self: &Arc<Self>, job: &Job, episode: &Path) {
        // `<series>/Season 01/<file>`
        if let Some(series) = episode.parent().and_then(Path::parent) {
            self.fetch_trailer_into(job, series.to_owned());
        }
    }

    /// Fetches a title's trailer into `<series>/trailers` in the background, unless trailers
    /// are off, the folder has one, one is on its way, or a try found none a short while
    /// ago (so the episodes of a title without a trailer do not each ask again).
    pub(crate) fn fetch_trailer_into(self: &Arc<Self>, job: &Job, series: PathBuf) {
        let Ok(settings) = self.store.settings() else {
            return;
        };
        if !settings.trailers
            || has_trailer(&series.join("trailers"))
            || self.trailers.tried_lately(&series)
            || !self.trailers.claim(&series)
        {
            return;
        }
        let core = self.clone();
        let job = job.clone();
        tokio::spawn(async move {
            match core.download_trailer(&job, &series, &settings).await {
                Ok(path) => tracing::info!(
                    "saved the trailer of {} at {}",
                    job.series_title,
                    path.display()
                ),
                Err(reason) => {
                    tracing::info!("no trailer for {}: {reason}", job.series_title);
                    core.trailers.note_tried(&series);
                }
            }
            core.trailers.release(&series);
        });
    }

    /// Also used by the admin connection test, without writing a file.
    pub async fn imdb_trailer(&self, id: &str) -> crate::Result<Option<String>> {
        let base = self
            .trailers
            .imdb
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone();
        imdb::lookup(&base, id).await
    }

    async fn download_trailer(
        &self,
        job: &Job,
        series: &Path,
        settings: &Settings,
    ) -> Result<PathBuf, String> {
        let program = self.trailers.program();
        if !runs(&program).await {
            return Err(format!("{program} is not installed"));
        }
        let folder = series.join("trailers");
        let name = safe_name(&job.series_title).unwrap_or_else(|| job.episode.slug.clone());
        let id = job.imdb_id.as_deref().filter(|id| imdb::valid_title(id));
        if settings.imdb_trailers
            && let Some(id) = id
        {
            match self.imdb_trailer(id).await {
                Ok(Some(url)) => {
                    match save_video(&program, &url, &folder, &name, settings.output_format).await {
                        Ok(path) => return Ok(path),
                        Err(err) => tracing::info!("IMDb trailer download for {id} failed: {err}"),
                    }
                }
                Ok(None) => tracing::info!("IMDb lists no trailer for {id}"),
                Err(err) => tracing::info!("IMDb lookup for {id} failed: {err}"),
            }
        }
        let video = self
            .youtube_trailer(job, id, settings.seerr.tmdb_key.trim())
            .await
            .ok_or("no trailer available from the enabled sources")?;
        let url = format!("https://www.youtube.com/watch?v={video}");
        save_video(&program, &url, &folder, &name, settings.output_format).await
    }

    async fn youtube_trailer(
        &self,
        job: &Job,
        imdb: Option<&str>,
        tmdb_key: &str,
    ) -> Option<String> {
        if !tmdb_key.is_empty()
            && let Some(imdb) = imdb
        {
            match self.tmdb().trailers_by_imdb(tmdb_key, imdb).await {
                Ok(videos) => {
                    if let Some(video) = pick_tmdb(&videos) {
                        return Some(video);
                    }
                }
                Err(err) => tracing::info!("TMDB has no trailer for {imdb}: {err}"),
            }
        }
        // MyAnimeList lists anime only.
        if job.episode.site == SiteId::AniWorld {
            return jikan_trailer(&self.trailers.jikan(), &job.series_title).await;
        }
        None
    }

    /// Use local providers and an executable fixture in tests.
    #[cfg(test)]
    pub(crate) fn set_trailer_sources(&self, imdb: &str, jikan: &str, program: &str) {
        *self.trailers.imdb.lock().unwrap() = imdb.to_owned();
        *self.trailers.jikan.lock().unwrap() = jikan.to_owned();
        *self.trailers.program.lock().unwrap() = program.to_owned();
    }
}

/// Use a separate staging directory for each attempt. A failed IMDb download must
/// never be resumed with YouTube bytes, or be mistaken for a finished trailer.
async fn save_video(
    program: &str,
    url: &str,
    folder: &Path,
    name: &str,
    format: OutputFormat,
) -> Result<PathBuf, String> {
    tokio::fs::create_dir_all(folder)
        .await
        .map_err(|err| format!("could not create {}: {err}", folder.display()))?;
    let staging = tempfile::Builder::new()
        .prefix(".kura-")
        .tempdir_in(folder)
        .map_err(|err| format!("could not stage trailer: {err}"))?;
    let download = Command::new(program)
        .args([
            "--no-playlist",
            "--no-progress",
            "--quiet",
            // The best picture up to 1080p with its sound, in one file.
            "--format",
            "bv*[height<=1080]+ba/b[height<=1080]/b",
            "--merge-output-format",
            format.as_str(),
            "--remux-video",
            format.as_str(),
            "--paths",
        ])
        .arg(staging.path())
        .args(["--output", "video.%(ext)s"])
        .arg(url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .output();
    let output = tokio::time::timeout(DOWNLOAD_TIMEOUT, download)
        .await
        .map_err(|_| "the download took too long".to_owned())?
        .map_err(|err| format!("{program} did not start: {err}"))?;
    if !output.status.success() {
        let said = String::from_utf8_lossy(&output.stderr);
        let last = said
            .lines()
            .rev()
            .find(|line| !line.trim().is_empty())
            .unwrap_or("");
        return Err(format!("{program} failed: {last}"));
    }

    let video = staging.path().join(format!("video.{}", format.as_str()));
    if !video
        .metadata()
        .is_ok_and(|file| file.is_file() && file.len() > 0)
    {
        return Err(format!("{program} left no playable output"));
    }
    let target = folder.join(format!("{name} - Trailer.{}", format.as_str()));
    if has_trailer(folder) {
        return Err("a trailer was already added during the download".into());
    }
    tokio::fs::rename(video, &target)
        .await
        .map_err(|err| format!("could not save trailer: {err}"))?;
    Ok(target)
}

/// Whether a folder holds a video already.
fn has_trailer(folder: &Path) -> bool {
    std::fs::read_dir(folder).is_ok_and(|entries| {
        entries.flatten().any(|entry| {
            entry.path().is_file()
                && entry
                    .path()
                    .extension()
                    .and_then(|ext| ext.to_str())
                    .is_some_and(|ext| VIDEOS.contains(&ext.to_ascii_lowercase().as_str()))
        })
    })
}

/// Whether a program can be started at all.
async fn runs(program: &str) -> bool {
    Command::new(program)
        .arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .status()
        .await
        .is_ok_and(|status| status.success())
}

/// A video as TMDB lists it for a series.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub(crate) struct TmdbVideo {
    #[serde(default)]
    pub key: String,
    #[serde(default)]
    pub site: String,
    #[serde(default, rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub official: bool,
    #[serde(default)]
    pub iso_639_1: Option<String>,
}

/// The trailer to take from TMDB's videos: on YouTube, a trailer before a teaser, German
/// before English before Japanese before the rest, official before fan-made.
pub(crate) fn pick_tmdb(videos: &[TmdbVideo]) -> Option<String> {
    let language = |video: &TmdbVideo| match video.iso_639_1.as_deref() {
        Some("de") => 0,
        Some("en") => 1,
        Some("ja") => 2,
        _ => 3,
    };
    let kind = |video: &TmdbVideo| match video.kind.as_str() {
        "Trailer" => 0,
        "Teaser" => 1,
        _ => 2,
    };
    videos
        .iter()
        .filter(|video| video.site == "YouTube" && is_youtube_id(&video.key) && kind(video) < 2)
        .min_by_key(|video| (kind(video), language(video), !video.official))
        .map(|video| video.key.clone())
}

#[derive(Deserialize)]
struct JikanPage {
    #[serde(default)]
    data: Vec<JikanAnime>,
}

#[derive(Deserialize)]
struct JikanAnime {
    #[serde(default)]
    title: String,
    #[serde(default)]
    title_english: Option<String>,
    #[serde(default)]
    titles: Vec<JikanTitle>,
    #[serde(default)]
    trailer: JikanTrailer,
}

#[derive(Deserialize)]
struct JikanTitle {
    #[serde(default)]
    title: String,
}

#[derive(Default, Deserialize)]
struct JikanTrailer {
    #[serde(default)]
    youtube_id: Option<String>,
    #[serde(default)]
    embed_url: Option<String>,
}

/// Jikan's trailer for the anime of exactly this name, in any of its names. A close name
/// is not enough: a wrong trailer is worse than none.
async fn jikan_trailer(jikan: &str, title: &str) -> Option<String> {
    let http = kura_sites::http_client().ok()?;
    let answer = http
        .get(format!("{jikan}/anime"))
        .query(&[("q", title), ("limit", "5")])
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .and_then(reqwest::Response::error_for_status);
    let page: JikanPage = match answer {
        Ok(answer) => answer.json().await.ok()?,
        Err(err) => {
            tracing::info!("MyAnimeList could not be asked: {}", err.without_url());
            return None;
        }
    };
    pick_jikan(&page.data, title)
}

fn pick_jikan(found: &[JikanAnime], title: &str) -> Option<String> {
    let wanted = fold(title);
    found
        .iter()
        .filter(|anime| {
            std::iter::once(anime.title.as_str())
                .chain(anime.title_english.as_deref())
                .chain(anime.titles.iter().map(|name| name.title.as_str()))
                .any(|name| fold(name) == wanted)
        })
        .find_map(|anime| {
            let trailer = &anime.trailer;
            trailer
                .youtube_id
                .clone()
                .or_else(|| trailer.embed_url.as_deref().and_then(embedded_id))
                .filter(|id| is_youtube_id(id))
        })
}

/// `abc123DEF_-` from `https://www.youtube-nocookie.com/embed/abc123DEF_-?autoplay=1`.
fn embedded_id(url: &str) -> Option<String> {
    let rest = url.split("/embed/").nth(1)?;
    Some(rest.split(['?', '&', '/']).next()?.to_owned())
}

/// YouTube IDs are 11 letters, digits, `-` and `_`; nothing else reaches the command line.
fn is_youtube_id(id: &str) -> bool {
    id.len() == 11
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// Lowercase letters and digits only, so "Frieren: Beyond Journey's End" matches
/// "Frieren - Beyond Journey’s End".
fn fold(name: &str) -> String {
    name.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

#[cfg(test)]
mod unit {
    use super::*;

    fn video(key: &str, kind: &str, language: &str, official: bool) -> TmdbVideo {
        TmdbVideo {
            key: key.into(),
            site: "YouTube".into(),
            kind: kind.into(),
            official,
            iso_639_1: Some(language.into()),
        }
    }

    #[test]
    fn tmdb_trailers_come_german_then_english_then_japanese_and_official_first() {
        let videos = [
            video("teaser00000", "Teaser", "de", true),
            video("japanese000", "Trailer", "ja", true),
            video("englishfan0", "Trailer", "en", false),
            video("english0000", "Trailer", "en", true),
            video("clip0000000", "Clip", "de", true),
        ];
        assert_eq!(pick_tmdb(&videos).as_deref(), Some("english0000"));
        assert_eq!(pick_tmdb(&videos[..1]).as_deref(), Some("teaser00000"));
        assert_eq!(pick_tmdb(&videos[4..]), None);
        let mut vimeo = video("german00000", "Trailer", "de", true);
        vimeo.site = "Vimeo".into();
        assert_eq!(pick_tmdb(&[vimeo]), None);
        assert_eq!(
            pick_tmdb(&[video("bad id; rm", "Trailer", "de", true)]),
            None
        );
    }

    #[test]
    fn jikan_takes_only_the_anime_of_the_very_name() {
        let page: JikanPage = serde_json::from_str(
            r#"{ "data": [
                { "title": "Sousou no Frieren 2nd Season", "trailer": { "youtube_id": "second00000" } },
                { "title": "Sousou no Frieren", "title_english": "Frieren: Beyond Journey's End",
                  "trailer": { "youtube_id": null,
                               "embed_url": "https://www.youtube-nocookie.com/embed/qgQRfGy6wQE?enablejsapi=1" } }
            ] }"#,
        )
        .unwrap();
        assert_eq!(
            pick_jikan(&page.data, "Frieren - Beyond Journey’s End").as_deref(),
            Some("qgQRfGy6wQE")
        );
        assert_eq!(pick_jikan(&page.data, "Frieren"), None);
    }
}
