import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import {
  api,
  episodeCode,
  formatBytes,
  type Defaults,
  type Job,
  type JobState,
  jobsQuery,
  languageLabel,
  statusQuery,
  type TrailerTask,
  trailersQuery,
} from "../api";
import ui from "../ui.module.css";
import { AsciiBar, Decode } from "../fx/Decode";
import styles from "./Queue.module.css";

/** All queued episodes of one title, shown as one entry. */
interface Group {
  key: string;
  title: string;
  jobs: Job[];
  /** The title's trailer, while it is fetched and for a while after. */
  trailer?: TrailerTask;
  state: GroupState;
}

/** What a title's downloads add up to; the filters work on this. */
type GroupState = "active" | "done" | "failed" | "cancelled";

const filters: { id: "all" | GroupState; title: string }[] = [
  { id: "all", title: "All" },
  { id: "active", title: "Active" },
  { id: "done", title: "Done" },
  { id: "failed", title: "Failed" },
  { id: "cancelled", title: "Cancelled" },
];

const sorts = {
  queue: "Queue order",
  newest: "Newest first",
  oldest: "Oldest first",
};
type Sort = keyof typeof sorts;

const stateNames: Record<JobState, string> = {
  running: "Downloading",
  queued: "Waiting",
  failed: "Failed",
  cancelled: "Cancelled",
  done: "Done",
};
const stateStyles: Partial<Record<JobState, string>> = {
  queued: ui.warn,
  failed: ui.bad,
  done: ui.ok,
};

const trailerNames: Record<TrailerTask["state"], string> = {
  waiting: "Waiting",
  downloading: "Downloading",
  done: "Done",
  missing: "None found",
  failed: "Failed",
};
const trailerStyles: Partial<Record<TrailerTask["state"], string>> = {
  waiting: ui.warn,
  failed: ui.bad,
  done: ui.ok,
};
const trailerActive = (trailer?: TrailerTask) =>
  trailer?.state === "waiting" || trailer?.state === "downloading";

const code = (job: Job) => episodeCode(job.episode.season, job.episode.number);
/** Running episodes named in a title's summary; more are counted, so the line stays short. */
const NAMED = 3;
const isActive = (job: Job) => job.state === "queued" || job.state === "running";
/** Running, but nothing written yet: looking up the stream, or waiting before a new try. */
const starting = (job: Job) => job.progress === 0 && !job.bytes;

function groupState(jobs: Job[], trailer?: TrailerTask): GroupState {
  if (jobs.some(isActive) || trailerActive(trailer)) return "active";
  if (jobs.some((job) => job.state === "failed")) return "failed";
  if (jobs.every((job) => job.state === "cancelled")) return "cancelled";
  return "done";
}

function group(jobs: Job[], trailers: TrailerTask[]): Group[] {
  const groups = new Map<string, Job[]>();
  for (const job of jobs) {
    const key = `${job.episode.site}/${job.episode.slug}`;
    groups.set(key, [...(groups.get(key) ?? []), job]);
  }
  const byKey = new Map(trailers.map((trailer) => [`${trailer.site}/${trailer.slug}`, trailer]));
  const shown = [...groups].map(([key, jobs]) => {
    jobs.sort((a, b) => a.episode.season - b.episode.season || a.episode.number - b.episode.number);
    const trailer = byKey.get(key);
    return { key, title: jobs[0].series_title, jobs, trailer, state: groupState(jobs, trailer) };
  });
  // A trailer Auto-Sync fetches for an older title whose episodes were cleared from here.
  for (const [key, trailer] of byKey) {
    if (!groups.has(key) && trailerActive(trailer)) {
      shown.push({ key, title: trailer.title, jobs: [], trailer, state: "active" });
    }
  }
  return shown;
}

