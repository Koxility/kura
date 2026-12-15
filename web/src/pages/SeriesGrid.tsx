import { Bookmark, ChevronLeft, ChevronRight, Film } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { type SeriesSummary, siteNames } from "../api";
import { Check } from "../Check";
import { SaveButton, useSaved } from "../saved";
import ui from "../ui.module.css";
import styles from "./SeriesGrid.module.css";

interface Results {
  query: { isPending: boolean; error: Error | null; data?: SeriesSummary[] };
  empty: string;
}

export function Cover({ item }: { item: SeriesSummary }) {
  const [failed, setFailed] = useState("");
  return item.cover_url && item.cover_url !== failed ? (
    <img
      className={ui.cover}
      src={item.cover_url}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(item.cover_url!)}
    />
  ) : (
    <span className={ui.cover}>
      <Film size={36} />
    </span>
  );
}

function Cards({ items, source = false }: { items: SeriesSummary[]; source?: boolean }) {
  return items.map((series) => (
    <li className={styles.card} key={series.site + "/" + series.slug}>
      <Link
        to={"/series/" + series.site + "/" + series.slug}
        className={ui.card}
        title={series.title}
      >
        {series.downloaded && <Check badge label="Already downloaded" />}
        <Cover item={series} />
        <span className={ui.cardTitle + " " + styles.title}>{series.title}</span>
        {source && <span className={ui.cardSite}>{siteNames[series.site]}</span>}
      </Link>
      <SaveButton item={series} compact />
    </li>
  ));
}

export function SeriesGrid({ query, empty }: Results) {
  if (query.error && !query.data)
    return (
      <p className={ui.error} role="alert">
        {query.error.message}
      </p>
    );
  if (query.isPending || !query.data)
    return (
      <ul className={ui.grid} aria-label="Loading titles" aria-busy>
        {Array.from({ length: 6 }, (_, i) => (
          <li className={ui.cover} key={i} />
        ))}
      </ul>
    );
  if (!query.data.length) return <p className={ui.notice}>{empty}</p>;
  return (
    <ul className={ui.grid}>
      <Cards items={query.data} />
    </ul>
  );
}

export function Shelf({ title, query, empty }: Results & { title: string }) {
  const rail = useRef<HTMLUListElement>(null);
  const [all, setAll] = useState(false);
  const [start, setStart] = useState(true);
  const [end, setEnd] = useState(true);
  useEffect(() => {
    const list = rail.current;
    if (!list) return;
    function measure() {
      if (!list) return;
      setStart(list.scrollLeft < 2);
      setEnd(list.scrollLeft + list.clientWidth >= list.scrollWidth - 2);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    list.addEventListener("scroll", measure);
    return () => {
      observer.disconnect();
      list.removeEventListener("scroll", measure);
    };
  }, [query.data, all]);
  function move(direction: number) {
    const list = rail.current;
    if (list) list.scrollBy({ left: direction * list.clientWidth * 0.91 });
  }
  return (
    <section className={styles.shelf}>
      <div className={styles.head}>
        <h2>{title}</h2>
        {(all || !start || !end) && (
          <button className={styles.view} onClick={() => setAll(!all)}>
            {all ? "Show less" : "View all"}
          </button>
        )}
        {!all && (!start || !end) && (
          <>
            <button aria-label={"Previous in " + title} disabled={start} onClick={() => move(-1)}>
              <ChevronLeft size={18} />
            </button>
            <button aria-label={"Next in " + title} disabled={end} onClick={() => move(1)}>
              <ChevronRight size={18} />
            </button>
          </>
        )}
      </div>
      {query.data?.length ? (
        <ul ref={rail} className={all ? ui.grid : styles.row}>
          <Cards items={query.data} />
        </ul>
      ) : (
        <SeriesGrid query={query} empty={empty} />
      )}
    </section>
  );
}

export function SavedPage() {
  const { items } = useSaved();
  return (
    <>
      <h1>Saved</h1>
      {items.length ? (
        <>
          <p className={ui.muted}>Saved in this browser · {items.length}</p>
          <ul className={ui.grid}>
            <Cards items={items} source />
          </ul>
        </>
      ) : (
        <div className={ui.empty}>
          <Bookmark />
          <h2>Save a series for later</h2>
          <p>Use the bookmark on a cover to keep it here in this browser.</p>
          <Link className={ui.primary} to="/">
            Discover titles
          </Link>
        </div>
      )}
    </>
  );
}
