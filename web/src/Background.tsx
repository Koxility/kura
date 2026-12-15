import { load, mount, type Piece } from "ascii.rest";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import type { Backdrop } from "./api";
import { isPieceName } from "./pieces";
import styles from "./ThemeEffects.module.css";

/** A faint animated scene behind the pages. Coloured pieces keep their colours, washed out;
 *  plain ones are drawn in the faintest text colour. How text stays readable over it is the
 *  admin's choice for everyone: frosted glass over the whole window, or a halo around text. */
export default function Background({ piece: name, look }: { piece: string; look: Backdrop }) {
  const [piece, setPiece] = useState<Piece | null>(null);
  const art = useRef<HTMLElement | null>(null);
  useEffect(() => {
    setPiece(null);
    if (!isPieceName(name)) return;
    let live = true;
    load[name]().then(
      (module) => live && setPiece(module as unknown as Piece),
      () => live && setPiece(null),
    );
    return () => {
      live = false;
    };
  }, [name]);
  // The look's rules hang off the root element (base.css, tokens.css).
  useEffect(() => {
    document.documentElement.dataset.backdrop = look;
    return () => {
      delete document.documentElement.dataset.backdrop;
    };
  }, [look]);
  const coloured = Boolean(piece?.meta.palette);
  useEffect(() => {
    if (!piece || !art.current) return;
    return mount(art.current, piece);
  }, [piece, coloured]);
  if (!piece) return null;
  const { cols, rows } = piece.meta;
  return (
    <>
      <div
        className={coloured ? `${styles.background} ${styles.coloured}` : styles.background}
        aria-hidden="true"
        style={{ "--cols": cols, "--rows": rows } as CSSProperties}
      >
        {coloured ? (
          <canvas ref={(element) => { art.current = element; }} className={styles.canvas} />
        ) : (
          <pre ref={(element) => { art.current = element; }} className={styles.art} />
        )}
      </div>
      {look === "glass" && <div className={styles.glass} aria-hidden="true" />}
    </>
  );
}
