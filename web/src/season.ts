import type { Episode } from "./api";

/** Files no longer listed by the site must not fill a gap in its current numbering. */
export function coverage(season: number, episodes: Episode[], have: ReadonlySet<string>) {
  const keys = new Set(episodes.map((episode) => `${season}:${episode.number}`));
  const missing = [...keys].filter((key) => !have.has(key));
  return {
    missing,
    downloaded: keys.size - missing.length,
    complete: keys.size > 0 && missing.length === 0,
  };
}

/** A slot passes directly to the next season, including after a failed request.
 * Queries cancelled while waiting never reach the network. */
export function seasonLoader(limit = 4) {
  let available = limit;
  const waiting: Array<() => void> = [];
  return async (signal: AbortSignal, read: () => Promise<Episode[]>) => {
    if (available > 0) available--;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      signal.throwIfAborted();
      return await read();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else available++;
    }
  };
}
