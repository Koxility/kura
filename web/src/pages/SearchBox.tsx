import {
  type QueryClient,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  type CSSProperties,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Link, useNavigate } from "react-router";
import {
  api,
  type Series,
  type SeriesSummary,
  type Site,
  siteNames,
  coverSrc,
} from "../api";
import { Check } from "../Check";
import { Decode } from "../fx/Decode";
import { prefersReducedMotion } from "../fx/noise";
import { highlight, prepare, suggest } from "../suggest";
import ui from "../ui.module.css";
import styles from "./SearchBox.module.css";

/** Suggestions shown at once. */
const SUGGESTIONS = 8;

/** Titles looked up for a suggestion list: a few more than shown, as some drop out. */
const CANDIDATES = 11;

/** A pause in typing this long looks up the suggestions' pages, for their covers. */
const COVERS_AFTER_MS = 180;

/** A pause in typing this long loads the full results, so Enter shows them at once. */
const RESULTS_AFTER_MS = 450;

/** A suggestion picked this long loads its page, so opening it shows the page at once. */
const PAGE_AFTER_MS = 120;

/** How often the empty field suggests any title of the site instead of a new or popular one. */
const SURPRISE_CHANCE = 0.2;

/** The site's full search, as the Home page shows it. Shared, so a prefetch fills its cache. */
export function searchQuery(site: Site | undefined, term: string) {
  const path = `/search?site=${site}&q=${encodeURIComponent(term)}`;
  return {
    queryKey: ["search", site, path],
    queryFn: () => api<SeriesSummary[]>(path),
    staleTime: 10 * 60_000,
  };
}

/** Every series of a site with its other names: a few hundred kB, so loaded once and read
 * again after a while, with fresh marks of what is downloaded. Kura keeps it for an hour. */
function catalogQuery(site: Site) {
  return {
    queryKey: ["catalog", site],
    queryFn: () => api<SeriesSummary[]>(`/catalog/${site}`),
    staleTime: 15 * 60_000,
    gcTime: 60 * 60_000,
    refetchOnWindowFocus: false,
  };
}

function seriesQuery(site: Site, slug: string) {
  const path = `/series/${site}/${slug}`;
  return {
    queryKey: ["series", site, slug],
    queryFn: () => api<Series>(path),
    staleTime: 10 * 60_000,
  };
}

/** The search field with suggestions from the site's full list while typing. A suggestion
 * opens its title; Enter without one, or the last row, shows every result of the site. */
