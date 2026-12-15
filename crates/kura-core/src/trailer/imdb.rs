//! Resolve only trailers associated with the requested IMDb title. The page also
//! lists clips, interviews and recommendations for other titles.
use std::time::Duration;

use reqwest::Url;
use scraper::{Html, Selector};
use serde_json::Value;

use crate::{CoreError, Result};

pub(super) const BASE: &str = "https://www.imdb.com";
const MAX_PAGE: usize = 8 * 1024 * 1024;

pub(super) fn valid_title(id: &str) -> bool {
    id != "none" && kura_domain::is_imdb_id(id)
}

pub(super) async fn lookup(base: &str, title: &str) -> Result<Option<String>> {
    if !valid_title(title) {
        return Err(CoreError::Invalid("Enter an IMDb title ID like tt0388629."));
    }
    let request_error =
        |err: reqwest::Error| CoreError::Imdb(format!("IMDb lookup failed: {}", err.without_url()));
    let mut response = kura_sites::http_client()?
        .get(format!("{base}/title/{title}/"))
        .header("Accept", "text/html")
        .header("Accept-Language", "en-US,en;q=0.8")
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .map_err(request_error)?;
    match response.status().as_u16() {
        200 => (),
        404 => return Err(CoreError::Imdb("IMDb could not find this title ID.".into())),
        code => {
            return Err(CoreError::Imdb(format!(
                "IMDb did not return the title page (HTTP {code})."
            )));
        }
    }
    let mut page = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(request_error)? {
        if page.len() + chunk.len() > MAX_PAGE {
            return Err(CoreError::Imdb(
                "IMDb returned an unusually large page.".into(),
            ));
        }
        page.extend_from_slice(&chunk);
    }
    let title = title.to_owned();
    tokio::task::spawn_blocking(move || parse(&String::from_utf8_lossy(&page), &title))
        .await
        .map_err(|_| CoreError::Imdb("Could not read the IMDb page.".into()))?
}

// Build the URL rather than sending a URL from a web page to the downloader.
fn video_url(id: &str) -> Option<String> {
    let digits = id.strip_prefix("vi")?;
    (!digits.is_empty() && digits.len() <= 12 && digits.bytes().all(|b| b.is_ascii_digit()))
        .then(|| format!("{BASE}/video/{id}/"))
}

fn imdb_path(raw: &str, kind: &str) -> Option<String> {
    let url = Url::parse(BASE).ok()?.join(raw).ok()?;
    if !matches!(url.host_str()?, "www.imdb.com" | "imdb.com" | "m.imdb.com")
        || !matches!(url.scheme(), "https" | "http")
    {
        return None;
    }
    let mut path = url.path_segments()?;
    if path.next()? != kind {
        return None;
    }
    let mut id = path.next()?;
    if kind == "video" && matches!(id, "imdb" | "_") {
        id = path.next()?;
    }
    Some(id.to_owned())
}

// Keep the two sources separate. The JSON-LD choice wins unless IMDb's
// detailed video metadata identifies that same video as a non-trailer.
#[derive(Default)]
struct Candidates {
    matched_title: bool,
    linked: Option<String>,
    primary: Option<String>,
    non_trailers: Vec<String>,
}

impl Candidates {
    fn read_primary(&mut self, data: &Value, title: &str) {
        let Some(info) = data.pointer("/props/pageProps/aboveTheFoldData") else {
            return;
        };
        if info["id"].as_str() != Some(title) {
            return;
        }
        self.matched_title = true;
        let Some(edges) = info
            .pointer("/primaryVideos/edges")
            .and_then(Value::as_array)
        else {
            return;
        };
        for edge in edges {
            let node = &edge["node"];
            let Some(url) = node["id"].as_str().and_then(video_url) else {
                continue;
            };
            let kind = node
                .pointer("/contentType/id")
                .and_then(Value::as_str)
                .or_else(|| {
                    node.pointer("/contentType/displayName/value")
                        .and_then(Value::as_str)
                });
            if let Some(kind) = kind {
                // IMDb names the type `amzn1.imdb.video.contenttype.trailer`, its label
                // `Trailer`.
                let last = kind.rsplit('.').next().unwrap_or(kind);
                if !last.eq_ignore_ascii_case("trailer") {
                    self.non_trailers.push(url);
                    continue;
                }
            } else if !node
                .pointer("/name/value")
                .and_then(Value::as_str)
                .is_some_and(|name| name.to_ascii_lowercase().contains("trailer"))
            {
                continue;
            }
            self.primary.get_or_insert(url);
        }
    }

