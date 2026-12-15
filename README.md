<div align="center">

<img src="web/public/kura-big.png" width="200" alt="Kura logo">

# Kura

**Download anime and series from AniWorld and SerienStream. Your library stays Jellyfin-ready.**

[![Latest release](https://img.shields.io/github/v/release/Koxility/kura?label=release&color=3b82f6)](https://github.com/Koxility/kura/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![Docker image](https://img.shields.io/badge/docker-ghcr.io%2Fkoxility%2Fkura-green)](https://github.com/Koxility/kura/pkgs/container/kura)
![Platform: Linux](https://img.shields.io/badge/platform-Linux-green)
![Rust 1.88+](https://img.shields.io/badge/rust-1.88%2B-green)

[Features](#features) · [Installation](#installation) · [Getting started](#getting-started) · [Configuration](#configuration) · [API](#api) · [Documentation](#documentation)

</div>

Kura (蔵, "storehouse") is a self-hosted web app. You browse AniWorld and SerienStream in one clean interface, pick what you want, and Kura downloads it into a library on your own disk, laid out the way Jellyfin reads it.

## Features

**Browse** — both sites in one place.

- **Discover** lets you switch sources, browse recent and popular titles, filter by genre or open a random title. Use the arrows, swipe or choose **View all**.
- Press `/` to focus search from any page. Use the arrow keys to highlight a suggestion and Enter to open it. Enter with no suggestion selected displays the full results.
- Bookmark a cover or press **Save** on a series page. **Saved** uses this browser’s local storage, separated by account. Clearing site data removes these bookmarks. They do not sync between devices.
- Pick episodes or whole seasons on a title page. **Select missing** checks the episode numbers against the library and selects just the gaps for a download or request. Review the selection before sending it.

**Download** — reliable, several at a time.

- Language and provider per download, or Kura's fallback through your preferred order (German dub, German sub, English sub; VOE, Vidmoly, Filemoon, Doodstream).
- Live progress grouped by title. Search by title, site or episode code, for example `Frieren S01E003`. Filters count matching episodes, so failures stay visible while the next episode runs.
- **Pause queue** lets current downloads finish and keeps new jobs waiting, even after a restart. **Resume queue** starts them again.
- **Retry failed** only retries matching failures. Cancelled episodes have their own retry button. **Clear done** keeps the files and download history. To clear failures or cancellations, choose that filter first.
- Cancelling a download releases its partial file, then removes the season and series directories only if empty. Other episodes, hidden files and library roots are preserved.
- mkv or mp4, copied by ffmpeg without re-encoding.
- Each title's trailer in its `trailers` folder, for Jellyfin's Trailers, from TMDB or MyAnimeList via yt-dlp.

**Keep** — a tidy library that stays current.

- Libraries: named folders with a default per site, with the IMDb ID in every series folder.
- Already downloaded titles and episodes are marked with a green check, found by IMDb ID or name, also for files Kura did not download itself.
- Auto-Sync checks downloaded series for new episodes on a schedule, or right now with one click.
- Tells Jellyfin to scan just the series folders that got new episodes, once the queue is empty.
- The 50 newest AniWorld episodes on Discover, and AniWorld's release calendar in its own tab.
- API keys per user, so other programs such as [Musubi](https://github.com/Koxility/musubi) can use Kura; see [docs/API.md](docs/API.md).
- Answers as a Seerr server for [Pelagica](https://github.com/KartoffelChipss/pelagica): people log in with Jellyfin, get anime suggested from what they watched (via TMDB), and their requests land in Kura; see [Pelagica](docs/wiki/Pelagica.md).

**Share** — one server for the whole household.

- Local accounts. Normal users request titles; admins accept or reject them, and accepted requests are queued.
- A JSON API for other tools, the same one the web app uses.

## Requirements

- Linux with [Docker](https://docs.docker.com/engine/install/) and Compose, on amd64 or arm64
- Or, to run from source: Rust 1.88+, [Bun](https://bun.sh) and [ffmpeg](https://ffmpeg.org)

## Installation

Download the [`docker-compose.yaml`](docker-compose.yaml), set `user:`, the media folder and `TZ`, and start Kura:

```bash
curl -LO https://raw.githubusercontent.com/Koxility/kura/master/docker-compose.yaml
```

```bash
docker compose up -d
```

```yaml
services:
  kura:
    image: ghcr.io/koxility/kura:latest
    restart: unless-stopped
    user: "1000:1000"
    ports:
      - "8787:8787"
    environment:
      TZ: Europe/Berlin
    volumes:
      - ./data:/data              # database and settings
      - /path/to/media:/media     # your library
```

To update, run `docker compose pull && docker compose up -d`. The top bar shows a blue **Update** label when a new release is out.

[Docker Compose](https://github.com/Koxility/kura/wiki/Docker-Compose) in the wiki explains every line, and [Installation](https://github.com/Koxility/kura/wiki/Installation) covers running from source.

## Getting started

1. Open `http://<your server>:8787` and create the admin account. It needs the setup code Kura writes to its log at start (`docker compose logs kura`), so nobody else who reaches the page first can claim your server.
2. Set up the first library: a name and a folder. With Docker this is a path inside the container, like `/media`. Kura creates the folder if it does not exist.
3. Search for a title on Discover, open it, pick episodes or seasons and press Download.
4. Add more users under Settings → Administration → Users. They can browse and request; you decide in Request.

## Using Kura

| Page | Admin | User |
|---|---|---|
| Discover | Browse, search, download, latest episodes | Browse, search, request, latest episodes |
| Saved | Browser bookmarks | Browser bookmarks |
| Library | Browse folders, jump to a parent, filter names and see file sizes | – |
| Auto-Sync | Tracked titles, Sync now, exclusions | – |
| Queue | Watch, pause, resume, cancel, retry, clear | Watch |
| Requests | Accept or reject | Own requests and their status |
| Calendar | AniWorld's release calendar | AniWorld's release calendar |
| Settings | Downloads, libraries, sites, Auto-Sync, Jellyfin, users, theme, administration | Own account, theme |

Inside every library Kura writes

```
One Piece [imdbid-tt0388629]/
  Season 01/
    One Piece S01E001 German Dub.mkv
```

The file name follows a template you set under Settings → Downloads (or with `KURA_NAMING_TEMPLATE`), with `{title}`, `{episodenumber}`, `{language}`, `{season}`, `{episode}` and `{imdbid}`.

Point a Jellyfin "Shows" library at the library folder. The IMDb ID comes from the site; when the site has none, Kura asks for it before downloading, and `[imdbid-none]` is used if you skip.

## Configuration

| Variable | Default (Docker) | Meaning |
|---|---|---|
| `TZ` | UTC | Time zone for the daily Auto-Sync time. |
| `KURA_NAMING_TEMPLATE` | `{title} {episodenumber} {language}` | Episode file name while Settings sets none. |
| `KURA_LISTEN` | `0.0.0.0:8787` | Address and port. |
| `KURA_DATA` | `/data` | Folder for the database. |
| `KURA_LIBRARY_DIR` | `/media` | Folder the library setup suggests. |

Everything else is set in the web app under Settings and stored in the database, so it survives restarts and updates. [Configuration](https://github.com/Koxility/kura/wiki/Configuration) in the wiki describes every setting.

## API

The web app talks to a JSON API under `/api/v1`, authenticated with the session cookie from `POST /api/v1/login`.

| Endpoint | Purpose |
|---|---|
| `GET /search?q=…&site=…` | Search one or all sites |
| `GET /series/{site}/{slug}` | A title with its seasons |
| `GET /series/{site}/{slug}/seasons/{n}` | Episodes of a season |
| `GET /queue`, `POST /queue` | Full history or queue episodes (admin) |
| `GET /queue/view` | Visible episodes and pause state |
| `PUT /queue/pause`, `POST /queue/batch` | Pause, resume or act on matching episode IDs (admin) |
| `GET /requests`, `POST /requests` | Requests |
| `GET /events` | Live progress as Server-Sent Events |

[`crates/kura/src/api.rs`](crates/kura/src/api.rs) lists every route.

## Architecture

Kura runs as one Rust binary with an embedded React app and SQLite database. The HTTP layer checks roles. [Queue logic](crates/kura-core/src/queue.rs) coordinates workers and publishes changes. [SQLite](crates/kura-store/src/lib.rs) commits each series selection together and checks the pause flag when claiming work. The [web queue](web/src/queue) combines a snapshot with live progress events.

The [navigation](web/src/Navigation.tsx) keeps the main links across the top. On narrow screens **Menu** opens under the header. Each library location has its own URL, so browser history works between folders. Queue events refresh the active folder after downloads and cancellations.

On first start this build adds queue state and indexes to SQLite. Back up the data directory with Kura stopped before upgrading. Use that backup if you roll back to an older binary. No new environment variables are needed.

## Documentation

- The [wiki](https://github.com/Koxility/kura/wiki): installation, Docker Compose, configuration, updating, folder structure, roles, troubleshooting.
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how sites, providers, the downloader and the server fit together.
- [CHANGELOG.md](CHANGELOG.md): what changed in each release.

## Contributing

Bug reports and ideas are welcome in the [issue tracker](https://github.com/Koxility/kura/issues). For code changes, `bun run dev` in `web/` serves the web app with hot reload and passes `/api` on to a server started with `cargo run -p kura`. Build the web app before running the server tests so the embedded files are available.

```bash
(cd web && bun install --frozen-lockfile && bun test && bun run build)
cargo fmt --all --check
cargo check --workspace --all-targets --locked
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo test --workspace --locked
cargo build --release --locked -p kura
```

The web build runs strict TypeScript checks for browser code and Bun tests. Run `bun run typecheck` in `web/` to check both without building assets. The [development guide](docs/wiki/Development.md) describes optional live checks.

## Legal disclaimer

Kura is a client-side tool that saves downloads to locations you choose. It does not operate a media-hosting service for third-party sites.

You are responsible for how you use it and for following the laws and terms that apply where you live. The project is provided "as is". Its maintainers are not responsible for third-party content, external links, or the availability, accuracy, legality, or reliability of outside services.

Questions about content hosted by another service should be directed to that service.

Kura is an independent project. It is not affiliated with, endorsed by or sponsored by AniWorld, SerienStream, any video provider, IMDb, TMDB, Jellyfin, Seerr or Pelagica; their names and trademarks belong to their respective owners. Questions about content hosted by another service should be directed to that service.

## License

Kura is free software, licensed under the [MIT License](LICENSE).
