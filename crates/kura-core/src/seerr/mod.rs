//! Kura as a Seerr server, for Jellyfin front ends such as Pelagica.
//!
//! Pelagica shows titles from TMDB, logs in with Jellyfin and sends requests. Kura does the
//! same with TMDB and Jellyfin, and looks a title up on the sites only when someone requests
//! it: the request lands in Kura's request list like one made in the web app. Only anime are
//! offered, and the suggestions leave out everything that is already there, downloading or
//! requested; Jellyfin's own "More like this" covers what is.

mod tmdb;

use std::{
    collections::{HashMap, HashSet},
    net::IpAddr,
    sync::{Arc, Mutex, PoisonError},
    time::{Duration, Instant},
};

use kura_domain::{Jellyfin, JobState, Picked, Request, RequestState, SiteId, User};
use kura_store::{NewRequest, TmdbTitle};
use serde::Serialize;
pub(crate) use tmdb::Tmdb;
use tmdb::{TvDetails, TvSummary};

use crate::{
    Core, CoreError, Result, SESSION_TTL,
    auth::{self, hash, network, random_token, token_hash},
    check_picked,
    jellyfin::{self, Shelf},
};

/// How long what a Jellyfin user can see is kept.
const SHELF_TTL: Duration = Duration::from_secs(5 * 60);

/// How long a user's suggestions are kept before Jellyfin and TMDB are asked again. What is
/// already there is left out at every call, so a title disappears once it is requested.
const FOR_YOU_TTL: Duration = Duration::from_secs(6 * 60 * 60);

/// The watched series the suggestions start from, the most recent first.
const WATCHED: usize = 30;

/// Suggestions are filled up with popular anime to this many.
const AT_LEAST: usize = 20;

/// How long a title that is on no site is not looked for again when its link is opened.
const MISS_TTL: Duration = Duration::from_secs(60 * 60);

/// Search hits on a site that Kura opens to compare the IMDb ID, per site.
const CANDIDATES: usize = 5;

/// Seerr's media states.
pub const PENDING: u8 = 2;
pub const PROCESSING: u8 = 3;
pub const PARTIALLY_AVAILABLE: u8 = 4;
pub const AVAILABLE: u8 = 5;

/// Seerr's request states.
const REQUEST_PENDING: u8 = 1;
const REQUEST_APPROVED: u8 = 2;
const REQUEST_DECLINED: u8 = 3;

/// Each Jellyfin user's suggestions and when they were made.
type Suggested = HashMap<String, (Instant, Arc<Vec<TvSummary>>)>;

/// What the Seerr API keeps between calls.
#[derive(Default)]
pub(crate) struct Kept {
    tmdb: Arc<Tmdb>,
    /// What each Jellyfin user can see, by user ID.
    shelves: Mutex<HashMap<String, (Instant, Arc<Shelf>)>>,
    /// Each Jellyfin user's suggestions, before what is there is left out.
    for_you: Mutex<Suggested>,
    /// TMDB titles that were looked for on the sites and not found, and when.
    pub(crate) misses: Mutex<HashMap<i64, Instant>>,
}

/// Where a TMDB title is in Kura.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Located {
    /// A series of a site.
    Site(SiteId, String),
    /// On no site, as far as Kura found; with its name, to search by hand.
    Missing { name: String },
}

/// A Jellyfin user logged in through Pelagica.
#[derive(Debug, Clone, PartialEq)]
pub struct SeerrUser {
    /// The Kura account requests are made with.
    pub user: User,
    /// The Jellyfin user's ID.
    pub jellyfin_user: String,
}

/// A login that worked: the user and the token of their Pelagica session.
#[derive(Debug, Clone, PartialEq)]
pub struct SeerrLogin {
    pub user: SeerrUser,
    pub token: String,
}

// What Pelagica reads, in Seerr's JSON.

/// A page of titles.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeerrResults {
    pub page: u32,
    pub total_pages: u32,
    pub total_results: usize,
    pub results: Vec<TvResult>,
}

impl SeerrResults {
    fn one_page(results: Vec<TvResult>) -> Self {
        Self {
            page: 1,
            total_pages: 1,
            total_results: results.len(),
            results,
        }
    }

    pub fn empty() -> Self {
        Self::one_page(Vec::new())
    }
}

/// A series in a list.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TvResult {
    pub id: i64,
    pub media_type: &'static str,
    pub name: String,
    pub original_name: String,
    pub overview: String,
    pub poster_path: Option<String>,
    pub backdrop_path: Option<String>,
    pub first_air_date: Option<String>,
    pub genre_ids: Vec<u32>,
    pub origin_country: Vec<String>,
    pub original_language: String,
    pub popularity: f64,
    pub vote_average: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub media_info: Option<MediaInfo>,
}

