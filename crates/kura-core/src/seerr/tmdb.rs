//! TMDB, where the titles Pelagica shows come from. Answers are kept for a while, so pages
//! that Pelagica asks for again and again cost TMDB one request.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex, PoisonError},
    time::{Duration, Instant},
};

use serde::{Deserialize, de::DeserializeOwned};
use tokio::sync::Semaphore;

use crate::{CoreError, Result};

/// The real TMDB; tests point Kura elsewhere.
pub(crate) const TMDB_URL: &str = "https://api.themoviedb.org/3";

/// Titles and descriptions in German, where TMDB has them.
const LANGUAGE: &str = "de-DE";

/// TMDB's genre "Animation"; with Japan as the country of origin, that is anime.
const ANIMATION: u32 = 16;

/// Answers kept at most; the oldest go first.
const MOST_KEPT: usize = 2000;

/// How long an answer is kept.
pub(crate) const SEARCH_TTL: Duration = Duration::from_secs(10 * 60);
pub(crate) const LIST_TTL: Duration = Duration::from_secs(6 * 60 * 60);
pub(crate) const TITLE_TTL: Duration = Duration::from_secs(24 * 60 * 60);

/// Requests to TMDB at the same time; TMDB allows about 50 a second.
const AT_ONCE: usize = 8;

/// A series as TMDB lists it.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub(crate) struct TvSummary {
    pub id: i64,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub original_name: String,
    #[serde(default)]
    pub overview: String,
    #[serde(default)]
    pub poster_path: Option<String>,
    #[serde(default)]
    pub backdrop_path: Option<String>,
    #[serde(default)]
    pub first_air_date: Option<String>,
    #[serde(default)]
    pub genre_ids: Vec<u32>,
    #[serde(default)]
    pub origin_country: Vec<String>,
    #[serde(default)]
    pub original_language: String,
    #[serde(default)]
    pub popularity: f64,
    #[serde(default)]
    pub vote_average: f64,
}

impl TvSummary {
    pub fn anime(&self) -> bool {
        self.genre_ids.contains(&ANIMATION)
            && japanese(&self.origin_country, &self.original_language)
    }
}

fn japanese(countries: &[String], language: &str) -> bool {
    countries.iter().any(|country| country == "JP") || language == "ja"
}

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct Page {
    #[serde(default)]
    pub results: Vec<TvSummary>,
}

/// A series with its seasons, trailers and IMDb ID.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub(crate) struct TvDetails {
    pub id: i64,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub original_name: String,
    #[serde(default)]
    pub overview: String,
    #[serde(default)]
    pub poster_path: Option<String>,
    #[serde(default)]
    pub backdrop_path: Option<String>,
    #[serde(default)]
    pub first_air_date: Option<String>,
    #[serde(default)]
    pub genres: Vec<Genre>,
    #[serde(default)]
    pub origin_country: Vec<String>,
    #[serde(default)]
    pub original_language: String,
    #[serde(default)]
    pub seasons: Vec<Season>,
    #[serde(default)]
    pub videos: Videos,
    #[serde(default)]
    pub external_ids: ExternalIds,
    #[serde(default)]
    pub popularity: f64,
    #[serde(default)]
    pub vote_average: f64,
}