/** Everyone sees the queue; only admins change it. */
export function Queue({ admin }: { admin: boolean }) {
  const client = useQueryClient();
  const jobs = useQuery(jobsQuery);
  const trailers = useQuery(trailersQuery).data ?? [];
  const defaults = useQuery(statusQuery).data?.defaults;
  const [filter, setFilter] = useState<"all" | GroupState>("all");
  const [sort, setSort] = useState<Sort>("queue");
  const [term, setTerm] = useState("");
  const [open, setOpen] = useState<string[]>([]);
  const act = useMutation({
    mutationFn: (paths: string[]) => Promise.all(paths.map((path) => api(`/queue/${path}`, "POST"))),
    // Shows the result also when the live event for it was missed.
    onSettled: () => client.invalidateQueries({ queryKey: ["queue"] }),
  });

  // Cleared entries stay known to the server but are gone from this page.
  const visible = (jobs.data ?? []).filter((job) => !job.hidden);
  const wanted = term.trim().toLowerCase();
  // A title with only its trailer sorts by when that changed.
  const times = (group: Group) =>
    group.jobs.length > 0 ? group.jobs.map((job) => job.queued_at) : [group.trailer?.changed_at ?? 0];
  const first = (group: Group) => Math.min(...times(group));
  const last = (group: Group) => Math.max(...times(group));
  const firstId = (group: Group) =>
    group.jobs.length > 0 ? Math.min(...group.jobs.map((job) => job.id)) : Number.MAX_SAFE_INTEGER;
  const shown = group(visible, trailers)
    .filter((group) => filter === "all" || group.state === filter)
    .filter((group) => group.title.toLowerCase().includes(wanted))
    .sort((a, b) => {
      if (sort === "newest") return last(b) - last(a);
      if (sort === "oldest") return first(a) - first(b);
      // Titles with a running download come first, then the order they were queued in.
      const running = (group: Group) =>
        Number(
          group.jobs.some((job) => job.state === "running") ||
            group.trailer?.state === "downloading",
        );
      return running(b) - running(a) || firstId(a) - firstId(b);
    });
  const finished =
    visible.some((job) => !isActive(job)) || trailers.some((trailer) => !trailerActive(trailer));
  const toggle = (key: string) =>
    setOpen(open.includes(key) ? open.filter((other) => other !== key) : [...open, key]);

  return (
    <>
      <Decode as="h1" text="Queue" />
      <div className={ui.toolbar}>
        <div className={ui.segmented} role="group" aria-label="Show">
          {filters.map(({ id, title }) => (
            <button
              key={id}
              type="button"
              className={ui.segment}
              aria-pressed={id === filter}
              onClick={() => setFilter(id)}
            >
              {title}
            </button>
          ))}
        </div>
        <input
          className={`${ui.input} ${ui.compact}`}
          type="search"
          value={term}
          onChange={(event) => setTerm(event.target.value)}
          placeholder="Search the queue"
          aria-label="Search the queue"
        />
        <select
          className={`${ui.input} ${ui.compact}`}
          value={sort}
          onChange={(event) => setSort(event.target.value as Sort)}
          aria-label="Sort order"
        >
          {(Object.keys(sorts) as Sort[]).map((key) => (
            <option key={key} value={key}>
              {sorts[key]}
            </option>
          ))}
        </select>
        {admin && (
          <button
            type="button"
            className={ui.button}
            disabled={!finished || act.isPending}
            onClick={() => act.mutate(["clear"])}
          >
            Clear Finished
          </button>
        )}
      </div>

      {(jobs.error ?? act.error) && (
        <p className={ui.error} role="alert">
          {(jobs.error ?? act.error)?.message}
        </p>
      )}
      {jobs.isSuccess && shown.length === 0 && (
        <p className={ui.notice}>
          {visible.length === 0 && trailers.length === 0
            ? "The queue is empty. Add something from a title's page."
            : "Nothing matches."}
        </p>
      )}
      <ul className={ui.list}>
        {shown.map((group) => (
          <GroupRow
            key={group.key}
            group={group}
            open={open.includes(group.key)}
            onToggle={() => toggle(group.key)}
            busy={act.isPending}
            admin={admin}
            defaults={defaults}
            act={(paths) => act.mutate(paths)}
          />
        ))}
      </ul>
    </>
  );
}

