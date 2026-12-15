import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { Bookmark, BookmarkCheck } from "lucide-react";
import type { SeriesSummary } from "./api";
import ui from "./ui.module.css";
import styles from "./pages/SeriesGrid.module.css";

import { readSaved, toggleSaved } from "./bookmarks";
const SavedContext = createContext<{
  items: SeriesSummary[];
  toggle: (item: SeriesSummary) => void;
} | null>(null);
export function useSaved() {
  return useContext(SavedContext)!;
}

export function SavedProvider({ userId, children }: { userId: number; children: ReactNode }) {
  const key = "kura.saved." + userId;
  const [items, setItems] = useState(() => readSaved(key));
  const [temporary, setTemporary] = useState(false);
  useEffect(() => {
    function sync(e: StorageEvent) {
      if (e.key === key || !e.key) setItems(readSaved(key));
    }
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [key]);
  function toggle(item: SeriesSummary) {
    const next = toggleSaved(items, item);
    setItems(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
      setTemporary(false);
    } catch {
      setTemporary(true);
    }
  }
  return (
    <SavedContext.Provider value={{ items, toggle }}>
      {temporary && (
        <p role="alert" className={ui.error}>
          Browser storage unavailable. Changes last only until reload.
        </p>
      )}
      {children}
    </SavedContext.Provider>
  );
}
export function SaveButton({ item, compact = false }: { item: SeriesSummary; compact?: boolean }) {
  const { items, toggle } = useSaved();
  const saved = items.some((s) => s.site === item.site && s.slug === item.slug);
  const Icon = saved ? BookmarkCheck : Bookmark;
  const label = saved ? "Remove " + item.title + " from saved" : "Save " + item.title;
  return (
    <button
      type="button"
      className={compact ? styles.save : ui.button}
      aria-pressed={saved}
      aria-label={label}
      title={label}
      onClick={() => toggle(item)}
    >
      <Icon size={18} />
      {!compact && (saved ? "Saved" : "Save")}
    </button>
  );
}
