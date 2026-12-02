use std::{
    collections::BTreeMap,
    sync::{Arc, Mutex, PoisonError},
    time::{Duration, Instant},
};

use async_trait::async_trait;
use chrono::{Datelike, Days, NaiveDate};
use kura_domain::{
    CalendarDay, CalendarEntry, Episode, EpisodeId, Genre, HosterLink, Language, NewEpisode,
    Series, SeriesSummary, SiteId, SiteLogin,
};
use scraper::{ElementRef, Html};
use serde::Deserialize;

use crate::{
    Result, Site, SiteError, absolute, check_slug, first_attr, first_text, get, sel, slug_from,
    text, unique,
};

const BASE: &str = "https://aniworld.to";
const SERIES: &str = "/anime/";

/// The home page lists the newest titles; one fetch serves for this long.
const HOME_TTL: Duration = Duration::from_secs(5 * 60);

/// The newest episodes Kura shows: the head of the site's list of new episodes.
const NEWEST: usize = 50;

/// The calendar shows today and the six days after it, one section per weekday.
const CALENDAR_DAYS: u64 = 7;

pub struct AniWorld {
    http: reqwest::Client,
    /// The home page and when it was fetched.
    home: Mutex<Option<(Instant, Arc<String>)>>,
    /// The check the episode pages last asked for before their hoster links, so the log
    /// says when it changes and not on every episode.
    gate: Mutex<Option<String>>,
    /// The account to log in with. A logged-in user gets no captcha before hoster links.
    login: Mutex<Option<SiteLogin>>,
    /// Held while logging in, so downloads that all find the session gone log in once.
    logging_in: tokio::sync::Mutex<()>,
}

impl AniWorld {
    pub fn new(http: reqwest::Client) -> Self {
        Self {
            http,
            home: Mutex::default(),
            gate: Mutex::default(),
            login: Mutex::default(),
            logging_in: tokio::sync::Mutex::default(),
        }
    }

    fn login(&self) -> Option<SiteLogin> {
        self.login
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    /// Logs Kura's session in, unless another download did while this one waited.
    async fn log_in(&self) -> Result<()> {
        let login = self
            .login()
            .ok_or(SiteError::Login("no AniWorld login is set"))?;
        let _one = self.logging_in.lock().await;
        log_in(&self.http, &login).await
    }

    /// The home page, from memory while it is fresh.
    async fn home(&self) -> Result<Arc<String>> {
        let lock = || self.home.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some((at, html)) = lock().as_ref()
            && at.elapsed() < HOME_TTL
        {
            return Ok(html.clone());
        }
        let html = Arc::new(get(&self.http, &format!("{BASE}/")).await?);
        *lock() = Some((Instant::now(), html.clone()));
        Ok(html)
    }
}

#[async_trait]
impl Site for AniWorld {
    fn id(&self) -> SiteId {
        SiteId::AniWorld
    }

    async fn search(&self, query: &str) -> Result<Vec<SeriesSummary>> {
        let html = self
            .http
            .get(format!("{BASE}/suche"))
            .query(&[("term", query), ("type", "shows")])
            .send()
            .await?
            .error_for_status()?
            .text()
            .await?;
        Ok(parse_cards(&html, ".search-block a.show-cover"))
    }

    async fn popular(&self) -> Result<Vec<SeriesSummary>> {
        let html = get(&self.http, &format!("{BASE}/beliebte-animes")).await?;
        Ok(parse_cards(&html, "a.show-card"))
    }

    async fn latest(&self) -> Result<Vec<SeriesSummary>> {
        let found = parse_latest(&self.home().await?);
        if found.is_empty() {
            return Err(SiteError::Layout("new titles"));
        }
        Ok(found)
    }

    async fn genres(&self) -> Result<Vec<Genre>> {
        Ok(parse_genres(
            &get(&self.http, &format!("{BASE}/beliebte-animes")).await?,
        ))
    }

    async fn by_genre(&self, genre: &str, page: u32) -> Result<Vec<SeriesSummary>> {
        let genre = check_slug(genre)?;
        let html = get(&self.http, &format!("{BASE}/genre/{genre}?page={page}")).await?;
        Ok(parse_genre_page(&html, page))
    }

    async fn all(&self) -> Result<Vec<SeriesSummary>> {
        Ok(parse_all(
            &get(&self.http, &format!("{BASE}/animes")).await?,
        ))
    }

    async fn series(&self, slug: &str) -> Result<Series> {
        let slug = check_slug(slug)?;
        let html = get(&self.http, &format!("{BASE}{SERIES}{slug}")).await?;
        parse_series(slug, &html)
    }

    async fn episodes(&self, slug: &str, season: u32) -> Result<Vec<Episode>> {
        let html = get(&self.http, &season_url(check_slug(slug)?, season)).await?;
        Ok(parse_episodes(season, &html))
    }

