# Pelagica

[Pelagica](https://github.com/KartoffelChipss/pelagica) is a web front end for Jellyfin. It can show and request titles through a Seerr server, and Kura can be that server: people browse anime in Pelagica and request them there, and the requests land under *Requests* in Kura.

## Set up

1. Set up Jellyfin in Kura (*Settings → Connections → Jellyfin*): address and API key. Jellyfin checks the logins and tells Kura what each person has and watched.
2. Get a TMDB API key: create an account on [themoviedb.org](https://www.themoviedb.org/), then *Settings → API*. Either the API key (v3) or the read access token (v4) works.
3. In Kura, *Settings → Connections → Seerr*: tick *Answer as a Seerr server*, paste the key, *Test key*, *Save*.
4. In Pelagica, enter Kura's address as the Seerr server, the one you open Kura under, e.g. `https://kura.example.org`. Pelagica's server, not the browser, talks to Kura, so it must reach that address.

## What people see

- **Login**: their Jellyfin name and password. Kura uses the account linked to that Jellyfin user, else the Kura account with the same name, else creates one with the role *user* and a password nobody knows; it shows up under *Administration → Users*. Requests carry the name.
- **Trending** is personal: Kura looks at the series someone watched in Jellyfin, asks TMDB what it recommends for each, and suggests what comes up most, the recently watched series weighing more. Anything that is in Jellyfin, downloading, downloaded or requested is left out; Jellyfin's own *More like this* covers what is there. With too few suggestions, popular anime fill up the row.
- **Discover** and **search** show only anime (animation from Japan) from TMDB. Search also shows titles that are there, so Pelagica can play them. There are no films.

## What happens with a request

Kura looks the title up on AniWorld, then SerienStream, only when someone requests it: it searches the sites for the title's names and compares the IMDb ID from TMDB with the series' page, else takes a hit with exactly the same name. The request then waits under *Requests*, marked *from Pelagica*, for an admin to accept it, also when an admin sent it.

- **Not found on a site**: the request is listed anyway. *Assign series* searches a site and picks the series; Kura remembers it for later requests of the same title. *Change series* does the same for a title Kura found as the wrong series.
- **Seasons**: Pelagica asks for seasons as TMDB counts them; the sites often split a series differently. *Whole series* switches the request to every season before you accept it. Asking for every season in Pelagica asks for the whole series anyway.

Pelagica's button that opens a title on the Seerr server opens it in Kura, also before anyone requested it: Kura looks the title up on the sites then (only when you are logged in to Kura in that browser). A title it does not find opens Kura's search with its name.

Pelagica shows a requested title as requested, an accepted one as processing until Jellyfin has it, and per season what Jellyfin has.
