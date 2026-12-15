import { useQuery } from "@tanstack/react-query";
import { lazy, Suspense, useEffect, useRef } from "react";
import { accountQuery, songsQuery, statusQuery } from "./api";

// A missing optional background after an update must not interrupt navigation.
const Background = lazy(() => import("./Background").catch(() => ({ default: () => null })));

/** The user's theme: the looping song and the ASCII background. */
export function ThemeEffects() {
  const account = useQuery(accountQuery);
  const songs = useQuery({ ...songsQuery, enabled: Boolean(account.data?.theme?.music) });
  const status = useQuery(statusQuery);
  const theme = account.data?.theme;
  const list = songs.data ?? [];
  const song = list.find((known) => known.id === theme?.song) ?? list[0];
  return (
    <>
      {theme?.music && song && <Music id={song.id} volume={theme.volume} />}
      {theme?.ascii && (
        <Suspense fallback={null}>
          <Background piece={theme.ascii_piece} look={status.data?.backdrop ?? "glass"} />
        </Suspense>
      )}
    </>
  );
}

/**
 * Plays a song on a loop while mounted. Browsers refuse sound before the person has clicked
 * or typed on the page, so a refused start waits for the first click or key. The volume
 * changes without starting the song again.
 */
function Music({ id, volume }: { id: string; volume: number }) {
  const audio = useRef<HTMLAudioElement | null>(null);
  useEffect(() => {
    const song = new Audio(`/api/v1/theme/songs/${encodeURIComponent(id)}`);
    song.loop = true;
    audio.current = song;
    const events = ["pointerdown", "keydown"] as const;
    const start = () => {
      song.play().then(
        () => events.forEach((name) => window.removeEventListener(name, start)),
        () => {},
      );
    };
    song.play().catch(() => events.forEach((name) => window.addEventListener(name, start)));
    return () => {
      events.forEach((name) => window.removeEventListener(name, start));
      song.pause();
      song.removeAttribute("src");
      song.load();
      audio.current = null;
    };
  }, [id]);
  useEffect(() => {
    if (audio.current) audio.current.volume = Math.min(1, Math.max(0, volume / 100));
  }, [volume, id]);
  return null;
}
