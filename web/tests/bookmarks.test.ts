import { test, expect } from "bun:test";
import { readSaved, toggleSaved } from "../src/bookmarks";
import type { SeriesSummary } from "../src/api";

const anime: SeriesSummary = {
  site: "aniworld",
  slug: "example",
  title: "Example",
  cover_url: null,
};

test("saved items belong to a site and keep only stable display data", () => {
  const other: SeriesSummary = { ...anime, site: "serienstream" };
  const both = toggleSaved(
    toggleSaved([], { ...anime, downloaded: true, aliases: ["Old"] }),
    other,
  );
  expect(both).toEqual([other, anime]);
  expect(toggleSaved(both, anime)).toEqual([other]);
});

test("saved titles tolerate unavailable storage, invalid JSON and partial corruption", () => {
  expect(
    readSaved("a", {
      getItem: () => {
        throw new Error();
      },
    }),
  ).toEqual([]);
  expect(readSaved("a", { getItem: () => "{broken" })).toEqual([]);
  expect(
    readSaved("a", { getItem: () => JSON.stringify([null, anime, { ...anime, site: "unknown" }]) }),
  ).toEqual([anime]);
});
