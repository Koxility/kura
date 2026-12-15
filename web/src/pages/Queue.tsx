import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import {
  api,
  formatBytes,
  jobsQuery,
  languageLabel,
  siteNames,
  statusQuery,
  type Defaults,
  type Job,
  type JobState,
} from "../api";
import { Pause, Play, ChevronDown, ChevronRight, Download } from "lucide-react";
import { Confirm } from "../Modal";
import {
  applyBatch,
  batch,
  code,
  filters,
  isActive,
  queueModel,
  type Batch,
  type Filter,
  type Group,
  type Sort,
} from "../queue/model";
import ui from "../ui.module.css";
import { AsciiBar, Decode } from "../fx/Decode";
import styles from "./Queue.module.css";

const labels = {
  all: "All",
  active: "Active",
  failed: "Failed",
  done: "Done",
  cancelled: "Cancelled",
};
const sorts = { queue: "Queue order", newest: "Newest first", oldest: "Oldest first" };
type Command = Batch | { paused: boolean };

async function execute(command: Command) {
  if ("paused" in command) {
    await api("/queue/pause", "PUT", command);
    return command.paused ? "Queue paused." : "Queue resumed.";
  }
  const { changed, skipped } = await applyBatch(command, (part) =>
    api("/queue/batch", "POST", part),
  );
  const verb =
    command.action === "cancel"
      ? "cancelled"
      : command.action.startsWith("clear")
        ? "cleared"
        : "requeued";
  return (
    `${changed} ${changed === 1 ? "episode" : "episodes"} ${verb}.` +
    (skipped ? ` Skipped ${skipped} that changed in the meantime.` : "")
  );
}

