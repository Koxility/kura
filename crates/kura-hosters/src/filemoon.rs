//! Filemoon (and the player hosts it hands over to). Newer players answer
//! `/api/videos/<code>` with the sources in an AES-256-GCM payload whose key is in the same
//! answer, split into parts; older ones pack the player setup into an `eval(function(p,a,c,k,e,d)…)`
//! script. Both are tried, also on the player host a Filemoon page embeds.

use aes_gcm::{Aes256Gcm, KeyInit, Nonce, aead::Aead};
use async_trait::async_trait;
use base64::{
    Engine,
    alphabet::URL_SAFE,
    engine::{DecodePaddingMode, GeneralPurpose, GeneralPurposeConfig},
};
use kura_domain::Stream;
use serde::Deserialize;

use crate::{Hoster, HosterError, Result, fetch, origin};

/// The API writes base64url with or without padding.
const BASE64: GeneralPurpose = GeneralPurpose::new(
    &URL_SAFE,
    GeneralPurposeConfig::new().with_decode_padding_mode(DecodePaddingMode::Indifferent),
);

pub struct Filemoon {
    http: reqwest::Client,
}

impl Filemoon {
    pub fn new(http: reqwest::Client) -> Self {
        Self { http }
    }

    /// The stream of one player address: its API first, then its page; `next` is a player
    /// on another host that the page embeds.
    async fn player(&self, url: &reqwest::Url) -> Result<(Option<String>, Option<reqwest::Url>)> {
        if let Some(code) = file_code(url.path()) {
            let api = format!("{}api/videos/{code}", origin(url));
            if let Ok((json, _)) = fetch(&self.http, &api, Some(url.as_str())).await
                && let Some(source) = from_api(&json)
            {
                return Ok((Some(source), None));
            }
        }
        let (html, at) = fetch(&self.http, url.as_str(), Some(&origin(url))).await?;
        if let Some(source) = from_page(&html) {
            return Ok((Some(source), None));
        }
        Ok((None, embedded_player(&html, &at)))
    }
}

#[async_trait]
impl Hoster for Filemoon {
    fn name(&self) -> &'static str {
        "filemoon"
    }

    async fn resolve(&self, url: &str) -> Result<Stream> {
        let mut at = reqwest::Url::parse(url).map_err(|_| HosterError::NoStream("Filemoon"))?;
        // The Filemoon page, then at most the one player it embeds.
        for _ in 0..2 {
            match self.player(&at).await? {
                (Some(source), _) => {
                    return Ok(Stream {
                        url: source,
                        headers: vec![("Referer".to_owned(), origin(&at))],
                    });
                }
                (None, Some(next)) => at = next,
                (None, None) => break,
            }
        }
        Err(HosterError::NoStream("Filemoon"))
    }
}

/// `abc123` of `/e/abc123` or `/d/abc123`.
fn file_code(path: &str) -> Option<&str> {
    let mut parts = path.split('/').filter(|part| !part.is_empty());
    while let Some(part) = parts.next() {
        if matches!(part, "e" | "d") {
            let code = parts.next()?;
            return (!code.is_empty() && code.chars().all(|c| c.is_ascii_alphanumeric()))
                .then_some(code);
        }
    }
    None
}

#[derive(Deserialize)]
struct Api {
    playback: Option<Playback>,
}

#[derive(Deserialize)]
struct Playback {
    #[serde(default)]
    key_parts: Vec<String>,
    version: Option<serde_json::Value>,
    iv: Option<String>,
    payload: Option<String>,
    iv2: Option<String>,
    payload2: Option<String>,
}

/// The best source of an `/api/videos/<code>` answer.
fn from_api(json: &str) -> Option<String> {
    let playback = serde_json::from_str::<Api>(json).ok()?.playback?;
    let sources = decrypt_playback(&playback)?;
    best_source(&sources)
}

