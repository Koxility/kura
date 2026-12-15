import { expect, test } from "bun:test";
import { coverage, seasonLoader } from "../src/season";

const episodes = [1, 2, 4].map((number) => ({ season: 1, number, title: "", languages: [] }));

test("an unlisted file cannot fill an actual gap, even if the counts agree", () => {
  const have = new Set(["1:1", "1:2", "1:3", "0:4"]);
  expect(coverage(1, episodes, have)).toEqual({ complete: false, downloaded: 2, missing: ["1:4"] });
  expect(coverage(0, episodes, have).missing).toEqual(["0:1", "0:2"]);
  have.add("1:4");
  expect(coverage(1, episodes, have).complete).toBe(true);
});

test("empty lists are not complete and duplicate rows don't create duplicate selections", () => {
  expect(coverage(1, [], new Set()).complete).toBe(false);
  expect(coverage(1, [...episodes, ...episodes], new Set()).missing).toEqual(["1:1", "1:2", "1:4"]);
});

test("bounded season reads release their slot on failure and skip cancelled work", async () => {
  const load = seasonLoader(2);
  const controller = new AbortController();
  const skip = new AbortController();
  let active = 0,
    peak = 0;
  const read: number[] = [];
  const all = [1, 2, 3, 4, 5].map((n) =>
    load(n === 3 ? skip.signal : controller.signal, async () => {
      read.push(n);
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      if (n === 1) throw new Error("offline");
      return episodes;
    }),
  );
  skip.abort();
  const results = await Promise.allSettled(all);
  expect(results.filter((result) => result.status === "rejected")).toHaveLength(2);
  expect(peak).toBe(2);
  expect(read).toEqual([1, 2, 4, 5]);
});
