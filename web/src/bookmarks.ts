import type { SeriesSummary } from "./api";

export function readSaved(key: string, storage?: Pick<Storage, "getItem">): SeriesSummary[] {
  try {
    const data: unknown = JSON.parse((storage ?? localStorage).getItem(key) ?? "[]");
    if (Array.isArray(data))
      return data.filter(
        (item) =>
          item &&
          ["aniworld", "serienstream"].includes(item.site) &&
          typeof item.slug === "string" &&
          typeof item.title === "string" &&
          (item.cover_url === null || typeof item.cover_url === "string"),
      );
  } catch {
    /* Storage can be blocked in private windows. */
  }
  return [];
}

// Keep only display data. Download status and aliases change independently.
export function toggleSaved(
  items: SeriesSummary[],
  { site, slug, title, cover_url }: SeriesSummary,
): SeriesSummary[] {
  const rest = items.filter((item) => item.site !== site || item.slug !== slug);
  return rest.length === items.length ? [{ site, slug, title, cover_url }, ...items] : rest;
}
