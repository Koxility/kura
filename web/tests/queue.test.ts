import { expect, test } from "bun:test";
import type { Job, JobState } from "../src/api";
import { applyBatch, batch, queueModel } from "../src/queue/model";

function job(id: number, state: JobState, slug = "frieren"): Job {
  return {
    id,
    state,
    series_title: slug,
    queued_at: 100 - id,
    episode: { site: "aniworld", slug, season: 1, number: id },
    progress: 0.5,
    dir: "",
    path: null,
    error: null,
    hidden: false,
    imdb_id: null,
    language: null,
    hoster: null,
  };
}

const jobs = [
  job(3, "failed"),
  job(2, "cancelled"),
  job(1, "done"),
  job(4, "running"),
  { ...job(5, "failed"), hidden: true },
];

test("mixed series count by episode and failed retries leave cancellations alone", () => {
  const view = queueModel(jobs, "", "all", "queue");
  expect(view.counts).toEqual({ all: 4, active: 1, done: 1, failed: 1, cancelled: 1 });
  expect(view.shown[0].jobs.map((j) => j.id)).toEqual([1, 2, 3, 4]);
  expect(view.shown[0].progress).toBe(1.5 / 4);
  expect(batch("retry_failed", view.shown[0].jobs).ids).toEqual([3]);
  expect(queueModel(jobs, "", "failed", "queue").shown[0].jobs).toEqual([jobs[0]]);
  expect(jobs[0].id).toBe(3);
});

test("site, title and episode search scope the batch", () => {
  const other = {
    ...jobs[0],
    id: 8,
    episode: { ...jobs[0].episode, site: "serienstream" as const },
  };
  const all = [...jobs, other];
  expect(queueModel(all, "", "all", "queue").shown).toHaveLength(2);
  const { shown } = queueModel(all, " FRIEREN  s01e003 aniWorld ", "all", "queue");
  expect(
    batch(
      "retry_failed",
      shown.flatMap((group) => group.jobs),
    ).ids,
  ).toEqual([3]);
});

test("queue order puts running titles first and time order uses the selected endpoints", () => {
  const list = [...jobs, job(6, "queued", "other")];
  const first = (sort: "newest" | "oldest" | "queue") =>
    queueModel(list, "", "all", sort).shown[0].title;
  expect(first("queue")).toBe("frieren");
  expect(first("newest")).toBe("frieren");
  expect(first("oldest")).toBe("other");
});

test("large batches use bounded sequential calls and report stale IDs", async () => {
  const ids = Array.from({ length: 5001 }, (_, i) => i + 1);
  const calls: number[] = [];
  const result = await applyBatch({ action: "cancel", ids }, async (part) => {
    calls.push(part.ids.length);
    return { changed: part.ids.length - 1 };
  });
  expect(calls).toEqual([5000, 1]);
  expect(result).toEqual({ changed: 4999, skipped: 2 });
});

test("a failed batch stops later requests", async () => {
  const ids = Array.from({ length: 10_001 }, (_, i) => i + 1);
  let calls = 0;
  await expect(
    applyBatch({ action: "cancel", ids }, async () => {
      calls++;
      throw new Error("offline");
    }),
  ).rejects.toThrow("offline");
  expect(calls).toBe(1);
});
