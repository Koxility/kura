//! Hoster extractors: hoster page in, direct stream URL out.
//!
//! Hosters know nothing about sites. Each module reads its hoster's player page with pure
//! functions, which the tests run against saved markup in `fixtures/`.

mod doodstream;
mod filemoon;
mod vidmoly;
mod voe;

use async_trait::async_trait;
use kura_domain::Stream;

pub use doodstream::Doodstream;
pub use filemoon::Filemoon;
pub use vidmoly::Vidmoly;
pub use voe::Voe;

#[derive(Debug, thiserror::Error)]
pub enum HosterError {
    #[error("request failed: {0}")]
    Http(#[from] reqwest::Error),
    /// The hoster refused the page, e.g. 404 for a removed video or 503 while it is busy.
    #[error("the hoster answered {0}")]
    Status(reqwest::StatusCode),
    /// The video was removed or the hoster changed its player page.
    #[error("no stream found on the {0} page")]
    NoStream(&'static str),
    /// The link points into a local network, see `kura_sites::guard`.
    #[error(transparent)]
    Blocked(#[from] kura_sites::guard::Blocked),
    /// The site answered with its captcha check instead of sending on to the hoster. Only a
    /// browser gets past it; asking again does not help.
    #[error("{SITE_GATE}")]
    SiteGate,
    /// The hoster showed a captcha or a Cloudflare check instead of its player. Kura does not
    /// get around it; the next hoster is tried.
    #[error("{0} asks for a captcha before its stream")]
    Captcha(&'static str),
    /// The link answered 410 Gone: AniWorld's links to a hoster expire after a while, and the
    /// episode page hands out a fresh one.
    #[error("the link expired (410 Gone)")]
    Expired,
}

/// What a download that met a site's captcha check says.
pub use kura_sites::SITE_GATE;

impl HosterError {
    /// Whether asking again may work. Hosters also answer 404 for a moment for videos that
    /// are there, so only a page without a stream is final.
    pub fn is_temporary(&self) -> bool {
        !matches!(
            self,
            Self::NoStream(_)
                | Self::Blocked(_)
                | Self::SiteGate
                | Self::Expired
                | Self::Captcha(_)
        )
    }

    /// Whether the site's link itself is the trouble, so a fresh one from the episode page
    /// may work where asking again with this one does not.
    pub fn needs_fresh_link(&self) -> bool {
        matches!(self, Self::SiteGate | Self::Expired)
    }
}

pub type Result<T> = std::result::Result<T, HosterError>;

#[async_trait]
pub trait Hoster: Send + Sync {
    /// Lower-case name as the sites spell it.
    fn name(&self) -> &'static str;

    /// `url` is the link a site handed out; redirects to the hoster are followed.
    async fn resolve(&self, url: &str) -> Result<Stream>;
}

/// Every hoster Kura can extract from.
pub fn all(http: &reqwest::Client) -> Vec<Box<dyn Hoster>> {
    vec![
        Box::new(Voe::new(http.clone())),
        Box::new(Vidmoly::new(http.clone())),
        Box::new(Filemoon::new(http.clone())),
        Box::new(Doodstream::new(http.clone())),
    ]
}

async fn get(http: &reqwest::Client, url: &str) -> Result<String> {
    Ok(fetch(http, url, None).await?.0)
}

/// A page and the address it ended at after redirects, asked for with `Referer` when given.
async fn fetch(
    http: &reqwest::Client,
    url: &str,
    referer: Option<&str>,
) -> Result<(String, reqwest::Url)> {
    // Names and redirects are checked by the client; an address in the link is checked here.
    let parsed = reqwest::Url::parse(url).map_err(|_| kura_sites::guard::Blocked(url.into()))?;
    if !kura_sites::guard::allowed(&parsed) {
        return Err(kura_sites::guard::Blocked(url.to_owned()).into());
    }
    let mut request = http.get(parsed);
    if let Some(referer) = referer {
        request = request.header(reqwest::header::REFERER, referer);
    }
    let answer = request.send().await?;
    if !answer.status().is_success() {
        return Err(status_error(answer.status()));
    }
    let at = answer.url().clone();
    let html = answer.text().await?;
    if is_site_gate(&html) {
        return Err(HosterError::SiteGate);
    }
    Ok((html, at))
}

/// `https://host/` of an address, as a `Referer` the hoster's own pages would send.
fn origin(url: &reqwest::Url) -> String {
    format!("{}/", url.origin().ascii_serialization())
}

fn status_error(status: reqwest::StatusCode) -> HosterError {
    if status == reqwest::StatusCode::GONE {
        HosterError::Expired
    } else {
        HosterError::Status(status)
    }
}

/// The page AniWorld's `/r?t=` links answer with: it hands the link back to the episode page,
/// which shows its captcha check, and sends anything else to the home page.
fn is_site_gate(html: &str) -> bool {
    html.len() < 8_192 && html.contains("frameBridge") && html.contains("handoff")
}

#[cfg(test)]
mod tests {
    use kura_domain::{EpisodeId, SiteId};
    use kura_sites::{AniWorld, Site};

    use super::*;

    /// A hoster page that redirects into the local network, as a hostile site or hoster
    /// could. Before the guard, the service behind it got the request.
    #[tokio::test]
    async fn links_and_redirects_into_the_local_network_are_not_followed() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        // Plays the router: counts every request it gets.
        let router = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let router_url = format!("http://{}/cgi-bin/reboot", router.local_addr().unwrap());
        let hits = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let counted = hits.clone();
        tokio::spawn(async move {
            while let Ok((mut connection, _)) = router.accept().await {
                counted.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                let _ = connection.write_all(b"HTTP/1.1 200 OK\r\n\r\n").await;
            }
        });

        let http = kura_sites::http_client().unwrap();
        for hoster in all(&http) {
            let answer = hoster.resolve(&router_url).await;
            assert!(matches!(answer, Err(HosterError::Blocked(_))), "{answer:?}");
            assert!(!answer.unwrap_err().is_temporary());
        }
        let answer = get(&http, "http://localhost:9/x").await;
        assert!(answer.is_err());

        // A redirect to the router: the client stops at the redirect.
        let hoster = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = hoster.local_addr().unwrap().port();
        let location = router_url.clone();
        tokio::spawn(async move {
            let (mut connection, _) = hoster.accept().await.unwrap();
            let mut request = [0u8; 1024];
            let _ = connection.read(&mut request).await;
            let answer = format!("HTTP/1.1 302 Found\r\nLocation: {location}\r\n\r\n");
            let _ = connection.write_all(answer.as_bytes()).await;
        });
        // The test's own hoster is local too, so the first hop goes out on a client that only
        // has the redirect check; the redirect is what is under test.
        let lenient = reqwest::Client::builder()
            .redirect(kura_sites::guard::redirects())
            .build()
            .unwrap();
        let answer = lenient
            .get(format!("http://127.0.0.1:{port}/e/abc"))
            .send()
            .await;
        assert!(answer.is_err(), "{answer:?}");
        assert_eq!(hits.load(std::sync::atomic::Ordering::SeqCst), 0);
    }

    #[test]
    fn the_captcha_check_of_a_site_is_told_apart() {
        let gate = r#"<script>(function () {
            var t = "token"; var err = null;
            if (window.top === window.self) { window.location.replace("https:\/\/aniworld.to"); return; }
            window.parent.postMessage({ type: 'frameBridge', v: 1, t: t, err: err || null, handoff: true }, "https:\/\/aniworld.to");
        })();</script>"#;
        assert!(is_site_gate(gate));
        assert!(!is_site_gate(include_str!("../fixtures/voe_player.html")));
        assert!(!is_site_gate(include_str!("../fixtures/vidmoly.html")));
        assert!(!HosterError::SiteGate.is_temporary());
        assert!(HosterError::SiteGate.needs_fresh_link());
        assert_eq!(HosterError::SiteGate.to_string(), SITE_GATE);
    }

    #[test]
    fn an_expired_link_wants_a_fresh_one_and_other_answers_do_not() {
        let expired = status_error(reqwest::StatusCode::GONE);
        assert!(matches!(expired, HosterError::Expired));
        assert!(expired.needs_fresh_link() && !expired.is_temporary());
        let busy = status_error(reqwest::StatusCode::SERVICE_UNAVAILABLE);
        assert!(matches!(busy, HosterError::Status(_)));
        assert!(!busy.needs_fresh_link() && busy.is_temporary());
        assert!(!HosterError::NoStream("x").needs_fresh_link());
    }

    /// Talks to a real site and the real hosters: `cargo test -p kura-hosters -- --ignored`.
    #[tokio::test]
    #[ignore]
    async fn live_hosters_still_resolve() {
        let http = kura_sites::http_client().unwrap();
        let episode = EpisodeId {
            site: SiteId::AniWorld,
            slug: "one-piece".into(),
            season: 1,
            number: 1,
        };
        let links = AniWorld::new(http.clone()).links(&episode).await.unwrap();

        for hoster in all(&http) {
            let link = links
                .iter()
                .find(|link| link.hoster == hoster.name())
                .unwrap_or_else(|| panic!("the episode has no {} link", hoster.name()));
            // While AniWorld asks this connection for its browser check, no link gets through.
            let stream = match hoster.resolve(&link.url).await {
                Err(HosterError::SiteGate) => {
                    println!("{}: the site asks for its browser check", hoster.name());
                    continue;
                }
                answer => answer.unwrap(),
            };
            let playlist = get(&http, &stream.url).await.unwrap();
            assert!(playlist.starts_with("#EXTM3U"), "{}", hoster.name());
        }
    }
}
