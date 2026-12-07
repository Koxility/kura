//! The Seerr API that Pelagica talks to, under the same `/api/v1` as Kura's own API: Pelagica
//! is given Kura's address as its Seerr server. Seerr's paths are not Kura's, except
//! `/search`, which tells the two apart by its parameter (`q` for Kura, `query` for Seerr).
//! Pelagica's server, not the browser, calls these, with the session in the cookie Seerr
//! uses, `connect.sid`. Such a session only reaches this API, not Kura's own.

use axum::response::Redirect;
use kura_core::{Located, SeerrLogin, SeerrResults, SeerrUser};

use super::*;

const SEERR_COOKIE: &str = "connect.sid";

/// A Jellyfin user logged in through Pelagica.
pub(super) struct Seerr(SeerrUser);

impl FromRequestParts<Arc<Core>> for Seerr {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, core: &Arc<Core>) -> ApiResult<Self> {
        seerr_caller(core, &parts.method, &parts.headers).map(Self)
    }
}

/// Who sends a request to the Seerr API. Like Kura's own cookie, it is refused with a change
/// another website started in a browser.
pub(super) fn seerr_caller(
    core: &Core,
    method: &Method,
    headers: &HeaderMap,
) -> ApiResult<SeerrUser> {
    let denied = || error(StatusCode::FORBIDDEN, "log in to Kura's Seerr API first");
    let token = cookie(headers, SEERR_COOKIE).ok_or_else(denied)?;
    let who = core.seerr_session(token)?.ok_or_else(denied)?;
    if changes(method) && from_elsewhere(headers) {
        return Err(error(
            StatusCode::FORBIDDEN,
            "this request came from another website",
        ));
    }
    Ok(who)
}

fn cookie<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers
        .get_all(COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(';'))
        .find_map(|pair| pair.trim().strip_prefix(name)?.strip_prefix('='))
}

/// A user as Seerr describes one: a Jellyfin user who may request.
fn seerr_user(who: &SeerrUser) -> Value {
    json!({
        "id": who.user.id,
        "displayName": who.user.name,
        "username": who.user.name,
        "jellyfinUsername": who.user.name,
        "jellyfinUserId": who.jellyfin_user,
        "email": "",
        // Seerr's "request" permission.
        "permissions": 32,
        // A Jellyfin user.
        "userType": 3,
        "avatar": "",
        "requestCount": 0,
    })
}

#[derive(Deserialize)]
pub(super) struct JellyfinLogin {
    username: String,
    password: String,
}

/// Seerr's Jellyfin login: Jellyfin checks the name and password.
pub(super) async fn login(
    State(core): App,
    ConnectInfo(from): ConnectInfo<SocketAddr>,
    Extension(proxies): Proxies,
    headers: HeaderMap,
    Json(form): Json<JellyfinLogin>,
) -> ApiResult<Response> {
    let client = proxies.client(from.ip(), &headers);
    let login = core.seerr_login(&form.username, &form.password, client.address);
    let Some(SeerrLogin { user, token }) = login.await? else {
        return Err(error(StatusCode::UNAUTHORIZED, "wrong name or password"));
    };
    let secure = if client.https { "; Secure" } else { "" };
    let cookie = format!(
        "{SEERR_COOKIE}={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={SESSION_TTL}{secure}"
    );
    Ok(([(SET_COOKIE, cookie)], Json(seerr_user(&user))).into_response())
}

pub(super) async fn logout(State(core): App, headers: HeaderMap) -> ApiResult<Response> {
    if let Some(token) = cookie(&headers, SEERR_COOKIE) {
        core.seerr_logout(token)?;
    }
    let gone = format!("{SEERR_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0");
    Ok(([(SET_COOKIE, gone)], Json(json!({ "status": "ok" }))).into_response())
}

pub(super) async fn me(Seerr(who): Seerr) -> Json<Value> {
    Json(seerr_user(&who))
}

#[derive(Deserialize)]
pub(super) struct Paged {
    #[serde(default)]
    page: Option<u32>,
}

pub(super) async fn trending(State(core): App, Seerr(who): Seerr) -> ApiResult<Json<SeerrResults>> {
    Ok(Json(core.seerr_for_you(&who).await?))
}

