# Changelog

All notable changes to Kura are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.10.0] - 2026-12-24

### Changed

- The search field is larger and grows with its text.
- Search and Random now sit below the search field.
- The search field suggests new and popular titles in random order, sometimes any other title.

## [1.9.4] - 2026-12-24

Wrong logins show in the log.

### Added

- **Wrong logins are in the log**, with the address they came from: `wrong login from 203.0.113.66: wrong password for "admin"`. Behind a reverse proxy that is the person's address once `KURA_TRUSTED_PROXIES` is set. A name no account has is not written down, as it can be a password typed into the wrong field. Logins through Pelagica are logged too.

## [1.9.3] - 2026-12-15

A tidy queue, and covers that are there when you scroll.

### Changed

- **Covers load fast.** AniWorld and SerienStream answer each cover slowly (behind DDoS-Guard) and forbid browsers to keep them, so a genre page fetched every cover anew, on every visit and while scrolling. Kura now fetches each cover once, keeps it in `<data>/covers` (renewed after 30 days) and serves it to browsers that may keep it for a month. As soon as a list of titles is read, Kura fetches its covers ahead, and for a genre also those of the next page, before scrolling gets there. AniWorld covers come as WebP, a quarter smaller. Seen covers show at once; on a first visit the covers further down are there in about 0.7 s instead of several seconds.

### Fixed

- **The episodes of a title in the queue line up again.** Bars, speed, size, state and buttons sit in fixed columns, whatever a row shows. Why a download failed or starts over is one small line under it, no longer a block that pushes everything aside; the whole text is in its tooltip.
- **Errors no longer carry stream addresses.** ffmpeg named the full stream URL, hundreds of characters long; Kura now keeps only what went wrong, such as `Server returned 403 Forbidden (access denied)`.
- A download whose stream does not tell its length shows its speed and size without a stuck `0%` and an empty bar.

## [1.9.2] - 2026-12-15

Trailers that arrive with the title and show in the queue, and a calmer Auto-Sync list.

### Added

- **Trailers in the queue.** A title's trailer shows in its queue entry as a row of its own, *Trailer* in place of an episode, with its progress; the title's summary says how far it is. Finished trailers go with *Clear Finished*, or by themselves after an hour.
- **Trailers for titles from before.** Each Auto-Sync run fetches the trailer of every tracked series whose folder has none yet. A title no source has a trailer for is asked again at most every six hours.

### Changed

- **The trailer starts when a title is queued**, into the folder its episodes will go to, instead of after its first episode is downloaded. A finished episode tries again if that first try got none. One trailer downloads at a time.
- **Trailers come from TMDB by the IMDb ID** (with a TMDB key under *Connections → Seerr*), then from MyAnimeList for anime of the exact name. If a trailer breaks off, the next one is tried.
- **Auto-Sync lists its titles like the queue:** one row per title, all closed; a click anywhere on the row opens it.
- The login page keeps the kanji flying in, without the zoom towards you after logging in, and its fields no longer light up under the pointer.

### Removed

- The IMDb trailer source and *Settings → Connections → IMDb*, with `POST /admin/imdb/test` and the `imdb_trailers` setting. IMDb answers servers with a bot check (HTTP 202, later 403) instead of its pages, so it never delivered a trailer.

## [1.9.1] - 2026-12-15

Smoother ASCII, a login that flies in, and the connections to other services in one place.

### Changed

- **The ASCII background runs at your display's own rate.** The dot around the pointer and the kanji follow the pointer and the page every frame, also at 144 or 240 Hz, instead of 30 times a second, so nothing trails or judders while you move or scroll. The slow drift of the dust keeps its pace; it is drawn anew a little at a time, so no single frame carries all of it.
- **Logging in flies.** On the login page the kanji flies in from afar; once the login goes through it flies towards you while the form fades, and Kura opens.
- **Settings → Connections** holds Jellyfin, Seerr and AniWorld. *Pelagica* is called *Seerr* now, after the server Kura plays for Pelagica. Old links to these settings lead to their new place.

## [1.9.0] - 2026-12-15

A new look with an animated ASCII background, covers in the search suggestions, and each title's trailer for Jellyfin.

### Added

- **Trailers for Jellyfin.** Once the first episode of a title is downloaded, Kura fetches its trailer into a `trailers` folder next to its seasons (`<Title> [imdbid-…]/trailers/<Title> - Trailer.mkv`), where Jellyfin shows it under Trailers. With a TMDB key (set under Pelagica) the trailer comes from TMDB by the title's IMDb ID, German before English before Japanese; without one, anime get theirs from MyAnimeList (Jikan), only when the name matches exactly. It is downloaded from YouTube with yt-dlp, which the Docker image now brings along with Deno, the JavaScript runtime it needs; from source, install both or point `KURA_YTDLP` at yt-dlp. A failed trailer only leaves a line in the log. *Settings → Downloads → Download the trailer of each title*, on by default.
- **Kura's own ASCII background.** The kanji 蔵 in drifting ASCII behind the name on Home and the login pages, faint dust across every page, and a small glow around the pointer. It is every account's background now, saved themes included; scenes from ascii.rest stay to pick from under *Settings → Theme*. Switching the background off takes every animated touch with it, and Kura looks as before.
- **Covers in the search suggestions.** Every suggestion shows its title's cover, and the picked one shows large beside the list with its story; a title whose page has no cover is left out. Ideas type themselves out in the empty field.
- **Links to the title on its site and on IMDb** on every title page.
- **Queue controls in the API**: pause and resume the whole queue, also across restarts (`PUT /queue/pause`), act on many downloads at once (`POST /queue/batch`), and the visible downloads with the pause state (`GET /queue/view`). See [docs/API.md](docs/API.md).
- A test mail server to try password resets: `docker-compose.mail-test.yaml` starts Mailpit next to Kura.

### Changed

- **What the pointer is over lights up**: rows, chips and buttons on a soft plate with a spotlight that follows the pointer, covers with a glow and a slight tilt. A queue row opens with a click anywhere on it, an episode row on a title page picks its episode the same way.
- **Headings write themselves in**, calmly, without moving anything around them. Loading shows a spinner, running downloads a block progress bar.
- A selection of episodes is queued together or not at all, and a title page looks up only that series' finished downloads.

### Fixed