export function Queue({ admin }: { admin: boolean }) {
  const client = useQueryClient();
  const queue = useQuery(jobsQuery);
  const defaults = useQuery(statusQuery).data?.defaults;
  const [filter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState<Sort>("queue");
  const [term, setTerm] = useState("");
  const [open, setOpen] = useState<string[]>([]);
  const [confirmation, setConfirmation] = useState<Batch | null>(null);
  const action = useMutation({
    mutationFn: execute,
    onSettled: () => client.invalidateQueries({ queryKey: jobsQuery.queryKey }),
  });
  const act = (command: Batch) => {
    if (
      (command.action === "cancel" && command.ids.length > 1) ||
      command.action.startsWith("clear")
    ) {
      setConfirmation(command);
    } else {
      action.mutate(command);
    }
  };
  const jobs = queue.data?.jobs;
  const paused = queue.data?.paused;
  const { shown, counts } = useMemo(
    () => queueModel(jobs ?? [], term, filter, sort),
    [jobs, term, filter, sort],
  );
  const matches = shown.flatMap((group) => group.jobs);
  const retry = batch("retry_failed", matches);
  const clear = batch(
    filter === "failed"
      ? "clear_failed"
      : filter === "cancelled"
        ? "clear_cancelled"
        : "clear_done",
    matches,
  );
  const busy = action.isPending;
  const cancelling = confirmation?.action === "cancel";
  const running = jobs?.filter((job) => job.state === "running") ?? [];
  const speed = running.reduce((sum, job) => sum + Math.max(0, job.speed ?? 0), 0);

  return (
    <>
      <header className={styles.header}>
        <Decode as="h1" text="Queue" />
        {admin && queue.data && (
          <button
            type="button"
            className={paused ? ui.primary : ui.button}
            disabled={busy}
            onClick={() => action.mutate({ paused: !paused })}
          >
            {paused ? <Play size={16} /> : <Pause size={16} />}
            {paused ? "Resume queue" : "Pause queue"}
          </button>
        )}
      </header>
      {queue.data && (paused || !!jobs?.length) && (
        <p className={styles.overview}>
          {paused && <strong className={ui.warn}>Paused · </strong>}
          {running.length > 0 && <>{running.length} downloading · </>}
          {speed > 0 && <span className={ui.mono}>{formatBytes(speed)}/s · </span>}
          {paused
            ? "Running downloads can finish. Waiting episodes start on resume."
            : `${jobs?.filter((job) => job.state === "queued").length} waiting`}
        </p>
      )}
      {!!jobs?.length && (
        <>
          <div className={styles.filters} role="group" aria-label="Filter episodes">
            {filters.map((id) => (
              <button
                key={id}
                type="button"
                aria-pressed={id === filter}
                onClick={() => setFilter(id)}
              >
                {labels[id]}{" "}
                <span className={id === "failed" && counts.failed ? ui.bad : undefined}>
                  {counts[id]}
                </span>
              </button>
            ))}
          </div>
          <div className={styles.tools}>
            <input
              className={`${ui.input} ${ui.compact}`}
              type="search"
              value={term}
              onChange={(event) => setTerm(event.target.value)}
              placeholder="Title, site or S01E003"
              aria-label="Search the queue"
            />
            <select
              className={`${ui.input} ${ui.compact}`}
              value={sort}
              onChange={(event) => setSort(event.target.value as Sort)}
              aria-label="Sort order"
            >
              {(Object.keys(sorts) as Sort[]).map((id) => (
                <option key={id} value={id}>
                  {sorts[id]}
                </option>
              ))}
            </select>
            {admin && retry.ids.length > 0 && (
              <button
                type="button"
                className={ui.button}
                disabled={busy}
                onClick={() => act(retry)}
              >
                Retry failed ({retry.ids.length})
              </button>
            )}
            {admin && clear.ids.length > 0 && (
              <button type="button" className={ui.ghost} disabled={busy} onClick={() => act(clear)}>
                Clear {clear.action.slice(6)} ({clear.ids.length})
              </button>
            )}
          </div>
        </>
      )}
      {confirmation && (
        <Confirm
          title={`${cancelling ? "Cancel" : "Clear"} ${confirmation.ids.length} ${confirmation.ids.length === 1 ? "episode" : "episodes"}?`}
          text={
            cancelling
              ? "Kura removes partial files and empty season and series folders. Finished episodes stay in your library."
              : "These entries will disappear from the queue. Files in your library stay on disk."
          }
          action={cancelling ? "Stop downloads" : "Clear entries"}
          danger
          onClose={() => setConfirmation(null)}
          onConfirm={() => {
            action.mutate(confirmation);
            setConfirmation(null);
          }}
        />
      )}
      {queue.isPending && (
        <p className={ui.notice} role="status">
          Loading queue…
        </p>
      )}
      {queue.error && (
        <p className={ui.error} role="alert">
          {queue.error.message}{" "}
          <button className={ui.button} onClick={() => queue.refetch()}>
            Refresh
          </button>
        </p>
      )}
      {action.error && (
        <p className={ui.error} role="alert">
          {action.error.message} Check the queue before trying again.
        </p>
      )}
      {action.data && (
        <p role="status" className={styles.feedback}>
          {action.data}
        </p>
      )}
      {queue.isSuccess && shown.length === 0 && (
        <div className={ui.empty}>
          {!jobs?.length ? (
            <>
              <Download />
              <h2>Your queue is empty</h2>
              <p>Select episodes on a series page to start a download.</p>
              <Link className={ui.primary} to="/">
                Browse titles
              </Link>
            </>
          ) : (
            <>
              No matching episodes.{" "}
              <button
                className={ui.button}
                onClick={() => {
                  setTerm("");
                  setFilter("all");
                }}
              >
                Reset filters
              </button>
            </>
          )}
        </div>
      )}
      <ul className={ui.list}>
        {shown.map((group) => (
          <GroupRow
            key={group.key}
            group={group}
            open={open.includes(group.key)}
            onToggle={() =>
              setOpen((prev) =>
                prev.includes(group.key)
                  ? prev.filter((key) => key !== group.key)
                  : [...prev, group.key],
              )
            }
            busy={busy}
            admin={admin}
            defaults={defaults}
            act={act}
          />
        ))}
      </ul>
    </>
  );
}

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

const starting = (job: Job) => job.progress === 0 && !job.bytes;

/** Total progress stays compact even for very long series. */
function EpisodeStrip({ group }: { group: Group }) {
  const value = Math.round(group.progress * 100);
  return (
    <span
      className={styles.strip}
      role="progressbar"
      aria-label={group.title}
      aria-valuenow={value}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <span style={{ width: `${value}%` }} />
    </span>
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
  act: (command: Batch) => void;
}) {
  const { jobs, counts, speed } = group;
  const { site, slug } = jobs[0].episode;
  const running = jobs.filter((job) => job.state === "running");
  const active = counts.running + counts.queued;
  const languages = [...new Set(jobs.map((job) => languageLabel(job.language, defaults)))];
  const status = [
    languages.join(", "),
    running.length > 0 &&
      `Downloading ${running.slice(0, 3).map(code).join(", ")}${running.length > 3 ? "…" : ""}`,
    speed > 0 && `${formatBytes(speed)}/s`,
    counts.queued > 0 && `${counts.queued} waiting`,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <li>
      <div className={styles.line}>
        <button
          type="button"
          className={styles.toggle}
          aria-expanded={open}
          aria-label={`${open ? "Hide" : "Show"} the episodes of ${group.title}`}
          onClick={onToggle}
        >
          {open ? <ChevronDown size={17} /> : <ChevronRight size={17} />}
          <span className={styles.title}>{group.title}</span>
        </button>
        <Link
          className={styles.link}
          to={`/series/${site}/${encodeURIComponent(slug)}`}
          aria-label={`Open ${group.title} on ${siteNames[site]}`}
        >
          {siteNames[site]} ↗
        </Link>
        <div className={styles.totals}>
          <span className={counts.done === jobs.length ? ui.ok : undefined}>
            {counts.done}/{jobs.length} done
          </span>
          {counts.failed > 0 && <span className={ui.bad}>{counts.failed} failed</span>}
          {counts.cancelled > 0 && <span>{counts.cancelled} cancelled</span>}
        </div>
        <div className={styles.detail}>
          {active > 0 && <EpisodeStrip group={group} />}
          <p className={styles.summary} title={status}>
            {status}
          </p>
        </div>
        {admin && (
          <div className={styles.controls}>
            {active > 0 && (
              <button
                className={ui.button}
                disabled={busy}
                onClick={() => act(batch("cancel", jobs))}
              >
                Cancel
              </button>
            )}
            {counts.failed > 0 && (
              <button
                className={ui.button}
                disabled={busy}
                onClick={() => act(batch("retry_failed", jobs))}
              >
                Retry failed
              </button>
            )}
            {counts.cancelled > 0 && (
              <button
                className={ui.button}
                disabled={busy}
                onClick={() => act(batch("retry_cancelled", jobs))}
              >
                Retry cancelled
              </button>
            )}
          </div>
        )}
      </div>
      {open && (
        <ul className={styles.episodes}>
          {jobs.map((job) => (
            <li key={job.id} className={ui.row}>
              <span className={`${ui.mono} ${ui.muted}`}>{code(job)}</span>
              <span className={ui.muted}>{languageLabel(job.language, defaults)}</span>
              <div className={`${ui.grow} ${styles.message}`}>
                {job.state === "failed" && job.error && <p className={ui.error}>{job.error}</p>}
                {/* While running, the error says why the download started over. */}
                {job.state === "running" && job.error && (
                  <p className={`${ui.muted} ${ui.small}`}>{job.error}</p>
                )}
              </div>
              {job.state === "running" && !starting(job) && <AsciiBar value={job.progress} />}
              {job.state === "running" && (
                <span className={`${ui.mono} ${ui.muted} ${styles.stats}`}>
                  {starting(job)
                    ? job.error
                      ? "Retrying…"
                      : "Starting…"
                    : `${job.speed !== undefined ? `${formatBytes(Math.max(0, job.speed))}/s · ` : ""}${
                        job.bytes !== undefined ? `${formatBytes(job.bytes)} · ` : ""
                      }${Math.round(job.progress * 100)}%`}
                </span>
              )}
              <span className={stateStyles[job.state] ?? ui.muted}>{stateNames[job.state]}</span>
              {admin && isActive(job) && (
                <button
                  type="button"
                  className={ui.ghost}
                  disabled={busy}
                  aria-label={`Cancel ${group.title} ${code(job)}`}
                  onClick={() => act(batch("cancel", [job]))}
                >
                  Cancel
                </button>
              )}
              {admin && (job.state === "failed" || job.state === "cancelled") && (
                <button
                  type="button"
                  className={ui.ghost}
                  disabled={busy}
                  aria-label={`Retry ${group.title} ${code(job)}`}
                  onClick={() =>
                    act(batch(job.state === "failed" ? "retry_failed" : "retry_cancelled", [job]))
                  }
                >
                  Retry
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}