/// A series with its seasons.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeerrTv {
    pub id: i64,
    pub media_type: &'static str,
    pub name: String,
    pub original_name: String,
    pub overview: String,
    pub poster_path: Option<String>,
    pub backdrop_path: Option<String>,
    pub first_air_date: Option<String>,
    pub genres: Vec<GenreOut>,
    pub related_videos: Vec<VideoOut>,
    pub seasons: Vec<SeasonOut>,
    pub number_of_seasons: usize,
    pub external_ids: ExternalIdsOut,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub media_info: Option<MediaInfo>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct GenreOut {
    pub id: u32,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct VideoOut {
    pub url: String,
    pub key: String,
    pub name: String,
    pub size: u32,
    #[serde(rename = "type")]
    pub kind: String,
    pub site: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeasonOut {
    pub season_number: u32,
    pub name: String,
    pub episode_count: u32,
    pub air_date: Option<String>,
    pub poster_path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalIdsOut {
    pub imdb_id: Option<String>,
}

/// What Kura and Jellyfin have of a title.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaInfo {
    pub id: i64,
    pub tmdb_id: i64,
    pub media_type: &'static str,
    /// One of Seerr's media states; 1 (unknown) when only declined requests exist.
    pub status: u8,
    pub jellyfin_media_id: Option<String>,
    pub seasons: Vec<SeasonStatus>,
    pub requests: Vec<MediaRequest>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeasonStatus {
    pub season_number: u32,
    pub status: u8,
}

/// A request as Seerr shows it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaRequest {
    pub id: i64,
    /// 1 pending, 2 approved, 3 declined.
    pub status: u8,
    pub media_type: &'static str,
    pub is4k: bool,
    pub seasons: Vec<RequestSeason>,
    pub created_at: String,
    pub requested_by: RequestedBy,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RequestSeason {
    pub id: u32,
    pub season_number: u32,
    pub status: u8,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RequestedBy {
    pub id: i64,
    pub display_name: String,
}

/// What is there of every title, for one call: Jellyfin's series, Kura's queue and requests.
struct Known {
    shelf: Arc<Shelf>,
    /// The series a TMDB title was found as.
    titles: HashMap<i64, (SiteId, String)>,
    /// Series with episodes waiting or downloading.
    active: HashSet<(SiteId, String)>,
    /// Series with downloaded episodes.
    done: HashSet<(SiteId, String)>,
    /// Requests by TMDB ID.
    requests: HashMap<i64, Vec<Request>>,
}

impl Known {
    /// Whether a title is in Jellyfin, in Kura's queue or library, or requested and not
    /// declined: then it is no suggestion.
    fn present(&self, tmdb_id: i64) -> bool {
        self.shelf.by_tmdb.contains_key(&tmdb_id)
            || self
                .titles
                .get(&tmdb_id)
                .is_some_and(|title| self.active.contains(title) || self.done.contains(title))
            || self.requests.get(&tmdb_id).is_some_and(|requests| {
                requests
                    .iter()
                    .any(|request| request.state != RequestState::Rejected)
            })
    }

    /// What Pelagica shows on a poster. `seasons` are the title's regular seasons, for
    /// requests of the whole series; empty in lists.
    fn info(&self, tmdb_id: i64, seasons: &[u32]) -> Option<MediaInfo> {
        let requests = self
            .requests
            .get(&tmdb_id)
            .map(Vec::as_slice)
            .unwrap_or_default();
        let title = self.titles.get(&tmdb_id);
        let item = self.shelf.by_tmdb.get(&tmdb_id).cloned();
        let status = if item.is_some() {
            AVAILABLE
        } else if title.is_some_and(|title| self.active.contains(title))
            || requests
                .iter()
                .any(|request| request.state == RequestState::Accepted)
        {
            PROCESSING
        } else if title.is_some_and(|title| self.done.contains(title)) {
            PARTIALLY_AVAILABLE
        } else if requests
            .iter()
            .any(|request| request.state == RequestState::Open)
        {
            PENDING
        } else if !requests.is_empty() {
            1
        } else {
            return None;
        };
        Some(MediaInfo {
            id: tmdb_id,
            tmdb_id,
            media_type: "tv",
            status,
            jellyfin_media_id: item,
            seasons: Vec::new(),
            requests: requests
                .iter()
                .map(|request| media_request(request, seasons))
                .collect(),
        })
    }
}

/// A request as Seerr shows it; a request for the whole series names all `seasons`.
fn media_request(request: &Request, seasons: &[u32]) -> MediaRequest {
    let status = match request.state {
        RequestState::Open => REQUEST_PENDING,
        RequestState::Accepted => REQUEST_APPROVED,
        RequestState::Rejected => REQUEST_DECLINED,
    };
    let mut numbers: Vec<u32> = if request.picked.all {
        seasons.to_vec()
    } else {
        let picked = &request.picked;
        let singles = picked.episodes.iter().map(|(season, _)| *season);
        picked.seasons.iter().copied().chain(singles).collect()
    };
    numbers.sort_unstable();
    numbers.dedup();
    MediaRequest {
        id: request.id,
        status,
        media_type: "tv",
        is4k: false,
        seasons: numbers
            .into_iter()
            .map(|season_number| RequestSeason {
                id: season_number,
                season_number,
                status,
            })
            .collect(),
        created_at: chrono::DateTime::from_timestamp(request.created_at, 0)
            .map(|at| at.to_rfc3339())
            .unwrap_or_default(),
        requested_by: RequestedBy {
            id: request.user_id,
            display_name: request.user_name.clone(),
        },
    }
}

fn result(summary: &TvSummary, info: Option<MediaInfo>) -> TvResult {
    TvResult {
        id: summary.id,
        media_type: "tv",
        name: summary.name.clone(),
        original_name: summary.original_name.clone(),
        overview: summary.overview.clone(),
        poster_path: summary.poster_path.clone(),
        backdrop_path: summary.backdrop_path.clone(),
        first_air_date: summary
            .first_air_date
            .clone()
            .filter(|date| !date.is_empty()),
        genre_ids: summary.genre_ids.clone(),
        origin_country: summary.origin_country.clone(),
        original_language: summary.original_language.clone(),
        popularity: summary.popularity,
        vote_average: summary.vote_average,
        media_info: info,
    }
}

/// Suggestions from what someone watched: every watched series' recommendations, counted.
/// A title recommended for several series comes first, and one for a series watched lately
/// counts more than one for a series watched long ago. Watched series and titles that are no
/// anime are left out.
pub(crate) fn rank(watched: &[i64], recommended: &[Vec<TvSummary>]) -> Vec<TvSummary> {
    let watched_set: HashSet<i64> = watched.iter().copied().collect();
    let count = recommended.len().max(1) as f64;
    let mut scores: HashMap<i64, (f64, TvSummary)> = HashMap::new();
    for (age, list) in recommended.iter().enumerate() {
        // From 2 for the latest watched series down to just over 1 for the oldest.
        let weight = 1.0 + (count - age as f64) / count;
        for title in list {
            if watched_set.contains(&title.id) || !title.anime() {
                continue;
            }
            scores
                .entry(title.id)
                .or_insert_with(|| (0.0, title.clone()))
                .0 += weight;
        }
    }
    let mut ranked: Vec<(f64, TvSummary)> = scores.into_values().collect();
    ranked.sort_by(|(a, first), (b, second)| {
        b.total_cmp(a)
            .then(second.popularity.total_cmp(&first.popularity))
            .then(first.id.cmp(&second.id))
    });
    ranked.into_iter().map(|(_, title)| title).collect()
}

/// A title as compared between TMDB and a site: letters and digits, in lower case.
fn plain(title: &str) -> String {
    title
        .chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

impl Core {
    /// The TMDB key, the Jellyfin server; refused while the Seerr API is off.
    fn seerr_setup(&self) -> Result<(String, Jellyfin)> {
        let settings = self.store.settings()?;
        if !settings.seerr.ready() || !settings.jellyfin.enabled() {
            return Err(CoreError::SeerrOff);
        }
        Ok((settings.seerr.tmdb_key, settings.jellyfin))
    }

    /// Checks a Jellyfin login and starts a Pelagica session. The Kura account is the one
    /// linked to the Jellyfin user, else the one with the same name, else a new one with the
    /// role "user" and a password nobody knows: requests carry the Jellyfin user's name.
    /// `None` when Jellyfin refuses the login. Wrong logins are braked like Kura's own.
    pub async fn seerr_login(
        &self,
        name: &str,
        password: &str,
        from: IpAddr,
    ) -> Result<Option<SeerrLogin>> {
        let (_, jellyfin) = self.seerr_setup()?;
        let name = name.trim();
        if name.is_empty() || name.chars().count() > 64 || password.chars().count() > 1024 {
            return Ok(None);
        }
        let key = (network(from), format!("jellyfin:{}", name.to_lowercase()));
        self.count_try(&key)?;
        let Some(found) = jellyfin::authenticate(&jellyfin, name, password).await? else {
            // Without the name: Jellyfin does not say whether it is one.
            tracing::warn!("wrong login from {from}: refused by Jellyfin");
            return Ok(None);
        };
        self.login_tries_forget(&key);

        let user = match self.store.user_by_jellyfin_id(&found.id)? {
            Some(user) => user,
            None => match self.store.link_jellyfin_by_name(&found.name, &found.id)? {
                Some(user) => user,
                None => {
                    let hidden = hash(&random_token()?).await?;
                    let created =
                        self.store
                            .create_jellyfin_user(&found.name, &hidden, &found.id)?;
                    created.ok_or(CoreError::Conflict(
                        "a Kura account with this name belongs to another Jellyfin user",
                    ))?
                }
            },
        };
        let token = random_token()?;
        self.store.create_seerr_session(
            &token_hash(&token),
            user.id,
            &found.id,
            auth::now(),
            SESSION_TTL,
        )?;
        Ok(Some(SeerrLogin {
            user: SeerrUser {
                user,
                jellyfin_user: found.id,
            },
            token,
        }))
    }

    /// Who a Pelagica session belongs to, while it is valid.
    pub fn seerr_session(&self, token: &str) -> Result<Option<SeerrUser>> {
        let found = self.store.seerr_session(&token_hash(token), auth::now())?;
        Ok(found.map(|(user, jellyfin_user)| SeerrUser {
            user,
            jellyfin_user,
        }))
    }

    pub fn seerr_logout(&self, token: &str) -> Result<()> {
        Ok(self.store.delete_seerr_session(&token_hash(token))?)
    }

    /// Anime on TMDB by name. Unlike the suggestions, titles that are there stay, marked:
    /// Pelagica then offers to play them.
    pub async fn seerr_search(
        &self,
        who: &SeerrUser,
        query: &str,
        page: u32,
    ) -> Result<SeerrResults> {
        let (key, _) = self.seerr_setup()?;
        let query = query.trim();
        if query.is_empty() {
            return Ok(SeerrResults::empty());
        }
        let found = self.seerr.tmdb.search(&key, query, page.max(1)).await?;
        let known = self.known(who).await?;
        let results = found
            .results
            .iter()
            .filter(|title| title.anime())
            .map(|title| result(title, known.info(title.id, &[])))
            .collect();
        Ok(SeerrResults::one_page(results))
    }

    /// "For you": anime suggested from what the user watched in Jellyfin, without what is
    /// there already. Filled up with popular anime, and only those while nothing was watched.
    pub async fn seerr_for_you(&self, who: &SeerrUser) -> Result<SeerrResults> {
        let (key, jellyfin) = self.seerr_setup()?;
        let known = self.known(who).await?;
        let kept = self.for_you().get(&who.jellyfin_user).cloned();
        let suggested = match kept {
            Some((at, list)) if at.elapsed() < FOR_YOU_TTL => list,
            _ => {
                let list = Arc::new(self.suggest(&key, &jellyfin, who, &known).await?);
                self.for_you()
                    .insert(who.jellyfin_user.clone(), (Instant::now(), list.clone()));
                list
            }
        };
        let mut results: Vec<TvResult> = suggested
            .iter()
            .filter(|title| !known.present(title.id))
            .map(|title| result(title, None))
            .collect();
        if results.len() < AT_LEAST {
            self.fill(&key, &known, &mut results).await?;
        }
        Ok(SeerrResults::one_page(results))
    }

    /// Popular anime that are not there yet.
    pub async fn seerr_discover(&self, who: &SeerrUser, page: u32) -> Result<SeerrResults> {
        let (key, _) = self.seerr_setup()?;
        let known = self.known(who).await?;
        let mut results = Vec::new();
        // Two of TMDB's pages per page, since some of each are left out.
        let first = page.max(1) * 2 - 1;
        for page in first..=first + 1 {
            let found = self.seerr.tmdb.anime(&key, page).await?;
            push_new(&mut results, &found.results, &known);
        }
        Ok(SeerrResults {
            page: page.max(1),
            total_pages: 500,
            total_results: 10_000,
            results,
        })
    }

    /// Anime TMDB recommends for a title, without what is there already.
    pub async fn seerr_recommendations(&self, who: &SeerrUser, id: i64) -> Result<SeerrResults> {
        let (key, _) = self.seerr_setup()?;
        let found = self.seerr.tmdb.recommendations(&key, id, 1).await?;
        let known = self.known(who).await?;
        let mut results = Vec::new();
        push_new(&mut results, &found.results, &known);
        Ok(SeerrResults::one_page(results))
    }

    /// A series with its seasons, and per season what Jellyfin has of it.
    pub async fn seerr_tv(&self, who: &SeerrUser, id: i64) -> Result<SeerrTv> {
        let (key, jellyfin) = self.seerr_setup()?;
        let details = self.seerr.tmdb.tv(&key, id).await?;
        let known = self.known(who).await?;
        let seasons: Vec<u32> = details
            .regular_seasons()
            .map(|season| season.season_number)
            .collect();
        let mut info = known.info(id, &seasons);
        if let Some(info) = &mut info
            && let Some(item) = &info.jellyfin_media_id
        {
            match jellyfin::episodes_per_season(&jellyfin, &who.jellyfin_user, item).await {
                Ok(have) => {
                    info.seasons = details
                        .regular_seasons()
                        .filter_map(|season| {
                            let count = have.get(&season.season_number).copied().unwrap_or(0);
                            let status = if count >= season.episode_count {
                                AVAILABLE
                            } else if count > 0 {
                                PARTIALLY_AVAILABLE
                            } else {
                                return None;
                            };
                            Some(SeasonStatus {
                                season_number: season.season_number,
                                status,
                            })
                        })
                        .collect();
                    let complete = info.seasons.len() == seasons.len()
                        && info.seasons.iter().all(|season| season.status == AVAILABLE);
                    if !complete {
                        info.status = PARTIALLY_AVAILABLE;
                    }
                }
                Err(err) => tracing::warn!("could not read the seasons from Jellyfin: {err}"),
            }
        }
        Ok(tv_page(&details, info))
    }

    /// A request from Pelagica. Kura looks for the title on the sites by its IMDb ID, else
    /// its exact name; found or not, the request waits in Kura's list for an admin, who can
    /// assign a series to one that was not found. `seasons` `None` asks for the whole series.
    pub async fn seerr_request(
        &self,
        who: &SeerrUser,
        tmdb_id: i64,
        seasons: Option<Vec<u32>>,
    ) -> Result<MediaRequest> {
        let (key, _) = self.seerr_setup()?;
        let details = self.seerr.tmdb.tv(&key, tmdb_id).await?;
        let regular: Vec<u32> = details
            .regular_seasons()
            .map(|season| season.season_number)
            .collect();
        let asked: Vec<u32> = match seasons {
            Some(seasons) => {
                let mut seasons: Vec<u32> = seasons.into_iter().filter(|&s| s > 0).collect();
                seasons.sort_unstable();
                seasons.dedup();
                seasons
            }
            None => regular.clone(),
        };
        // Asking for every season asks for the series: the sites split seasons differently.
        let all = asked.is_empty() || regular.iter().all(|season| asked.contains(season));
        let picked = if all {
            Picked {
                all: true,
                ..Picked::default()
            }
        } else {
            let (seasons, episodes) = check_picked(asked.clone(), Vec::new())?;
            Picked {
                all: false,
                seasons,
                episodes,
            }
        };

        // Seasons that are asked for already wait for an admin; asking again adds nothing.
        let open: Vec<Request> = self
            .store
            .requests(None)?
            .into_iter()
            .filter(|request| {
                request.tmdb_id == Some(tmdb_id) && request.state == RequestState::Open
            })
            .collect();
        let waiting = |season: &u32| {
            open.iter()
                .any(|request| request.picked.all || request.picked.seasons.contains(season))
        };
        let wanted = if all { &regular } else { &asked };
        if !open.is_empty() && wanted.iter().all(waiting) {
            return Err(CoreError::Conflict("this title was requested already"));
        }

        let imdb_id = details
            .external_ids
            .imdb_id
            .clone()
            .filter(|id| kura_domain::is_imdb_id(id) && id != "none");
        let found = self.locate(&key, &details, imdb_id.as_deref()).await?;
        let (site, slug, title) = match &found {
            Some((site, slug)) => match self.series(*site, slug).await {
                Ok(series) => (*site, slug.clone(), series.summary.title),
                Err(err) => {
                    tracing::warn!("could not open {slug} for a request from Pelagica: {err}");
                    (*site, slug.clone(), details.name.clone())
                }
            },
            None => (SiteId::AniWorld, String::new(), details.name.clone()),
        };
        let id = self.store.create_request(&NewRequest {
            user_id: who.user.id,
            site,
            slug: &slug,
            series_title: &title,
            picked: &picked,
            language: None,
            hoster: None,
            imdb_id: imdb_id.as_deref(),
            now: auth::now(),
            tmdb_id: Some(tmdb_id),
            matched: found.is_some(),
        })?;
        let _ = self.events.send(crate::Event::RequestsChanged);
        tracing::info!(
            "{} requested {} through Pelagica{}",
            who.user.name,
            details.name,
            if found.is_some() {
                ""
            } else {
                "; it is on no site"
            }
        );
        let request = self.store.request(id)?;
        let request = request.ok_or(CoreError::Invalid("the request is gone"))?;
        Ok(media_request(&request, &regular))
    }

    /// Where a TMDB title is, for the link Pelagica shows: the series it was found as, else
    /// looked for on the sites now, as for a request. A title on no site is not looked for
    /// again for an hour.
    pub async fn seerr_locate(&self, tmdb_id: i64) -> Result<Located> {
        if let Some(title) = self.store.tmdb_title(tmdb_id)? {
            return Ok(Located::Site(title.site, title.slug));
        }
        let (key, _) = self.seerr_setup()?;
        let details = self.seerr.tmdb.tv(&key, tmdb_id).await?;
        let missed = self.misses().get(&tmdb_id).copied();
        if missed.is_some_and(|at| at.elapsed() < MISS_TTL) {
            return Ok(Located::Missing { name: details.name });
        }
        let imdb_id = details
            .external_ids
            .imdb_id
            .clone()
            .filter(|id| kura_domain::is_imdb_id(id) && id != "none");
        Ok(
            match self.locate(&key, &details, imdb_id.as_deref()).await? {
                Some((site, slug)) => Located::Site(site, slug),
                None => Located::Missing { name: details.name },
            },
        )
    }

    /// The series a TMDB title is: the one it was found as before, else the one found on the
    /// sites now, which is remembered. A miss is noted for [`Core::seerr_locate`].
    async fn locate(
        &self,
        key: &str,
        details: &TvDetails,
        imdb_id: Option<&str>,
    ) -> Result<Option<(SiteId, String)>> {
        if let Some(title) = self.store.tmdb_title(details.id)? {
            return Ok(Some((title.site, title.slug)));
        }
        let found = self.find_on_sites(key, details, imdb_id).await;
        match &found {
            Some((site, slug)) => {
                self.store.save_tmdb_title(
                    &TmdbTitle {
                        tmdb_id: details.id,
                        site: *site,
                        slug: slug.clone(),
                    },
                    auth::now(),
                )?;
                self.misses().remove(&details.id);
            }
            None => {
                self.misses().insert(details.id, Instant::now());
            }
        }
        Ok(found)
    }

    fn misses(&self) -> std::sync::MutexGuard<'_, HashMap<i64, Instant>> {
        self.seerr
            .misses
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    /// Where a TMDB title is in Kura, for the link Pelagica shows.
    pub fn seerr_title(&self, tmdb_id: i64) -> Result<Option<(SiteId, String)>> {
        Ok(self
            .store
            .tmdb_title(tmdb_id)?
            .map(|title| (title.site, title.slug)))
    }

    /// Whether TMDB takes the key; an empty key checks the stored one.
    pub async fn test_tmdb(&self, key: &str) -> Result<()> {
        let key = if key.trim().is_empty() {
            self.store.settings()?.seerr.tmdb_key
        } else {
            key.to_owned()
        };
        self.seerr.tmdb.check(&key).await
    }

    /// Assigns a series to an open request: one from Pelagica that Kura did not find, or
    /// found as the wrong series. The TMDB title is remembered as this series.
    pub async fn match_request(&self, id: i64, site: SiteId, slug: &str) -> Result<()> {
        let series = self.series(site, slug).await?;
        let request = self.store.request(id)?;
        let request = request.ok_or(CoreError::Invalid("there is no such request"))?;
        let matched = self.store.match_request(
            id,
            site,
            slug,
            &series.summary.title,
            series.imdb_id.as_deref(),
        )?;
        if !matched {
            return Err(CoreError::Invalid("this request was already decided"));
        }
        if let Some(tmdb_id) = request.tmdb_id {
            let title = TmdbTitle {
                tmdb_id,
                site,
                slug: slug.to_owned(),
            };
            self.store.save_tmdb_title(&title, auth::now())?;
            self.misses().remove(&tmdb_id);
        }
        let _ = self.events.send(crate::Event::RequestsChanged);
        Ok(())
    }

    /// Looks for a TMDB title on the enabled sites, AniWorld first: by IMDb ID among the
    /// search hits for its names, else a hit with exactly its name. Only a few hits are
    /// opened, so a request costs the sites a handful of pages.
    async fn find_on_sites(
        &self,
        key: &str,
        details: &TvDetails,
        imdb_id: Option<&str>,
    ) -> Option<(SiteId, String)> {
        let mut names = vec![details.name.clone()];
        match self.seerr.tmdb.english_name(key, details.id).await {
            Ok(name) => names.push(name),
            Err(err) => tracing::debug!("no English name for {}: {err}", details.name),
        }
        if details.original_name.is_ascii() {
            names.push(details.original_name.clone());
        }
        let mut seen = HashSet::new();
        names.retain(|name| !name.trim().is_empty() && seen.insert(plain(name)));
        let wanted: HashSet<String> = names.iter().map(|name| plain(name)).collect();

        for site in self.enabled_sites().ok()? {
            let mut candidates: Vec<(String, String)> = Vec::new();
            for name in &names {
                match self.search(name, Some(site)).await {
                    Ok(hits) => {
                        for hit in hits {
                            if !candidates.iter().any(|(slug, _)| *slug == hit.slug) {
                                candidates.push((hit.slug, hit.title));
                            }
                        }
                    }
                    Err(err) => tracing::warn!("search for a request failed: {err}"),
                }
            }
            // Hits with the very name first: they are the likeliest.
            candidates.sort_by_key(|(_, title)| !wanted.contains(&plain(title)));
            for (slug, title) in candidates.into_iter().take(CANDIDATES) {
                let same_name = wanted.contains(&plain(&title));
                let Some(imdb_id) = imdb_id else {
                    if same_name {
                        return Some((site, slug));
                    }
                    continue;
                };
                match self.series(site, &slug).await {
                    Ok(series) => match series.imdb_id.as_deref() {
                        Some(found) if found.eq_ignore_ascii_case(imdb_id) => {
                            return Some((site, slug));
                        }
                        None if same_name => return Some((site, slug)),
                        _ => {}
                    },
                    Err(err) => tracing::warn!("could not open {slug} for a request: {err}"),
                }
            }
        }
        None
    }

    /// The suggestions for a user, before what is there is left out.
    async fn suggest(
        &self,
        key: &str,
        jellyfin: &Jellyfin,
        who: &SeerrUser,
        known: &Known,
    ) -> Result<Vec<TvSummary>> {
        let watched = jellyfin::watched_series(jellyfin, &who.jellyfin_user).await?;
        let mut tmdb_ids: Vec<i64> = Vec::new();
        for item in &watched {
            if let Some(&id) = known.shelf.by_item.get(item)
                && !tmdb_ids.contains(&id)
            {
                tmdb_ids.push(id);
            }
        }
        tmdb_ids.truncate(WATCHED);
        let mut tasks = tokio::task::JoinSet::new();
        for (age, &id) in tmdb_ids.iter().enumerate() {
            let (tmdb, key) = (self.seerr.tmdb.clone(), key.to_owned());
            tasks.spawn(async move { (age, tmdb.recommendations(&key, id, 1).await) });
        }
        let mut recommended = vec![Vec::new(); tmdb_ids.len()];
        while let Some(done) = tasks.join_next().await {
            match done {
                Ok((age, Ok(page))) => recommended[age] = page.results,
                Ok((_, Err(err))) => tracing::warn!("TMDB recommendations failed: {err}"),
                Err(err) => tracing::error!("TMDB task ended early: {err}"),
            }
        }
        Ok(rank(&tmdb_ids, &recommended))
    }

    /// Adds popular anime that are not there yet until there are enough.
    async fn fill(&self, key: &str, known: &Known, results: &mut Vec<TvResult>) -> Result<()> {
        let trending = self.seerr.tmdb.trending(key).await?;
        push_new(results, &trending.results, known);
        for page in 1..=3 {
            if results.len() >= AT_LEAST {
                break;
            }
            let found = self.seerr.tmdb.anime(key, page).await?;
            push_new(results, &found.results, known);
        }
        Ok(())
    }

    /// What is there of every title, as far as `who` can see in Jellyfin.
    async fn known(&self, who: &SeerrUser) -> Result<Known> {
        let shelf = self.shelf(&who.jellyfin_user).await;
        let titles = self
            .store
            .tmdb_titles()?
            .into_iter()
            .map(|title| (title.tmdb_id, (title.site, title.slug)))
            .collect();
        let mut active = HashSet::new();
        let mut done = HashSet::new();
        for job in self.store.jobs()? {
            let title = (job.episode.site, job.episode.slug);
            match job.state {
                JobState::Queued | JobState::Running => {
                    active.insert(title);
                }
                JobState::Done => {
                    done.insert(title);
                }
                JobState::Failed | JobState::Cancelled => {}
            }
        }
        let mut requests: HashMap<i64, Vec<Request>> = HashMap::new();
        for request in self.store.requests(None)? {
            if let Some(id) = request.tmdb_id {
                requests.entry(id).or_default().push(request);
            }
        }
        Ok(Known {
            shelf,
            titles,
            active,
            done,
            requests,
        })
    }

    /// The series `user` can see in Jellyfin, kept for a few minutes. Empty when Jellyfin
    /// does not answer: Pelagica then still shows titles, only without what is there.
    async fn shelf(&self, user: &str) -> Arc<Shelf> {
        let lock = || {
            self.seerr
                .shelves
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
        };
        if let Some((at, shelf)) = lock().get(user)
            && at.elapsed() < SHELF_TTL
        {
            return shelf.clone();
        }
        let jellyfin = match self.store.settings() {
            Ok(settings) => settings.jellyfin,
            Err(err) => {
                tracing::warn!("could not read the settings: {err}");
                return Arc::default();
            }
        };
        match jellyfin::shelf(&jellyfin, user).await {
            Ok(shelf) => {
                let shelf = Arc::new(shelf);
                lock().insert(user.to_owned(), (Instant::now(), shelf.clone()));
                shelf
            }
            Err(err) => {
                tracing::warn!("could not read the series of a Jellyfin user: {err}");
                Arc::default()
            }
        }
    }

    fn for_you(&self) -> std::sync::MutexGuard<'_, Suggested> {
        self.seerr
            .for_you
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    /// TMDB, which also knows trailers.
    pub(crate) fn tmdb(&self) -> &Tmdb {
        &self.seerr.tmdb
    }

    /// Points the Seerr API at another TMDB, for tests.
    #[cfg(test)]
    pub(crate) fn set_tmdb_url(&self, url: &str) {
        self.seerr.tmdb.set_url(url);
    }
}

/// Adds the anime of `titles` that are not there and not listed yet.
fn push_new(results: &mut Vec<TvResult>, titles: &[TvSummary], known: &Known) {
    for title in titles {
        if title.anime()
            && !known.present(title.id)
            && !results.iter().any(|listed| listed.id == title.id)
        {
            results.push(result(title, None));
        }
    }
}

fn tv_page(details: &TvDetails, info: Option<MediaInfo>) -> SeerrTv {
    SeerrTv {
        id: details.id,
        media_type: "tv",
        name: details.name.clone(),
        original_name: details.original_name.clone(),
        overview: details.overview.clone(),
        poster_path: details.poster_path.clone(),
        backdrop_path: details.backdrop_path.clone(),
        first_air_date: details
            .first_air_date
            .clone()
            .filter(|date| !date.is_empty()),
        genres: details
            .genres
            .iter()
            .map(|genre| GenreOut {
                id: genre.id,
                name: genre.name.clone(),
            })
            .collect(),
        related_videos: details
            .videos
            .results
            .iter()
            .filter(|video| video.site.eq_ignore_ascii_case("youtube") && !video.key.is_empty())
            .map(|video| VideoOut {
                url: format!("https://www.youtube.com/watch?v={}", video.key),
                key: video.key.clone(),
                name: video.name.clone(),
                size: video.size,
                kind: video.kind.clone(),
                site: video.site.clone(),
            })
            .collect(),
        seasons: details
            .seasons
            .iter()
            .map(|season| SeasonOut {
                season_number: season.season_number,
                name: season.name.clone(),
                episode_count: season.episode_count,
                air_date: season.air_date.clone(),
                poster_path: season.poster_path.clone(),
            })
            .collect(),
        number_of_seasons: details.regular_seasons().count(),
        external_ids: ExternalIdsOut {
            imdb_id: details.external_ids.imdb_id.clone(),
        },
        media_info: info,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn anime(id: i64, popularity: f64) -> TvSummary {
        TvSummary {
            id,
            name: format!("#{id}"),
            original_name: String::new(),
            overview: String::new(),
            poster_path: None,
            backdrop_path: None,
            first_air_date: None,
            genre_ids: vec![16],
            origin_country: vec!["JP".to_owned()],
            original_language: "ja".to_owned(),
            popularity,
            vote_average: 0.0,
        }
    }

    #[test]
    fn titles_recommended_often_and_lately_come_first() {
        let mut cartoon = anime(9, 99.0);
        cartoon.origin_country = vec!["US".to_owned()];
        cartoon.original_language = "en".to_owned();
        let ids = |list: Vec<TvSummary>| list.into_iter().map(|t| t.id).collect::<Vec<_>>();
        let ranked = rank(
            &[1, 2, 3],
            &[
                // For the series watched last.
                vec![anime(10, 1.0), anime(2, 50.0), cartoon],
                vec![anime(11, 5.0), anime(12, 1.0)],
                vec![anime(11, 5.0), anime(12, 9.0), anime(10, 1.0)],
            ],
        );
        // 10 and 11 twice, 10 once for the latest; 12 twice but older; watched 2 and the
        // cartoon left out.
        assert_eq!(ids(ranked), vec![10, 11, 12]);
        // Equal scores: the more popular first.
        let ranked = rank(&[], &[vec![anime(1, 1.0), anime(2, 3.0)]]);
        assert_eq!(ids(ranked), vec![2, 1]);
    }

    #[test]
    fn titles_compare_by_letters_and_digits() {
        assert_eq!(
            plain("Frieren: Beyond Journey’s End"),
            plain("frieren beyond journeys end")
        );
        assert_ne!(plain("Dr. Stone"), plain("Dr. Stone 2"));
    }
}