- The header of a title page no longer jumps while the page settles, e.g. with a long title.
- A season with unrelated extra files no longer looks complete when a listed episode is missing.
- A cancelled download finishes shutting down before a retry can start; its partial file goes, and empty season and series folders with it.
- Incremental builds pick up new web files and commits.

### Upgrading

On first start, Kura adds the queue's pause state and new indexes to its database, and switches saved themes to Kura's own background. Back up the data folder with Kura stopped before upgrading, and use that backup if you go back to 1.8.0.

## [1.8.0] - 2026-12-14

Search suggests titles while you type, without waiting for the site.

### Added

- **Live suggestions under the search field.** As you type, Kura suggests up to eight titles from the site's full list, also by their other names (Japanese, German, English), with the typed part in bold and a check on what is already downloaded. A click, or Enter on a row picked with the arrow keys, opens the title; Enter otherwise, or the last row, shows every result of the site as before. Escape closes the list. Kura fetches the full lists at start and keeps them for an hour (`GET /catalog/{site}`), so suggestions come from the browser's memory in a few milliseconds instead of a request to the site.

### Changed

- **Search answers faster.** A search on one site is kept for 5 minutes, so the same query, in any case and spacing, answers at once. The full results load in the background when typing pauses, and a picked suggestion's page loads while it is picked, so Enter shows them at once.

## [1.7.1] - 2026-12-07

Pelagica's link to a title opens the title in Kura, also before it is requested.

### Changed

- **Pelagica's button that opens a title on the Seerr server** (`/tv/{tmdb id}`) opened Kura's requests until the title had been requested, since only a request looked it up on the sites. Kura now looks the title up on AniWorld, then SerienStream, as soon as the link is opened, and opens the series; the match is remembered for the request. A title on no site opens Kura's search with its name, and is not looked for again for an hour. The lookup runs only for a browser logged in to Kura, so a link alone cannot make Kura ask the sites.

## [1.7.0] - 2026-12-07