/// The key candidates, likeliest first: the two real 16-byte halves sit at `version - 1` and
/// `len - version`, then any two 16-byte parts in both orders.
fn playback_keys(parts: &[String], version: Option<&serde_json::Value>) -> Vec<Vec<u8>> {
    let parts: Vec<Vec<u8>> = parts
        .iter()
        .filter_map(|part| BASE64.decode(part).ok())
        .collect();
    let version =
        version.and_then(|version| version.as_u64().or_else(|| version.as_str()?.parse().ok()));
    let mut keys = Vec::new();
    if let Some(version) = version.and_then(|v| usize::try_from(v).ok())
        && (1..=parts.len()).contains(&version)
    {
        keys.push(
            [
                parts[version - 1].clone(),
                parts[parts.len() - version].clone(),
            ]
            .concat(),
        );
    }
    let halves: Vec<&Vec<u8>> = parts.iter().filter(|part| part.len() == 16).collect();
    if let [a, b] = halves.as_slice() {
        keys.push([a.as_slice(), b].concat());
        keys.push([b.as_slice(), a].concat());
    }
    let mut unique = Vec::new();
    for key in keys.into_iter().filter(|key| key.len() == 32) {
        if !unique.contains(&key) {
            unique.push(key);
        }
    }
    unique
}

/// The sources the payload holds, with the first key and payload that open it.
fn decrypt_playback(playback: &Playback) -> Option<serde_json::Value> {
    let pairs = [
        (&playback.iv, &playback.payload),
        (&playback.iv2, &playback.payload2),
    ];
    for key in playback_keys(&playback.key_parts, playback.version.as_ref()) {
        let cipher = Aes256Gcm::new_from_slice(&key).ok()?;
        for (iv, payload) in pairs {
            let (Some(iv), Some(payload)) = (iv, payload) else {
                continue;
            };
            let (Ok(iv), Ok(payload)) = (BASE64.decode(iv), BASE64.decode(payload)) else {
                continue;
            };
            if iv.len() != 12 {
                continue;
            }
            if let Ok(plain) = cipher.decrypt(Nonce::from_slice(&iv), payload.as_slice())
                && let Ok(sources) = serde_json::from_slice(&plain)
            {
                return Some(sources);
            }
        }
    }
    None
}

/// The source with the most lines, else `source` or `file`.
fn best_source(data: &serde_json::Value) -> Option<String> {
    let https = |url: &str| url.starts_with("https://").then(|| url.to_owned());
    let best = data["sources"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|source| {
            let url = https(source["url"].as_str()?)?;
            Some((source["height"].as_u64().unwrap_or(0), url))
        })
        .max_by_key(|(height, _)| *height)
        .map(|(_, url)| url);
    best.or_else(|| https(data["source"].as_str()?))
        .or_else(|| https(data["file"].as_str()?))
}

/// The stream an older player page sets up, packed or plain.
fn from_page(html: &str) -> Option<String> {
    let unpacked = unpack(html);
    let text = unpacked.as_deref().unwrap_or(html);
    source_in(text).or_else(|| source_in(html))
}

/// `sources: [{file: "…"}]`, or else any `.m3u8` address in quotes.
fn source_in(text: &str) -> Option<String> {
    let https = |url: &str| url.starts_with("https://").then(|| url.to_owned());
    if let Some((_, rest)) = text.split_once("sources:")
        && let Some((_, rest)) = rest.split_once("file:")
    {
        let rest = rest.trim_start();
        let quote = rest.chars().next().filter(|c| matches!(c, '\'' | '"'))?;
        if let Some((url, _)) = rest[1..].split_once(quote)
            && let Some(url) = https(url)
        {
            return Some(url);
        }
    }
    text.split(['"', '\''])
        .find(|part| part.starts_with("https://") && part.contains(".m3u8"))
        .map(str::to_owned)
}

