# Architecture

AniWorld and SerienStream host no video. They list series and episodes and link to external hosters, which serve the actual stream. Kura keeps these three stages apart.

```
 search / browse / series page / episode page
        │
        ▼
 ┌─────────────┐   episode → list of (language, hoster, link)
 │ kura-sites  │   AniWorld, SerienStream
 └─────────────┘
        │  hoster page URL
        ▼
 ┌──────────────┐  hoster page → direct stream URL (HLS playlist or MP4) and required headers
 │ kura-hosters │  VOE, Vidmoly, Filemoon, Doodstream, ...
 └──────────────┘
        │  stream URL
        ▼
 ┌───────────────┐ stream URL → file on disk, progress events
 │ kura-download │ ffmpeg subprocess
 └───────────────┘
```

## Crates

| Crate | Job |
|---|---|
| `kura-domain` | Plain types shared by all crates. No I/O. |
| `kura-sites` | One module per site. Knows hosters only by name and link. |
| `kura-hosters` | One module per hoster. Knows nothing about sites. |
| `kura-download` | Runs ffmpeg on a stream URL. Knows nothing about sites or hosters. ffmpeg's connections go through the relay in `kura-sites` (`relay.rs`), which only connects to public addresses, so a redirect or a playlist part cannot reach the local network. |
| `kura-store` | SQLite: users, sessions, settings, download queue, requests. |
| `kura-core` | Joins the crates above: search, fallback, queue, workers, events. |
| `kura` | The binary: HTTP routes, authentication, live events, embedded frontend. |

Dependencies point downwards only. The binary talks to `kura-core` and holds no logic of its own, so another front end (a bot, a CLI) can sit on the same core or on the JSON API.

## Queue lifecycle

The HTTP handlers in `crates/kura/src/api.rs` check roles and remove server paths from regular users' views. Existing clients can keep reading all jobs. The web app requests only visible rows from `/queue/view` and refreshes the snapshot after reconnects or a burst of queue changes.

`kura-core/src/queue.rs` resolves a series selection before opening a write transaction. The store uses a cached insert and the unique site, slug, season and episode key to skip duplicates. An error rolls back the complete selection. Library lookups still include cleared files, scoped to the requested title.

Workers check the persistent pause flag in the SQL statement that claims a waiting job. The worker registry serializes claims with cancellation. A cancelled slot remains occupied until its task exits, so an immediate retry cannot race the previous attempt's cleanup. Running downloads finish during a pause. Jellyfin receives completed folders when the last worker exits, even when waiting jobs remain paused.

Batch actions pass explicit job IDs and the expected state to one SQLite update. Only IDs returned by that update can trigger an abort. A changed batch emits a single queue notification. Separate worker transitions can emit their own notifications.

## Fallback

For each episode, `kura-core` takes the first language from the settings and walks the hoster order until one resolves and downloads. If none does, it moves to the next language. Every attempt is recorded on the job.

## Other programs

Other programs, such as [Musubi](https://github.com/Koxility/musubi), use the same JSON API as the web app, with a per-user API key instead of the session cookie. [API.md](API.md) lists what a client needs. A key has the rights of its user, no more, and cannot change the password or the keys.

## Requests and roles

Admins queue downloads directly; normal users send requests, which an admin accepts or rejects. Accepting runs the same queueing as a direct download. The rights are checked in the HTTP layer (`Admin` and `Session` extractors in `crates/kura/src/api.rs`), not only hidden in the web app.

## Folder names

`target_path` in `kura-core` builds `<library>/<Title> [imdbid-<id>]/Season XX/`, or reuses the folder an earlier episode of the series went to (also the `Series` folder of Kura 1.0 and 1.1); the file name comes from the naming template (`naming.rs`), rendered per download attempt because it carries the language actually used. Each job stores its IMDb ID, so retries and Auto-Sync keep using the same folder; jobs from before IMDb IDs have none and keep the folder without one.

## Already downloaded

`downloaded.rs` in `kura-core` combines finished downloads from the database with series folders found in the libraries (directly and in a legacy `Series` folder), matched by IMDb ID or by a normalised title, and episode files matched by `SxxEyy` in their names. Lists from the sites get a `downloaded` flag; title pages ask for the downloaded episodes of one series.

## Auto-Sync

`sync/mod.rs` in `kura-core` tracks every series with a started download. The scheduled run reads each site's list of new episodes (`Site::feed`) and checks the tracked series in it: in full, or with "only new episodes" the announced episodes and those between them. Sync now checks every tracked series in full. A check reads the seasons from the site and hands each listed episode to `sync/reconcile.rs`, which is pure: from the episode files `downloaded.rs` found (with path and language) and the language order of the settings, it says whether the episode is on disk, queued, missing (in which language), on disk in a worse language (to be replaced), or waiting for an allowed language. The queue's history does not count. A replacing download carries the old files in `jobs.replaces`; the worker deletes them, with their NFO and thumbnail, before the Jellyfin scan. Each check's result is kept as JSON in `sync_titles`, the last run and its report in `sync_runs`.

## Storage

One SQLite file. Settings are a single JSON row whose missing fields fall back to defaults, so adding a setting needs no migration. Renamed or removed settings are converted when they are read (`upgrade` in `kura-store`). A finished job keeps the path of its file, which makes the queue table the library index as well.

## Frontend

The initial bundle contains the shell, login and home page. Other signed-in routes and the optional background player load on demand. A page load failure leaves navigation available and offers a reload after an upgrade.

`web/src/queue/model.ts` filters individual episodes before grouping them by site and slug. The selected rows define the scope of each action. `useLiveQueue.ts` owns the event stream and speed samples. `web/src/season.ts` limits a title to four concurrent season reads. The season tree, language selector and gap check share the same React Query results. Gap selection requires successful library and season reads and compares exact season/episode pairs. It measures files on disk, so a waiting episode can still be missing. Queue insertion skips already active jobs.

`web/` is a React app built with Vite. All colours, sizes and durations are CSS custom properties in `web/src/styles/tokens.css`; components use those and nothing else.

Colour follows 60-30-10: about 60 % background (`--bg`), 30 % surfaces, lines and text, and 10 % one accent (`--accent`, indigo). The accent only marks what acts or is chosen: the primary button, the current page, a picked option, focus and progress. Green, amber, red and blue stay state colours. Every text colour reaches WCAG AA (4.5:1) on the background, surfaces and hover. While the ASCII background runs, text stays readable in one of two looks the admin picks for everyone (`backdrop` in the settings, `data-backdrop` on the root element): frosted glass over the whole window, or a dark halo around letters with `--control-fill` under controls. Musubi mirrors these tokens.