Kura can be the Seerr server of [Pelagica](https://github.com/KartoffelChipss/pelagica), a front end for Jellyfin: people browse and request anime in Pelagica, and the requests land in Kura.

### Added

- **Seerr API for Pelagica.** Under *Settings → Pelagica*, switch it on and enter a TMDB API key (v3 key or v4 read access token); Jellyfin must be set up. In Pelagica, enter Kura's address (e.g. `https://kura.example.org`) as the Seerr server. Kura answers Seerr's paths under the same `/api/v1`; `/search` tells Kura's search (`q`) and Seerr's (`query`) apart.
- **Jellyfin logins.** People log in with their Jellyfin name and password, which Jellyfin checks. The Kura account is the one linked to that Jellyfin user, else the one with the same name, else a new account with the role *user* and no password anyone knows. Requests carry the name. A Pelagica session (`connect.sid`) only reaches the Seerr API, not Kura's own.
- **Titles from TMDB, anime only.** Discover, search and recommendations show animation from Japan. "Trending" is personal: TMDB's recommendations for the series each person watched in Jellyfin, counted, the ones for recently watched series weighing more, filled up with popular anime. Suggestions leave out everything that is in Jellyfin, downloading, downloaded or requested; Jellyfin's own "More like this" covers those. Search keeps titles that are there, marked, so Pelagica offers to play them.
- **Requests from Pelagica wait for an admin**, like every other request. Kura looks the title up on AniWorld, then SerienStream, only when it is requested: by the IMDb ID from TMDB among the search hits for its names, else a hit with exactly its name. A title it does not find is still listed, as *Not found on a site*; an admin assigns a series to it (*Assign series*, `POST /requests/{id}/match`), and Kura remembers the match. Since the sites often count seasons differently than TMDB, an admin can switch a request to the whole series before accepting it (`PUT /requests/{id}/picked`).
- Pelagica shows per title whether it is requested, downloading, partly or fully in Jellyfin (per season, from Jellyfin's episodes), and its link to a title opens the title in Kura (`/tv/{tmdb id}`).

## [1.6.0] - 2026-12-06

Two more providers to download from.

### Added

- **Filemoon.** Kura reads the sources from Filemoon's player, from its newer API (whose answer carries its own key) or from the packed script of older player pages, also when a Filemoon page hands over to a player on another address, and takes the highest quality.
- **Doodstream** (also under its other addresses, such as `myvidplay.com`). When Doodstream shows a captcha or a Cloudflare check instead of its player, Kura says so and goes on to the next provider; it does not get around the check.
- New installations try VOE, Vidmoly, Filemoon and Doodstream in this order. Saved settings keep their order: add Filemoon and Doodstream under *Settings → Downloads → Provider fallback order*.

## [1.5.7] - 2026-12-04

AniWorld still showed its captcha check after many requests, also with the login saved. Kura now asks AniWorld much less, and waits out the check on its own.

### Changed

- **The `remember_token` goes only with the request for the link to a hoster**, as AniWorld-Downloader does it: on a request of its own, without other cookies, and without following it; Kura reads where it leads. Episode pages, search, lists, the calendar and Auto-Sync read AniWorld without it, so they no longer count against your account.
- **Links to hosters are asked for one at a time, at least 3 seconds apart.** The downloads themselves still run side by side.
- **The first check ends the download.** AniWorld's check holds for every link at once, so Kura no longer tries all other hosters and languages, and does not read the links a second time (that is left to expired links, `410 Gone`).
- **A download that met the check is tried again on its own**, every 2 minutes once nothing else is waiting or downloading: first the oldest one alone, and once it gets through, all the others. *Cancel* or *Clear Finished* ends that for a download.
- The message says what happened, without promising that the login prevents it: "AniWorld showed its Cloudflare Turnstile check instead of the link to the hoster. Kura tries again every 2 minutes once the rest of the queue is through."

## [1.5.6] - 2026-12-02

AniWorld downloads stopped at its captcha check partway through a season. Kura now logs in to AniWorld the way that lasts: with the remember-me cookie of your own account.

### Changed

- **The AniWorld login is your account's `remember_token`, not email and password.** The session Kura got from AniWorld's login form ran out after about two hours, and a download could then meet the captcha check (Cloudflare Turnstile) again. AniWorld's remember-me cookie alone lets hoster links through, from any address. Under *Settings → AniWorld*, paste the value of the cookie `remember_token` from your browser, logged in on aniworld.to; Kura asks AniWorld whether it takes it before saving. It is saved apart from the other settings (`PUT`/`DELETE /admin/aniworld/token`), never shown again, and stays valid until you log out of aniworld.to everywhere or change your password. If AniWorld stops taking it, Kura's log says so once.
- **Kura keeps no AniWorld password any more.** The email and password saved under 1.5.5 are deleted at the first start; paste the token once instead.

### Fixed

- **A link that meets the check or has expired is fetched again.** AniWorld's links to a hoster expire (`410 Gone`). Kura used the links it read once for every try of a download; now a link that ends at the check or expired makes Kura read the episode page once more and try the fresh links, before the download fails.

## [1.5.5] - 2026-12-02

AniWorld rebuilt its website, and nearly everything Kura did with it stopped working. This release reads the new site and logs in to it, so its hoster links work again. It replaces the first 1.5.5 of 2026-12-01, which was withdrawn.

### Fixed

- **AniWorld works again**: search, popular and new titles, genres with their pages, the full list and *Random*, title pages with seasons, films and episodes, the languages of each episode, the newest episodes, the calendar, and the hoster links of an episode. Before, AniWorld pages said "the page layout changed" or stayed empty, Auto-Sync reported "could not read the new episodes of aniworld" and checked nothing, and every AniWorld download failed.
- **English subtitles are English subtitles.** On the new site, language number 2 is Japanese audio with English subtitles; Kura reads the site's audio and subtitle tracks instead of guessing from flags.
- **Series AniWorld gave a new address are followed.** The rebuild renamed some series (*Frieren* is now at `frieren-beyond-journeys-end`), and their old address is gone. Before each Auto-Sync run, and when a download's page is gone, Kura looks such a series up by its title (also by its other names) and moves its downloads, requests, Auto-Sync checks and settings to the new address once the IMDb ID matches, or, without one, the only series of the same title does. A series without a sure match stays where it was; Kura's log says so, and adding it again from its new page helps.

### Added

- **AniWorld login** under *Settings → AniWorld*. AniWorld now asks for a browser check (Cloudflare Turnstile) before it sends on to a hoster, but not when you are logged in. Enter the email and password of your aniworld.to account; Kura logs in through AniWorld's login form (it has no captcha) and logs in again when the session ends. *Test login* tries the account before you save. Like the Jellyfin key, the password is never shown again, also not in the exported configuration; an empty field keeps it for the same email. Testing a login needs a login with the password, not an API key.

### Changed

- **AniWorld's hoster links work like SerienStream's**: the episode page's link is followed to the hoster, with the session the page started, as a browser keeps it. Kura does not get around AniWorld's browser check. Without a login, a download that meets it fails with "the site asks for a browser check … set up the AniWorld login" instead of the misleading "no stream found", and Kura's log names the check the site asked for (`AniWorld asks for a check before its hoster links: …`).
- **A database that ran the first 1.5.5 opens.** That version added a column for links pasted by hand, which is no longer used; it stays, so Kura starts on such a database, and on one from 1.5.4.
- Films and specials on AniWorld are season 0 with the same addresses as every other season; numbers stay as they were.
- AniWorld's search sends covers with its results, so no title page is read for them any more.
- The calendar shows today and the next six days, read from the site's calendar data.

## [1.5.4] - 2026-11-28

Auto-Sync now works like AniWorld-Downloader's: the sites' lists of new episodes say what to check, and only the library says what is there.

### Fixed

- **Auto-Sync no longer holds back an episode because of the queue's history.** With episodes 1 to 4 of The Vermilion Mask on disk in German Dub and an old German Dub download of episode 6 on record whose file was gone, episode 5 was never queued, not even once its dub was out, and the page did not say why. Only the files in the library count now.
- **A deleted episode comes again.** Kura used to keep episodes deleted after a download away for good. Now an episode that is not in the library is missing, whatever happened to it before; so is one whose download failed or was cancelled.

### Changed

- **The scheduled run follows the sites' lists of new episodes** (on AniWorld *Neue Episoden*, which reaches further back than the home page, on SerienStream its table). A tracked series in it gets every episode it is missing; with *Only new episodes*, the announced ones and those between them, since a release of many episodes often shows as its first and last one only. An announced episode its season's page does not show yet is taken as announced. Series not in the list are not read on the schedule, which spares the sites a page per series every run.
- **Sync now checks every tracked series in full**, also those not in the list.
- **A series may take every language it has, and better ones.** A series in German Sub keeps getting new episodes as German Sub and replaces them once the German Dub is out; a series in German Dub never gets German Sub. A series in both takes German Sub for an episode whose dub is not out yet and replaces it later.
- **Only new episodes is off by default.** Settings saved before keep their choice.
- The Auto-Sync page shows a chip per language a series has, whether its last check came from the list or from Sync now, and a line about the last run. The "Left out" list is gone with the rules behind it.

## [1.5.3] - 2026-11-27

Auto-Sync, reworked after it missed a newly released episode. It now decides about every listed episode by what is on disk in the series' language, and its page shows what is really there.

### Fixed

- **Auto-Sync no longer misses an episode because of an earlier download in another language.** Any download on record counted as "already there", whatever its language and whether its file was still on disk. So once an episode had been downloaded in German Sub and that file was gone, its German Dub was never queued, neither on schedule nor with *Sync now*. Now an episode counts as downloaded only while a file of it is in the library in the series' language (or in a file whose name tells none).
- **A series keeps its language.** Auto-Sync followed the language of the newest file on disk, so one episode in another language could switch a series over. It now follows the best language the series has, by the order under *Settings → Downloads*.
- **Failed downloads from Auto-Sync are tried again** on every check, instead of blocking their episode for good. Cancelled downloads stay cancelled.
- **Watching and deleting no longer stops a series.** With every file of a series deleted, Auto-Sync did nothing and said "Nothing new". It now goes on from the newest episode downloaded, and still never downloads a deleted episode again.
- **A season page Kura cannot read is a failed check**, not "Nothing new", and is asked for once more first. One season that fails no longer stops the check of the others.
- AniWorld flags that load lazily are read in season lists too, so no episode is listed without its languages.

### Changed

- **Auto-Sync replaces an episode once its better language is out**, e.g. German Dub for a series that follows the dub while that episode is only on disk as German Sub. When the new download is done, the old file is deleted with its `.nfo` and thumbnail, before Jellyfin is asked to scan.
- **The Auto-Sync page shows what is really there, with room to read it.** The number next to a title counted finished downloads, also deleted ones and ones in other languages (19 for a series with 16 episodes on disk). Each title is now a card: its name, with small chips under it for its language (with flag), the episodes on disk in that language and the newest of them, and the newest episode the site lists; its state on the right with a coloured dot (queued, waiting, check failed, nothing new). A click opens the site, the last check with its time, the episodes waiting for the language and which languages they are offered in, and *Open title* and *Remove*. Cards with a failed check or waiting episodes start open.
- The results of the last checks and the time of the last run are kept over a restart, so the next scheduled run follows the last one instead of starting at once.
- *Sync now* while a check is running waits for that check instead of starting a second one.

## [1.5.2] - 2026-11-25

A security release from an audit of mail, password reset, invites and the database. Updating is recommended for every installation.

### Security

- **An admin's API key can no longer take over Kura.** Creating or deleting accounts, sending or revoking invites, changing the mail server (and its test mail) and saving the settings now need a login with the password, like setting someone's password already did. Before, a key that got out could create a second admin, log in as it and lock the owner out, or point every reset link at another website. Programs keep everything else: queue, requests, browsing and reading.
- **The brake on reset requests and invite links counts per name, not per network.** Five reset requests for one name now hold up only requests for that name, and tries at an invite link only that link. Before, anyone could block password resets and sign-ups for everyone on the same address, which behind a reverse proxy without `KURA_TRUSTED_PROXIES` is everyone. A made-up invite link is now refused before any password is hashed. The log's hint about an untrusted proxy comes back every hour and says what it means for logins and resets.
- **The data folder is for Kura alone.** It is made `0700`, and the database `0600`, also on existing installations at the next start (a warning in the log if that is not possible). The database keeps the mail password and the Jellyfin API key as they are, since Kura has to send them.
- **The Jellyfin API key is no longer shown**, like the mail password: the settings, also the exported configuration, only say that one is saved. An empty field keeps it, but only for the same Jellyfin address.
- **The mail and Jellyfin tests no longer pass on what the server wrote.** They say in fixed words what went wrong (could not connect, not a mail server, refused with code 550, …), and Kura's log has the whole answer. Before, the test mail read out the greeting of whatever service ran at the address entered, which mapped the network Kura is in.
- **A new email address counts once its link is opened, and every address belongs to one account.** Changing the own email mails a link to the new address (it works once and for 24 hours, under *Settings → Account* the address shows as waiting); reset links go there only after it is opened. An address another account or an open invite has is refused, whatever the case of its letters (also for addresses with letters beyond A to Z), when an admin creates a user or sets an email, and when an invite is redeemed. Before, any account could enter any address, also someone else's. Addresses an admin sets count at once, and addresses saved before stay as they are.
- **Names cannot be probed at speed.** Changing the own name tells whether a name is taken, so it is now braked like a login: five changes, then a pause (30 seconds, doubling up to 15 minutes), per account.
- **First-run setup needs a code from Kura's log.** On an installation without accounts, Kura writes a one-time setup code to its log at every start (`docker compose logs kura`); creating the admin asks for it. Before, whoever reached a fresh installation first, for example while its port was open to the internet, became its admin. Wrong codes are braked like logins.

## [1.5.1] - 2026-11-23

### Changed

- The *Forgot password?* page is shorter: just the field for a name or email and *Send link*.
- The "Kura" at the top of every mail (password reset, invite, test mail) is larger.

## [1.5.0] - 2026-11-23

Replaces 1.4.1, which carried these changes under the wrong version number.

### Added

- **Invite by email** (*Settings → Administration → Users → Invite by email*): Kura mails a link; with it, the invited person chooses their own name and password. Email and role come from the invite. A link works once and for 7 days; *Revoke* ends it early, and so does deleting the admin who sent it. Needs a mail server; without one the button says so.
- **Admins set a password** for someone (*Set password* on the user): the account is logged out everywhere and its API keys are deleted. Only when logged in with a password, not by API key.

### Changed

- **Modals instead of banners and dropdowns.** The one-time email question, *Add user*, *Invite by email*, *Set password* and every "Are you sure?" open as a centred card over the page, which is dimmed and blurred behind it.
- **The reset mail is laid out like a classic account mail**: Kura wordmark, greeting, a short explanation with the link's validity in bold, one centred button, the address written out below for when the button does not work, and a footer, all in Kura's dark colours. The test mail and the new invite mail look the same.
- **Buttons follow Kura's colours**: saving and creating are indigo, deleting is red and always asks first (users, API keys, invites, switching mail off).

### Security

- **Nobody signs up on their own.** Accounts come only from the first-run setup (while no account exists), from an admin, or from an admin's invite. `/register` without a valid invite creates nothing; guessing invite links is braked per address like reset requests.

## [1.4.0] - 2026-11-23

### Added

- **Password reset by mail.** With a mail server set up, the login page offers *Forgot password?*: enter a name or email, and a link to choose a new password goes to the account's email. The answer is the same whether or not the account exists. A link works once and for 30 minutes; using it logs the account out everywhere and deletes its API keys. Only the SHA-256 of a link is stored, and the token sits after `#`, so it never reaches the server's or a proxy's logs.
- **Mail server for admins** (*Settings → Administration → Mail*): server, port, STARTTLS / TLS / none, user name, password or app token, sender (e.g. `Kura <noreply@…>`) and Kura's own address for links. One click fills in Proton Mail's SMTP submission. The password is never shown again or exported; *Send a test mail* checks it all.
- **Mails in Kura's design**: dark, with the indigo button, and a plain-text part for mail programs without HTML.
- **Asked once for an email.** After logging in, an account without an email address sees a short card above the page: add one for password reset, or *Not now*. It is asked once per account, new or existing, and never again after either answer, on any device. Right after logging in, no password is needed to save it; later the card asks for it.

### Changed

- **Administration has parts**: *Users*, *Mail*, *Configuration* (export / import) and *Network* (IP check), listed under it in the Settings menu. User management moved there from *Settings → Users*: each user opens to set their email or delete them, and *Add a user* takes an optional email.
- *Settings → Users* is now *Settings → Account* for everyone (the old link still works).
- Changing your email needs your current password (not in the first 10 minutes after logging in), and API keys cannot change it: the email decides where reset links go.
- The update notice: a pre-release install is told about its release; pre-releases are never offered as an update.

### Security

Found in the security audit of the new reset flow before release, and fixed:

- **A leaked API key could take over its account**: set the account's email to its own address, ask for a reset link and choose a new password. Keys can no longer change the email, and a session needs the current password for it (or a login from the last 10 minutes).
- **The stored mail password went along to any new mail server**, so an admin could have it sent to a server of their own. It is now kept only while server, port, encryption and user name stay the same.
- **Reset requests for existing accounts took slightly longer** (about 1.6 ms), which could tell which names exist. All work for an account now happens after the answer.

## [1.3.5] - 2026-11-23

### Fixed

- **Calendar:** the weekday buttons are solid again when no background theme runs (and under the frosted glass). Since 1.3.4 they had no fill, so the days scrolled visibly through them. Weekdays without episodes are shown in a fainter text colour instead of being see-through.

### Security

Findings of a security review, fixed. Nothing here needs an admin to act, but two changes are visible: **changing your password now deletes your API keys** (Musubi needs a new one), and the version shows in the footer only once logged in.

- **No more changes from other websites (CSRF).** The session cookie is `SameSite=Strict`, which stops other sites but not a neighbouring subdomain (e.g. another app under the same domain). A page there could make a logged-in admin's browser accept or reject requests, cancel or clear downloads, start Auto-Sync or upload a song. Kura now refuses any change that the browser marks as coming from another page (`Sec-Fetch-Site`, or `Origin` on older browsers). API keys and programs are not affected.
- **API keys end with the password.** A new password logs out other devices, as before, and now also deletes the account's API keys, so someone who got hold of the account cannot stay in through a key.
- **A key cannot make keys.** Creating or deleting API keys and changing the password need a login with the password; an API key gets `403`. Before, a leaked key could make itself a spare that survived deleting it.
- **Security headers.** Every answer now carries a Content Security Policy (only Kura's own scripts, no framing), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`; over HTTPS (as a trusted proxy reports it) also `Strict-Transport-Security`.
- **Downloads cannot reach the local network.** Kura checked the stream address before handing it to ffmpeg, but ffmpeg then followed redirects and the parts of an HLS playlist on its own, so a hoster could point it at a machine in your network. ffmpeg and ffprobe now go through a small relay inside Kura that resolves every address itself and only connects to the internet; a proxy set in the environment (`HTTPS_PROXY` …) is still used behind it.
- **No rescan flood.** Checking which episodes of a title are downloaded read every library folder again on every call, so any user could slow Kura down by asking in a loop. The libraries are now read again at most every 30 seconds for this.
- **Version only for logged-in users.** `/status` no longer tells visitors who are not logged in which version and commit runs (`version`, `commit` and `latest_version` are `null` for them).

## [1.3.4] - 2026-11-21

### Changed

- **Readable over the ASCII background, without boxes.** The plain plates behind text from 1.3.3 are gone. By default a sheet of frosted, "liquid" glass lies over the whole window below the top bar: the picture behind it is softened and dimmed, with a faint light running across, and it has no edge anywhere, so text, lists and buttons sit on it freely.
- **Choice for admins:** *Settings → Theme → Readability over the background* switches every account between *Frosted glass* and *Text halo*. With the halo, the picture stays sharp, letters get a tight dark glow like subtitles over video, and buttons and chips a plain fill.
- **Less indigo:** the current page in the top bar, the picked site on Home (and the queue filters) and the current Settings section are grey again, as before 1.3.3. Buttons, checkboxes, sliders, focus, progress and today in the calendar keep the accent.
- The weekday bar in the calendar has no strip behind it while the days scroll by.
- A calendar card with many languages moves its time to a second line instead of past the card's edge.

## [1.3.3] - 2026-11-21

### Changed

- **One accent colour.** Kura now follows the 60-30-10 rule: mostly the dark background, then surfaces, lines and text, and about 10 % indigo (`#8b7cff`). Indigo marks only what acts or is chosen: primary buttons, the current page in the top bar and in Settings, the picked site, genre or weekday, checkboxes and sliders, the keyboard focus and download progress. Green, amber, red and the blue *Update* label keep meaning state. **Musubi mirrors Kura's colours and should follow.**
- **Better contrast.** The faintest text colour (dates, hints, the footer) is brighter and now reads at WCAG AA level (at least 4.5:1) on every surface, also on a hovered row.
- **Readable over the ASCII background.** While it runs, page titles, headings, notes, buttons, menus, list rows and card titles sit on plain plates, so nothing has to be read across the picture. Without the background nothing changes.
- **Calendar:** titles stay on one line; a long one fades out on the right, and its full name shows on hover.
- A clearer keyboard focus in the accent colour, one size step for small text instead of loose sizes, spacing on the 4/8-pixel grid, and more room above section headings.

## [1.3.2] - 2026-11-21

### Fixed

- Every piece on ascii.rest can be added as a background, e.g. `https://ascii.rest/planet-scale/`. Kura used the npm package of ascii.rest, which lags behind the website and missed 26 pieces; it now carries a copy of ascii.rest's source (in `web/vendor/ascii.rest`, MIT), so all of them work and still nothing is loaded from ascii.rest.

### Changed

- Latest episodes show the date and time on the right again: episode, language flag and title on the left.
- *Calendar* sits between *Library* and *Auto-Sync* in the top bar.

## [1.3.1] - 2026-11-21

### Changed

- **Calendar** shows AniWorld's whole week, read from its calendar page: a Monday-to-Sunday bar on top, and below it the days stacked from today on, each under its weekday and date. Every day is a grid of covers like the lists on Home; under each cover are the title, a green check when the episode is out, `S02E07`, the language flags and the time. A weekday in the bar scrolls to its next date. One episode coming out in several languages at the same time is one card with several flags.
- **Latest episodes** on Home read left to right: date and time, `S01 E08`, the language as a flag the way AniWorld marks it (German flag for the dub, the Japanese flag with a German or British corner for subtitles), and the title. The list no longer scrolls inside the page: it shows 12 episodes and a *Show all* button.
- **Background music** has a *Song* choice and a *Volume* slider per account, admins included. Admins add and remove songs under *Settings → Theme*; the song of 1.3.0 is kept and listed as "Wii Shop Channel Main Theme".
- **ASCII background** keeps a list of scenes per account. Paste the link of any piece from ascii.rest to add it, pick one, remove the others. Pieces with colour show their colours, washed out; every piece ships with Kura, so nothing is loaded from ascii.rest.

## [1.3.0] - 2026-11-21

### Added

- **Latest episodes on Home.** AniWorld's 50 newest episodes at the bottom of the home page: season and episode with the title, the language, and when it came out. Each row opens the title.
- **Calendar.** A new tab, for every user, with AniWorld's release calendar: the days from the day before yesterday to the day after tomorrow, each with the episodes announced, their time, language and whether they are out yet.
- **Settings for everyone.** Normal users now have Settings with two sections, *User* and *Theme*. Under *User* every account changes its name, its password and an optional email address (stored, not used yet). Admins find the same under *Users*, above the list of all users.
- **API keys** under *Settings → User*, so other programs, such as Musubi, can use Kura with `Authorization: Bearer kura_…` instead of a login. A key is shown once and can do what its account can. [docs/API.md](docs/API.md) describes the API a client needs.
- **Theme**, per account:
  - *Wii Shop Channel Main Theme*, on by default, plays on a loop while Kura is open. Kura does not ship the song: an admin uploads an MP3 under *Settings → Theme*, and it stays in the data folder. Browsers start sound only after the first click or key on the page.
  - *ASCII background*, off by default: a faint animated scene from [ascii.rest](https://ascii.rest) behind the pages, in one of eight scenes.
- A footer with the copyright, the version and the commit the build came from.

### Changed

- A title's page offers only the languages the picked episodes, or the whole title, are really available in. A title only offered with German subtitles no longer lists German dub.
- The version moved from the top bar to the footer; the *Update* label sits next to the name Kura.
- Clicking your name in the top bar no longer opens the password change; that is in *Settings → User* now.

## [1.2.10] - 2026-11-21

### Added

- Kura can tell Jellyfin about new episodes. Under *Settings → Jellyfin*, enter the server's address and an API key. When the queue is empty, Kura asks Jellyfin once to scan the series folders that got new episodes, and only those, never the whole library. A season or an Auto-Sync batch causes one scan, not one per episode. A failed download stays in the queue and does not hold back the scan of what arrived. If Jellyfin sees a library under another path, set *Path in Jellyfin* for that library.

### Fixed

- **Download Selected** no longer answers "Already in the queue or downloaded." for episodes that are neither. An episode whose file was deleted after it was downloaded still counted as done, so it could never be queued again, while its title page showed it as missing. Kura now reads the folders and the queue again when you queue, and downloads such an episode again. Episodes that are queued, downloading or still in a library folder are skipped as before, and Auto-Sync still never downloads an episode again that you deleted.

### Changed

- A title joins Auto-Sync as soon as its first download starts, not only once one has finished.
- A user can have any number of requests waiting for an admin; the limit of 100 is gone.

## [1.2.9] - 2026-11-18

### Fixed

- A download no longer shows a negative speed like `-2925931638 B/s` when it starts over. When a try failed, the byte count went back to zero and the speed was worked out from that drop.
- The speed no longer keeps falling to 0 B/s and jumping back. ffmpeg writes a stream part by part, so two reports in a row often had the same byte count; the speed is now the average over the last 10 seconds.
- A finished file is no longer thrown away and downloaded again when ffmpeg fails only at the very end, e.g. on the last part or while closing the file. Kura keeps the file when ffmpeg reached the end of the stream and the file itself has the stream's full length; without a stated length it still tries again.

### Changed

- A download that starts over shows "Retrying…" and why, e.g. "Try 1 of 3 failed, trying again: …", instead of looking like a new download at 0%.
- ffmpeg keeps the connection to the hoster and loads the next part of an HLS stream while the current one finishes (`-http_persistent 1 -http_multiple 1`), so it waits less between parts.

## [1.2.8] - 2026-11-18

### Fixed

- Switching pages always shows the current state. Pages kept what they had read for 30 seconds, so the queue, requests and settings could show an old state until the browser reloaded. Kura's own data is now read again whenever a page shows it, and again when the browser tab comes back to the front; the last known state shows meanwhile. Accepting, rejecting, cancelling and clearing requests also show their result at once.
- The queue shows at once when a download finishes and the next one starts. Behind nginx and similar reverse proxies, the live updates sat in the proxy's buffer for minutes; Kura now asks proxies not to hold them back (`X-Accel-Buffering: no`). Progress for a download the page did not know had started makes it read the queue again, and while something downloads the queue is also read every 5 seconds instead of 15, in case an update is lost on the way.
- Several open Kura tabs no longer stall each other. Each tab kept a live connection open, and over plain HTTP a browser allows only six per server, so with a few tabs pages loaded slowly or not at all until one was closed. Only the tab in front keeps the connection now; a tab coming back reconnects and reads everything again.

### Changed

- The language, provider and library choices on a title's page show the real default first instead of "Automatic" and "Default", e.g. "German dub", "VOE" and the site's library. Leaving the default still tries the next languages and providers from the settings when it has no link.
- The queue and requests show the default language and provider instead of "Language from the settings" when none was picked.

### Performance

- The web app is sent compressed (Brotli or gzip), and its scripts, styles and fonts are kept by the browser for good, since their names change with every build. The page itself is checked with an `ETag` and answered with "not modified" when it has not changed. API answers are marked `no-store`, so no browser or proxy serves an old one.

## [1.2.7] - 2026-11-18

**Running Kura behind a reverse proxy (HAProxy, Caddy, Traefik, nginx)?** Updating alone does not fix the login lockout below. Set `KURA_TRUSTED_PROXIES` to the proxy's address and have the proxy send `X-Forwarded-For`; see [Behind a reverse proxy](https://github.com/Koxility/kura/blob/master/docs/wiki/Docker-Compose.md#behind-a-reverse-proxy).

### Security

- Behind a reverse proxy like HAProxy, wrong logins from one person no longer lock everyone else out. Kura saw every login as coming from the proxy, so five wrong passwords for `admin` from anywhere on the internet held up the real admin's logins for up to 15 minutes, again and again. The new setting `KURA_TRUSTED_PROXIES` names the proxy; Kura then counts by the address in `X-Forwarded-For`. The header is ignored from anyone else, so it cannot be made up.
- Users can no longer flood the server with requests. A request could name hundreds of thousands of seasons: 1.6 MB each, stored with no limit, and accepting one fetched a page from the site for every season (250,000 fetches and 750,000 queued episodes in our test). One request now names up to 200 seasons or 5000 episodes, repeats are dropped, and a user can have up to 100 open requests. An oversized request stored before is refused when accepted, and stays open to be rejected.
- Sites and hosters can no longer send Kura into the local network. A link or redirect from a site or hoster page made Kura fetch any address, e.g. the router or a NAS. Kura now fetches only from public addresses: names are checked every time they are looked up, addresses in links and redirects before they are used, and the stream address before ffmpeg gets it. Proxies set in `HTTPS_PROXY` and similar may still be local. ffmpeg fetches the parts of a stream by itself; those addresses cannot be checked.

### Added

- The login cookie is marked `Secure` when a trusted reverse proxy says the browser came over HTTPS (`X-Forwarded-Proto: https`).

## [1.2.6] - 2026-11-15

### Security

- Passwords can no longer be guessed at speed. After five wrong logins for a name from one address, the next try has to wait 30 seconds, and every further wrong try doubles the wait, up to 15 minutes. A login that works starts the count again, and sessions that exist go on working. Before, Kura answered as many tries as it was sent, about 70 a second. Behind a reverse proxy every login comes from the proxy's address, so there the limit is per name.
- A burst of logins no longer uses up the server's memory. Checking a password takes about 19 MiB, and logging in needs no account: 64 logins at once took 2.3 GB, enough to get a small server or a container with a memory limit stopped. Kura now checks four passwords at a time and the rest wait their turn.
- Users without admin rights no longer see where the files are on the server. The queue sent every user the library folder and the full file path of each download, and errors from ffmpeg could name them too. Admins still get them.
- Kura no longer tells someone who is not logged in which folder it runs in. The suggested library path was part of the status every visitor gets; now only admins get it.

## [1.2.5] - 2026-11-15

### Fixed

- A download that fails on the stream, like VOE answering 404, is tried again by itself. The stream addresses a hoster hands out expire and name one server, and Kura asked for one only once per link. Now it asks for a fresh address and tries up to three times before it moves on to the next provider or language. The error shows what the hoster answered and that it was tried three times.
- Downloads no longer hang at some percentage. ffmpeg waited without limit on a connection that went quiet. Now it gives up on a connection after 30 seconds, and Kura stops a download that got no further for 90 seconds; both count as a failed try and start again from a fresh address.
- A download whose stream is missing a part, or ends well before its stated length, fails and is tried again. ffmpeg leaves such parts out and reports success, so the episode was saved as done with a gap or cut short.
- The progress bar goes back to the start when a download starts over, instead of staying at the last value.
- The queue page catches up by itself. It reads the queue again when the live connection comes back, e.g. after a phone woke up or Kura restarted, reconnects when the browser gave up, checks every 15 seconds while something is downloading, and shows the result of Cancel and Retry at once.
- The app is usable on phones:
  - The page links have their own line under the name, so every page can be reached; Logout stays in view.
  - Queue: an error has the full width below its episode instead of a column one letter wide.
  - A title's page: episode titles and languages no longer overlap; the languages go below the title.
  - Auto-Sync, Library and Settings: long titles and paths wrap onto their own line.
  - Text fields no longer make iPhones zoom in.

## [1.2.4] - 2026-11-15

### Added

- Kura has a logo. It shows in the browser tab, in bookmarks and favourites, and in the README.

## [1.2.3] - 2026-11-14

### Fixed

- Deleted episodes no longer show as downloaded. A finished download counts only while its file is still there, and a series folder only while it holds episode files. Kura reads the libraries again every 5 minutes, before every Auto-Sync run and whenever a title's page is opened, instead of trusting what it saw earlier. Auto-Sync still does not download a deleted episode again.
- The Library page shows only folders and `.mkv` and `.mp4` files; posters, subtitles, `.nfo` and other files are left out.
- AniWorld search results show covers. The search sends none, so Kura takes them from the series pages and remembers them.

## [1.2.2] - 2026-11-14

### Fixed

- The Requests and Queue pages show the language of every request, title and episode. A finished download records the language it was actually downloaded in, also when none was picked.
- Titles are marked as downloaded more reliably. Names match without spaces and without bracketed parts like a year (`Re:Zero` = `ReZero (2016)`), a folder with a different IMDb ID no longer matches by name, and a series found by IMDb ID on its page is marked in lists too.
- A title in the queue stays one line, however many of its episodes download at once.
- **Remove** on the Auto-Sync page takes a title off the tracked list instead of moving it to the excluded titles. It is tracked again once another episode of it is downloaded.
- Auto-Sync stays with the language of the episodes already downloaded: after a German dub it queues only episodes offered as German dub and never falls back to German sub. Episodes already in the library, also ones Kura did not download, are not queued again.

## [1.2.1] - 2026-11-13

### Fixed

- The Update label appears within an hour of a new release. Kura asked GitHub only once a day, so an instance that was already running when a release came out showed nothing until the next day; a failed check also waited a full day. Now Kura asks every hour and retries a failed check after 5 minutes.

## [1.2.0] - 2026-11-13

### Library

- Titles and episodes that are already downloaded show a green check: on Home at the top left of the cover, on a title's page left of every episode and per season, and in the Library next to every series folder.
- Kura recognises downloads by its own records and by library folders with the same IMDb ID or name, so files it did not download count too.
- New series go directly into the library folder, without the `Series` folder in between: `<library>/One Piece [imdbid-tt0388629]/Season 01/`. Series that already have a folder keep it, so nothing is split or moved.

### Requests

- Users can cancel their own requests while they are open.
- Admins can clear accepted and rejected requests with **Clear requests**.

### Auto-Sync

- **Remove** next to a tracked title stops Auto-Sync for it.

### Accounts

- Every account can change its own password by clicking its name in the top bar. Other devices with the account are logged out.

### Interface

- The login page shows Kura centred.

## [1.1.0] - 2026-11-13

### Docker

- Kura is published as a Docker image, `ghcr.io/koxility/kura`, for amd64 and arm64. Every release is built and published automatically and tagged with its version, its minor and major series, and `latest`.
- A ready-to-use `docker-compose.yaml` with volumes for the database and your media.
- The image checks its own health, stops cleanly on `docker stop`, and runs as an unprivileged user.
- `kura --version`, `kura --help` and `kura healthcheck`; unknown arguments print the help instead of starting the server.
- `KURA_LIBRARY_DIR` sets the folder the library setup suggests (`/media` in the image).

### Naming template

- New setting under Settings → Downloads: the file name of every episode, from `{title}`, `{episodenumber}`, `{language}`, `{season}`, `{episode}` and `{imdbid}`, with a live preview. `KURA_NAMING_TEMPLATE` sets it for the whole installation while the setting is empty.
- Episode numbers have three digits: `S01E001`, `S10E120`.
- The default is `{title} {episodenumber} {language}`, e.g. `One Piece S01E001 German Dub.mkv`. Files downloaded before keep their names.

### Updates

- A small blue **Update** label next to the version in the top bar when a newer release is out, linking to it. Kura checks at start and then once a day.

### Documentation

- A wiki with installation, Docker Compose, first start, configuration, updating, roles and requests, folder structure, troubleshooting and development.
- The README now starts with Docker.

## [1.0.0] - 2026-11-13

First public release.

### Browsing

- Home page per site (AniWorld, SerienStream) with search, a random title, genres, new and popular titles. Genre results load further pages while you scroll.
- Title page with the seasons as a tree: open a season to see its episodes, tick single episodes or whole seasons, then download the selection or everything.

### Downloads

- Downloads single episodes, seasons or whole series, four at a time by default.
- Language and provider can be chosen per download; otherwise Kura follows the order in the settings and falls back to the next provider and language.
- Supported providers: VOE and Vidmoly.
- Output as mkv or mp4, copied without re-encoding by ffmpeg.
- Files are stored as `<library>/Series/<Title> [imdbid-…]/Season XX/<Title> - SXXEYY.<ext>`. The IMDb ID comes from the site; when it has none, Kura asks for it or uses `[imdbid-none]`.
- Queue with live progress, one entry per title ("2 of 4 episodes downloaded"), filters, search, sort order and Clear Finished.

### Libraries

- Downloads go to libraries: named folders with a default per site. A short setup creates the first one on a fresh installation.
- Library page with the folders as a tree.

### Auto-Sync

- Checks downloaded series for new episodes every few minutes or once a day, optionally filling earlier gaps too.
- Sync now button, a list of tracked titles, and titles that are left out.

### Users and requests

- Local accounts with an admin and normal users.
- Normal users see Home, Queue and Request. They request titles instead of downloading them; admins accept or reject requests, and accepted ones are queued.

### Administration

- Settings in sections: Downloads, Library, Sites, Auto-Sync, Users and Administration.
- Configuration export and import, and an IP check.
- Shows when a newer release is available.

### Server

- One binary with the web app built in, a JSON API under `/api/v1` and live events.

[Unreleased]: https://github.com/Koxility/kura/compare/v1.10.0...HEAD
[1.10.0]: https://github.com/Koxility/kura/compare/v1.9.4...v1.10.0
[1.9.4]: https://github.com/Koxility/kura/compare/v1.9.3...v1.9.4
[1.9.3]: https://github.com/Koxility/kura/compare/v1.9.2...v1.9.3
[1.9.2]: https://github.com/Koxility/kura/compare/v1.9.1...v1.9.2
[1.9.1]: https://github.com/Koxility/kura/compare/v1.9.0...v1.9.1
[1.9.0]: https://github.com/Koxility/kura/compare/v1.8.0...v1.9.0
[1.8.0]: https://github.com/Koxility/kura/compare/v1.7.1...v1.8.0
[1.7.1]: https://github.com/Koxility/kura/compare/v1.7.0...v1.7.1
[1.7.0]: https://github.com/Koxility/kura/compare/v1.6.0...v1.7.0
[1.6.0]: https://github.com/Koxility/kura/compare/v1.5.7...v1.6.0
[1.5.7]: https://github.com/Koxility/kura/compare/v1.5.6...v1.5.7
[1.5.6]: https://github.com/Koxility/kura/compare/v1.5.5...v1.5.6
[1.5.5]: https://github.com/Koxility/kura/compare/v1.5.4...v1.5.5
[1.5.4]: https://github.com/Koxility/kura/compare/v1.5.3...v1.5.4
[1.5.3]: https://github.com/Koxility/kura/compare/v1.5.2...v1.5.3
[1.5.2]: https://github.com/Koxility/kura/compare/v1.5.1...v1.5.2
[1.5.1]: https://github.com/Koxility/kura/compare/v1.5.0...v1.5.1
[1.5.0]: https://github.com/Koxility/kura/compare/v1.4.0...v1.5.0
[1.4.0]: https://github.com/Koxility/kura/compare/v1.3.5...v1.4.0
[1.3.5]: https://github.com/Koxility/kura/compare/v1.3.4...v1.3.5
[1.3.4]: https://github.com/Koxility/kura/compare/v1.3.3...v1.3.4
[1.3.3]: https://github.com/Koxility/kura/compare/v1.3.2...v1.3.3
[1.3.2]: https://github.com/Koxility/kura/compare/v1.3.1...v1.3.2
[1.3.1]: https://github.com/Koxility/kura/compare/v1.3.0...v1.3.1
[1.3.0]: https://github.com/Koxility/kura/compare/v1.2.10...v1.3.0
[1.2.10]: https://github.com/Koxility/kura/compare/v1.2.9...v1.2.10
[1.2.9]: https://github.com/Koxility/kura/compare/v1.2.8...v1.2.9
[1.2.8]: https://github.com/Koxility/kura/compare/v1.2.7...v1.2.8
[1.2.7]: https://github.com/Koxility/kura/compare/v1.2.6...v1.2.7
[1.2.6]: https://github.com/Koxility/kura/compare/v1.2.5...v1.2.6
[1.2.5]: https://github.com/Koxility/kura/compare/v1.2.4...v1.2.5
[1.2.4]: https://github.com/Koxility/kura/compare/v1.2.3...v1.2.4
[1.2.3]: https://github.com/Koxility/kura/compare/v1.2.2...v1.2.3
[1.2.2]: https://github.com/Koxility/kura/compare/v1.2.1...v1.2.2
[1.2.1]: https://github.com/Koxility/kura/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/Koxility/kura/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/Koxility/kura/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/Koxility/kura/releases/tag/v1.0.0
