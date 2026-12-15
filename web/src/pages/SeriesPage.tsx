import {
  useMutation,
  useQueries,
  useQuery,
  type UseQueryResult,
  useQueryClient,
} from "@tanstack/react-query";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import {
  api,
  type Episode,
  episodeCode,
  hosterNames,
  imdbPattern,
  type Language,
  languageNames,
  languages,
  type Picked,
  seasonName,
  type Series,
  settingsQuery,
  siteNames,
  statusQuery,
  supportedHosters,
} from "../api";
import { coverage, seasonLoader } from "../season";
import { ArrowLeft, ChevronDown, ChevronRight } from "lucide-react";
import { SaveButton } from "../saved";
import { Cover } from "./SeriesGrid";
import { Check } from "../Check";
import { Decode, Spinner } from "../fx/Decode";
import ui from "../ui.module.css";
import styles from "./SeriesPage.module.css";

/** A title with its seasons as a tree. Admins download, users request. */
export function SeriesPage() {
  const { site, slug } = useParams();
  // A new title always starts with its own selection and form state.
  if (!site || !slug) return <p role="alert">Missing title address.</p>;
  return <Title key={site + "/" + slug} site={site} slug={slug} />;
}

function Title({ site, slug }: { site: string; slug: string }) {
  const [expanded, setExpanded] = useState(false);
  const client = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const status = useQuery(statusQuery);
  const admin = status.data?.user?.role === "admin";
  const base = `/series/${site}/${encodeURIComponent(slug)}`;
  // Read from the site, which is slow and rarely changes.
  const series = useQuery({
    queryKey: ["series", site, slug],
    queryFn: () => api<Series>(base),
    staleTime: 10 * 60_000,
  });
  // Only admins may read the settings; users have no Auto-Sync to exclude from.
  const settings = useQuery({ ...settingsQuery, enabled: admin });
  // What is already in a library, by database and by folders on disk.
  const title = series.data?.summary.title;
  const imdb = series.data?.imdb_id;
  const downloaded = useQuery({
    queryKey: ["downloaded", site, slug],
    queryFn: () => {
      const query = new URLSearchParams({ title: title ?? "" });
      if (imdb) query.set("imdb", imdb);
      return api<[number, number][]>(`${base}/downloaded?${query}`);
    },
    enabled: title !== undefined,
  });
  const have = new Set((downloaded.data ?? []).map(([season, number]) => `${season}:${number}`));

  // An empty choice is the default from the settings, which also tries the other languages
  // and providers in their order when the first has no link.
  const [language, setLanguage] = useState("");
  const [hoster, setHoster] = useState("");
  const [library, setLibrary] = useState("");
  const [wholeSeasons, setWholeSeasons] = useState<number[]>([]);
  // Single episodes as "season:episode".
  const [single, setSingle] = useState<string[]>([]);
  // Asked for when the site has no IMDb ID; holds what to send once answered.
  const [asking, setAsking] = useState<Picked | null>(null);

  // The languages the selection is really offered in, read from the episode lists. The
  // lists are the ones the season rows show, so opening a season costs nothing more.
  const allSeasons = series.data?.seasons ?? [];
  const nothingPicked = wholeSeasons.length === 0 && single.length === 0;
  const selectedKeys = new Set(single);
  const [load] = useState(() => seasonLoader());
  const lists = useQueries({
    queries: allSeasons.map((season) => ({
      queryKey: ["episodes", site, slug, season],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        load(signal, () => api<Episode[]>(`${base}/seasons/${season}`, "GET", undefined, signal)),
      staleTime: 10 * 60_000,
    })),
  });
  const inventory = lists.map((list, i) => coverage(allSeasons[i], list.data ?? [], have));
  const missing = inventory.flatMap((season) => season.missing);
  const failed = lists.filter((list) => list.isError);
  const ready =
    downloaded.isSuccess &&
    !downloaded.isFetching &&
    lists.every((list) => list.isSuccess && !list.isFetching);
  const available: Language[] | null = (() => {
    const offered = new Set<Language>();
    for (const [index, season] of allSeasons.entries()) {
      const whole = nothingPicked || wholeSeasons.includes(season);
      if (!whole && !single.some((key) => key.startsWith(`${season}:`))) continue;
      const episodes = lists[index].data;
      if (!episodes) return null;
      for (const episode of episodes) {
        if (whole || selectedKeys.has(`${season}:${episode.number}`)) {
          for (const option of episode.languages) offered.add(option);
        }
      }
    }
    return offered.size > 0 ? languages.filter((option) => offered.has(option)) : null;
  })();
  const defaultLanguage = status.data?.defaults?.language ?? undefined;
  // The default is offered while it is available, or while that is not known yet.
  const offerDefault =
    available === null || (defaultLanguage !== undefined && available.includes(defaultLanguage));
  const availableKey = available?.join() ?? "";
  // A pick the new selection is not offered in goes back to what is.
  useEffect(() => {
    if (available === null) return;
    if (language !== "" && !available.includes(language as Language)) {
      setLanguage(offerDefault ? "" : available[0]);
    } else if (language === "" && !offerDefault) {
      setLanguage(available[0]);
    }
    // `available` is compared by its key; the array is new every render.
  }, [availableKey, offerDefault, language]);

  const send = useMutation({
    mutationFn: ({ picked, imdb }: { picked: Picked; imdb?: string }) =>
      api<{ queued?: number; id?: number }>(admin ? "/queue" : "/requests", "POST", {
        site,
        slug,
        ...picked,
        language: language || undefined,
        hoster: hoster || undefined,
        library: (admin && library) || undefined,
        imdb_id: imdb,
      }),
    onSuccess: () => {
      setWholeSeasons([]);
      setSingle([]);
      client.invalidateQueries({ queryKey: [admin ? "queue" : "requests"] });
      // What is on disk and what Auto-Sync follows may have changed with it.
      client.invalidateQueries({ queryKey: ["downloaded", site, slug] });
      client.invalidateQueries({ queryKey: ["autosync"] });
    },
  });
  const exclude = useMutation({
    mutationFn: (excluded: boolean) =>
      api("/autosync/exclude", "POST", { site, slug, title: series.data?.summary.title, excluded }),
    onSettled: () => client.invalidateQueries({ queryKey: ["settings"] }),
  });

  if (series.isPending) return <Spinner label="Reading the title page" />;
  if (series.isError) {
    return (
      <p className={ui.error} role="alert">
        {series.error.message}
      </p>
    );
  }
  const { summary, description, seasons, imdb_id } = series.data;
  const libraries = status.data?.libraries ?? [];
  const defaults = status.data?.defaults;
  const defaultHoster = defaults?.hoster ?? undefined;
  const defaultLibrary = defaults?.libraries[summary.site];
  const excluded =
    settings.data?.auto_sync.excluded.some((title) => title.site === site && title.slug === slug) ??
    false;
  const verb = admin ? "Download" : "Request";
  const count = [
    wholeSeasons.length > 0 &&
      `${wholeSeasons.length} ${wholeSeasons.length === 1 ? "season" : "seasons"}`,
    single.length > 0 && `${single.length} ${single.length === 1 ? "episode" : "episodes"}`,
  ]
    .filter(Boolean)
    .join(", ");

  /** Sends at once when the site knows the IMDb ID, else asks for it first. */
  function start(picked: Picked) {
    if (imdb_id) send.mutate({ picked });
    else setAsking(picked);
  }
  function selected(): Picked {
    // Single episodes of a whole season are covered by the season.
    const pairs = single
      .map((key) => key.split(":").map(Number) as [number, number])
      .filter(([season]) => !wholeSeasons.includes(season));
    return { all: false, seasons: wholeSeasons, episodes: pairs };
  }
  function back() {
    // Opened directly, there is nowhere to go back to inside Kura.
    if (location.key !== "default") navigate(-1);
    else navigate("/");
  }

  return (
    <>
      <div className={styles.page}>
        <div className={styles.links}>
          <button type="button" className={ui.ghost} onClick={back}>
            <ArrowLeft size={17} />
            Back
          </button>
          <SaveButton item={summary} />
        </div>
        {summary.cover_url && (
          <div className={styles.backdrop} aria-hidden="true">
            <img src={summary.cover_url} alt="" referrerPolicy="no-referrer" />
          </div>
        )}
        <header className={styles.header}>
          <div className={styles.cover}>
            <Cover item={summary} />
          </div>
          <div className={styles.identity}>
            <div className={ui.muted}>
              {siteNames[summary.site]}
              {imdb_id && (
                <>
                  {" "}
                  ·{" "}
                  <a
                    href={"https://www.imdb.com/title/" + imdb_id + "/"}
                    target="_blank"
                    rel="noreferrer"
                  >
                    IMDb ↗
                  </a>
                </>
              )}
            </div>
            <Decode as="h1" text={summary.title} duration={900} />
          </div>
          {description && (
            <div className={styles.story}>
              <p>
                {!expanded && description.length > 300
                  ? description.slice(0, 300).trimEnd() + "…"
                  : description}
              </p>
              {description.length > 300 && (
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={() => setExpanded(!expanded)}
                >
                  {expanded ? "Show less" : "Read more"}
                </button>
              )}
            </div>
          )}
        </header>
        <section className={styles.options} aria-label={`${verb} options`}>
          <label className={ui.field}>
            Language
            <select
              className={ui.input}
              value={language}
              onChange={(event) => setLanguage(event.target.value)}
            >
              {/* The default comes first and keeps the fallback to the next languages. Only
                languages the picked episodes are offered in are listed. */}
              {offerDefault && (
                <option value="">
                  {defaultLanguage ? languageNames[defaultLanguage] : "Default"}
                </option>
              )}
              {(available ?? [])
                .filter((option) => !offerDefault || option !== defaultLanguage)
                .map((option) => (
                  <option key={option} value={option}>
                    {languageNames[option]}
                  </option>
                ))}
            </select>
          </label>
          <label className={ui.field}>
            Provider
            <select
              className={ui.input}
              value={hoster}
              onChange={(event) => setHoster(event.target.value)}
            >
              <option value="">
                {defaultHoster ? (hosterNames[defaultHoster] ?? defaultHoster) : "Default"}
              </option>
              {supportedHosters
                .filter((option) => option !== defaultHoster)
                .map((option) => (
                  <option key={option} value={option}>
                    {hosterNames[option] ?? option}
                  </option>
                ))}
            </select>
          </label>
          {admin && libraries.length > 1 && (
            <label className={ui.field}>
              Library
              <select
                className={ui.input}
                value={library}
                onChange={(event) => setLibrary(event.target.value)}
              >
                <option value="">{defaultLibrary ?? "Default"}</option>
                {libraries
                  .filter((name) => name !== defaultLibrary)
                  .map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
              </select>
            </label>
          )}
          {admin && (
            <label className={`${ui.check} ${styles.exclude}`}>
              <input
                type="checkbox"
                checked={excluded}
                disabled={exclude.isPending || !settings.data}
                onChange={(event) => exclude.mutate(event.target.checked)}
              />
              Exclude this title from Auto-Sync
            </label>
          )}
        </section>

        <div className={styles.inventory}>
          {downloaded.isError || failed.length > 0 ? (
            <>
              <span className={ui.warn} role="alert">
                Could not check every episode.
              </span>
              <button
                type="button"
                className={ui.button}
                onClick={() => {
                  if (downloaded.isError) downloaded.refetch();
                  for (const list of failed) list.refetch();
                }}
              >
                Retry check
              </button>
            </>
          ) : !ready ? (
            <span role="status">Checking your library…</span>
          ) : (
            <>
              <span>
                {inventory.reduce((sum, item) => sum + item.downloaded, 0)} downloaded ·{" "}
                {missing.length} missing
              </span>
              {missing.length > 0 && missing.length <= 5000 && (
                <button
                  type="button"
                  className={ui.button}
                  disabled={send.isPending}
                  onClick={() => {
                    setWholeSeasons([]);
                    setSingle(missing);
                  }}
                >
                  Select missing ({missing.length})
                </button>
              )}
            </>
          )}
          {!nothingPicked && (
            <button
              type="button"
              className={ui.ghost}
              disabled={send.isPending}
              onClick={() => {
                setWholeSeasons([]);
                setSingle([]);
              }}
            >
              Clear selection
            </button>
          )}
        </div>
        <ul className={styles.tree} aria-label="Seasons">
          {seasons.map((season, index) => (
            <SeasonRow
              key={season}
              episodes={lists[index]}
              inventory={inventory[index]}
              season={season}
              have={have}
              whole={wholeSeasons.includes(season)}
              onWhole={(on) => {
                setSingle(single.filter((key) => !key.startsWith(`${season}:`)));
                setWholeSeasons(
                  on ? [...wholeSeasons, season] : wholeSeasons.filter((other) => other !== season),
                );
              }}
              single={selectedKeys}
              onSingle={(key) =>
                setSingle(
                  single.includes(key) ? single.filter((other) => other !== key) : [...single, key],
                )
              }
            />
          ))}
        </ul>

        <div className={styles.actions}>
          <span className={ui.muted} role="status">
            {send.isPending
              ? admin
                ? "Adding to the queue…"
                : "Sending the request…"
              : !nothingPicked
                ? `${count} selected`
                : send.isSuccess &&
                  (admin
                    ? send.data.queued === 0
                      ? "Already in the queue or downloaded."
                      : `Added ${send.data.queued} to the queue.`
                    : "Request sent. An admin will look at it.")}
            {send.isSuccess && nothingPicked && (
              <Link className={styles.result} to={admin ? "/queue" : "/requests"}>
                {admin ? "View queue" : "View requests"}
              </Link>
            )}
          </span>
          <button
            type="button"
            className={ui.primary}
            disabled={nothingPicked || send.isPending}
            onClick={() => start(selected())}
          >
            {verb} Selected
          </button>
          <button
            type="button"
            className={ui.button}
            disabled={send.isPending}
            onClick={() => start({ all: true, seasons: [], episodes: [] })}
          >
            {verb} All
          </button>
        </div>
        {(send.error ?? exclude.error) && (
          <p className={ui.error} role="alert">
            {(send.error ?? exclude.error)?.message}
          </p>
        )}
      </div>
      {asking && (
        <ImdbPrompt
          title={summary.title}
          onAnswer={(imdb) => {
            send.mutate({ picked: asking, imdb });
            setAsking(null);
          }}
          onCancel={() => setAsking(null)}
        />
      )}
    </>
  );
}

function SeasonRow({
  episodes,
  inventory,
  season,
  have,
  whole,
  onWhole,
  single,
  onSingle,
}: {
  episodes: UseQueryResult<Episode[]>;
  inventory: ReturnType<typeof coverage>;
  season: number;
  have: Set<string>;
  whole: boolean;
  onWhole: (on: boolean) => void;
  single: Set<string>;
  onSingle: (key: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const picked =
    episodes.data?.filter((episode) => single.has(`${season}:${episode.number}`)).length ?? 0;
  const { downloaded: got, complete } = inventory;

  return (
    <li>
      <div className={styles.season}>
        <button
          type="button"
          className={styles.seasonToggle}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <span className={styles.chevron} aria-hidden="true">
            {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
          </span>
          <span className={ui.grow}>{seasonName(season)}</span>
          {got > 0 && !complete && <span className={ui.ok}>{got} downloaded</span>}
          {complete && <Check label={`${seasonName(season)} is downloaded`} />}
          {episodes.data && (
            <span className={ui.muted}>
              {episodes.data.length} {episodes.data.length === 1 ? "episode" : "episodes"}
            </span>
          )}
          {!whole && picked > 0 && <span className={ui.muted}>{picked} picked</span>}
        </button>
        <label className={`${ui.check} ${styles.wholeCheck}`}>
          <span className={styles.wholeLabel}>Whole {season === 0 ? "films" : "season"}</span>
          <input
            type="checkbox"
            checked={whole}
            aria-label={`${seasonName(season)}, all episodes`}
            onChange={(event) => onWhole(event.target.checked)}
          />
        </label>
      </div>

      {open && (
        <ul className={styles.episodes}>
          {episodes.isPending && <li className={`${styles.episode} ${ui.muted}`}>Loading…</li>}
          {episodes.isError && (
            <li className={`${styles.episode} ${ui.bad}`}>{episodes.error.message}</li>
          )}
          {episodes.data?.map((episode) => {
            const key = `${season}:${episode.number}`;
            return (
              <li key={episode.number} className={styles.episode}>
                <span className={styles.status}>
                  {have.has(key) && (
                    <Check label={`${episodeCode(season, episode.number)} is downloaded`} />
                  )}
                </span>
                <label className={`${ui.check} ${ui.grow}`}>
                  <input
                    type="checkbox"
                    checked={whole || single.has(key)}
                    disabled={whole}
                    onChange={() => onSingle(key)}
                  />
                  <span className={`${ui.mono} ${ui.muted}`}>
                    {episodeCode(season, episode.number)}
                  </span>
                  {episode.title || `Episode ${episode.number}`}
                </label>
                <span className={ui.tags}>
                  {episode.languages.map((option) => (
                    <span key={option} className={ui.tag}>
                      {languageNames[option]}
                    </span>
                  ))}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </li>
  );
}

/** Asks for the IMDb ID the site does not have; it goes into the folder name. */
function ImdbPrompt({
  title,
  onAnswer,
  onCancel,
}: {
  title: string;
  onAnswer: (imdb: string) => void;
  onCancel: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [id, setId] = useState("");
  const valid = imdbPattern.test(id.trim());

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (valid) onAnswer(id.trim());
  }

  return (
    <dialog
      ref={(element) => {
        dialog.current = element;
        if (element && !element.open) element.showModal();
      }}
      className={ui.dialog}
      onCancel={onCancel}
      aria-labelledby="imdb-title"
    >
      <form onSubmit={onSubmit}>
        <h2 id="imdb-title">IMDb ID for “{title}”</h2>
        <p>
          The site has no IMDb ID for this title. Kura puts it in the folder name, so Jellyfin finds
          the right series. Skip to name the folder [imdbid-none].
        </p>
        <label className={ui.field}>
          IMDb ID
          <input
            className={ui.input}
            value={id}
            onChange={(event) => setId(event.target.value)}
            placeholder="tt0388629"
            autoFocus
          />
        </label>
        <div className={ui.actions}>
          <button type="button" className={ui.ghost} onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className={ui.button} onClick={() => onAnswer("none")}>
            Skip
          </button>
          <button className={ui.primary} disabled={!valid}>
            Use this ID
          </button>
        </div>
      </form>
    </dialog>
  );
}