export function SearchBox({
  site,
  term,
  onSearch,
  children,
  hints = [],
  searching = false,
}: {
  site: Site;
  /** The search shown now; the field starts with it. */
  term: string;
  onSearch: (term: string) => void;
  /** More buttons beside "Search", under the field. */
  children?: ReactNode;
  /** Titles the empty field types out in random order, as ideas. Now and then it takes one from
   * the site's full list instead. */
  hints?: string[];
  /** The results of the search shown now are still loading. */
  searching?: boolean;
}) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const listId = useId();
  const [draft, setDraft] = useState(term);
  const [open, setOpen] = useState(false);
  /** The picked row: a suggestion, the row for all results after them, or -1 for none. */
  const [active, setActive] = useState(-1);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const catalog = useQuery(catalogQuery(site));
  const entries = useMemo(() => prepare(catalog.data ?? []), [catalog.data]);
  const typed = draft.trim();
  const candidates = useMemo(
    () => suggest(entries, typed, CANDIDATES),
    [entries, typed],
  );
  const shown = open && typed !== "";
  // The full list of a site has no pictures, so each suggestion's own page is read for its
  // cover once typing pauses. A title whose page has no cover, or no page, is left out: every
  // row shows its picture. Pages read here open at once when picked.
  const [lookedUp, setLookedUp] = useState("");
  useEffect(() => {
    const wait = setTimeout(() => setLookedUp(typed), COVERS_AFTER_MS);
    return () => clearTimeout(wait);
  }, [typed]);
  const pages = useQueries({
    queries: candidates.map(({ series }) => ({
      ...seriesQuery(series.site, series.slug),
      enabled: shown && lookedUp === typed,
      retry: false,
    })),
  });
  const found = candidates
    .filter((_, index) => {
      const page = pages[index];
      return !page.isError && !(page.data && !page.data.summary.cover_url);
    })
    .slice(0, SUGGESTIONS);
  const pageCovers = new Map(
    pages.flatMap((page) =>
      page.data?.summary.cover_url
        ? [[page.data.summary.slug, page.data.summary.cover_url]]
        : [],
    ),
  );
  const allRow = found.length;
  const hint = useTypewriter(draft === "" ? hints : [], catalog.data);
  const sizer = useRef<HTMLSpanElement>(null);
  const [textWidth, setTextWidth] = useState(0);
  // The field grows with what it shows; CSS holds its smallest and largest width.
  useLayoutEffect(() => {
    setTextWidth(sizer.current?.offsetWidth ?? 0);
  }, [draft, hint]);
  // The title shown large on the left of the suggestions: the picked row, else the first.
  const focus = found[active >= 0 && active < allRow ? active : 0]?.series;
  const [previewSlug, setPreviewSlug] = useState<string>();
  useEffect(() => {
    if (!shown || !focus) return;
    const wait = setTimeout(() => setPreviewSlug(focus.slug), PAGE_AFTER_MS);
    return () => clearTimeout(wait);
  }, [shown, focus]);
  const preview = useQuery({
    ...seriesQuery(site, previewSlug ?? ""),
    enabled: shown && previewSlug !== undefined && previewSlug === focus?.slug,
  });
  const covers = shown ? knownCovers(client) : new Map<string, string>();
  for (const [slug, cover] of pageCovers) covers.set(slug, cover);
  const focusCover =
    focus &&
    ((preview.data?.summary.slug === focus.slug &&
      preview.data.summary.cover_url) ||
      covers.get(focus.slug));
  const focusStory =
    preview.data?.summary.slug === focus?.slug ? preview.data?.description : "";
  const optionId = (index: number) => `${listId}-${index}`;

  // Loads the full results once typing pauses; a later keystroke cancels it.
  useEffect(() => {
    if (typed.length < 3 || typed === term) return;
    const wait = setTimeout(
      () => client.prefetchQuery(searchQuery(site, typed)),
      RESULTS_AFTER_MS,
    );
    return () => clearTimeout(wait);
  }, [client, site, typed, term]);

  useEffect(() => () => clearTimeout(timer.current), []);

  /** Loads a suggestion's page once it stays picked for a moment. */
  function preload(index: number) {
    clearTimeout(timer.current);
    const series = found[index]?.series;
    if (!series) return;
    timer.current = setTimeout(
      () => client.prefetchQuery(seriesQuery(series.site, series.slug)),
      PAGE_AFTER_MS,
    );
  }

  function pick(index: number) {
    setActive(index);
    preload(index);
  }

  function submit(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    setOpen(false);
    onSearch(typed);
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (!typed) return;
      event.preventDefault();
      setOpen(true);
      const rows = found.length + 1;
      const step = event.key === "ArrowDown" ? 1 : -1;
      // From the field down to the first row, from the first row up back to the field.
      const next = active + step;
      pick(next < -1 ? rows - 1 : next >= rows ? -1 : next);
    } else if (
      event.key === "Enter" &&
      shown &&
      active >= 0 &&
      active < allRow
    ) {
      event.preventDefault();
      const { series } = found[active];
      setOpen(false);
      navigate(`/series/${series.site}/${series.slug}`);
    } else if (event.key === "Escape" && shown) {
      // Closes the list; the field keeps what was typed.
      event.preventDefault();
      setOpen(false);
      setActive(-1);
    }
  }

  return (
    <form role="search" className={styles.search} onSubmit={submit}>
      <div
        className={styles.field}
        style={{ "--text-width": `${textWidth}px` } as CSSProperties}
      >
        <span ref={sizer} className={styles.sizer} aria-hidden="true">
          {draft || (hint && `Try ${hint}`)}
        </span>
        {!draft && hint && (
          <span className={styles.hint} aria-hidden="true">
            {hint}
            <i className={styles.caret} />
          </span>
        )}
        <input
          className={`${ui.input} ${styles.input}`}
          name="q"
          type="search"
          value={draft}
          autoComplete="off"
          spellCheck={false}
          placeholder={hints.length ? "" : `Search ${siteNames[site]}`}
          aria-label={`Search ${siteNames[site]}`}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={shown}
          aria-controls={listId}
          aria-activedescendant={
            shown && active >= 0 ? optionId(active) : undefined
          }
          onChange={(event) => {
            setDraft(event.target.value);
            setOpen(true);
            setActive(-1);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={onKeyDown}
        />
        <div
          className={styles.panel}
          data-lens-ignore
          hidden={!shown}
          // Keeps the focus in the field, so a click on a row is not lost to its blur.
          onMouseDown={(event) => event.preventDefault()}
        >
          {focus && (
            <Link
              to={`/series/${focus.site}/${focus.slug}`}
              className={styles.preview}
              tabIndex={-1}
              aria-hidden="true"
              onClick={() => setOpen(false)}
            >
              <span
                className={styles.frame}
                key={focus.slug + (focusCover ? "+" : "")}
              >
                {focusCover ? (
                  <img
                    src={coverSrc(focusCover)}
                    alt=""
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  <span className={styles.blank}>{focus.title.charAt(0)}</span>
                )}
              </span>
              <Decode
                className={styles.previewTitle}
                text={focus.title}
                duration={500}
              />
              <span className={styles.previewStory}>
                {focusStory || (preview.isFetching ? "Reading the page…" : "")}
              </span>
            </Link>
          )}
          <div
            id={listId}
            role="listbox"
            aria-label="Suggestions"
            className={styles.list}
          >
            {found.map(({ series, alias }, index) => {
              const cover = covers.get(series.slug);
              return (
                <Link
                  key={series.slug}
                  id={optionId(index)}
                  role="option"
                  aria-selected={index === active}
                  tabIndex={-1}
                  className={styles.option}
                  style={{ "--i": index } as CSSProperties}
                  to={`/series/${series.site}/${series.slug}`}
                  onClick={() => setOpen(false)}
                  onPointerEnter={() => pick(index)}
                >
                  {cover ? (
                    <img
                      className={styles.thumb}
                      src={coverSrc(cover)}
                      alt=""
                      loading="lazy"
                      referrerPolicy="no-referrer"
                    />
                  ) : (
                    <span
                      className={`${styles.initial} ${styles.loading}`}
                      aria-hidden="true"
                    />
                  )}
                  <span className={styles.names}>
                    <span className={styles.title}>
                      <Marked text={series.title} typed={typed} />
                    </span>
                    {alias && (
                      <span className={styles.alias}>
                        <Marked text={alias} typed={typed} />
                      </span>
                    )}
                  </span>
                  {series.downloaded && <Check label="Already downloaded" />}
                </Link>
              );
            })}
            {found.length === 0 && (
              <div className={styles.status}>
                {catalog.isPending
                  ? "Loading titles…"
                  : catalog.isError
                    ? "Suggestions are unavailable right now."
                    : `No title matches “${typed}”.`}
              </div>
            )}
            <button
              type="submit"
              id={optionId(allRow)}
              role="option"
              aria-selected={active === allRow}
              tabIndex={-1}
              className={`${styles.option} ${styles.all}`}
              onPointerEnter={() => pick(allRow)}
            >
              <span className={styles.allIcon} aria-hidden="true">
                ⏎
              </span>
              <span className={styles.title}>
                All results for “<strong>{typed}</strong>”
              </span>
            </button>
          </div>
        </div>
      </div>
      <div className={styles.actions}>
        <button className={`${ui.primary} ${styles.go}`} data-busy={searching}>
          <span className={styles.goLabel}>Search</span>
          <span className={styles.goIcon} aria-hidden="true">
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.4"
              strokeLinecap="round"
            >
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.5-3.5" />
            </svg>
          </span>
        </button>
        {children}
      </div>
      <div className={styles.announce} aria-live="polite">
        {shown && !catalog.isPending ? `${found.length} suggestions` : ""}
      </div>
    </form>
  );
}

/** Covers Kura already has from lists and title pages it loaded, by slug. The full list of a
 *  site carries none, so suggestions borrow them from what the person has seen. */
function knownCovers(client: QueryClient): Map<string, string> {
  const covers = new Map<string, string>();
  const take = (item: unknown) => {
    if (!item || typeof item !== "object") return;
    const summary =
      "summary" in item ? (item as Series).summary : (item as SeriesSummary);
    if (summary?.slug && summary.cover_url)
      covers.set(summary.slug, summary.cover_url);
  };
  for (const query of client.getQueryCache().getAll()) {
    const data = query.state.data as unknown;
    if (Array.isArray(data)) data.forEach(take);
    else if (data && typeof data === "object" && "pages" in data) {
      for (const page of (data as { pages: unknown[] }).pages)
        if (Array.isArray(page)) page.forEach(take);
    } else take(data);
  }
  return covers;
}

/** Types titles out one after another, waits, deletes them, and goes on: mostly from `ideas`,
 * now and then any from `all`. */
function useTypewriter(ideas: string[], all: SeriesSummary[] = []): string {
  const [text, setText] = useState("");
  // Read at each pick, so a list that arrives later joins in without starting over.
  const sources = useRef({ ideas, all });
  useEffect(() => {
    sources.current = { ideas, all };
  });
  const running = ideas.length > 0;
  useEffect(() => {
    if (!running) {
      setText("");
      return;
    }
    let recent: string[] = [];
    const next = () => {
      const { ideas, all } = sources.current;
      const surprise = all.length > 0 && Math.random() < SURPRISE_CHANCE;
      const pool = surprise ? all.map((series) => series.title) : ideas;
      const fresh = pool.filter((title) => !recent.includes(title));
      const title = pickOne(fresh.length ? fresh : pool);
      recent = [title, ...recent].slice(0, 8);
      return title;
    };
    let current = next();
    if (prefersReducedMotion()) {
      setText(current);
      return;
    }
    let length = 0;
    let deleting = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      if (!deleting) {
        length++;
        setText(current.slice(0, length));
        if (length >= current.length) {
          deleting = true;
          timer = setTimeout(tick, 2200);
          return;
        }
        timer = setTimeout(tick, 45 + Math.random() * 70);
      } else {
        length--;
        setText(current.slice(0, length));
        if (length <= 0) {
          deleting = false;
          current = next();
          timer = setTimeout(tick, 380);
          return;
        }
        timer = setTimeout(tick, 22);
      }
    };
    timer = setTimeout(tick, 900);
    return () => clearTimeout(timer);
  }, [running]);
  return text;
}

function pickOne<T>(list: T[]): T {
  return list[Math.floor(Math.random() * list.length)];
}

/** `text` with the part that was typed in bold. */
function Marked({ text, typed }: { text: string; typed: string }) {
  const [before, match, after] = highlight(text, typed);
  return (
    <>
      {before}
      {match && <mark className={styles.match}>{match}</mark>}
      {after}
    </>
  );
}