function GroupRow({
  group,
  open,
  onToggle,
  busy,
  admin,
  defaults,
  act,
}: {
  group: Group;
  open: boolean;
  onToggle: () => void;
  busy: boolean;
  admin: boolean;
  defaults?: Defaults | null;
  act: (paths: string[]) => void;
}) {
  const { jobs, trailer } = group;
  const done = jobs.filter((job) => job.state === "done").length;
  const running = jobs.filter((job) => job.state === "running");
  const waiting = jobs.filter((job) => job.state === "queued").length;
  const failed = jobs.filter((job) => job.state === "failed");
  const active = jobs.filter(isActive);
  const retryable = jobs.filter((job) => job.state === "failed" || job.state === "cancelled");
  // Finished episodes count whole, running ones by how far they are; a title with only its
  // trailer shows how far that is.
  const progress =
    jobs.length > 0
      ? (done + running.reduce((sum, job) => sum + job.progress, 0)) / jobs.length
      : (trailer?.progress ?? 0);
  const speed = running.reduce((sum, job) => sum + Math.max(0, job.speed ?? 0), 0);

  const named = running.slice(0, NAMED).map(code).join(", ");
  const more = running.length > NAMED ? ` +${running.length - NAMED} more` : "";
  // A finished job holds the language it was downloaded in, a waiting one the picked one or
  // else the default.
  const languages = [...new Set(jobs.map((job) => languageLabel(job.language, defaults)))];
  const status = [
    languages.join(", "),
    running.length > 0 &&
      `Downloading ${named}${more}${speed > 0 ? ` · ${formatBytes(speed)}/s` : ""}`,
    waiting > 0 && `${waiting} waiting`,
    failed.length > 0 && `${failed.length} failed`,
    trailer && trailerSummary(trailer),
  ].filter(Boolean);

  return (
    <li className={styles.group}>
      {/* The whole row opens and closes the episodes; its own buttons keep their jobs. */}
      <div
        className={`${ui.row} ${styles.clickable}`}
        data-lens
        onClick={(event) => {
          if (!(event.target as HTMLElement).closest("button, a, input, select")) onToggle();
        }}
      >
        <button
          type="button"
          data-lens-skip
          className={styles.toggle}
          aria-expanded={open}
          aria-label={`${open ? "Hide" : "Show"} the episodes of ${group.title}`}
          onClick={onToggle}
        >
          {open ? "▾" : "▸"}
        </button>
        <div className={ui.grow}>
          <button type="button" data-lens-skip className={styles.title} onClick={onToggle}>
            {group.title}
          </button>
          <p className={styles.summary} title={status.join(" · ")}>
            {jobs.length > 0 && (
              <span className={done === jobs.length ? ui.ok : undefined}>
                {done} of {jobs.length} {jobs.length === 1 ? "episode" : "episodes"} downloaded
              </span>
            )}
            {status.length > 0 && (
              <span className={ui.muted}>
                {jobs.length > 0 && " · "}
                {status.join(" · ")}
              </span>
            )}
          </p>
        </div>
        {admin && active.length > 0 && (
          <button
            type="button"
            className={ui.button}
            disabled={busy}
            aria-label={`Cancel the remaining downloads of ${group.title}`}
            onClick={() => act(active.map((job) => `${job.id}/cancel`))}
          >
            Cancel
          </button>
        )}
        {admin && active.length === 0 && retryable.length > 0 && (
          <button
            type="button"
            className={ui.button}
            disabled={busy}
            aria-label={`Retry the failed and cancelled downloads of ${group.title}`}
            onClick={() => act(retryable.map((job) => `${job.id}/retry`))}
          >
            Retry
          </button>
        )}
        {group.state === "active" && (
          <span
            className={ui.progress}
            style={{ width: `${progress * 100}%` }}
            role="progressbar"
            aria-label={group.title}
            aria-valuenow={Math.round(progress * 100)}
            aria-valuemin={0}
            aria-valuemax={100}
          />
        )}
      </div>

      {open && (
        <ul className={styles.episodes}>
          {trailer && <TrailerRow trailer={trailer} />}
          {jobs.map((job) => (
            <Line
              key={job.id}
              code={code(job)}
              language={languageLabel(job.language, defaults)}
              // A failed download says why; a running one why it started over.
              note={
                (job.state === "failed" || job.state === "running") && job.error
                  ? { text: tidy(job.error), bad: job.state === "failed" }
                  : undefined
              }
              bar={job.state === "running" && job.progress > 0 ? job.progress : undefined}
              stats={job.state === "running" ? jobStats(job) : undefined}
              state={stateNames[job.state]}
              stateClass={stateStyles[job.state] ?? ui.muted}
              action={
                admin && isActive(job) ? (
                  <button
                    type="button"
                    className={ui.ghost}
                    disabled={busy}
                    aria-label={`Cancel ${group.title} ${code(job)}`}
                    onClick={() => act([`${job.id}/cancel`])}
                  >
                    Cancel
                  </button>
                ) : admin && (job.state === "failed" || job.state === "cancelled") ? (
                  <button
                    type="button"
                    className={ui.ghost}
                    disabled={busy}
                    aria-label={`Retry ${group.title} ${code(job)}`}
                    onClick={() => act([`${job.id}/retry`])}
                  >
                    Retry
                  </button>
                ) : undefined
              }
            />
          ))}
        </ul>
      )}
    </li>
  );
}

