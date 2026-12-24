import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import {
  api,
  type Genre,
  type NewEpisode,
  type SeriesSummary,
  type Site,
  siteNames,
  siteNouns,
  statusQuery,
} from "../api";
import { Flag } from "../Flag";
import ui from "../ui.module.css";
import styles from "./Home.module.css";
import { SearchBox, searchQuery } from "./SearchBox";
import { SeriesGrid } from "./SeriesGrid";
import { KanjiAnchor } from "../fx/AsciiBackdrop";
import { useAscii } from "../fx/scene";
import { Decode } from "../fx/Decode";

/** Two rows on a wide screen. */
const SHOWN = 12;

export function Home() {
  const ascii = useAscii();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const status = useQuery(statusQuery);
  const enabled = status.data?.sites ?? [];
  const site = enabled.find((site) => site === params.get("site")) ?? enabled[0];
  const term = params.get("q") ?? "";
  const genre = params.get("genre") ?? "";

  const list = (key: string, path: string) => ({
    queryKey: [key, site, path],
    queryFn: () => api<SeriesSummary[]>(path),
    enabled: site !== undefined,
    staleTime: 10 * 60_000,
  });
  const results = useQuery({
    ...searchQuery(site, term),
    enabled: site !== undefined && term !== "",
  });
  const inGenre = useInfiniteQuery({
    queryKey: ["genre", site, genre],
    queryFn: ({ pageParam }) =>
      api<SeriesSummary[]>(`/genres/${site}/${encodeURIComponent(genre)}?page=${pageParam}`),
    initialPageParam: 1,
    // An empty page means the genre has no more.
    getNextPageParam: (last, pages) => (last.length > 0 ? pages.length + 1 : undefined),
    enabled: site !== undefined && genre !== "",
    staleTime: 10 * 60_000,
  });
  const genreTitles = inGenre.data?.pages.flat();
  const latest = useQuery(list("new", `/new/${site}`));
  const popular = useQuery(list("popular", `/popular/${site}`));
  const genres = useQuery({
    queryKey: ["genres", site],
    queryFn: () => api<Genre[]>(`/genres/${site}`),
    enabled: site !== undefined,
    staleTime: 60 * 60_000,
  });
  const random = useMutation({
    mutationFn: () => api<SeriesSummary>(`/random/${site}`),
    onSuccess: (series) => navigate(`/series/${series.site}/${series.slug}`),
  });

  /** Keeps the site in the address and sets or clears the rest. */
  function show(next: { site?: Site; q?: string; genre?: string }) {
    const merged = { site: next.site ?? site ?? "", q: next.q ?? "", genre: next.genre ?? "" };
    setParams(Object.fromEntries(Object.entries(merged).filter(([, value]) => value !== "")));
  }

  if (status.isSuccess && site === undefined) {
    return (
      <>
        <h1 className={styles.title}>Kura</h1>
        <p className={ui.notice}>Every site is switched off. An admin can enable one in the settings.</p>
      </>
    );
  }
  if (site === undefined) return null;
  const noun = siteNouns[site];

  const hints = [
    ...new Set([...(latest.data ?? []), ...(popular.data ?? [])].map((series) => series.title)),
  ];
  return (
    <>
      <div className={styles.hero} data-ascii={ascii}>
        <KanjiAnchor className={styles.ascii} pulse={site} />
        <Decode as="h1" className={styles.title} text="Kura" replay={site} />
      </div>
      <div className={ui.segmented} role="group" aria-label="Site">
        {enabled.map((option) => (
          <button
            key={option}
            type="button"
            className={ui.segment}
            aria-pressed={option === site}
            onClick={() => show({ site: option })}
          >
            {siteNames[option]}
          </button>
        ))}
      </div>

      <SearchBox
        // Starts over when the term changes elsewhere, e.g. with the back button.
        key={`${site}/${term}`}
        site={site}
        term={term}
        onSearch={(q) => show({ q })}
        hints={hints}
        searching={term !== "" && results.isFetching}
      >
        <button
          type="button"
          className={`${ui.button} ${styles.random}`}
          disabled={random.isPending}
          data-rolling={random.isPending}
          onClick={() => random.mutate()}
        >
          <span className={styles.label}>Random</span>
          <span className={styles.die} aria-hidden="true">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinejoin="round">
              <rect x="3" y="3" width="18" height="18" rx="4" />
              <circle cx="8.5" cy="8.5" r="1.3" fill="currentColor" stroke="none" />
              <circle cx="15.5" cy="15.5" r="1.3" fill="currentColor" stroke="none" />
              <circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none" />
            </svg>
          </span>
        </button>
      </SearchBox>
      {random.isError && (
        <p className={ui.error} role="alert">
          {random.error.message}
        </p>
      )}

      {term ? (
        <SeriesGrid query={results} empty={`Nothing found for “${term}”.`} />
      ) : (
        <>
          <section>
            <h2 className={ui.section}>Discover by Genre</h2>
            {genres.isError && (
              <p className={ui.error} role="alert">
                {genres.error.message}
              </p>
            )}
            <ul className={ui.chips}>
              {genres.data?.map((option) => (
                <li key={option.slug}>
                  <button
                    type="button"
                    className={ui.chip}
                    aria-pressed={option.slug === genre}
                    onClick={() => show({ genre: option.slug === genre ? "" : option.slug })}
                  >
                    {option.name}
                  </button>
                </li>
              ))}
            </ul>
          </section>
          {genre ? (
            <section className={styles.genre}>
              <SeriesGrid
                query={{ ...inGenre, data: genreTitles }}
                empty="Nothing in this genre."
              />
              <MoreWhenSeen
                hasMore={inGenre.hasNextPage}
                loading={inGenre.isFetchingNextPage}
                onSeen={() => inGenre.fetchNextPage()}
              />
            </section>
          ) : (
            <>
              <section>
                <h2 className={ui.section}>New {noun}</h2>
                <SeriesGrid query={latest} limit={SHOWN} empty="Nothing new right now." />
              </section>
              <section>
                <h2 className={ui.section}>Popular {noun}</h2>
                <SeriesGrid query={popular} limit={SHOWN} empty="Nothing listed right now." />
              </section>
              <LatestEpisodes site={site} />
            </>
          )}
        </>
      )}
    </>
  );
}