    async fn new_episodes(&self) -> Result<Vec<NewEpisode>> {
        let mut found = self.feed().await?;
        found.truncate(NEWEST);
        Ok(found)
    }

    async fn feed(&self) -> Result<Vec<NewEpisode>> {
        let html = get(&self.http, &format!("{BASE}/neue-episoden")).await?;
        let found = parse_feed(&html);
        if found.is_empty() {
            return Err(SiteError::Layout("new episodes"));
        }
        Ok(found)
    }

    async fn calendar(&self) -> Result<Vec<CalendarDay>> {
        let days = self
            .http
            .get(format!("{BASE}/api/calendar"))
            .header(reqwest::header::ACCEPT, "application/json")
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        let days = parse_calendar(days, chrono::Local::now().date_naive());
        if days.is_empty() {
            return Err(SiteError::Layout("calendar"));
        }
        Ok(days)
    }

    /// The full list names every series also by its other titles, the ones it had here
    /// before included; the search only knows some of them.
    async fn moved(&self, title: &str) -> Result<Vec<SeriesSummary>> {
        let all = get(&self.http, &format!("{BASE}/animes")).await?;
        let mut found = parse_aliases(&all, title);
        found.extend(self.search(title).await.unwrap_or_default());
        Ok(unique(found))
    }

    async fn links(&self, episode: &EpisodeId) -> Result<Vec<HosterLink>> {
        let season = season_url(check_slug(&episode.slug)?, episode.season);
        let page = format!("{season}/episode-{}", episode.number);
        let mut html = get(&self.http, &page).await?;
        // A session runs out after a while; with a login set, Kura logs in again.
        if self.login().is_some() && is_logged_in(&html) == Some(false) {
            self.log_in().await?;
            html = get(&self.http, &page).await?;
        }
        let tier = gate_tier(&html);
        let mut last = self.gate.lock().unwrap_or_else(PoisonError::into_inner);
        if *last != tier {
            match &tier {
                Some(tier) => {
                    tracing::info!("AniWorld asks for a check before its hoster links: {tier}")
                }
                None => tracing::info!("AniWorld asks for no check before its hoster links"),
            }
            last.clone_from(&tier);
        }
        Ok(parse_links(&html))
    }

    fn set_login(&self, login: Option<SiteLogin>) {
        let login = login.filter(SiteLogin::enabled);
        *self.login.lock().unwrap_or_else(PoisonError::into_inner) = login;
    }