function trailerSummary(trailer: TrailerTask): string {
  switch (trailer.state) {
    case "waiting":
      return "Trailer waiting";
    case "downloading":
      return trailer.progress > 0
        ? `Trailer ${Math.round(trailer.progress * 100)}%`
        : "Looking for the trailer";
    case "done":
      return "Trailer saved";
    case "missing":
      return "No trailer found";
    case "failed":
      return "Trailer failed";
  }
}

/** The title's trailer, in the place of an episode code. */
function TrailerRow({ trailer }: { trailer: TrailerTask }) {
  const downloading = trailer.state === "downloading";
  return (
    <Line
      code="Trailer"
      note={
        trailer.state === "failed" && trailer.error
          ? { text: tidy(trailer.error), bad: true }
          : trailer.state === "missing"
            ? { text: "TMDB and MyAnimeList have none for this title.", bad: false }
            : undefined
      }
      bar={downloading && trailer.progress > 0 ? trailer.progress : undefined}
      stats={
        downloading
          ? trailer.progress > 0
            ? `${Math.round(trailer.progress * 100)}%`
            : "Looking…"
          : undefined
      }
      state={trailerNames[trailer.state]}
      stateClass={trailerStyles[trailer.state] ?? ui.muted}
    />
  );
}

/** Speed, bytes and share of a running download, as far as they are known. */
function jobStats(job: Job): string {
  if (starting(job)) return job.error ? "Retrying…" : "Starting…";
  const parts = [
    job.speed !== undefined && `${formatBytes(Math.max(0, job.speed))}/s`,
    job.bytes !== undefined && formatBytes(job.bytes),
    // Some streams do not say how long they are; then only the bytes count.
    job.progress > 0 && `${Math.round(job.progress * 100)}%`,
  ];
  return parts.filter(Boolean).join(" · ");
}

/** An error for one line: no stream addresses, which are long and say nothing. */
function tidy(message: string): string {
  return message
    .split(/\s+/)
    .filter((word) => !/^https?:\/\//.test(word))
    .join(" ")
    .replace(/:\s*:/g, ":")
    .replace(/:\s*$/, "")
    .trim();
}

/** One episode or the trailer: every part in a column of its own, so bars, numbers and
 *  states line up from row to row whatever is shown. A note stays on one line; the whole of
 *  it is in the tooltip. */
function Line({
  code,
  language,
  note,
  bar,
  stats,
  state,
  stateClass,
  action,
}: {
  code: string;
  language?: string;
  note?: { text: string; bad: boolean };
  bar?: number;
  stats?: string;
  state: string;
  stateClass: string;
  action?: ReactNode;
}) {
  return (
    <li className={styles.line}>
      <span className={`${ui.mono} ${ui.muted} ${styles.code}`}>{code}</span>
      <span className={`${ui.muted} ${styles.language}`}>{language}</span>
      <span
        className={`${styles.note} ${note?.bad ? ui.bad : ui.muted}`}
        title={note?.text}
      >
        {note?.text}
      </span>
      <span className={styles.bar}>{bar !== undefined && <AsciiBar value={bar} />}</span>
      <span className={`${ui.mono} ${ui.muted} ${styles.stats}`}>{stats}</span>
      <span className={`${stateClass} ${styles.state}`}>{state}</span>
      <span className={styles.action}>{action}</span>
    </li>
  );
}
