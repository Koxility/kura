//! Site scrapers: search, popular list, series pages and the hoster links of an episode.
//!
//! Sites host no video. Each module fetches the pages of one site and reads them with pure
//! functions, which the tests run against saved markup in `fixtures/`.

mod aniworld;
pub mod guard;
pub mod relay;
mod serienstream;

use std::{
    sync::{Arc, LazyLock},
    time::Duration,
};

use async_trait::async_trait;
use kura_domain::{
    CalendarDay, Episode, EpisodeId, Genre, HosterLink, NewEpisode, Series, SeriesSummary, SiteId,
    SiteLogin,
};
use scraper::{ElementRef, Selector};

pub use aniworld::AniWorld;
pub use serienstream::SerienStream;

#[derive(Debug, thiserror::Error)]
pub enum SiteError {
    #[error("request failed: {0}")]
    Http(#[from] reqwest::Error),
    #[error("not a valid series name: {0}")]
    BadSlug(String),
    #[error("the page layout changed: no {0} found")]
    Layout(&'static str),
    /// The site has no page at this address (404), e.g. for a series it moved.
    #[error("the site has no page at {0}")]
    NotFound(String),
    /// Logging in to the site did not work; the text says why.
    #[error("{0}")]
    Login(&'static str),
    /// The site showed its captcha check instead of sending on to the hoster.
    #[error("{SITE_GATE}")]
    Gate,
    /// The site's link to the hoster ran out (410 Gone); the episode page has a fresh one.
    #[error("the site's link to the hoster expired (410 Gone)")]
    Expired,
}

/// What a download that met a site's captcha check says.
pub const SITE_GATE: &str =
    "AniWorld showed its Cloudflare Turnstile check instead of the link to the hoster";

pub type Result<T> = std::result::Result<T, SiteError>;

#[async_trait]
pub trait Site: Send + Sync {
    fn id(&self) -> SiteId;

    async fn search(&self, query: &str) -> Result<Vec<SeriesSummary>>;

    async fn popular(&self) -> Result<Vec<SeriesSummary>>;

    /// Recently added titles, newest first.
    async fn latest(&self) -> Result<Vec<SeriesSummary>>;

    async fn genres(&self) -> Result<Vec<Genre>>;

    /// One page of a genre, counted from 1. Empty past the last page.
    async fn by_genre(&self, genre: &str, page: u32) -> Result<Vec<SeriesSummary>>;

    /// Every series of the site, without covers. A large page; callers should keep the result.
    async fn all(&self) -> Result<Vec<SeriesSummary>>;

    async fn series(&self, slug: &str) -> Result<Series>;

    /// Season 0 holds films and specials.
    async fn episodes(&self, slug: &str, season: u32) -> Result<Vec<Episode>>;

    /// The links are redirects through the site and may expire, so fetch them right before use.
    async fn links(&self, episode: &EpisodeId) -> Result<Vec<HosterLink>>;

    /// Episodes published recently, newest first. Empty for a site without such a list.
    async fn new_episodes(&self) -> Result<Vec<NewEpisode>> {
        Ok(Vec::new())
    }

    /// The site's full list of new episodes, which Auto-Sync follows: one entry per episode
    /// and language, newest first. A release of many episodes may show as its first and last
    /// one only. Empty for a site without such a list.
    async fn feed(&self) -> Result<Vec<NewEpisode>> {
        Ok(Vec::new())
    }

    /// The days around today with the episodes announced for them. Empty for a site without
    /// a calendar.
    async fn calendar(&self) -> Result<Vec<CalendarDay>> {
        Ok(Vec::new())
    }

    /// Where a series known by `title` may be now, after the site gave it a new address:
    /// candidates, likeliest first, for the caller to confirm. By default the site's search.
    async fn moved(&self, title: &str) -> Result<Vec<SeriesSummary>> {
        self.search(title).await
    }

    /// The address of the hoster one of the site's links leads to. By default the link is
    /// that address already, or a redirect the hoster's own request follows.
    async fn player(&self, link: &HosterLink) -> Result<String> {
        Ok(link.url.clone())
    }

    /// The account to log in with when the site asks for one; `None` logs in no more.
    fn set_login(&self, _login: Option<SiteLogin>) {}

    /// Logs in with `login` on its own, without touching the session Kura uses, and says
    /// whether the site took it.
    async fn check_login(&self, _login: &SiteLogin) -> Result<()> {
        Err(SiteError::Login("this site has no login"))
    }
}

/// Whether two titles name the same series: letters and digits compared, case, punctuation
/// and spacing aside. "Frieren - Nach dem Ende der Reise" is "Frieren – nach dem Ende der
/// Reise".
pub fn same_title(a: &str, b: &str) -> bool {
    let a = title_key(a);
    !a.is_empty() && a == title_key(b)
}

/// The names of a `data-search` list, comma-separated, that say more than `title`: each
/// once, trimmed. A name of only the title's words, as "one piece one piece" for "One Piece",
/// finds nothing the title does not.
fn aliases(list: &str, title: &str) -> Vec<String> {
    let title = title_key(title);
    let words: Vec<&str> = title.split(' ').collect();
    let mut found: Vec<String> = Vec::new();
    for alias in list.split(',').map(str::trim) {
        let key = title_key(alias);
        let new = key
            .split(' ')
            .any(|word| !word.is_empty() && !words.contains(&word));
        if new && found.iter().all(|old| !same_title(old, alias)) {
            found.push(alias.to_owned());
        }
    }
    found
}

fn title_key(title: &str) -> String {
    title
        .to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

/// The cookies of every client from [`http_client`]: a session as a browser keeps it, so the
/// hoster links of an episode go out with the cookies its page set, and with a site's login.
static JAR: LazyLock<Arc<reqwest::cookie::Jar>> = LazyLock::new(Arc::default);

/// The HTTP client all sites and hosters share. It only reaches the internet: names that
/// point into a local network and redirects there are refused, see [`guard`].
pub fn http_client() -> reqwest::Result<reqwest::Client> {
    client_with(JAR.clone())
}

/// A client like [`http_client`] with cookies of its own, e.g. to try a login on the side.
fn client_with(jar: Arc<reqwest::cookie::Jar>) -> reqwest::Result<reqwest::Client> {
    builder().cookie_provider(jar).build()
}

/// A client without cookies that follows no redirect: for a site's link to a hoster, so the
/// login sent with it goes to the site alone and the answer's `Location` can be read.
fn player_client() -> reqwest::Result<reqwest::Client> {
    builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
}

fn builder() -> reqwest::ClientBuilder {
    reqwest::Client::builder()
        .dns_resolver(guard::resolver())
        .redirect(guard::redirects())
        // Both sites answer a browser user agent; others are not guaranteed.
        .user_agent("Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0")
        .timeout(Duration::from_secs(30))
}

async fn get(http: &reqwest::Client, url: &str) -> Result<String> {
    let answer = http.get(url).send().await?;
    if answer.status() == reqwest::StatusCode::NOT_FOUND {
        return Err(SiteError::NotFound(url.to_owned()));
    }
    Ok(answer.error_for_status()?.text().await?)
}

/// Slugs end up in request URLs, so anything that could change the path is refused.
fn check_slug(slug: &str) -> Result<&str> {
    let valid = !slug.is_empty()
        && slug
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if valid {
        Ok(slug)
    } else {
        Err(SiteError::BadSlug(slug.to_owned()))
    }
}

/// The slug of a link to a series page; `None` for links to anything else.
fn slug_from(href: &str, prefix: &str) -> Option<String> {
    let slug = href.strip_prefix(prefix)?.trim_end_matches('/');
    check_slug(slug).ok().map(str::to_owned)
}

/// Keeps the first entry of every series.
fn unique(series: impl IntoIterator<Item = SeriesSummary>) -> Vec<SeriesSummary> {
    let mut seen = std::collections::HashSet::new();
    let fresh = series
        .into_iter()
        .filter(|series| seen.insert(series.slug.clone()));
    fresh.collect()
}

/// The IMDb ID from a link to the series' IMDb page.
fn imdb_from_link(href: &str) -> Option<String> {
    let id = href.split("/title/").nth(1)?.split(['/', '?']).next()?;
    (id != "none" && kura_domain::is_imdb_id(id)).then(|| id.to_owned())
}

fn sel(css: &'static str) -> Selector {
    Selector::parse(css).expect("selector literals are valid CSS")
}

/// Text of an element with whitespace collapsed.
fn text(el: ElementRef) -> String {
    el.text()
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Text of the first match that has any.
fn first_text(scope: ElementRef, css: &'static str) -> Option<String> {
    scope
        .select(&sel(css))
        .map(text)
        .find(|text| !text.is_empty())
}

fn first_attr<'a>(scope: ElementRef<'a>, css: &'static str, name: &str) -> Option<&'a str> {
    scope.select(&sel(css)).find_map(|el| el.value().attr(name))
}

fn absolute(base: &str, path: &str) -> String {
    if path.starts_with("http") {
        path.to_owned()
    } else {
        format!("{base}{path}")
    }
}

/// Walks one real series from search to hoster links.
#[cfg(test)]
async fn live_check(site: &dyn Site, query: &str) {
    assert!(!site.latest().await.unwrap().is_empty(), "latest is empty");
    assert!(
        site.all().await.unwrap().len() > 500,
        "the full list is short"
    );
    let genres = site.genres().await.unwrap();
    assert!(genres.len() > 10, "few genres: {genres:?}");
    for genre in [&genres[0], &genres[genres.len() - 1]] {
        let listed = site.by_genre(&genre.slug, 1).await.unwrap();
        assert!(!listed.is_empty(), "genre {genre:?} is empty");
    }
    // The first genre on both sites is large enough for a second page.
    let second = site.by_genre(&genres[0].slug, 2).await.unwrap();
    let first = site.by_genre(&genres[0].slug, 1).await.unwrap();
    assert!(
        !second.is_empty() && second[0] != first[0],
        "page 2 repeats page 1"
    );
    assert!(
        site.by_genre(&genres[0].slug, 9999)
            .await
            .unwrap()
            .is_empty()
    );

    let found = site.search(query).await.unwrap();
    assert!(!found.is_empty(), "search found nothing");
    assert!(
        !site.popular().await.unwrap().is_empty(),
        "popular is empty"
    );

    let series = site.series(&found[0].slug).await.unwrap();
    assert!(
        series.imdb_id.is_some(),
        "no IMDb ID for {}",
        series.summary.title
    );
    let season = *series.seasons.iter().find(|season| **season > 0).unwrap();
    let episodes = site.episodes(&found[0].slug, season).await.unwrap();
    assert!(
        !episodes[0].languages.is_empty(),
        "episode has no languages"
    );

    let episode = EpisodeId {
        site: site.id(),
        slug: found[0].slug.clone(),
        season,
        number: episodes[0].number,
    };
    let links = site.links(&episode).await.unwrap();
    assert!(!links.is_empty(), "episode has no hoster links");
    println!("{series:#?}\n{:#?}\n{links:#?}", episodes[0]);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn titles_compare_by_letters_and_digits() {
        assert!(same_title(
            "Frieren - Nach dem Ende der Reise",
            "frieren – nach dem ende der reise"
        ));
        assert!(same_title("Re:Zero", "re zero"));
        assert!(!same_title("Re:Zero", "Re:Zero 2"));
        assert!(!same_title("", " - "));
    }

    #[test]
    fn other_names_say_more_than_the_title() {
        let list = " one piece one piece, 海贼王, wan pisu, Wan Pisu,, piece";
        assert_eq!(aliases(list, "One Piece"), ["海贼王", "wan pisu"]);
        assert!(aliases("", "One Piece").is_empty());
    }

    #[test]
    fn slugs_cannot_leave_their_path() {
        assert!(check_slug("one-piece").is_ok());
        for bad in ["", "..", "a/b", "a?b=c", "a#b", "a b"] {
            assert!(check_slug(bad).is_err(), "{bad:?} was accepted");
        }
        assert_eq!(
            slug_from("/serie/north-pier", "/serie/").as_deref(),
            Some("north-pier")
        );
        assert_eq!(slug_from("/serie/north-pier/staffel-1", "/serie/"), None);
        assert_eq!(slug_from("/faqs", "/serie/"), None);
    }
}
