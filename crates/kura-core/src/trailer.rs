//! A title's trailer next to its episodes, where Jellyfin plays it under Trailers:
//! `<series folder>/trailers/<Title> - Trailer.<ext>`.
//!
//! The trailer comes from YouTube: TMDB names it by the title's IMDb ID, MyAnimeList by
//! the anime's exact name. It starts as soon as a title is queued, into the folder its
//! episodes will go to; a saved episode tries again if that first try did not get one,
//! and Auto-Sync looks once a run for titles downloaded before trailers came. One trailer
//! downloads at a time; the queue shows each with its progress. A failed attempt cannot
//! publish a partial video or block the next source.

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    time::{Duration, Instant},
};

use kura_domain::{Job, OutputFormat, Settings, SiteId};
use serde::{Deserialize, Serialize};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, BufReader},
    process::Command,
    sync::Semaphore,
};

use crate::{Core, Event, auth::now, safe_name};

/// Jikan, MyAnimeList's free API; tests point Kura elsewhere.
const JIKAN_URL: &str = "https://api.jikan.moe/v4";

/// The program that downloads the video, unless `KURA_YTDLP` names another.
const YTDLP: &str = "yt-dlp";

/// A trailer download stops after this long.
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(10 * 60);

/// After a try found no trailer, the same title is asked again only this much later.
const RETRY_AFTER: Duration = Duration::from_secs(6 * 60 * 60);

/// A finished trailer stays in the queue this long, unless finished entries are cleared.
const SHOWN_FOR: i64 = 60 * 60;

/// Progress goes out live at most this often per trailer.
const PROGRESS_EVERY: Duration = Duration::from_millis(500);

/// Files that count as a trailer already there.
const VIDEOS: [&str; 4] = ["mkv", "mp4", "webm", "m4v"];

/// How far a title's trailer is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TrailerState {
    /// Behind another trailer.
    Waiting,
    Downloading,
    Done,
    /// No source has a trailer for the title.
    Missing,
    Failed,
}

impl TrailerState {
    fn active(self) -> bool {
        matches!(self, Self::Waiting | Self::Downloading)
    }
}

/// One title's trailer, as the queue shows it.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct TrailerTask {
    pub site: SiteId,
    pub slug: String,
    pub title: String,
    pub state: TrailerState,
    /// 0 to 1, while downloading.
    pub progress: f64,
    /// Why there is none, once it ended without one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// When the state last changed, in seconds.
    pub changed_at: i64,
}

/// What the trailer search keeps: each series folder's trailer while it is fetched and a
/// while after, folders whose last try found none, and where to ask.
pub(crate) struct Trailers {
    tasks: Mutex<HashMap<PathBuf, TrailerTask>>,
    /// Folders whose last try found no trailer, and when.
    tried: Mutex<HashMap<PathBuf, Instant>>,
    /// One trailer downloads at a time, so a sync of many old titles stays gentle.
    slots: Semaphore,
    jikan: Mutex<String>,
    program: Mutex<String>,
}

impl Default for Trailers {
    fn default() -> Self {
        Self {
            tasks: Mutex::default(),
            tried: Mutex::default(),
            slots: Semaphore::new(1),
            jikan: Mutex::new(JIKAN_URL.to_owned()),
            program: Mutex::new(std::env::var("KURA_YTDLP").unwrap_or_else(|_| YTDLP.to_owned())),
        }
    }
}

impl Trailers {
    fn tasks(&self) -> MutexGuard<'_, HashMap<PathBuf, TrailerTask>> {
        self.tasks.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Puts a folder's trailer in line; false when it is already on its way.
    fn claim(&self, series: &Path, job: &Job) -> bool {
        let mut tasks = self.tasks();
        if tasks.get(series).is_some_and(|task| task.state.active()) {
            return false;
        }
        tasks.insert(
            series.to_owned(),
            TrailerTask {
                site: job.episode.site,
                slug: job.episode.slug.clone(),
                title: job.series_title.clone(),
                state: TrailerState::Waiting,
                progress: 0.0,
                error: None,
                changed_at: now(),
            },
        );
        true
    }

    fn set(&self, series: &Path, state: TrailerState, error: Option<String>) {
        if let Some(task) = self.tasks().get_mut(series) {
            task.state = state;
            task.error = error;
            task.progress = if state == TrailerState::Done {
                1.0
            } else {
                0.0
            };
            task.changed_at = now();
        }
    }

