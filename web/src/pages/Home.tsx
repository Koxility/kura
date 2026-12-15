import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import {
  api,
  type Genre,
  type NewEpisode,
  type SeriesSummary,
  type Site,
  siteNames,
  statusQuery,
} from "../api";
import { Flag } from "../Flag";
import ui from "../ui.module.css";
import styles from "./Home.module.css";
import { SearchBox, searchQuery } from "./SearchBox";
import { Modal } from "../Modal";
import { ArrowLeft, Shuffle, SlidersHorizontal } from "lucide-react";
import { Shelf, SeriesGrid } from "./SeriesGrid";
import { AsciiField } from "../fx/AsciiField";
import { Decode } from "../fx/Decode";

export function Home() {
  const [picker, setPicker] = useState(false);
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
    enabled: site !== undefined && !genre && !term,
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
    enabled: site !== undefined && genre !== "" && !term,
    staleTime: 10 * 60_000,
  });
  const genreTitles = inGenre.data?.pages.flat();
  const latest = useQuery(list("new", `/new/${site}`));
  const popular = useQuery(list("popular", `/popular/${site}`));
  const genres = useQuery({
    queryKey: ["genres", site],
    queryFn: () => api<Genre[]>(`/genres/${site}`),
    enabled: site !== undefined && (picker || !!genre),
    staleTime: 60 * 60_000,
  });
  const random = useMutation({
    mutationFn: () => api<SeriesSummary>(`/random/${site}`),
    onSuccess: (series) => navigate(`/series/${series.site}/${series.slug}`),
  });

  if (site === undefined)
    return (
      <p className={ui.notice}>
        Every site is switched off. An admin can enable one in the settings.
      </p>
    );
  const browse = (
    <button className={ui.button} aria-label="Genres" onClick={() => setPicker(true)}>
      <SlidersHorizontal size={17} />
      <span className={styles.label}>Genres</span>
    </button>
  );
  const hints = (popular.data ?? latest.data ?? []).slice(0, 8).map((series) => series.title);
  const compact = Boolean(term || genre);
  return (
    <>
      <section className={styles.hero} data-compact={compact}>
        <AsciiField className={styles.ascii} pulse={site} size={10} />
        <div className={styles.explore}>
          <div
            className={styles.sources}
            role="group"
            aria-label="Site"
            style={
              {
                "--count": enabled.length,
                "--index": enabled.indexOf(site),
              } as CSSProperties
            }
          >
            {enabled.map((option) => (
              <button
                key={option}
                aria-pressed={option === site}
                onClick={() => setParams(term ? { site: option, q: term } : { site: option })}
              >
                {siteNames[option]}
              </button>
            ))}
          </div>
          <SearchBox
            key={site + "/" + term}
            site={site}
            term={term}
            hints={hints}
            onSearch={(q) => setParams(q ? { site, q } : { site })}
          />
          <div className={styles.actions}>
            {browse}
            <button
              className={ui.button}
              disabled={random.isPending}
              data-rolling={random.isPending}
              aria-label="Random title"
              onClick={() => random.mutate()}
            >
              <Shuffle size={17} />
              <span className={styles.label}>{random.isPending ? "Rolling…" : "Random"}</span>
            </button>
          </div>
        </div>
      </section>
      {random.isError && (
        <p role="alert" className={ui.error}>
          {random.error.message}
        </p>
      )}
      {picker && (
        <Modal title="Browse genres" onClose={() => setPicker(false)}>
          {genres.isPending && <p role="status">Loading genres…</p>}
          {genres.isError && (
            <p className={ui.error} role="alert">
              {genres.error.message}
            </p>
          )}
          <div className={styles.genres}>
            {genres.data?.map((option) => (
              <button
                key={option.slug}
                aria-pressed={option.slug === genre}
                onClick={() => {
                  setPicker(false);
                  setParams({ site, genre: option.slug });
                }}
              >
                {option.name}
              </button>
            ))}
          </div>
        </Modal>
      )}
      {term || genre ? (
        <section>
          <div className={styles.results}>
            <button className={ui.ghost} onClick={() => setParams({ site })}>
              <ArrowLeft size={17} />
              Discover
            </button>
          </div>
          <Decode
            as="h1"
            className={styles.query}
            text={
              term
                ? "Results for “" + term + "”"
                : (genres.data?.find((option) => option.slug === genre)?.name ?? genre)
            }
          />
          {term ? (
            <SeriesGrid query={results} empty={`Nothing found for “${term}”.`} />
          ) : (
            <>
              <SeriesGrid
                query={{ ...inGenre, data: genreTitles }}
                empty="Nothing in this genre."
              />
              {inGenre.isFetchNextPageError ? (
                <button className={ui.button} onClick={() => inGenre.fetchNextPage()}>
                  Retry next page
                </button>
              ) : (
                <MoreWhenSeen
                  hasMore={inGenre.hasNextPage}
                  loading={inGenre.isFetchingNextPage}
                  onSeen={() => inGenre.fetchNextPage()}
                />
              )}
            </>
          )}
        </section>
      ) : (
        <div key={site}>
          <h1 className={styles.hidden}>Discover {siteNames[site]}</h1>
          <Shelf title="Popular now" query={popular} empty="Nothing listed right now." />
          <Shelf title="Recently added" query={latest} empty="Nothing new right now." />
          <LatestEpisodes site={site} />
        </div>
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
      { rootMargin: "600px" },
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