pub(super) async fn discover_tv(
    State(core): App,
    Seerr(who): Seerr,
    Query(paged): Query<Paged>,
) -> ApiResult<Json<SeerrResults>> {
    Ok(Json(
        core.seerr_discover(&who, paged.page.unwrap_or(1)).await?,
    ))
}

/// Kura downloads series; there are no films to discover.
pub(super) async fn discover_movies(_: Seerr) -> Json<SeerrResults> {
    Json(SeerrResults::empty())
}

pub(super) async fn tv(
    State(core): App,
    Seerr(who): Seerr,
    Path(id): Path<i64>,
) -> ApiResult<Json<kura_core::SeerrTv>> {
    Ok(Json(core.seerr_tv(&who, id).await?))
}

pub(super) async fn tv_recommendations(
    State(core): App,
    Seerr(who): Seerr,
    Path(id): Path<i64>,
) -> ApiResult<Json<SeerrResults>> {
    Ok(Json(core.seerr_recommendations(&who, id).await?))
}

pub(super) async fn movie(_: Seerr, Path(_): Path<i64>) -> ApiError {
    error(StatusCode::NOT_FOUND, "Kura offers series, no films")
}

pub(super) async fn movie_recommendations(_: Seerr, Path(_): Path<i64>) -> Json<SeerrResults> {
    Json(SeerrResults::empty())
}

pub(super) async fn person_credits(_: Seerr, Path(id): Path<i64>) -> Json<Value> {
    Json(json!({ "id": id, "cast": [], "crew": [] }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SeerrRequest {
    media_type: String,
    media_id: i64,
    /// Season numbers, `"all"`, or nothing for the whole series.
    #[serde(default)]
    seasons: Value,
}

/// A request from Pelagica: it waits in Kura's list for an admin.
pub(super) async fn request(
    State(core): App,
    Seerr(who): Seerr,
    Json(form): Json<SeerrRequest>,
) -> ApiResult<Response> {
    if form.media_type != "tv" {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "Kura downloads series, no films",
        ));
    }
    let seasons = match form.seasons {
        Value::Array(seasons) => Some(
            seasons
                .iter()
                .map(|season| season.as_u64().and_then(|n| u32::try_from(n).ok()))
                .collect::<Option<Vec<u32>>>()
                .ok_or_else(|| error(StatusCode::BAD_REQUEST, "seasons are numbers"))?,
        ),
        _ => None,
    };
    let created = core.seerr_request(&who, form.media_id, seasons).await?;
    Ok((StatusCode::CREATED, Json(created)).into_response())
}

/// The link Pelagica shows for a title on its Seerr server: the title's page in Kura. A title
/// not known yet as a series of a site is looked for on the sites now, as for a request, but
/// only for someone logged in to Kura, so a stranger's link cannot make Kura ask the sites. A
/// title Kura does not find opens Kura's search with its name; anything else opens Kura.
pub(super) async fn title_link(
    State(core): App,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Redirect {
    let Ok(id) = id.parse::<i64>() else {
        return Redirect::to("/");
    };
    let known = core.seerr_title(id).ok().flatten();
    let located = match known {
        Some((site, slug)) => Located::Site(site, slug),
        None => {
            let logged_in = matches!(caller(&core, &Method::GET, &headers), Ok(Some(_)));
            if !logged_in {
                return Redirect::to("/");
            }
            match core.seerr_locate(id).await {
                Ok(located) => located,
                Err(err) => {
                    tracing::warn!("could not look up a title Pelagica links to: {err}");
                    return Redirect::to("/");
                }
            }
        }
    };
    let safe = |slug: &str| {
        slug.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
    };
    match located {
        Located::Site(site, slug) if safe(&slug) => {
            Redirect::to(&format!("/series/{}/{slug}", site.as_str()))
        }
        Located::Missing { name } => Redirect::to(&format!("/?q={}", percent_encode(&name))),
        Located::Site(..) => Redirect::to("/"),
    }
}

/// Text for a URL's query: everything but letters, digits and `-_.~` as `%XX`.
pub(super) fn percent_encode(text: &str) -> String {
    text.bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
                (b as char).to_string()
            } else {
                format!("%{b:02X}")
            }
        })
        .collect()
}