    fn progress(&self, series: &Path, fraction: f64) -> Option<(SiteId, String)> {
        let mut tasks = self.tasks();
        let task = tasks.get_mut(series)?;
        task.progress = fraction.clamp(0.0, 1.0);
        Some((task.site, task.slug.clone()))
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
    /// The trailers on their way, and those that ended within the last hour.
    pub fn trailer_tasks(&self) -> Vec<TrailerTask> {
        let mut tasks = self.trailers.tasks();
        let since = now() - SHOWN_FOR;
        tasks.retain(|_, task| task.state.active() || task.changed_at >= since);
        let mut shown: Vec<TrailerTask> = tasks.values().cloned().collect();
        shown.sort_by_key(|task| task.title.to_lowercase());
        shown
    }

    /// Takes the finished trailers off the queue, with the finished episodes.
    pub(crate) fn clear_finished_trailers(&self) {
        self.trailers.tasks().retain(|_, task| task.state.active());
        self.trailers_changed();
    }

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
            || !self.trailers.claim(&series, job)
        {
            return;
        }
        self.trailers_changed();
        let core = self.clone();
        let job = job.clone();
        tokio::spawn(async move {
            let Ok(_slot) = core.trailers.slots.acquire().await else {
                return;
            };
            core.trailers.set(&series, TrailerState::Downloading, None);
            core.trailers_changed();
            let (state, error) = match core.download_trailer(&job, &series, &settings).await {
                Ok(path) => {
                    tracing::info!(
                        "saved the trailer of {} at {}",
                        job.series_title,
                        path.display()
                    );
                    (TrailerState::Done, None)
                }
                Err(Fault::Missing) => {
                    tracing::info!("no trailer for {}", job.series_title);
                    (TrailerState::Missing, None)
                }
                Err(Fault::Failed(reason)) => {
                    tracing::info!("no trailer for {}: {reason}", job.series_title);
                    (TrailerState::Failed, Some(reason))
                }
            };
            if state != TrailerState::Done {
                core.trailers.note_tried(&series);
            }
            core.trailers.set(&series, state, error);
            core.trailers_changed();
        });
    }

    /// Tries each source's trailer in turn, until one is saved.
    async fn download_trailer(
        self: &Arc<Self>,
        job: &Job,
        series: &Path,
        settings: &Settings,
    ) -> Result<PathBuf, Fault> {
        let program = self.trailers.program();
        if !runs(&program).await {
            return Err(Fault::Failed(format!("{program} is not installed")));
        }
        let folder = series.join("trailers");
        let name = safe_name(&job.series_title).unwrap_or_else(|| job.episode.slug.clone());
        let mut last = Fault::Missing;
        let mut tried = Vec::new();
        for video in self
            .youtube_trailers(job, settings.seerr.tmdb_key.trim())
            .await
        {
            if tried.contains(&video) {
                continue;
            }
            let url = format!("https://www.youtube.com/watch?v={video}");
            let progress = |fraction| self.trailer_progress(series, fraction);
            match save_video(
                &program,
                &url,
                &folder,
                &name,
                settings.output_format,
                progress,
            )
            .await
            {
                Ok(path) => return Ok(path),
                Err(err) => {
                    tracing::info!("trailer {url} could not be saved: {err}");
                    last = Fault::Failed(err);
                }
            }
            tried.push(video);
        }
        Err(last)
    }

    /// The queue shows trailers with the episodes; a new state makes it read them again.
    fn trailers_changed(&self) {
        // Nobody listening is fine.
        let _ = self.events.send(Event::TrailersChanged);
    }

    /// Notes how far a trailer is, and tells the front ends now and then.
    fn trailer_progress(&self, series: &Path, fraction: f64) {
        if let Some((site, slug)) = self.trailers.progress(series, fraction) {
            // Nobody listening is fine.
            let _ = self.events.send(Event::TrailerProgress {
                site,
                slug,
                fraction,
            });
        }
    }

    /// The YouTube videos to try, best first: TMDB's by the IMDb ID, then MyAnimeList's
    /// for an anime of exactly this name.
    async fn youtube_trailers(&self, job: &Job, tmdb_key: &str) -> Vec<String> {
        let mut found = Vec::new();
        let imdb = job
            .imdb_id
            .as_deref()
            .filter(|id| *id != "none" && kura_domain::is_imdb_id(id));
        if !tmdb_key.is_empty()
            && let Some(imdb) = imdb
        {
            match self.tmdb().trailers_by_imdb(tmdb_key, imdb).await {
                Ok(videos) => found.extend(pick_tmdb(&videos)),
                Err(err) => tracing::info!("TMDB has no trailer for {imdb}: {err}"),
            }
        }
        // MyAnimeList lists anime only.
        if job.episode.site == SiteId::AniWorld {
            found.extend(jikan_trailer(&self.trailers.jikan(), &job.series_title).await);
        }
        found
    }

