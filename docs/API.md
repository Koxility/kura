# Kura API

The web app and other programs, such as [Musubi](https://github.com/Koxility/musubi), use the same JSON API. Everything lives under `/api/v1`; a change that breaks a client gets a new version prefix, while new fields and endpoints may appear in `v1` at any time, so clients ignore what they do not know.

## Authentication

- **Web app**: the `kura_session` cookie from `POST /login`.
- **Other programs**: an API key, created under *Settings → User → API keys*, sent as

  ```
  Authorization: Bearer kura_…
  ```

A key has the rights of the account it belongs to: an admin's key can queue downloads, a user's key can send requests. It cannot change the password, the email or create or delete keys; those need a login with the password. An admin's key also cannot create or delete accounts, set another account's email or password, send or revoke invites, change the mail server or send a test mail, set or remove the AniWorld login (`/admin/aniworld/token`), or save the settings (`PUT /settings`): whoever controls those controls Kura, so they need a login with the password too and answer `403` to a key. Deleting the key, changing the account's password, or deleting the account ends its access at once. A request with an unknown key is answered `401`.

A change (any method but `GET`, `HEAD`, `OPTIONS`) that comes with the session cookie from a page on another website is refused with `403`, also from a neighbouring subdomain. Kura goes by the browser's `Sec-Fetch-Site`, or else compares `Origin` with the address it was asked under (`X-Forwarded-Host`, else `Host`). Programs that send neither header, and every request with an API key, are not affected.

## Errors

Failures answer with a status code and `{ "error": "text for a person" }`: `400` for input to fix, `401` not logged in, `403` not allowed, `404` unknown, `409` conflict (e.g. a taken name), `502` a site or Jellyfin did not answer.

## Endpoints a client needs

Sites are `aniworld` or `serienstream`; languages are `german_dub`, `german_sub`, `english_sub`, `english`. Times are Unix seconds unless noted.

| Method and path | Who | What |
|---|---|---|
| `GET /status` | anyone | The caller (`user`, or `null`), enabled `sites`, `defaults`; `version`, `commit` and `latest_version` only for a logged-in caller (`null` otherwise) |
| `GET /account` | user | Own name, role, `email` (where reset links go), `pending_email` (a new address waiting for its confirmation link), theme, and `ask_email` (the web app asks once for an email while mail is set up) |
| `POST /account/email/confirm` | anyone with the link | `{ token }` from the link mailed to a new address (`…/confirm-email#token=…`): the address becomes the account's email, `204`; `400` for a used or expired link, `409` when another account or an invite has the address by now |
| `POST /password-reset` | anyone | `{ name }` (a name or an email): answers `202` the same for every name; `503` without a mail server, `429` when asked too often |
| `POST /register/check` | anyone | `{ token }` from an invite link (`…/register#token=…`): the invited `email` and `role`, or `400` |
| `POST /register` | anyone with an invite | `{ token, name, password }`: creates the account with the invite's email and role and logs it in; `400` for a used or expired invite, `409` for a taken name. There is no sign-up without an invite. |
| `POST /password-reset/confirm` | anyone | `{ token, password }` from the reset link (`…/reset-password#token=…`): `204`, or `400` for a used or expired link |
| `GET /search?q=…&site=…` | user | Titles matching the text, on one site or all; one site's answer is kept for 5 minutes |
| `GET /catalog/{site}` | user | Every series of the site, with its other names (`aliases`), for suggestions while typing; kept for an hour |
| `GET /new/{site}` · `GET /popular/{site}` | user | Title lists |
| `GET /new-episodes/{site}` | user | Newest episodes (AniWorld; empty elsewhere): `slug`, `title`, `season` (0 = films), `number`, `language`, `released` as the site shows it |
| `GET /calendar/{site}` | user | Today and the next six days (AniWorld; empty elsewhere): `weekday` (1 = Monday), `date`, `today`, `entries` with `title`, `cover_url`, `season` (0 = films), `number`, `time`, `language`, `online` |
| `GET /series/{site}/{slug}` | user | Title, description, `seasons`, `imdb_id` |
| `GET /series/{site}/{slug}/seasons/{n}` | user | Episodes of a season with the `languages` each is offered in |
| `GET /series/{site}/{slug}/downloaded?title=…&imdb=…` | user | `[season, episode]` pairs already in a library |
| `GET /queue` | user | All downloads, including cleared history |
| `GET /cover?url=…` | user | A cover from AniWorld or SerienStream (`url` as a list names it), kept on Kura's disk and cacheable by the browser for 30 days; other addresses are refused with 400 |
| `GET /queue/trailers` | user | The trailers on their way and those that ended in the last hour: `[{ site, slug, title, state, progress, error?, changed_at }]`; `state` is `waiting`, `downloading`, `done`, `missing` (no source has one) or `failed` |
| `GET /queue/view` | user | `{ paused, jobs }` with visible jobs only. Same job format and role-based path handling as `GET /queue` |
| `PUT /queue/pause` | admin | `{ "paused": true }` to pause or `false` to resume. Returns `204` even if already in that state |
| `POST /queue/batch` | admin | `{ "action": "retry_failed", "ids": [12, 14] }` returns `{ "changed": 2 }` |
| `POST /queue/{id}/cancel`, `POST /queue/{id}/retry` | admin | Single-job actions returning `{ cancelled }` or `{ queued }` |
| `POST /queue/clear` | admin | Hide every done, failed and cancelled job. Returns `{ cleared }` |
| `POST /queue` | admin | Queue: `{ site, slug, all \| seasons \| episodes, language?, hoster?, library?, imdb_id? }`; answers `{ queued }` |
| `GET /requests` · `POST /requests` | user | Own requests; a user asks with the same body as `POST /queue` |
| `GET /events` | user | Server-sent events: `queue_changed`, `requests_changed`, `progress`, `trailers_changed`, `trailer_progress` (`{ site, slug, fraction }`) |
| `GET /theme/songs` · `GET /theme/songs/{id}` | user | The background songs, and one song's MP3 |
| `POST /admin/theme/songs?name=…` · `DELETE /admin/theme/songs/{id}` | admin | Add a song (the MP3 as the body), remove one |
| `PUT /admin/aniworld/token` · `DELETE /admin/aniworld/token` | admin | Save the AniWorld login, `{ token }` with the value of the account's `remember_token` cookie, once AniWorld takes it (`400` with why otherwise); or remove it. The settings show only `aniworld: { token_set }`; `PUT /settings` leaves the login alone |
| `POST /requests/{id}/accept` · `POST /requests/{id}/reject` · `POST /requests/{id}/cancel` | admin; cancel: the user who asked | Decide on an open request; a request from Pelagica whose title is on no site (`matched: false`) can only be accepted once a series is assigned |
| `POST /requests/{id}/match` | admin | `{ site, slug }`: the series an open request is for, e.g. one from Pelagica that Kura did not find (`matched: false`) |
| `PUT /requests/{id}/picked` | admin | `{ all, seasons, episodes }`: what an open request asks for, before it is accepted |
| `POST /admin/tmdb/test` | admin | `{ tmdb_key }`: whether TMDB takes the key; empty checks the saved one. The settings show only `seerr: { enabled, tmdb_key: "", tmdb_key_set }` |

In `/settings`, `trailers` (default true) switches trailer downloads on or off.

Requests carry `tmdb_id` (a request from Pelagica) and `matched`.

To find the Kura title for a Jellyfin series, search by its name and compare `imdb_id` from the title page with the series' IMDb ID; Kura also puts `[imdbid-tt…]` into every series folder it creates.

## Seerr API for Pelagica

With *Settings → Connections → Seerr* switched on, a TMDB key saved and Jellyfin set up, Kura answers the part of [Seerr](https://github.com/seerr-team/seerr)'s API that [Pelagica](https://github.com/KartoffelChipss/pelagica) uses, under the same `/api/v1`. In Pelagica, Kura's address is the Seerr server. While it is off, these answer `503`.

Logging in is Seerr's Jellyfin login: `POST /auth/jellyfin` with `{ username, password }`, checked by Jellyfin, sets the cookie `connect.sid`. That session reaches only these paths; Kura's own API answers it `401`, and Kura's session or API key does not reach these (`403`). Answers are in Seerr's form (camelCase); errors keep Kura's form.

| Method and path | What |
|---|---|
| `POST /auth/jellyfin` · `POST /auth/logout` · `GET /auth/me` | Log in, log out, the logged-in user |
| `GET /search?query=…` | Anime on TMDB by name; titles that are there carry `mediaInfo` (`status` 5 and `jellyfinMediaId` when in Jellyfin) |
| `GET /discover/trending` | Suggestions from what the user watched in Jellyfin, without what is there, downloading or requested |
| `GET /discover/tv?page=…` | Popular anime that are not there yet |
| `GET /discover/movies` · `GET /movie/{id}/recommendations` | Always empty: Kura downloads series |
| `GET /tv/{id}` · `GET /tv/{id}/recommendations` | A series with its seasons and per-season state; TMDB's recommendations without what is there |
| `GET /movie/{id}` | `404` |
| `GET /person/{id}/combined_credits` | Empty |
| `POST /request` | `{ mediaType: "tv", mediaId, seasons? }` (season numbers, `"all"` or nothing for the whole series): a request in Kura's list, `201`. `409` when the seasons are requested already |

`mediaInfo.status` is Seerr's: 2 requested, 3 accepted or downloading, 4 partly there, 5 in Jellyfin; requests have `status` 1 waiting, 2 accepted, 3 rejected. Outside the API, `GET /tv/{tmdb id}` (Pelagica's link to a title) opens the title in Kura. A title not known yet as a series of a site is looked for on the sites right then, as for a request, but only when the browser is logged in to Kura; a title Kura does not find opens Kura's search with its name (`/?q=…`), and Kura does not look for it again for an hour. Without a Kura login it opens `/`.

## Queue controls

A pause is server-wide and persistent. Running downloads finish, including their normal fallback attempts. The server still accepts new jobs and Auto-Sync can queue work. Set `paused` to `false` to resume. A successful change publishes `queue_changed`. Refresh the view after reconnecting to `GET /events`.

A batch takes 1–5,000 positive job IDs. Invalid counts or nonpositive IDs return `400`. Unknown, hidden and ineligible jobs are skipped. Duplicate IDs count once. Each call is atomic. For larger sets, send successive batches and refresh the view after an error because previous calls can already have committed.

| Action | Eligible states | Result |
|---|---|---|
| `cancel` | queued, running | Cancel the download |
| `retry_failed` | failed | Requeue with the previous choices |
| `retry_cancelled` | cancelled | Requeue with the previous choices |
| `clear_done`, `clear_failed`, `clear_cancelled` | only the state named by the action | Hide the entry, keeping files and history |
