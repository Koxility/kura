# Configuration

Kura is configured in two places: a few environment variables for where it runs, and everything else in the web app under **Settings**, stored in the database.

## Environment variables

| Variable | Default (Docker / source) | Meaning |
|---|---|---|
| `KURA_LISTEN` | `0.0.0.0:8787` / `127.0.0.1:8787` | Address and port to listen on. |
| `KURA_DATA` | `/data` / `data` | Folder for the database. |
| `KURA_LIBRARY_DIR` | `/media` / `./downloads` | Folder the library setup suggests. |
| `KURA_NAMING_TEMPLATE` | `{title} {episodenumber} {language}` | File name template while the settings set none. |
| `KURA_TRUSTED_PROXIES` | none | Reverse proxies whose `X-Forwarded-For` Kura believes, e.g. `172.17.0.1` or `10.0.0.0/24, ::1`. See [[Docker Compose|Docker-Compose]]. |
| `TZ` | UTC | Time zone for the daily Auto-Sync time. |

## Settings → Downloads

### Naming template

Controls the file name of every new episode. Variables:

| Variable | Example | |
|---|---|---|
| `{title}` | `One Piece` | Title of the series |
| `{episodenumber}` | `S01E001` | Season with 2 digits, episode with at least 3 |
| `{language}` | `German Dub` | Language actually downloaded: `German Dub`, `German Sub`, `English Sub`, `English` |
| `{season}` | `01` | Season alone |
| `{episode}` | `001` | Episode alone |
| `{imdbid}` | `tt0388629` | IMDb ID, or `none` |

Examples, for season 1 episode 1 of One Piece in German dub:

| Template | File |
|---|---|
| `{title} {episodenumber} {language}` (default) | `One Piece S01E001 German Dub.mkv` |
| `{title} - {episodenumber}` | `One Piece - S01E001.mkv` |
| `{episodenumber} {title} [{language}]` | `S01E001 One Piece [German Dub].mkv` |
| `{title} {season}x{episode}` | `One Piece 01x001.mkv` |

Rules:

- The template needs `{episodenumber}`, or both `{season}` and `{episode}`, so no two episodes get the same name.
- Characters that are not allowed in file names (`/ \ : * ? " < > |`) become spaces.
- The extension (`.mkv`, `.mp4`) is added from *Output format*.
- Which template applies: the one in Settings, else `KURA_NAMING_TEMPLATE`, else the built-in default. Leave the field empty to use the default; the field shows it as a grey placeholder.
- Changing the template affects new downloads only. Existing files keep their names.

The folders above the file are fixed; see [[Folder Structure|Folder-Structure]].

### Output format

`mkv` or `mp4`. The stream is copied as it is, without re-encoding, so both are fast and lossless.

### Trailers

Turn **Download the trailer of each title** on or off under *Settings → Downloads*. It is on by default. After saving an episode, Kura checks the series’ own `trailers` folder. If it already contains a video, Kura leaves it alone. Otherwise Kura downloads a trailer in the background. The output follows the selected MKV or MP4 format, for example `One Piece [imdbid-tt0388629]/trailers/One Piece - Trailer.mkv`. A failed trailer never stops the episode queue.