/// Undoes Dean Edwards' packer: `eval(function(p,a,c,k,e,d){…}('<p>',<a>,<c>,'<k>'.split('|')…`.
/// Each word of the packed text is a number in base `a` that picks a keyword.
fn unpack(html: &str) -> Option<String> {
    let (_, rest) = html.split_once("eval(function(p,a,c,k,e,d)")?;
    let (_, rest) = rest.split_once("}('")?;
    let (packed, rest) = rest.split_once("',")?;
    let mut numbers = rest.splitn(3, ',');
    let radix: u32 = numbers.next()?.trim().parse().ok()?;
    let _count = numbers.next()?;
    let rest = numbers.next()?.trim_start().strip_prefix('\'')?;
    let (keywords, _) = rest.split_once("'.split('|')")?;
    let keywords: Vec<&str> = keywords.split('|').collect();
    if !(2..=62).contains(&radix) {
        return None;
    }
    let mut out = String::with_capacity(packed.len());
    let mut word = String::new();
    let flush = |word: &mut String, out: &mut String| {
        if word.is_empty() {
            return;
        }
        let keyword = base_n(word, radix)
            .and_then(|index| keywords.get(index))
            .filter(|keyword| !keyword.is_empty());
        out.push_str(keyword.copied().unwrap_or(word));
        word.clear();
    };
    for c in packed.chars() {
        if c.is_ascii_alphanumeric() || c == '_' {
            word.push(c);
        } else {
            flush(&mut word, &mut out);
            out.push(c);
        }
    }
    flush(&mut word, &mut out);
    Some(out.replace("\\'", "'"))
}

/// A word read as a number in base `radix` with digits `0-9a-zA-Z`.
fn base_n(word: &str, radix: u32) -> Option<usize> {
    const DIGITS: &str = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
    let mut value: usize = 0;
    for c in word.chars() {
        let digit = u32::try_from(DIGITS.find(c)?).ok()?;
        if digit >= radix {
            return None;
        }
        value = value
            .checked_mul(usize::try_from(radix).ok()?)?
            .checked_add(usize::try_from(digit).ok()?)?;
    }
    Some(value)
}

/// The player on another host a Filemoon page embeds: an iframe to `/e/…` or `/d/…`.
fn embedded_player(html: &str, page: &reqwest::Url) -> Option<reqwest::Url> {
    html.split("<iframe")
        .skip(1)
        .filter_map(|tag| {
            let (_, rest) = tag.split_once("src=")?;
            let quote = rest.chars().next().filter(|c| matches!(c, '\'' | '"'))?;
            let (src, _) = rest[1..].split_once(quote)?;
            page.join(src).ok()
        })
        .find(|url| {
            url.scheme() == "https"
                && url.host_str() != page.host_str()
                && file_code(url.path()).is_some()
        })
}

#[cfg(test)]
mod tests {
    use aes_gcm::aead::AeadCore;

    use super::*;

    #[test]
    fn the_file_code_comes_from_the_player_address() {
        assert_eq!(file_code("/e/e3zql931xuo4"), Some("e3zql931xuo4"));
        assert_eq!(file_code("/d/56q7gpy3qyo6/"), Some("56q7gpy3qyo6"));
        assert_eq!(file_code("/videos/abc"), None);
        assert_eq!(file_code("/e/../x"), None);
    }

    /// An answer as the API gives it: the key in four parts, the real halves where the version
    /// points, the sources encrypted with it.
    fn api_answer(version: u64, sources: &serde_json::Value, second: bool) -> String {
        let key = [[7u8; 16], [9u8; 16]].concat();
        let cipher = Aes256Gcm::new_from_slice(&key).unwrap();
        let iv = Aes256Gcm::generate_nonce(&mut aes_gcm::aead::OsRng);
        let payload = cipher
            .encrypt(&iv, serde_json::to_vec(sources).unwrap().as_slice())
            .unwrap();
        let decoy = BASE64.encode([1u8; 8]);
        let mut parts = vec![decoy.clone(); 4];
        let at = usize::try_from(version).unwrap();
        parts[at - 1] = BASE64.encode([7u8; 16]);
        parts[4 - at] = BASE64.encode([9u8; 16]);
        let (iv_name, payload_name) = if second {
            ("iv2", "payload2")
        } else {
            ("iv", "payload")
        };
        serde_json::json!({
            "playback": {
                "key_parts": parts,
                "version": version.to_string(),
                iv_name: BASE64.encode(iv),
                payload_name: BASE64.encode(payload),
            }
        })
        .to_string()
    }