impl TvDetails {
    /// The seasons Pelagica offers: not the specials (season 0), none without episodes.
    pub fn regular_seasons(&self) -> impl Iterator<Item = &Season> {
        self.seasons
            .iter()
            .filter(|season| season.season_number > 0 && season.episode_count > 0)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub(crate) struct Genre {
    pub id: u32,
    #[serde(default)]
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub(crate) struct Season {
    pub season_number: u32,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub episode_count: u32,
    #[serde(default)]
    pub air_date: Option<String>,
    #[serde(default)]
    pub poster_path: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
pub(crate) struct Videos {
    #[serde(default)]
    pub results: Vec<Video>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub(crate) struct Video {
    #[serde(default)]
    pub key: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub site: String,
    #[serde(default, rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub size: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
pub(crate) struct ExternalIds {
    #[serde(default)]
    pub imdb_id: Option<String>,
}

/// TMDB answers kept by address, and the brake on requests at the same time.
pub(crate) struct Tmdb {
    url: Mutex<String>,
    kept: Mutex<HashMap<String, (Instant, Arc<str>)>>,
    turns: Semaphore,
}

impl Default for Tmdb {
    fn default() -> Self {
        Self {
            url: Mutex::new(TMDB_URL.to_owned()),
            kept: Mutex::default(),
            turns: Semaphore::new(AT_ONCE),
        }
    }
}

impl Tmdb {
    /// Points Kura at another TMDB, for tests.
    #[cfg(test)]
    pub fn set_url(&self, url: &str) {
        *self.url.lock().unwrap_or_else(PoisonError::into_inner) = url.to_owned();
    }

    pub async fn search(&self, key: &str, query: &str, page: u32) -> Result<Page> {
        let page = page.to_string();
        self.get(
            key,
            "/search/tv",
            &[("query", query), ("page", &page)],
            SEARCH_TTL,
        )
        .await
    }

    /// The anime TMDB knows, the most popular first.
    pub async fn anime(&self, key: &str, page: u32) -> Result<Page> {
        let page = page.to_string();
        let query = [
            ("with_genres", "16"),
            ("with_origin_country", "JP"),
            ("sort_by", "popularity.desc"),
            ("page", page.as_str()),
        ];
        self.get(key, "/discover/tv", &query, LIST_TTL).await
    }

    pub async fn trending(&self, key: &str) -> Result<Page> {
        self.get(key, "/trending/tv/week", &[], LIST_TTL).await
    }

    pub async fn recommendations(&self, key: &str, id: i64, page: u32) -> Result<Page> {
        let page = page.to_string();
        let path = format!("/tv/{id}/recommendations");
        self.get(key, &path, &[("page", &page)], TITLE_TTL).await
    }

    pub async fn tv(&self, key: &str, id: i64) -> Result<TvDetails> {
        let path = format!("/tv/{id}");
        let query = [("append_to_response", "videos,external_ids")];
        let mut details: TvDetails = self.get(key, &path, &query, TITLE_TTL).await?;
        // Many anime have no German description; the English one is better than none.
        if details.overview.trim().is_empty() {
            let english: TvDetails = self.get_in(key, &path, &[], TITLE_TTL, "en-US").await?;
            details.overview = english.overview;
        }
        Ok(details)
    }

    /// The English name of a series: AniWorld lists many anime under it.
    pub async fn english_name(&self, key: &str, id: i64) -> Result<String> {
        let path = format!("/tv/{id}");
        let english: TvDetails = self.get_in(key, &path, &[], TITLE_TTL, "en-US").await?;
        Ok(english.name)
    }

    /// The videos TMDB lists for the series with this IMDb ID: German, English, Japanese and
    /// those without a language, for the trailer next to the episodes.
    pub async fn trailers_by_imdb(
        &self,
        key: &str,
        imdb: &str,
    ) -> Result<Vec<crate::trailer::TmdbVideo>> {
        #[derive(Deserialize)]
        struct Found {
            #[serde(default)]
            tv_results: Vec<TvSummary>,
        }
        #[derive(Deserialize)]
        struct Videos {
            #[serde(default)]
            results: Vec<crate::trailer::TmdbVideo>,
        }
        let found: Found = self
            .get(
                key,
                &format!("/find/{imdb}"),
                &[("external_source", "imdb_id")],
                TITLE_TTL,
            )
            .await?;
        let Some(series) = found.tv_results.first() else {
            return Ok(Vec::new());
        };
        let path = format!("/tv/{}/videos", series.id);
        let query = [("include_video_language", "de,en,ja,null")];
        let videos: Videos = self.get(key, &path, &query, TITLE_TTL).await?;
        Ok(videos.results)
    }

    /// Whether TMDB takes the key.
    pub async fn check(&self, key: &str) -> Result<()> {
        let url = self
            .url
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone();
        self.fetch(key, &format!("{url}/configuration"), &[])
            .await?;
        Ok(())
    }

    async fn get<T: DeserializeOwned>(
        &self,
        key: &str,
        path: &str,
        query: &[(&str, &str)],
        ttl: Duration,
    ) -> Result<T> {
        self.get_in(key, path, query, ttl, LANGUAGE).await
    }

    async fn get_in<T: DeserializeOwned>(
        &self,
        key: &str,
        path: &str,
        query: &[(&str, &str)],
        ttl: Duration,
        language: &str,
    ) -> Result<T> {
        let url = self
            .url
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone();
        let mut query = query.to_vec();
        query.push(("language", language));
        // The key is not part of the address the answer is kept under.
        let address = format!("{url}{path}?{}", encode(&query));
        let kept = self.kept().get(&address).cloned();
        let body = match kept {
            Some((at, body)) if at.elapsed() < ttl => body,
            _ => {
                let body: Arc<str> = self
                    .fetch(key, &format!("{url}{path}"), &query)
                    .await?
                    .into();
                let mut kept = self.kept();
                if kept.len() >= MOST_KEPT {
                    let oldest = kept
                        .iter()
                        .min_by_key(|(_, (at, _))| *at)
                        .map(|(address, _)| address.clone());
                    if let Some(oldest) = oldest {
                        kept.remove(&oldest);
                    }
                }
                kept.insert(address, (Instant::now(), body.clone()));
                body
            }
        };
        serde_json::from_str(&body).map_err(|err| {
            tracing::warn!("TMDB answered {path} in an unknown form: {err}");
            CoreError::Tmdb("TMDB answered in an unknown form".into())
        })
    }

    async fn fetch(&self, key: &str, url: &str, query: &[(&str, &str)]) -> Result<String> {
        let key = key.trim();
        if key.is_empty() {
            return Err(CoreError::Invalid("Kura needs a TMDB API key for this"));
        }
        let _turn = self
            .turns
            .acquire()
            .await
            .map_err(|_| CoreError::Tmdb("TMDB is not available".into()))?;
        let mut request = client()?.get(url).query(query);
        // A v3 key is 32 hex digits and goes in the address; a v4 token goes in the header.
        request = if key.len() == 32 && key.bytes().all(|b| b.is_ascii_hexdigit()) {
            request.query(&[("api_key", key)])
        } else {
            request.bearer_auth(key)
        };
        let answer = request.send().await.map_err(failed)?;
        let answer = answer.error_for_status().map_err(failed)?;
        answer.text().await.map_err(failed)
    }

    fn kept(&self) -> std::sync::MutexGuard<'_, HashMap<String, (Instant, Arc<str>)>> {
        self.kept.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

fn encode(query: &[(&str, &str)]) -> String {
    query
        .iter()
        .map(|(name, value)| format!("{name}={value}"))
        .collect::<Vec<_>>()
        .join("&")
}

fn client() -> Result<reqwest::Client> {
    Ok(reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .build()?)
}

/// What went wrong, in fixed words; the whole error goes to the log, without the key.
fn failed(err: reqwest::Error) -> CoreError {
    let err = err.without_url();
    tracing::warn!("TMDB: {err}");
    let text = match err.status() {
        Some(status) if status.as_u16() == 401 => "TMDB refused the API key".to_owned(),
        Some(status) if status.as_u16() == 404 => "TMDB does not know this title".to_owned(),
        Some(status) => format!("TMDB answered {status}"),
        None if err.is_timeout() => "TMDB did not answer in time".to_owned(),
        None => "could not reach TMDB".to_owned(),
    };
    CoreError::Tmdb(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn summary(genres: &[u32], countries: &[&str], language: &str) -> TvSummary {
        TvSummary {
            id: 1,
            name: String::new(),
            original_name: String::new(),
            overview: String::new(),
            poster_path: None,
            backdrop_path: None,
            first_air_date: None,
            genre_ids: genres.to_vec(),
            origin_country: countries.iter().map(|c| (*c).to_owned()).collect(),
            original_language: language.to_owned(),
            popularity: 0.0,
            vote_average: 0.0,
        }
    }

    #[test]
    fn anime_is_animation_from_japan() {
        assert!(summary(&[16, 10759], &["JP"], "ja").anime());
        assert!(summary(&[16], &[], "ja").anime());
        assert!(!summary(&[16], &["US"], "en").anime());
        assert!(!summary(&[18], &["JP"], "ja").anime());
    }
}
