# Troubleshooting

## Where are the logs?

```bash
docker logs kura          # Docker
docker logs -f kura       # follow live
```

From source, Kura logs to the terminal it runs in. More detail: set `RUST_LOG=debug`.

## Kura does not start: "could not open the database" or "Permission denied"

The `user:` in the compose file cannot write to the mapped data folder. Give the folder to that user:

```bash
sudo chown -R 1000:1000 ./data
```

Use the ids from your `user:` line.

## "the folder … cannot be created" when saving a library

Same cause for the media folder: the path is not writable for Kura's user, or (with Docker) the path is not inside a mapped volume. Paths in Kura must be container paths such as `/media/anime`; see [[Docker Compose|Docker-Compose]].

## The page does not load

- `docker ps` shows whether the container runs and is `healthy`.
- Is the port in use by something else? Change the left side of `ports:`.
- From another machine: is a firewall blocking the port?
- From source: Kura listens on `127.0.0.1` by default. Set `KURA_LISTEN=0.0.0.0:8787` to reach it from other machines.

## A download fails

Open the title on **Queue**: every failed attempt is listed, e.g. `voe, german_dub: no stream found on the VOE page`.

- **"no stream found"**: the video was removed from that provider, or the provider changed its page. Kura tries the next provider and language by itself; *Retry* later, or pick another provider on the title's page.
- **"no link in a wanted language from a supported hoster"**: the episode exists only in languages or on providers you have not enabled. Check the language order and provider order in Settings → Downloads.
- **"ffmpeg failed"**: the stream broke off. Usually a *Retry* works.

Providers change their pages from time to time. If a provider fails for every episode, check for a Kura update.

## Search or title pages show "the page layout changed"

The site changed its pages. Check for a Kura update; if there is none yet, open an [issue](https://github.com/Koxility/kura/issues).

## A download from AniWorld says "AniWorld showed its Cloudflare Turnstile check"

AniWorld showed its browser check (Cloudflare Turnstile) in place of the link to the hoster. It switches the check on and off, also after many requests, and Kura does not get around it. A saved `remember_token` (see [[Configuration|Configuration#settings--aniworld]]) helps but does not rule it out.

Kura stops that download at the first check instead of trying every other link, and tries again on its own: every 2 minutes once nothing else is waiting or downloading, first the oldest such download alone, and once that one gets through, all the others. *Cancel* or *Clear Finished* ends that for a download.

## A series is gone from AniWorld after its rebuild

AniWorld gave some series a new address. Kura follows such a series by itself before each Auto-Sync run and when one of its downloads starts, as long as the new page has the same IMDb ID (or, without one, the only series of the same title). If it cannot be sure, the log says `… is gone from aniworld … and no sure match turned up`; open the series' new page in Kura and queue it from there.

## No IMDb ID dialog, or the wrong ID

The dialog only appears when the site has no ID. When the site has an ID, Kura always uses it and it cannot be overridden in Kura. If it is wrong, tell the site; renaming the folder by hand does not help, because new episodes are saved under the ID Kura has stored for the series.

## Checking the VPN

Settings → Administration → IP check shows the public address Kura uses. With Docker, Kura uses the network of its container; to route it through a VPN, run it in the network of a VPN container (`network_mode: service:vpn`).

## A title does not show as downloaded

Kura matches library folders by IMDb ID or by title. If the folder has neither the same `[imdbid-…]` nor the same title as the site (for example a translated name), it cannot match. Rename the folder to the site's title, or add the IMDb ID: `Name [imdbid-tt0388629]`. Changes show at once on the title's page and within 5 minutes in lists.

## "Too many wrong logins"

After five wrong logins for a name from one address, the next try has to wait: 30 seconds at first, twice as long after every further wrong try, 15 minutes at most. The message says how long. Devices that are already logged in are not affected. Behind a reverse proxy, set `KURA_TRUSTED_PROXIES` (see [[Docker Compose|Docker-Compose]]). Otherwise every login comes from the proxy's address, and wrong logins from anyone hold up everyone's logins to that name.

Kura's log names every wrong login with its address:

```
wrong login from 203.0.113.66: wrong password for "admin"
wrong login from 203.0.113.66: no such account
wrong login from 203.0.113.66: refused by Jellyfin
```

The last one is a login through Pelagica, whose server makes the request, so the address can be Pelagica's. Tries during a pause are not logged.

## Forgot a password

If a mail server is set up (Settings → Administration → Mail) and the account has an email address, use **Forgot password?** on the login page. Otherwise another admin can delete and recreate the account under Settings → Administration → Users.

**No reset mail arrives**: the link only goes to the account's own email. Check the spam folder and *Send a test mail* under Mail; Kura's log names a mail that failed (`the password reset mail for … failed`).

## Forgot the admin password

With no mail server and no other admin, stop Kura, move the data folder away, and start fresh; downloads on disk are not affected.