/** Rows shown before "Show all". */
const FIRST_EPISODES = 12;

/** The site's newest episodes, for sites that list them (AniWorld). */
function LatestEpisodes({ site }: { site: Site }) {
  const [all, setAll] = useState(false);
  const episodes = useQuery({
    queryKey: ["new-episodes", site],
    queryFn: () => api<NewEpisode[]>(`/new-episodes/${site}`),
    staleTime: 5 * 60_000,
  });
  // A site without such a list, or one that failed, leaves the section out.
  if (!episodes.data?.length) return null;
  const shown = all ? episodes.data : episodes.data.slice(0, FIRST_EPISODES);
  return (
    <section>
      <h2 className={ui.section}>Latest Episodes</h2>
      <ul className={ui.list}>
        {shown.map((episode) => (
          <li key={`${episode.slug}/${episode.season}/${episode.number}/${episode.language}`}>
            <Link to={`/series/${episode.site}/${episode.slug}`} className={styles.episode}>
              <span className={styles.code}>{releaseCode(episode)}</span>
              <Flag language={episode.language} />
              <span className={styles.episodeTitle}>{episode.title}</span>
              <span className={styles.when}>{episode.released}</span>
            </Link>
          </li>
        ))}
      </ul>
      {episodes.data.length > FIRST_EPISODES && (
        <div className={styles.more}>
          <button type="button" className={ui.ghost} onClick={() => setAll(!all)}>
            {all ? "Show fewer" : `Show all ${episodes.data.length}`}
          </button>
        </div>
      )}
    </section>
  );
}

/** `S01 E08` as AniWorld lists it, or `Film 3` for season 0. */
function releaseCode({ season, number }: { season: number; number: number }) {
  const two = (value: number) => String(value).padStart(2, "0");
  return season === 0 ? `Film ${number}` : `S${two(season)} E${two(number)}`;
}

/** Loads the next page when the end of the list scrolls into view. */
function MoreWhenSeen({
  hasMore,
  loading,
  onSeen,
}: {
  hasMore: boolean;
  loading: boolean;
  onSeen: () => void;
}) {
  const marker = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = marker.current;
    if (!element || !hasMore || loading) return;
    // Starts loading a little before the end is reached.
    const watcher = new IntersectionObserver(
      (entries) => entries.some((entry) => entry.isIntersecting) && onSeen(),
      { rootMargin: "1500px" },
    );
    watcher.observe(element);
    return () => watcher.disconnect();
  }, [hasMore, loading, onSeen]);

  return (
    <div ref={marker} className={ui.notice} aria-live="polite">
      {loading ? "Loading more…" : hasMore ? "" : "That is everything in this genre."}
    </div>
  );
}
