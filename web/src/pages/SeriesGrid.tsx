import type { PointerEvent } from "react";
import { Link } from "react-router";
import { type SeriesSummary, siteNames, coverSrc } from "../api";
import { Check } from "../Check";
import ui from "../ui.module.css";
import styles from "./SeriesGrid.module.css";

/** Tilts a cover towards the pointer and moves a glare across it. */
function tilt(event: PointerEvent<HTMLElement>) {
  if (event.pointerType !== "mouse") return;
  const box = event.currentTarget.getBoundingClientRect();
  const x = (event.clientX - box.left) / box.width;
  const y = (event.clientY - box.top) / box.height;
  const style = event.currentTarget.style;
  style.setProperty("--rx", `${(0.5 - y) * 10}deg`);
  style.setProperty("--ry", `${(x - 0.5) * 12}deg`);
  style.setProperty("--gx", `${x * 100}%`);
  style.setProperty("--gy", `${y * 100}%`);
}

function untilt(event: PointerEvent<HTMLElement>) {
  event.currentTarget.style.removeProperty("--rx");
  event.currentTarget.style.removeProperty("--ry");
}

/** A grid of covers for a list of series that may still be loading or have failed. */
export function SeriesGrid({
  query,
  empty,
  limit,
}: {
  /** A query's state; plain fields, so an endless list can pass its pages joined. */
  query: { isPending: boolean; error: Error | null; data?: SeriesSummary[] };
  empty: string;
  /** Show only the first few. */
  limit?: number;
}) {
  if (query.error) {
    return (
      <p className={ui.error} role="alert">
        {query.error.message}
      </p>
    );
  }
  if (query.isPending || !query.data)
    return (
      <ul className={ui.grid} aria-label="Loading titles" aria-busy>
        {Array.from({ length: limit ? Math.min(limit, 6) : 6 }, (_, i) => (
          <li
            key={i}
            className={`${ui.cover} ${ui.skeleton}`}
            style={{ animationDelay: `${i * 90}ms` }}
          />
        ))}
      </ul>
    );
  if (query.data.length === 0) return <p className={ui.notice}>{empty}</p>;

  return (
    <ul className={ui.grid}>
      {query.data.slice(0, limit).map((series) => (
        <li key={`${series.site}/${series.slug}`}>
          <Link
            to={`/series/${series.site}/${series.slug}`}
            className={`${ui.card} ${styles.card}`}
          >
            <span
              className={ui.lift}
              onPointerMove={tilt}
              onPointerLeave={untilt}
            >
              {series.downloaded && <Check badge label="Already downloaded" />}
              {series.cover_url ? (
                // The title below names the series, so the image is decoration.
                <img
                  className={ui.cover}
                  src={coverSrc(series.cover_url)}
                  decoding="async"
                  alt=""
                  loading="lazy"
                  referrerPolicy="no-referrer"
                />
              ) : (
                <span className={ui.cover} aria-hidden="true">
                  {series.title.charAt(0)}
                </span>
              )}
            </span>
            <span className={ui.cardTitle}>{series.title}</span>
            <span className={ui.cardSite}>{siteNames[series.site]}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