    /// On a client of its own, so the session downloads use stays as it is.
    async fn check_login(&self, login: &SiteLogin) -> Result<()> {
        log_in(&crate::http_client()?, login).await
    }
}

/// AniWorld's login form: its CSRF token, then the email and password. The client keeps the
/// session cookie the site answers with. The form asks for no captcha.
async fn log_in(http: &reqwest::Client, login: &SiteLogin) -> Result<()> {
    let page = get(http, &format!("{BASE}/login")).await?;
    // Logged in already: the site sends a logged-in user on from its login page.
    if is_logged_in(&page) == Some(true) {
        return Ok(());
    }
    let token = csrf_token(&page).ok_or(SiteError::Layout("login form"))?;
    let answer = http
        .post(format!("{BASE}/login"))
        .header(reqwest::header::REFERER, format!("{BASE}/login"))
        .form(&[
            ("_token", token.as_str()),
            ("email", login.email.trim()),
            ("password", login.password.as_str()),
        ])
        .send()
        .await?
        .error_for_status()?
        .text()
        .await?;
    match is_logged_in(&answer) {
        Some(true) => {
            tracing::info!("logged in to AniWorld");
            Ok(())
        }
        _ => Err(SiteError::Login(
            "AniWorld refused the login; check the email and password",
        )),
    }
}

/// The CSRF token of the login form.
fn csrf_token(html: &str) -> Option<String> {
    let doc = Html::parse_document(html);
    let token = first_attr(
        doc.root_element(),
        r#"form[action$="/login"] input[name="_token"]"#,
        "value",
    )?;
    (!token.is_empty()).then(|| token.to_owned())
}

/// Whether a page was served to a logged-in user: such pages lead to `/logout`, others to
/// `/login` only. `None` when the page tells neither.
fn is_logged_in(html: &str) -> Option<bool> {
    if html.contains("/logout") {
        Some(true)
    } else if html.contains(r#"href="/login""#)
        || html.contains(r#"href="https://aniworld.to/login""#)
    {
        Some(false)
    } else {
        None
    }
}

/// Films and specials are season 0, with the same addresses as every other season.
fn season_url(slug: &str, season: u32) -> String {
    format!("{BASE}{SERIES}{slug}/staffel-{season}")
}

/// The series a link points into: `/anime/<slug>`, also with a season or episode after it.
fn series_slug(href: &str) -> Option<String> {
    let path = href.strip_prefix(BASE).unwrap_or(href);
    let rest = path.strip_prefix(SERIES)?;
    let slug = rest.split(['/', '?', '#']).next()?;
    check_slug(slug).ok().map(str::to_owned)
}

/// `/anime/<slug>/staffel-2/episode-8`; films and specials are `staffel-0`.
fn episode_from_href(href: &str) -> Option<(String, u32, u32)> {
    let path = href.strip_prefix(BASE).unwrap_or(href);
    let mut parts = path.strip_prefix(SERIES)?.split('/');
    let slug = check_slug(parts.next()?).ok()?.to_owned();
    let season = parts.next()?.strip_prefix("staffel-")?.parse().ok()?;
    let number = parts.next()?.strip_prefix("episode-")?.parse().ok()?;
    Some((slug, season, number))
}

/// A cover image: lazily loaded ones carry the real address in `data-src` and a placeholder
/// in `src`.
fn cover(scope: ElementRef, css: &'static str) -> Option<String> {
    scope
        .select(&sel(css))
        .flat_map(|img| [img.value().attr("data-src"), img.value().attr("src")])
        .flatten()
        .find(|src| !src.is_empty() && !src.starts_with("data:"))
        .map(|src| absolute(BASE, src))
}

/// Search results, the popular list and genre pages: cover links titled by the image's alt
/// text. A series shows once, also when the page lists it in several rows.
fn parse_cards(html: &str, css: &'static str) -> Vec<SeriesSummary> {
    let doc = Html::parse_document(html);
    unique(doc.select(&sel(css)).filter_map(|card| {
        Some(SeriesSummary {
            downloaded: false,
            site: SiteId::AniWorld,
            slug: series_slug(card.value().attr("href")?)?,
            title: first_attr(card, "img[alt]", "alt")
                .map(str::trim)
                .filter(|alt| !alt.is_empty())?
                .to_owned(),
            cover_url: cover(card, "img"),
        })
    }))
}

/// The section "Neu auf AniWorld" of the home page.
fn parse_latest(html: &str) -> Vec<SeriesSummary> {
    let doc = Html::parse_document(html);
    let Some(section) = doc.select(&sel(".v2-section")).find(|section| {
        first_text(*section, ".v2-head__title").is_some_and(|title| title.starts_with("Neu auf"))
    }) else {
        return Vec::new();
    };
    unique(
        section
            .select(&sel("a.v2-poster[href]"))
            .filter_map(|poster| {
                Some(SeriesSummary {
                    downloaded: false,
                    site: SiteId::AniWorld,
                    slug: series_slug(poster.value().attr("href")?)?,
                    title: first_text(poster, ".v2-poster__title")?,
                    cover_url: cover(poster, "img"),
                })
            }),
    )
}

/// The page "Beliebte Animes" has a block per genre: its name over a link to its page.
fn parse_genres(html: &str) -> Vec<Genre> {
    let mut genres: Vec<Genre> = Vec::new();
    for block in Html::parse_document(html).select(&sel(".popular-genre-block")) {
        let slug = first_attr(block, r#"a[href^="/genre/"]"#, "href")
            .and_then(|href| slug_from(href, "/genre/"));
        let (Some(slug), Some(name)) = (slug, first_text(block, "h3")) else {
            continue;
        };
        if genres.iter().all(|genre| genre.slug != slug) {
            genres.push(Genre { slug, name });
        }
    }
    genres
}

/// A page number past the end shows the last page again; that counts as empty.
fn parse_genre_page(html: &str, page: u32) -> Vec<SeriesSummary> {
    let doc = Html::parse_document(html);
    let shown = first_text(doc.root_element(), ".pager .pager-btn.is-current");
    if shown
        .and_then(|shown| shown.parse::<u32>().ok())
        .is_some_and(|shown| shown != page)
    {
        return Vec::new();
    }
    parse_cards(html, "a.show-card")
}

fn parse_all(html: &str) -> Vec<SeriesSummary> {
    let doc = Html::parse_document(html);
    let selector = sel(".series-item a[href]");
    let links = doc.select(&selector);
    unique(links.filter_map(|link| {
        Some(SeriesSummary {
            downloaded: false,
            site: SiteId::AniWorld,
            slug: slug_from(link.value().attr("href")?, SERIES)?,
            title: text(link),
            cover_url: None,
        })
    }))
}

/// The series of the full list one of whose names is `title`. Each entry carries its other
/// names, separated by commas, in `data-search`.
fn parse_aliases(html: &str, title: &str) -> Vec<SeriesSummary> {
    let doc = Html::parse_document(html);
    let selector = sel(".series-item");
    let items = doc.select(&selector);
    unique(items.filter_map(|item| {
        let link = item.select(&sel("a[href]")).next()?;
        let name = text(link);
        let aliases = item.value().attr("data-search").unwrap_or_default();
        let named = std::iter::once(name.as_str())
            .chain(aliases.split(','))
            .any(|alias| crate::same_title(alias, title));
        if !named {
            return None;
        }
        Some(SeriesSummary {
            downloaded: false,
            site: SiteId::AniWorld,
            slug: slug_from(link.value().attr("href")?, SERIES)?,
            title: name,
            cover_url: None,
        })
    }))
}

fn parse_series(slug: &str, html: &str) -> Result<Series> {
    let doc = Html::parse_document(html);
    let root = doc.root_element();
    let title = first_text(root, "h1").ok_or(SiteError::Layout("series title"))?;

    // Other series on the page have covers too; the right one carries this title.
    let cover_url = root
        .select(&sel("img[alt]"))
        .filter(|img| img.value().attr("alt").map(str::trim) == Some(title.as_str()))
        .flat_map(|img| [img.value().attr("data-src"), img.value().attr("src")])
        .flatten()
        .find(|src| !src.is_empty() && !src.starts_with("data:"))
        .map(|src| absolute(BASE, src));

    let mut seasons = Vec::new();
    for pill in root.select(&sel("#season-nav a[data-season-pill]")) {
        if let Some(season) = pill
            .value()
            .attr("data-season-pill")
            .and_then(|season| season.parse().ok())
            .filter(|season| !seasons.contains(season))
        {
            seasons.push(season);
        }
    }

    Ok(Series {
        summary: SeriesSummary {
            downloaded: false,
            site: SiteId::AniWorld,
            slug: slug.to_owned(),
            title,
            cover_url,
        },
        description: first_text(root, ".series-desc [data-desc-body]")
            .or_else(|| first_text(root, "p.series-desc"))
            .unwrap_or_default(),
        seasons,
        imdb_id: root
            .select(&sel(r#"a[href*="imdb.com/title/"]"#))
            .find_map(|link| crate::imdb_from_link(link.value().attr("href")?)),
    })
}

fn parse_episodes(season: u32, html: &str) -> Vec<Episode> {
    Html::parse_document(html)
        .select(&sel("tr.episode-row"))
        .filter_map(|row| {
            Some(Episode {
                season,
                number: first_text(row, ".episode-number-cell")?.parse().ok()?,
                // Some episodes have no German title.
                title: first_text(row, ".episode-title-ger")
                    .or_else(|| first_text(row, ".episode-title-eng"))
                    .unwrap_or_default(),
                languages: chip_languages(row),
            })
        })
        .collect()
}

/// The flag an element shows: `<use href="#icon-flag-german">`.
fn flags<'a>(scope: ElementRef<'a>) -> Vec<&'a str> {
    scope
        .select(&sel("svg use"))
        .filter_map(|flag| {
            let value = flag.value();
            value.attr("href").or_else(|| value.attr("xlink:href"))
        })
        .filter_map(|href| href.strip_prefix("#icon-flag-"))
        .collect()
}

/// The language chips of a season table row: `DUB` or `SUB`, each with a flag.
fn chip_languages(row: ElementRef) -> Vec<Language> {
    let mut languages = Vec::new();
    for chip in row.select(&sel(".lang-chip")) {
        let dub = chip.value().has_class(
            "lang-chip--dub",
            scraper::CaseSensitivity::AsciiCaseInsensitive,
        );
        let language = flags(chip).into_iter().find_map(|flag| match (dub, flag) {
            (true, "german") => Some(Language::GermanDub),
            (true, "english") => Some(Language::English),
            (false, "german") => Some(Language::GermanSub),
            (false, "english") => Some(Language::EnglishSub),
            _ => None,
        });
        if let Some(language) = language
            && !languages.contains(&language)
        {
            languages.push(language);
        }
    }
    languages
}

/// The site names its audio and subtitle combinations by track: `de` is German audio,
/// `ja+de` Japanese audio with German subtitles.
fn track_language(key: &str) -> Option<Language> {
    match key {
        "de" => Some(Language::GermanDub),
        "ja+de" => Some(Language::GermanSub),
        "ja+en" => Some(Language::EnglishSub),
        "en" => Some(Language::English),
        _ => None,
    }
}

/// The language of a row of "Neue Episoden": a block for the audio and, for subtitled
/// episodes, a second one for the subtitles, each with a flag.
fn feed_language(cell: ElementRef) -> Option<Language> {
    let blocks: Vec<Option<&str>> = cell
        .select(&sel(".track-lang-compact__block"))
        .map(|block| flags(block).first().copied())
        .collect();
    let by_flags = match blocks.as_slice() {
        [Some("german")] => Some(Language::GermanDub),
        [Some("english")] => Some(Language::English),
        [_, Some("german")] => Some(Language::GermanSub),
        [_, Some("english")] => Some(Language::EnglishSub),
        _ => None,
    };
    by_flags.or_else(|| match cell.value().attr("aria-label")? {
        "Deutsch · Synchron" => Some(Language::GermanDub),
        "Deutsch · Untertitel" => Some(Language::GermanSub),
        "Englisch · Untertitel" => Some(Language::EnglishSub),
        "Englisch · Synchron" => Some(Language::English),
        _ => None,
    })
}

/// The table on "Neue Episoden": a row per episode and language, newest first.
fn parse_feed(html: &str) -> Vec<NewEpisode> {
    Html::parse_document(html)
        .select(&sel("table.new-episodes-table tbody tr"))
        .filter_map(|row| {
            let link = row.select(&sel("a[href]")).next()?;
            let (slug, season, number) = episode_from_href(link.value().attr("href")?)?;
            Some(NewEpisode {
                site: SiteId::AniWorld,
                slug,
                title: text(link),
                season,
                number,
                language: row
                    .select(&sel(".track-lang-compact"))
                    .next()
                    .and_then(feed_language),
                released: first_text(row, "td span").unwrap_or_default(),
            })
        })
        .collect()
}

/// One episode of `/api/calendar`, which lists the days around today by date.
#[derive(Deserialize)]
struct Announced {
    title: String,
    #[serde(default)]
    time: String,
    season: u32,
    episode: u32,
    #[serde(default)]
    released: bool,
    url: String,
    cover_url: Option<String>,
    track: Option<Track>,
    language_id: Option<u32>,
}

#[derive(Deserialize)]
struct Track {
    key: String,
}

/// Today and the six days after it, each with the episodes announced for it. The site sends
/// a week back and more ahead; the rest is left out.
fn parse_calendar(days: BTreeMap<String, Vec<Announced>>, today: NaiveDate) -> Vec<CalendarDay> {
    let last = today + Days::new(CALENDAR_DAYS - 1);
    days.into_iter()
        .filter_map(|(date, entries)| {
            let date = NaiveDate::parse_from_str(&date, "%Y-%m-%d").ok()?;
            (today..=last).contains(&date).then(|| CalendarDay {
                weekday: u8::try_from(date.weekday().number_from_monday()).unwrap_or(1),
                date: date.format("%d.%m.%Y").to_string(),
                today: date == today,
                entries: entries.into_iter().filter_map(calendar_entry).collect(),
            })
        })
        .collect()
}

fn calendar_entry(entry: Announced) -> Option<CalendarEntry> {
    // The legacy ids, should a track be missing: 1 German, 2 English subtitles, 3 German
    // subtitles.
    let language =
        entry
            .track
            .and_then(|track| track_language(&track.key))
            .or(match entry.language_id {
                Some(1) => Some(Language::GermanDub),
                Some(2) => Some(Language::EnglishSub),
                Some(3) => Some(Language::GermanSub),
                _ => None,
            });
    Some(CalendarEntry {
        // An episode that is out links to itself, one that is not to its season.
        slug: series_slug(&entry.url)?,
        title: entry.title,
        // The address leaves the format to the browser; JPEG is what every browser shows.
        cover_url: entry.cover_url.filter(|url| !url.is_empty()).map(|url| {
            let url = absolute(BASE, &url);
            if url.contains('?') {
                url
            } else {
                format!("{url}?format=jpg")
            }
        }),
        season: entry.season,
        number: entry.episode,
        time: entry.time,
        language,
        online: entry.released,
    })
}

/// The check an episode page will ask for before it sends on to a hoster, as the page names
/// it, e.g. `turnstile_altcha`; `None` for no check.
fn gate_tier(html: &str) -> Option<String> {
    let doc = Html::parse_document(html);
    let tier = first_attr(
        doc.root_element(),
        "#episode-redirect-gate-root[data-redirect-gate-tier]",
        "data-redirect-gate-tier",
    )?
    .trim();
    (!tier.is_empty() && tier != "none").then(|| tier.to_owned())
}

/// The buttons of the player: one per hoster and language. The generic "Anbieter" entry is
/// not a hoster.
fn parse_links(html: &str) -> Vec<HosterLink> {
    Html::parse_document(html)
        .select(&sel("#episode-links [data-play-url]"))
        .filter_map(|button| {
            let attr = |name| button.value().attr(name);
            let language =
                attr("data-track-key")
                    .and_then(track_language)
                    .or_else(|| match attr("data-language-id")? {
                        "1" => Some(Language::GermanDub),
                        "2" => Some(Language::EnglishSub),
                        "3" => Some(Language::GermanSub),
                        _ => None,
                    })?;
            let hoster = attr("data-provider-name")?.trim().to_lowercase();
            if hoster.is_empty() || hoster == "anbieter" {
                return None;
            }
            Some(HosterLink {
                language,
                hoster,
                url: absolute(BASE, attr("data-play-url")?),
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn search_lists_series_with_covers() {
        let found = parse_cards(
            include_str!("../fixtures/aniworld_search.html"),
            ".search-block a.show-cover",
        );
        let summary: Vec<_> = found
            .iter()
            .map(|series| (series.slug.as_str(), series.title.as_str()))
            .collect();
        assert_eq!(
            summary,
            [
                ("lantern-road", "Lantern Road"),
                ("paper-lantern-keeper", "Tale of the Paper Lantern's Keeper"),
            ]
        );
        assert_eq!(
            found[0].cover_url.as_deref(),
            Some("https://aniworld.to/media/images/channel/desktop/lantern-road-aaa?format=jpg")
        );
    }

    #[test]
    fn popular_lists_every_series_once_with_lazy_covers() {
        let series = parse_cards(
            include_str!("../fixtures/aniworld_popular.html"),
            "a.show-card",
        );
        let slugs: Vec<_> = series.iter().map(|series| series.slug.as_str()).collect();
        // Quiet Harbor's card links to its first season, and Lantern Road shows twice.
        assert_eq!(slugs, ["lantern-road", "quiet-harbor"]);
        assert_eq!(series[1].title, "Quiet Harbor");
        assert_eq!(
            series[0].cover_url.as_deref(),
            Some("https://aniworld.to/media/images/channel/desktop/lantern-road-aaa?format=jpg")
        );
    }

    #[test]
    fn popular_page_gives_the_genres() {
        let genres: Vec<_> = parse_genres(include_str!("../fixtures/aniworld_popular.html"))
            .into_iter()
            .map(|genre| (genre.slug, genre.name))
            .collect();
        assert_eq!(
            genres,
            [
                ("abenteuer".to_owned(), "Abenteuer".to_owned()),
                (
                    "romantische-komodie".to_owned(),
                    "Romantische Komödie".to_owned()
                ),
            ]
        );
    }

    #[test]
    fn genre_page_lists_series_and_past_the_end_is_empty() {
        let html = include_str!("../fixtures/aniworld_genre.html");
        let slugs: Vec<_> = parse_genre_page(html, 2)
            .into_iter()
            .map(|series| series.slug)
            .collect();
        assert_eq!(slugs, ["glass-harbor", "quiet-harbor"]);
        // The site answers a page past the end with its last page.
        assert!(parse_genre_page(html, 9).is_empty());
    }

    #[test]
    fn full_list_gives_every_series_once() {
        let all: Vec<_> = parse_all(include_str!("../fixtures/aniworld_all.html"))
            .into_iter()
            .map(|series| (series.slug, series.title))
            .collect();
        assert_eq!(
            all,
            [
                ("lantern-road".to_owned(), "Lantern Road".to_owned()),
                ("quiet-harbor".to_owned(), "Quiet Harbor".to_owned()),
            ]
        );
    }

    #[test]
    fn a_series_is_found_by_its_other_names() {
        let html = include_str!("../fixtures/aniworld_all.html");
        let slugs = |title| -> Vec<String> {
            parse_aliases(html, title)
                .into_iter()
                .map(|series| series.slug)
                .collect()
        };
        assert_eq!(slugs("Laternenweg"), ["lantern-road"]);
        assert_eq!(slugs("Quiet Harbor"), ["quiet-harbor"]);
        assert!(slugs("Lantern").is_empty());
    }

    #[test]
    fn home_page_gives_the_new_titles() {
        let latest = parse_latest(include_str!("../fixtures/aniworld_home.html"));
        let summary: Vec<_> = latest
            .iter()
            .map(|series| (series.slug.as_str(), series.title.as_str()))
            .collect();
        assert_eq!(
            summary,
            [
                ("glass-harbor", "Glass Harbor"),
                ("quiet-harbor", "Quiet Harbor")
            ]
        );
        assert_eq!(
            latest[0].cover_url.as_deref(),
            Some("https://aniworld.to/media/images/channel/mobile/glass-harbor-ccc?format=jpg")
        );
    }

    #[test]
    fn series_page_gives_details_and_seasons() {
        let series = parse_series(
            "lantern-road",
            include_str!("../fixtures/aniworld_series.html"),
        )
        .unwrap();
        assert_eq!(series.summary.title, "Lantern Road");
        assert_eq!(
            series.description,
            "A courier walks the old road between two towns."
        );
        assert_eq!(
            series.summary.cover_url.as_deref(),
            Some("https://aniworld.to/media/images/channel/desktop/lantern-road-aaa?format=jpg")
        );
        assert_eq!(series.seasons, [0, 1, 2]);
        assert_eq!(series.imdb_id.as_deref(), Some("tt0388629"));
        let without = "<h1>X</h1>";
        assert_eq!(parse_series("x", without).unwrap().imdb_id, None);
    }

    #[test]
    fn a_page_without_a_title_is_a_layout_error() {
        assert!(matches!(
            parse_series("x", "<html></html>"),
            Err(SiteError::Layout(_))
        ));
    }

    #[test]
    fn season_table_gives_episodes_with_languages() {
        let episodes = parse_episodes(1, include_str!("../fixtures/aniworld_series.html"));
        assert_eq!(
            episodes,
            [
                Episode {
                    season: 1,
                    number: 1,
                    title: "Der erste Schritt".into(),
                    languages: vec![
                        Language::GermanDub,
                        Language::GermanSub,
                        Language::EnglishSub
                    ],
                },
                // No German title.
                Episode {
                    season: 1,
                    number: 2,
                    title: "Rain on the Pass".into(),
                    languages: vec![Language::GermanSub],
                },
                Episode {
                    season: 1,
                    number: 3,
                    title: "Die Brücke".into(),
                    languages: vec![Language::GermanDub, Language::English],
                },
            ]
        );
    }

    #[test]
    fn episode_page_gives_hoster_links_per_language() {
        let links: Vec<_> = parse_links(include_str!("../fixtures/aniworld_episode.html"))
            .into_iter()
            .map(|link| (link.language, link.hoster, link.url))
            .collect();
        let url = |token| format!("https://aniworld.to/r?t={token}");
        assert_eq!(
            links,
            [
                (Language::GermanDub, "voe".to_owned(), url("token-a")),
                (Language::GermanDub, "filemoon".to_owned(), url("token-b")),
                (Language::GermanSub, "voe".to_owned(), url("token-c")),
                // On AniWorld the language id 2 is English subtitles, not English audio.
                (Language::EnglishSub, "vidmoly".to_owned(), url("token-d")),
            ]
        );
    }

    #[test]
    fn episode_page_names_the_check_before_its_hoster_links() {
        let html = include_str!("../fixtures/aniworld_episode.html");
        assert_eq!(gate_tier(html).as_deref(), Some("turnstile_altcha"));
        let open = r#"<div id="episode-redirect-gate-root" data-redirect-gate-tier="none"></div>"#;
        assert_eq!(gate_tier(open), None);
        assert_eq!(gate_tier("<html></html>"), None);
    }

    #[test]
    fn login_form_gives_its_token_and_pages_tell_who_is_logged_in() {
        let form = include_str!("../fixtures/aniworld_login.html");
        assert_eq!(csrf_token(form).as_deref(), Some("csrf-token-abc123"));
        assert_eq!(csrf_token("<html></html>"), None);
        assert_eq!(is_logged_in(form), Some(false));
        let logged_in = include_str!("../fixtures/aniworld_logged_in.html");
        assert_eq!(is_logged_in(logged_in), Some(true));
        // An episode page cut down to its player tells neither.
        assert_eq!(
            is_logged_in(include_str!("../fixtures/aniworld_episode.html")),
            None
        );
    }

    #[test]
    fn a_login_without_an_email_is_no_login() {
        let site = AniWorld::new(crate::http_client().unwrap());
        site.set_login(Some(SiteLogin::default()));
        assert!(site.login().is_none());
        let login = SiteLogin {
            email: "me@example.org".into(),
            password: "secret".into(),
        };
        site.set_login(Some(login.clone()));
        assert_eq!(site.login(), Some(login));
        site.set_login(None);
        assert!(site.login().is_none());
    }

    /// Logs in with a real account and fetches a hoster link through the site:
    /// `KURA_TEST_ANIWORLD_EMAIL=… KURA_TEST_ANIWORLD_PASSWORD=… cargo test -p kura-sites
    /// aniworld_login -- --ignored --nocapture`.
    #[tokio::test]
    #[ignore]
    async fn aniworld_login_lets_hoster_links_through() {
        let (Ok(email), Ok(password)) = (
            std::env::var("KURA_TEST_ANIWORLD_EMAIL"),
            std::env::var("KURA_TEST_ANIWORLD_PASSWORD"),
        ) else {
            panic!("set KURA_TEST_ANIWORLD_EMAIL and KURA_TEST_ANIWORLD_PASSWORD");
        };
        let http = crate::http_client().unwrap();
        let site = AniWorld::new(http.clone());
        let login = SiteLogin { email, password };
        site.check_login(&login).await.unwrap();
        site.set_login(Some(login));
        let episode = EpisodeId {
            site: SiteId::AniWorld,
            slug: "one-piece".into(),
            season: 1,
            number: 1,
        };
        let links = site.links(&episode).await.unwrap();
        assert!(!links.is_empty());
        let page = get(&http, &season_url("one-piece", 1)).await.unwrap();
        assert_eq!(
            is_logged_in(&page),
            Some(true),
            "not logged in after links()"
        );
        assert_eq!(
            *site.gate.lock().unwrap(),
            None,
            "AniWorld still asks for its check"
        );
        // The hoster link now leads past the site.
        let voe = links.iter().find(|link| link.hoster == "voe").unwrap();
        let answer = http.get(&voe.url).send().await.unwrap();
        let landed = answer.url().clone();
        let body = answer.text().await.unwrap();
        assert!(
            !body.contains("frameBridge"),
            "the link still hands off to the captcha"
        );
        println!("{} -> {landed}", voe.url);
    }

    #[test]
    fn films_are_season_zero() {
        assert_eq!(
            season_url("one-piece", 0),
            "https://aniworld.to/anime/one-piece/staffel-0"
        );
        assert_eq!(
            season_url("one-piece", 3),
            "https://aniworld.to/anime/one-piece/staffel-3"
        );
    }

    #[test]
    fn episode_links_give_slug_season_and_number() {
        assert_eq!(
            episode_from_href("/anime/one-piece/staffel-3/episode-12"),
            Some(("one-piece".into(), 3, 12))
        );
        assert_eq!(
            episode_from_href("https://aniworld.to/anime/one-piece/staffel-0/episode-2"),
            Some(("one-piece".into(), 0, 2))
        );
        assert_eq!(episode_from_href("/anime/one-piece"), None);
        assert_eq!(episode_from_href("/anime/one-piece/staffel-1"), None);
        assert_eq!(
            series_slug("/anime/one-piece/staffel-1").as_deref(),
            Some("one-piece")
        );
        assert_eq!(series_slug("/genre/action"), None);
        assert_eq!(series_slug("/anime/../x"), None);
    }

    #[test]
    fn new_episodes_page_gives_one_entry_per_episode_and_language() {
        let found = parse_feed(include_str!("../fixtures/aniworld_feed.html"));
        let entries: Vec<_> = found
            .iter()
            .map(|entry| {
                let at = (entry.slug.as_str(), entry.season, entry.number);
                (at, entry.language, entry.released.as_str())
            })
            .collect();
        assert_eq!(
            entries,
            [
                (
                    ("lantern-road", 1, 9),
                    Some(Language::GermanDub),
                    "28.11.2026 19:05"
                ),
                (
                    ("lantern-road", 1, 9),
                    Some(Language::GermanSub),
                    "28.11.2026 19:05"
                ),
                (
                    ("glass-harbor", 2, 12),
                    Some(Language::EnglishSub),
                    "27.11.2026 14:10"
                ),
                (
                    ("glass-harbor", 2, 1),
                    Some(Language::GermanSub),
                    "27.11.2026 14:00"
                ),
                (
                    ("lantern-road", 0, 3),
                    Some(Language::GermanSub),
                    "26.11.2026 09:40"
                ),
            ]
        );
        assert_eq!(found[2].title, "Glass Harbor");
    }

    #[test]
    fn calendar_gives_today_and_the_next_six_days() {
        let days: BTreeMap<String, Vec<Announced>> =
            serde_json::from_str(include_str!("../fixtures/aniworld_calendar.json")).unwrap();
        let today = NaiveDate::from_ymd_opt(2026, 11, 28).unwrap();
        let days = parse_calendar(days, today);
        let summary: Vec<_> = days
            .iter()
            .map(|day| (day.weekday, day.date.as_str(), day.today, day.entries.len()))
            .collect();
        // The day before and the one a week ahead are left out.
        assert_eq!(
            summary,
            [
                (6, "28.11.2026", true, 2),
                (7, "29.11.2026", false, 1),
                (1, "30.11.2026", false, 0),
                (4, "03.12.2026", false, 1)
            ]
        );
        assert_eq!(
            days[0].entries[0],
            CalendarEntry {
                slug: "keroro".into(),
                title: "KERORO☆".into(),
                cover_url: Some(
                    "https://aniworld.to/media/images/channel/desktop/keroro-xu4vwukq?format=jpg"
                        .into()
                ),
                season: 1,
                number: 9,
                time: "02:10".into(),
                language: Some(Language::GermanSub),
                online: true,
            }
        );
        // The same episode once more, in another language.
        assert_eq!(days[0].entries[1].language, Some(Language::EnglishSub));
        // Not out yet: the link names only the season.
        let upcoming = &days[1].entries[0];
        assert_eq!(
            (
                upcoming.slug.as_str(),
                upcoming.season,
                upcoming.number,
                upcoming.online,
                upcoming.language
            ),
            ("blue-box", 2, 9, false, Some(Language::GermanDub))
        );
        let film = &days[3].entries[0];
        assert_eq!((film.season, film.number), (0, 22));
    }

    /// Talks to the real site: `cargo test -p kura-sites -- --ignored`.
    #[tokio::test]
    #[ignore]
    async fn live_site_still_matches_the_parsers() {
        let site = AniWorld::new(crate::http_client().unwrap());
        crate::live_check(&site, "one piece").await;
        assert!(!site.feed().await.unwrap().is_empty(), "feed is empty");
        let days = site.calendar().await.unwrap();
        assert!(days.iter().any(|day| day.today), "calendar has no today");
        let films = site.episodes("one-piece", 0).await.unwrap();
        assert!(!films.is_empty(), "no films");
        // Renamed in the rebuild; the old address is gone.
        assert!(matches!(
            site.series("frieren-nach-dem-ende-der-reise").await,
            Err(SiteError::NotFound(_))
        ));
        let moved = site
            .moved("Frieren - Nach dem Ende der Reise")
            .await
            .unwrap();
        assert_eq!(moved[0].slug, "frieren-beyond-journeys-end");
    }
}