    /// Use a local provider and an executable fixture in tests.
    #[cfg(test)]
    pub(crate) fn set_trailer_sources(&self, jikan: &str, program: &str) {
        *self.trailers.jikan.lock().unwrap() = jikan.to_owned();
        *self.trailers.program.lock().unwrap() = program.to_owned();
    }
}

/// Why a title got no trailer.
enum Fault {
    /// No source lists one.
    Missing,
    /// One was found but could not be saved; the text says why.
    Failed(String),
}

/// What yt-dlp prints for each step of a download, on a line of its own.
const PROGRESS_LINE: &str = "kura-progress";

/// Use a separate staging directory for each attempt. A failed download must never be
/// resumed with another video's bytes, or be mistaken for a finished trailer.
async fn save_video(
    program: &str,
    url: &str,
    folder: &Path,
    name: &str,
    format: OutputFormat,
    progress: impl Fn(f64),
) -> Result<PathBuf, String> {
    tokio::fs::create_dir_all(folder)
        .await
        .map_err(|err| format!("could not create {}: {err}", folder.display()))?;
    let staging = tempfile::Builder::new()
        .prefix(".kura-")
        .tempdir_in(folder)
        .map_err(|err| format!("could not stage trailer: {err}"))?;
    let mut child = Command::new(program)
        .args([
            "--no-playlist",
            "--quiet",
            // Progress, one line each, on standard output even when quiet.
            "--progress",
            "--newline",
            "--progress-template",
        ])
        .arg(format!(
            "download:{PROGRESS_LINE} %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s"
        ))
        .args([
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
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|err| format!("{program} did not start: {err}"))?;
    let (Some(stdout), Some(mut stderr)) = (child.stdout.take(), child.stderr.take()) else {
        return Err(format!("{program} gave no output"));
    };
    let said = tokio::spawn(async move {
        let mut said = String::new();
        let _ = stderr.read_to_string(&mut said).await;
        said
    });
    let run = async {
        let mut lines = BufReader::new(stdout).lines();
        let mut parts = Parts::default();
        let mut told = Instant::now() - PROGRESS_EVERY;
        while let Ok(Some(line)) = lines.next_line().await {
            if let Some(fraction) = parts.next(&line)
                && told.elapsed() >= PROGRESS_EVERY
            {
                progress(fraction);
                told = Instant::now();
            }
        }
        child.wait().await
    };
    let status = tokio::time::timeout(DOWNLOAD_TIMEOUT, run)
        .await
        .map_err(|_| "the download took too long".to_owned())?
        .map_err(|err| format!("{program} did not finish: {err}"))?;
    if !status.success() {
        let said = said.await.unwrap_or_default();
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

/// Overall progress from yt-dlp's lines. The picture and the sound come one after the
/// other, each from 0 again; the picture is most of it.
#[derive(Default)]
struct Parts {
    /// Parts done before the current one.
    done: u32,
    last: f64,
}

impl Parts {
    /// The share of the picture in the whole download.
    const PICTURE: f64 = 0.9;

    fn next(&mut self, line: &str) -> Option<f64> {
        let mut fields = line.strip_prefix(PROGRESS_LINE)?.split_whitespace();
        let bytes: f64 = fields.next()?.parse().ok()?;
        let total = fields
            .filter_map(|field| field.parse::<f64>().ok())
            .find(|total| *total > 0.0)?;
        let fraction = (bytes / total).clamp(0.0, 1.0);
        // A new part starts from nothing.
        if fraction + 0.3 < self.last {
            self.done += 1;
        }
        self.last = fraction;
        Some(if self.done == 0 {
            fraction * Self::PICTURE
        } else {
            Self::PICTURE + fraction * (1.0 - Self::PICTURE)
        })
    }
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
    fn progress_runs_through_picture_then_sound() {
        let mut parts = Parts::default();
        assert_eq!(parts.next("[download] Destination: video.f137.mp4"), None);
        assert_eq!(parts.next("kura-progress 50 NA 100"), Some(0.45));
        assert_eq!(parts.next("kura-progress 100 100 NA"), Some(0.9));
        assert_eq!(parts.next("kura-progress 10 NA NA"), None);
        let sound = parts.next("kura-progress 5 10 NA").unwrap();
        assert!((sound - 0.95).abs() < 1e-9, "{sound}");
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
