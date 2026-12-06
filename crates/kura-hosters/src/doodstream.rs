//! Doodstream (also under mirror names such as `myvidplay.com`). Its player page asks a
//! `pass_md5` address for the base of the video address, which takes ten random characters, the
//! page's token and the time. The video wants the player's `Referer`.

use std::time::{SystemTime, UNIX_EPOCH};

use async_trait::async_trait;
use kura_domain::Stream;

use crate::{Hoster, HosterError, Result, fetch, origin};

/// The characters Doodstream's own player picks the random part from.
const RANDOM_CHARS: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

pub struct Doodstream {
    http: reqwest::Client,
}

impl Doodstream {
    pub fn new(http: reqwest::Client) -> Self {
        Self { http }
    }
}

#[async_trait]
impl Hoster for Doodstream {
    fn name(&self) -> &'static str {
        "doodstream"
    }

    async fn resolve(&self, url: &str) -> Result<Stream> {
        let (html, page) = fetch(&self.http, url, Some(url)).await?;
        let (pass_md5, token) = player(&html, &page)?;
        let referer = page.to_string();
        let (base, _) = fetch(&self.http, pass_md5.as_str(), Some(&referer)).await?;
        let base = base.trim();
        if !base.starts_with("https://") {
            return Err(HosterError::NoStream("Doodstream"));
        }
        let expiry = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |since| since.as_millis());
        Ok(Stream {
            url: format!("{base}{}?token={token}&expiry={expiry}", random_part()?),
            headers: vec![("Referer".to_owned(), origin(&page))],
        })
    }
}

/// The `pass_md5` address and the token on a player page; why there is none otherwise.
fn player(html: &str, page: &reqwest::Url) -> Result<(reqwest::Url, String)> {
    let lowered = html.to_lowercase();
    let checks = [
        "captcha-player",
        "cf-turnstile",
        "challenge-platform",
        "just a moment",
    ];
    if checks.iter().any(|check| lowered.contains(check)) {
        return Err(HosterError::Captcha("Doodstream"));
    }
    let pass_md5 = between(html, "$.get('", "'")
        .filter(|path| path.contains("/pass_md5/"))
        .and_then(|path| page.join(path).ok())
        .filter(|url| url.scheme() == "https");
    let token = between(html, "token=", "")
        .map(|rest| {
            rest.chars()
                .take_while(char::is_ascii_alphanumeric)
                .collect::<String>()
        })
        .filter(|token| !token.is_empty());
    match (pass_md5, token) {
        (Some(pass_md5), Some(token)) => Ok((pass_md5, token)),
        _ => Err(HosterError::NoStream("Doodstream")),
    }
}

/// The text after `start` up to `end`, or to the end of the text for an empty `end`.
fn between<'a>(text: &'a str, start: &str, end: &str) -> Option<&'a str> {
    let (_, rest) = text.split_once(start)?;
    if end.is_empty() {
        return Some(rest);
    }
    Some(rest.split_once(end)?.0)
}

/// Ten random letters and digits, as the player adds them.
fn random_part() -> Result<String> {
    let mut bytes = [0u8; 10];
    getrandom::fill(&mut bytes).map_err(|_| HosterError::NoStream("Doodstream"))?;
    Ok(bytes
        .iter()
        .map(|byte| char::from(RANDOM_CHARS[usize::from(*byte) % RANDOM_CHARS.len()]))
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page() -> reqwest::Url {
        reqwest::Url::parse("https://myvidplay.com/e/abc123").unwrap()
    }

    #[test]
    fn the_player_gives_the_pass_md5_address_and_the_token() {
        let (pass_md5, token) =
            player(include_str!("../fixtures/doodstream.html"), &page()).unwrap();
        assert_eq!(
            pass_md5.as_str(),
            "https://myvidplay.com/pass_md5/12345-67-89-1733000000-abcdef/xyz987"
        );
        assert_eq!(token, "xyz987");
    }

    #[test]
    fn a_captcha_or_cloudflare_page_says_so_and_a_missing_video_has_no_stream() {
        let captcha = include_str!("../fixtures/doodstream_captcha.html");
        assert!(matches!(
            player(captcha, &page()),
            Err(HosterError::Captcha(_))
        ));
        let cloudflare = "<title>Just a moment...</title><div id=\"challenge-platform\"></div>";
        assert!(matches!(
            player(cloudflare, &page()),
            Err(HosterError::Captcha(_))
        ));
        let gone = "<html><title>Video not found | DoodStream</title></html>";
        assert!(matches!(
            player(gone, &page()),
            Err(HosterError::NoStream(_))
        ));
        assert!(!HosterError::Captcha("Doodstream").is_temporary());
    }

    #[test]
    fn the_random_part_is_ten_letters_and_digits() {
        let part = random_part().unwrap();
        assert_eq!(part.len(), 10);
        assert!(part.chars().all(|c| c.is_ascii_alphanumeric()));
    }

    /// A real Doodstream player address:
    /// `KURA_TEST_DOODSTREAM_URL=https://… cargo test -p kura-hosters live_doodstream --
    /// --ignored --nocapture`.
    #[tokio::test]
    #[ignore]
    async fn live_doodstream_resolves() {
        let url = std::env::var("KURA_TEST_DOODSTREAM_URL").expect("KURA_TEST_DOODSTREAM_URL");
        let http = kura_sites::http_client().unwrap();
        let stream = Doodstream::new(http.clone()).resolve(&url).await.unwrap();
        let mut request = http
            .get(&stream.url)
            .header(reqwest::header::RANGE, "bytes=0-1023");
        for (name, value) in &stream.headers {
            request = request.header(name, value);
        }
        let answer = request.send().await.unwrap();
        println!("{} -> {}", stream.url, answer.status());
        assert!(answer.status().is_success(), "{}", answer.status());
    }
}
