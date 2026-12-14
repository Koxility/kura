import type { SeriesSummary } from "./api";

/** One series of a site's full list, its names prepared once for matching. */
export interface Entry {
  series: SeriesSummary;
  /** The title, folded by `fold`, with a space in front so word starts are `" " + word`. */
  title: string;
  /** Each other name, folded the same way. */
  aliases: string[];
}

/** A suggestion: the series and, when only another name matched, that name. */
export interface Suggestion {
  series: SeriesSummary;
  alias?: string;
}

/** Lowercase letters and digits with single spaces: accents, case and punctuation aside, so
 * "Frieren – Nach dem Ende" is found by "frieren nach". */
export function fold(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/ß/g, "ss")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Prepares a full list once; matching then only compares strings. */
export function prepare(list: SeriesSummary[]): Entry[] {
  return list.map((series) => ({
    series,
    title: ` ${fold(series.title)}`,
    aliases: (series.aliases ?? []).map((alias) => ` ${fold(alias)}`),
  }));
}

/** How well one name matches, lower is better; undefined when it does not. */
function rank(name: string, query: string, words: string[]): number | undefined {
  if (name === ` ${query}`) return 0;
  if (name.startsWith(` ${query}`)) return 1;
  if (name.includes(` ${query}`)) return 2;
  // Every word somewhere, as typed out of order or cut short: "road lant".
  if (words.every((word) => name.includes(word))) {
    return words.every((word) => name.includes(` ${word}`)) ? 3 : 4;
  }
  return undefined;
}

/** The best `limit` series for what was typed, best first: the title before other names,
 * then a whole match before a start before a word start before anywhere, then shorter titles. */
export function suggest(entries: Entry[], typed: string, limit: number): Suggestion[] {
  const query = fold(typed);
  if (query === "") return [];
  const words = query.split(" ");
  const found: { score: number; suggestion: Suggestion; length: number }[] = [];
  for (const entry of entries) {
    let score = rank(entry.title, query, words);
    let alias: string | undefined;
    if (score === undefined || score > 0) {
      // Another name may match better, as a Japanese title typed in full.
      entry.aliases.forEach((name, index) => {
        const other = rank(name, query, words);
        // A little behind the title at the same level, so the title wins ties.
        if (other !== undefined && (score === undefined || other + 0.5 < score)) {
          score = other + 0.5;
          alias = entry.series.aliases?.[index];
        }
      });
    }
    if (score !== undefined) {
      found.push({ score, suggestion: { series: entry.series, alias }, length: entry.title.length });
    }
  }
  found.sort((a, b) => a.score - b.score || a.length - b.length);
  return found.slice(0, limit).map(({ suggestion }) => suggestion);
}

/** `text` split around the first place `typed` shows in it, case aside, for highlighting. */
export function highlight(text: string, typed: string): [string, string, string] {
  const needle = typed.trim().toLowerCase();
  const at = needle === "" ? -1 : text.toLowerCase().indexOf(needle);
  if (at < 0) {
    // Only the first word, when the words were typed apart or out of order.
    const first = needle.split(/\s+/)[0] ?? "";
    const part = first === "" ? -1 : text.toLowerCase().indexOf(first);
    if (part < 0) return [text, "", ""];
    return [text.slice(0, part), text.slice(part, part + first.length), text.slice(part + first.length)];
  }
  return [text.slice(0, at), text.slice(at, at + needle.length), text.slice(at + needle.length)];
}
