import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { api, type CalendarDay, type CalendarEntry, type Language, statusQuery } from "../api";
import { Cover } from "./SeriesGrid";
import { Flag } from "../Flag";
import ui from "../ui.module.css";
import { Decode } from "../fx/Decode";
import styles from "./Calendar.module.css";

const weekdays = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

/** One card: an episode with every language it comes out in at that time. */
interface Card extends Omit<CalendarEntry, "language"> {
  languages: Language[];
}

/** AniWorld's calendar: today first, then the following days, each with its titles. */
export function CalendarPage() {
  const status = useQuery(statusQuery);
  // Only AniWorld publishes a calendar.
  const enabled = status.data?.sites.includes("aniworld") ?? false;
  const calendar = useQuery({
    queryKey: ["calendar", "aniworld"],
    queryFn: () => api<CalendarDay[]>("/calendar/aniworld"),
    enabled,
    staleTime: 5 * 60_000,
  });
  const days = calendar.data ?? [];

  /** The sticky weekday strip jumps to the corresponding release list. */
  function jump(weekday: number) {
    document.getElementById(`day-${weekday}`)?.scrollIntoView({
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "instant"
        : "smooth",
      block: "start",
    });
  }

  return (
    <>
      <Decode as="h1" text="Calendar" />
      <p className={ui.subtitle}>AniWorld releases · Estimated times in Berlin</p>
      {status.isSuccess && !enabled && (
        <p className={ui.notice}>AniWorld is switched off, and only AniWorld has a calendar.</p>
      )}
      {calendar.isError && (
        <p className={ui.error} role="alert">
          {calendar.error.message}
        </p>
      )}
      {calendar.isPending && enabled && <p className={ui.notice}>Loading the calendar…</p>}

      {days.length > 0 && (
        <>
          <nav className={styles.week} aria-label="Weekday">
            {days.map((day) => {
              const index = day.weekday - 1;
              const name = weekdays[index];
              return (
                <button
                  key={name}
                  type="button"
                  className={styles.weekday}
                  aria-current={day.today ? "date" : undefined}
                  aria-label={name + " " + day.date}
                  onClick={() => jump(index + 1)}
                >
                  <span className={styles.long}>{name}</span>
                  <span className={styles.short} aria-hidden="true">
                    {name.slice(0, 2)}
                  </span>
                  <strong>{day.date.split(".")[0]}</strong>
                </button>
              );
            })}
          </nav>

          {days.map((day) => (
            <section key={day.date} id={`day-${day.weekday}`} className={styles.day}>
              <h2 className={styles.dayHeading}>
                {weekdays[day.weekday - 1]}
                <span className={styles.date}>{day.date}</span>
                {day.today && <span className={styles.today}>Today</span>}
              </h2>
              {day.entries.length === 0 ? (
                <p className={ui.notice}>Nothing announced.</p>
              ) : (
                <ul className={ui.grid}>
                  {cards(day.entries).map((card) => (
                    <li key={`${card.slug}/${card.season}/${card.number}/${card.time}`}>
                      <CalendarCard card={card} />
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ))}
        </>
      )}
    </>
  );
}

function CalendarCard({ card }: { card: Card }) {
  return (
    <Link to={`/series/aniworld/${card.slug}`} className={ui.card}>
      <Cover
        item={{ site: "aniworld", slug: card.slug, title: card.title, cover_url: card.cover_url }}
      />
      <span className={`${ui.cardTitle} ${styles.title}`} title={card.title}>
        {card.title}
      </span>
      <span className={styles.meta}>
        {card.online && (
          <svg
            className={styles.out}
            width="12"
            height="12"
            viewBox="0 0 16 16"
            role="img"
            aria-label="Out now"
          >
            <title>Out now</title>
            <path
              d="M3 8.5 6.5 12 13 4.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        )}
        <span className={styles.code}>{code(card)}</span>
        <span className={styles.flags}>
          {card.languages.map((language) => (
            <Flag key={language} language={language} />
          ))}
        </span>
        <span className={styles.time}>{card.time}</span>
      </span>
    </Link>
  );
}

/** One card per episode and time; AniWorld lists each language on its own. */
function cards(entries: CalendarEntry[]): Card[] {
  const merged: Card[] = [];
  for (const { language, ...entry } of entries) {
    const same = merged.find(
      (card) =>
        card.slug === entry.slug &&
        card.season === entry.season &&
        card.number === entry.number &&
        card.time === entry.time,
    );
    if (same) {
      if (language && !same.languages.includes(language)) same.languages.push(language);
      same.online ||= entry.online;
    } else {
      merged.push({ ...entry, languages: language ? [language] : [] });
    }
  }
  return merged;
}

/** `S02E07`, or `Film 22`. */
function code({ season, number }: { season: number; number: number }) {
  const two = (value: number) => String(value).padStart(2, "0");
  return season === 0 ? `Film ${number}` : `S${two(season)}E${two(number)}`;
}
