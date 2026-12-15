import { episodeCode, siteNames, type Job, type JobState } from "../api";

export const filters = ["all", "active", "failed", "done", "cancelled"] as const;
export type Filter = (typeof filters)[number];
export type Sort = "queue" | "newest" | "oldest";
export type Action =
  "cancel" | "retry_failed" | "retry_cancelled" | "clear_done" | "clear_failed" | "clear_cancelled";
export type Batch = { action: Action; ids: number[] };

export const code = (job: Job) => episodeCode(job.episode.season, job.episode.number);
export const isActive = (job: Job) => job.state === "queued" || job.state === "running";

export interface Group {
  key: string;
  title: string;
  jobs: Job[];
  counts: Record<JobState, number>;
  first: number;
  last: number;
  firstId: number;
  speed: number;
  progress: number;
}

/** Filter episodes before grouping so a title can have both active and failed downloads. */
export function queueModel(jobs: Job[], term: string, filter: Filter, sort: Sort) {
  const groups = new Map<string, Group>();
  const counts = { all: 0, active: 0, done: 0, failed: 0, cancelled: 0 };
  const words = term.trim().toLowerCase().split(/\s+/).filter(Boolean);
  for (const job of jobs) {
    if (job.hidden) continue;
    const { site, slug } = job.episode;
    if (words.length) {
      const text = [job.series_title, siteNames[site], code(job)].join(" ").toLowerCase();
      if (!words.every((word) => text.includes(word))) continue;
    }
    const state = job.state === "running" || job.state === "queued" ? "active" : job.state;
    counts.all++;
    counts[state]++;
    if (filter !== "all" && state !== filter) continue;

    const key = site + "/" + slug;
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        title: job.series_title,
        jobs: [],
        counts: { running: 0, queued: 0, done: 0, failed: 0, cancelled: 0 },
        first: job.queued_at,
        last: job.queued_at,
        firstId: job.id,
        speed: 0,
        progress: 0,
      };
      groups.set(key, group);
    }
    group.jobs.push(job);
    group.counts[job.state]++;
    group.first = Math.min(group.first, job.queued_at);
    group.last = Math.max(group.last, job.queued_at);
    group.firstId = Math.min(group.firstId, job.id);
    if (job.state === "running") {
      group.speed += Math.max(job.speed ?? 0, 0);
      group.progress += job.progress;
    }
    if (job.state === "done") group.progress++;
  }
  const shown = [...groups.values()];
  for (const group of shown) {
    group.progress /= group.jobs.length;
    group.jobs.sort(
      (a, b) => a.episode.season - b.episode.season || a.episode.number - b.episode.number,
    );
  }
  shown.sort((a, b) => {
    if (sort === "newest") return b.last - a.last;
    if (sort === "oldest") return a.first - b.first;
    return Number(b.counts.running > 0) - Number(a.counts.running > 0) || a.firstId - b.firstId;
  });
  return { counts, shown };
}

const eligible: Record<Action, (job: Job) => boolean> = {
  cancel: isActive,
  retry_failed: (job) => job.state === "failed",
  retry_cancelled: (job) => job.state === "cancelled",
  clear_done: (job) => job.state === "done",
  clear_failed: (job) => job.state === "failed",
  clear_cancelled: (job) => job.state === "cancelled",
};

export function batch(action: Action, jobs: Job[]): Batch {
  return { action, ids: jobs.filter(eligible[action]).map((job) => job.id) };
}

/** Split only very large selections. Stop at the first error and reconcile from the server. */
export async function applyBatch(
  { action, ids }: Batch,
  send: (part: Batch) => Promise<{ changed: number }>,
) {
  let changed = 0;
  for (let i = 0; i < ids.length; i += 5000) {
    const result = await send({ action, ids: ids.slice(i, i + 5000) });
    changed += result.changed;
  }
  return { changed, skipped: ids.length - changed };
}