    #[test]
    fn the_api_answer_opens_with_its_own_key_and_gives_the_highest_source() {
        let sources = serde_json::json!({ "sources": [
            { "url": "https://cdn.example/360/master.m3u8", "height": 360 },
            { "url": "https://cdn.example/1080/master.m3u8", "height": 1080 },
            { "url": "https://cdn.example/720/master.m3u8", "height": 720 },
        ]});
        assert_eq!(
            from_api(&api_answer(1, &sources, false)).as_deref(),
            Some("https://cdn.example/1080/master.m3u8")
        );
        // The second payload, and a single source.
        let single = serde_json::json!({ "source": "https://cdn.example/only.m3u8" });
        assert_eq!(
            from_api(&api_answer(2, &single, true)).as_deref(),
            Some("https://cdn.example/only.m3u8")
        );
        assert_eq!(from_api(r#"{"error": "not found"}"#), None);
        assert_eq!(from_api("<html>"), None);
    }

    #[test]
    fn the_version_pair_comes_first_among_the_keys() {
        let parts: Vec<String> = [&[1u8; 16][..], &[2u8; 16], &[3u8; 8], &[4u8; 8]]
            .iter()
            .map(|part| BASE64.encode(part))
            .collect();
        let keys = playback_keys(&parts, Some(&serde_json::json!(1)));
        // Version 1 pairs parts 0 and 3: not 32 bytes, so the 16-byte halves are tried.
        assert_eq!(
            keys,
            vec![
                [[1u8; 16], [2u8; 16]].concat(),
                [[2u8; 16], [1u8; 16]].concat()
            ]
        );
    }

    #[test]
    fn an_older_player_page_is_unpacked() {
        let page = include_str!("../fixtures/filemoon_packed.html");
        assert_eq!(
            from_page(page).as_deref(),
            Some("https://be2.example/hls2/01/abc/master.m3u8?t=tok")
        );
        assert_eq!(from_page("<html>File not found</html>"), None);
        assert_eq!(base_n("z", 36), Some(35));
        assert_eq!(base_n("Z", 36), None);
    }

    #[test]
    fn a_filemoon_page_leads_to_the_player_it_embeds() {
        let page = reqwest::Url::parse("https://filemoon.to/e/e3zql931xuo4").unwrap();
        let html = include_str!("../fixtures/filemoon_iframe.html");
        assert_eq!(
            embedded_player(html, &page).map(String::from).as_deref(),
            Some("https://bysezejataos.com/e/e3zql931xuo4")
        );
        assert_eq!(embedded_player("<iframe src=\"/ads/x\">", &page), None);
    }

    /// A real Filemoon player address:
    /// `KURA_TEST_FILEMOON_URL=https://… cargo test -p kura-hosters live_filemoon -- --ignored
    /// --nocapture`.
    #[tokio::test]
    #[ignore]
    async fn live_filemoon_resolves() {
        let url = std::env::var("KURA_TEST_FILEMOON_URL").expect("KURA_TEST_FILEMOON_URL");
        let http = kura_sites::http_client().unwrap();
        let stream = Filemoon::new(http.clone()).resolve(&url).await.unwrap();
        let mut request = http.get(&stream.url);
        for (name, value) in &stream.headers {
            request = request.header(name, value);
        }
        let playlist = request.send().await.unwrap().text().await.unwrap();
        println!("{}", stream.url);
        assert!(
            playlist.starts_with("#EXTM3U"),
            "{}",
            &playlist[..playlist.len().min(200)]
        );
    }
}