The Docker image includes [yt-dlp](https://github.com/yt-dlp/yt-dlp), FFmpeg and Deno. When running from source, install yt-dlp and FFmpeg, plus Deno for the YouTube fallback. Set `KURA_YTDLP` if yt-dlp is outside the search path.

### Downloads at the same time

1 to 16, default 4.

### Provider fallback order and language order

When a download keeps the default language and provider (the first choice on a title's page), Kura tries the languages from top to bottom, and within a language the providers from top to bottom, until one works. Supported providers: VOE, Vidmoly, Filemoon and Doodstream. Settings saved before 1.6.0 keep their order; add Filemoon and Doodstream there to use them. Doodstream sometimes shows a captcha or a Cloudflare check in place of its player; Kura does not get around it and goes on to the next provider. Auto-Sync always follows these orders.

## Settings → Library

Libraries are named folders downloads go to. Each can be the default for one or more sites; a site has at most one default. The first library is the *main library*, used when nothing else applies. With Docker, paths are container paths ([[Docker Compose|Docker-Compose]]). **Path in Jellyfin** is the same folder as Jellyfin sees it, e.g. `/data/tvshows` when Kura writes to `/media`; leave it empty when both see the same path.

## Settings → Sites

Switch AniWorld or SerienStream off to hide them everywhere, including Auto-Sync.

## Settings → Auto-Sync

- **Enable Auto-Sync**: follows every series once a download of it has started.
- **Only new episodes**: what a series gets when it shows up in a site's list of new episodes. Off (the default): every episode it is missing. On: only the announced episodes and those between them, since a release of many episodes often shows as its first and last one only (E01 and E12).
- **Schedule**: every N minutes (5 to 10080) or every day at a fixed time (in `TZ`).

Auto-Sync works like [AniWorld-Downloader](https://github.com/phoenixthrush/AniWorld-Downloader)'s:

- **The list of new episodes says what to check.** On its schedule, Auto-Sync reads each site's list of new episodes (on AniWorld the page *Neue Episoden*, on SerienStream its table of new episodes). Only tracked series in it are checked; the others are left alone until they show up. An announced episode that its season's page does not show yet is taken as the list announced it.
- **Sync now checks everything.** The button on the Auto-Sync page checks every tracked series in full, also those not in the list, for example after Auto-Sync was off for a while. While a run is going, it waits for that one instead of starting a second.
- **Only the library says what is there.** An episode is there while a file with `S01E001` or similar in its name is in the series' folder, also one Kura did not download. A deleted episode, or one whose download failed or was cancelled, is missing and comes again.
- **Languages.** A series may get the languages it already has on disk (from the file names, e.g. `German Dub`, or Kura's record of the download) and every language ranked higher in the order under *Settings → Downloads*. A series in German Sub keeps getting German Sub and takes German Dub once it is out; a series in German Dub never gets German Sub, its episodes wait for the dub. A missing episode comes in the best of those languages it is offered in, with the provider, library and IMDb ID of the series' last download, into the folder the series already has.
- **A better language replaces a file.** An episode on disk only in a language ranked lower (German Sub, say, when the German Dub is out) is downloaded again. When that download is done, the old file is deleted with its `.nfo` and thumbnail (`-thumb.jpg` and the like), before Jellyfin is asked to scan, so Jellyfin reads the episode afresh.

Kura finds a series' folder through its downloads, its IMDb ID (`[imdbid-tt…]` in the folder name) or its name, not by the title in the list alone. A season page that lists no episodes, or that cannot be read twice in a row, makes the check fail instead of passing as "Nothing new"; the other seasons are still checked. A list of new episodes that cannot be read makes the run report it.

The Auto-Sync page shows, per series, the languages it has, the episodes on disk, the newest episode the site lists, what its last check queued or replaced, which episodes wait for a language and which languages they are offered in, and whether the check came from the list or from Sync now. A line at the top tells what the last run did. All of it is kept over a restart.

**Remove** next to a tracked title takes it off the list until a download of it starts again. Titles can be left out for good by searching under *Exclude titles* or with the checkbox on a title's page; *Include again* brings them back.

## Settings → Connections → Jellyfin

- **Address**: e.g. `http://192.168.1.10:8096`. Empty switches this off.
- **API key**: created in Jellyfin under *Dashboard → API Keys*. Once saved, Kura never shows it again, also not in the exported configuration; leave the field empty to keep it. It is kept only while the address stays the same, so a new address needs the key again.
- **Test connection** checks both before you save.

When the queue is empty (nothing queued, nothing downloading), Kura asks Jellyfin once to scan the series folders that got new episodes: a finished season, a batch from Auto-Sync or a single episode. Only those folders are scanned, never the whole library, and several downloads in a row cause one scan, not one each. A failed download stays in the queue and does not hold the scan back. If Jellyfin mounts a library under another path, set **Path in Jellyfin** for that library under *Settings → Library*.

## Settings → Connections → AniWorld

AniWorld can show a browser check (Cloudflare Turnstile) in place of the link to a hoster, and switches it on and off. With the remember-me cookie of your own aniworld.to account, Kura asks for those links as you, logged in; it sends the cookie only with them, one at a time and at least 3 seconds apart, and reads every other page without it. It keeps no password.

1. Log in on [aniworld.to](https://aniworld.to) in your browser.
2. Open the developer tools (F12, on macOS Cmd+Option+I): in Chrome, Edge, Brave or Opera *Application → Storage → Cookies → https://aniworld.to*, in Firefox *Storage → Cookies → https://aniworld.to*, in Safari (after enabling the Develop menu under *Settings → Advanced*) *Develop → Show Web Inspector → Storage → Cookies → aniworld.to*.
3. Copy the **Value** of the cookie `remember_token`, paste it into **remember_token** and click **Save login**.

Kura asks AniWorld whether it takes the token before saving it; a pasted `remember_token=…; Path=/` or quotes around it are cleaned up. The token is saved apart from the other settings: it is never shown again, also not in the exported configuration, and the general *Save* leaves it alone. **Remove login** takes it out. It stays valid until you log out of aniworld.to everywhere or change your password; then copy it again.

## Settings → Connections → IMDb

**Look for trailers on IMDb first** is on by default. Kura uses the source’s title ID or the one you enter when prompted. No IMDb API key is needed. With an ID, Kura checks the matching IMDb title page and passes its trailer to yt-dlp. If the lookup or transfer fails, Kura checks TMDB using the key under *Connections → Seerr*. For anime, an exact name match on MyAnimeList (Jikan) is the last option when TMDB has no match. Skipping the IMDb ID skips both ID lookups.

**Find trailer** checks a title ID such as `tt0388629` directly on IMDb. It shows a link, reports that the title has no trailer, or explains why the lookup failed. It does not save settings, call the fallback providers or download a video. An HTTP 202 response without title data means Kura could not read the page. The automatic task logs the problem and continues with the other sources.

Changing the setting affects future episode completions. It does not scan existing libraries or replace existing trailers.

## Settings → Account

Every account changes its name (five times in a row, then it has to wait a little), its password (the current one is needed; other devices are logged out and the account's API keys are deleted) and an optional email address, which is where a password reset link goes; changing it also needs the current password, except in the first 10 minutes after logging in. A new address counts once the link Kura mails to it is opened (it works once and for 24 hours); until then reset links keep going to the old one, and without a mail server no new address can be added. Every address belongs to one account, and to an open invite, whatever the case of its letters: `Sam@Example.org` and `sam@example.org` are the same. An address an admin sets under *Users* counts at once. After logging in, an account without an email is asked once for one while mail is set up (*Not now* ends it for good). **API keys** let other programs, such as Musubi, use Kura instead of logging in; a key is shown once when it is created and can do what the account can, except change the password, the email or the keys.

## Settings → Theme

Per account:

- **Background music** (on by default): plays the chosen **Song** on a loop at the chosen **Volume** while Kura is open. Kura ships without songs; admins add MP3s here (at most 20 MB each, named after the file), which stay in the data folder, and every account picks from them. Browsers start sound only after the first click or key on the page.
- **ASCII background** (on by default): a faint animated scene behind the pages. The default is Kura's own: the kanji 蔵 in drifting ASCII, which brightens around the pointer. You can pick a scene from [ascii.rest](https://ascii.rest) from your own list instead, or switch the background off. Paste the link of any piece (e.g. `https://ascii.rest/aurora-fjord/`) to add it; pieces with colour keep it, washed out. Every piece ships with Kura, so nothing is loaded from ascii.rest.
- **Readability over the background** (admins, for all accounts): *Frosted glass* (default) softens and dims the picture behind a sheet of glass; *Text halo* keeps the picture sharp and gives letters a dark glow.

## Settings → Administration (admins)

The menu opens to four parts:

- **Users**: every account with its role and email. Click one to set its email (for password reset), **Set password** for it (it is logged out everywhere, its API keys are deleted) or **Delete user** (asks first). **Add user** opens a form for name, optional email, password and role. **Invite by email** sends a link with which the person chooses their own name and password; email and role come from the invite, the link works once and for 7 days, and open invites are listed with *Revoke*. Nobody can sign up without an admin. See [[Roles and Requests|Roles-and-Requests]].
- **Mail**: the mail server Kura sends password reset links through. Until one is set up, the login page offers no *Forgot password?* (see below).
- **Configuration**: export / import of all settings, libraries and Auto-Sync exclusions as one JSON file. Accounts, passwords and the mail server are not included.
- **Network**: shows the public address the server reaches the internet from, e.g. to confirm a VPN. It asks api.ipify.org, only when you press the button.

### Mail server

| Field | Example | Notes |
|---|---|---|
| Mail server | `smtp.example.org` | The name only, no `smtp://`. |
| Port | `587` | 587 with STARTTLS (the usual), 465 with TLS, 25 for a relay in your own network. |
| Encryption | STARTTLS | STARTTLS is required, not optional. *None* sends no password, so it only works with a relay that asks for none. Certificates are always checked. |
| User name / Password | `noreply@example.org` / app password | The password is stored but never shown again; leave the field empty to keep it. It is kept only while server, port, encryption and user name stay the same. |
| Sender | `Kura <noreply@example.org>` | The *From* of every mail. |
| Kura's address | `https://kura.example.org` | Links in mails start with it, so it must be the address people open Kura under. *Use this one* fills in the address of the open page. |

**Proton Mail** (paid plans with SMTP submission): press *Proton Mail* to fill in `smtp.protonmail.ch`, port 587, STARTTLS. Create an SMTP token in Proton under *Settings → IMAP/SMTP → SMTP tokens*; the address it belongs to is the user name, the token the password, and the sender must be that address.

**Send a test mail** (shown once the mail server is saved) sends a mail in Kura's design and shows the mail server's answer if it fails. *Switch mail off* forgets the mail server and its password.

### Password reset

With a mail server set up, the login page shows **Forgot password?**. Anyone enters a name or an email address; if an account with an email matches, a link is sent there. The page answers the same way whether or not the account exists. The link works once and for 30 minutes; a new link for the same account is sent at most every 2 minutes, and the same name or email may be asked for 5 times from one address before that address has to wait for it; other names are not held up. Setting a new password with it logs the account out everywhere, deletes its API keys and ends other links.