    fn read_linked(&mut self, data: &Value, title: &str) {
        for record in one_or_many(data.get("@graph").unwrap_or(data)) {
            let id = record["url"]
                .as_str()
                .or_else(|| record["@id"].as_str())
                .and_then(|s| imdb_path(s, "title"));
            if id.as_deref() != Some(title) {
                continue;
            }
            self.matched_title = true;
            for video in one_or_many(&record["trailer"]) {
                let found = [&video["embedUrl"], &video["url"], &video["@id"], video]
                    .into_iter()
                    .filter_map(Value::as_str)
                    .filter_map(|s| imdb_path(s, "video"))
                    .find_map(|id| video_url(&id));
                if let Some(url) = found {
                    self.linked.get_or_insert(url);
                    return;
                }
            }
        }
    }
}

fn one_or_many(value: &Value) -> &[Value] {
    value
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or(std::slice::from_ref(value))
}

fn parse(html: &str, title: &str) -> Result<Option<String>> {
    let doc = Html::parse_document(html);
    let scripts =
        Selector::parse(r#"script[type="application/ld+json"],script#__NEXT_DATA__"#).unwrap();
    let mut candidates = Candidates::default();
    for script in doc.select(&scripts) {
        let Ok(data) = serde_json::from_str::<Value>(&script.text().collect::<String>()) else {
            continue;
        };
        if script.value().id() == Some("__NEXT_DATA__") {
            candidates.read_primary(&data, title);
        } else {
            candidates.read_linked(&data, title);
        }
    }
    if !candidates.matched_title {
        return Err(CoreError::Imdb(
            "IMDb did not return recognizable data for this title.".into(),
        ));
    }
    Ok(candidates
        .linked
        .filter(|url| !candidates.non_trailers.contains(url))
        .or(candidates.primary))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn linked_video_must_belong_to_this_title_and_use_an_imdb_video_id() {
        let page = r#"<script type="application/ld+json">
          {"@graph":[{"url":"/title/tt0000001/","trailer":{"embedUrl":"/video/vi1/"}},
                     {"url":"https://www.imdb.com/title/tt0388629/","trailer":[
                       {"embedUrl":"https://example.com/video/vi2/"},
                       {"url":"/video/vi3oops/"},{"embedUrl":"https://www.imdb.com/video/vi456/?ref_=abc"}]}]}
          </script>"#;
        assert_eq!(
            parse(page, "tt0388629").unwrap().as_deref(),
            Some("https://www.imdb.com/video/vi456/")
        );
        assert!(parse(page, "tt1234567").is_err());
    }
    #[test]
    fn title_metadata_distinguishes_trailers_from_clips_and_recommendations() {
        let page = r#"<script type="application/ld+json">{"url":"/title/tt0388629/","trailer":{"url":"/video/vi1/"}}</script>
        <script id="__NEXT_DATA__">{"props":{"pageProps":{"aboveTheFoldData":{"id":"tt0388629","primaryVideos":{"edges":[
          {"node":{"id":"vi1","contentType":{"id":"clip"},"name":{"value":"Trailer breakdown"}}},
          {"node":{"id":"vi2","contentType":{"id":"trailer"}}}
        ]}}}}}</script>"#;
        assert_eq!(
            parse(page, "tt0388629").unwrap().as_deref(),
            Some("https://www.imdb.com/video/vi2/")
        );
        let full_ids = page
            .replace(
                r#""id":"clip""#,
                r#""id":"amzn1.imdb.video.contenttype.clip""#,
            )
            .replace(
                r#""id":"trailer""#,
                r#""id":"amzn1.imdb.video.contenttype.trailer""#,
            );
        assert_eq!(
            parse(&full_ids, "tt0388629").unwrap().as_deref(),
            Some("https://www.imdb.com/video/vi2/")
        );
        let clips_only = page.replace(r#""id":"trailer""#, r#""id":"interview""#);
        assert_eq!(parse(&clips_only, "tt0388629").unwrap(), None);
        assert!(parse("<html>Unavailable</html>", "tt0388629").is_err());
    }
}
