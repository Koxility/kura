import { type ElementType, useEffect, useRef, useState } from "react";
import { prefersReducedMotion } from "./noise";
import { useAscii } from "./scene";
import styles from "./fx.module.css";

/** Calm stand-ins for a letter still settling: lowercase, a few marks, nothing loud. */
const SOFT = "abcdefghijkmnopqrstuvwxyz-_/:.";

/**
 * Text that writes itself in, left to right, whenever it changes or `replay` changes: the
 * letters already there, two soft stand-ins at the front that change a few times a second, and
 * the rest held in place but not yet visible, so nothing around it moves. Screen readers read
 * the final text at once; the stand-ins are hidden from them.
 */
export function Decode({
  text,
  as: Tag = "span",
  className,
  duration,
  replay,
}: {
  text: string;
  as?: ElementType;
  className?: string;
  /** For the whole text, in milliseconds; by default it grows with the length, within 0.6–1.4 s. */
  duration?: number;
  replay?: unknown;
}) {
  const [at, setAt] = useState(text.length);
  const [noise, setNoise] = useState("");
  const frame = useRef(0);
  const ascii = useAscii();

  useEffect(() => {
    if (prefersReducedMotion() || !text || !ascii) {
      setAt(text.length);
      return;
    }
    const total = duration ?? Math.min(1400, Math.max(600, 450 + text.length * 45));
    const start = performance.now();
    let last = -1;
    setAt(0);
    const step = (now: number) => {
      const done = Math.min(1, (now - start) / total);
      // Eased, so it starts briskly and settles gently.
      const eased = 1 - (1 - done) ** 2;
      setAt(Math.floor(eased * text.length));
      // The stand-ins change about fifteen times a second, not every frame.
      const tick = Math.floor((now - start) / 66);
      if (tick !== last) {
        last = tick;
        setNoise(SOFT[Math.floor(Math.random() * SOFT.length)] + SOFT[Math.floor(Math.random() * SOFT.length)]);
      }
      if (done < 1) frame.current = requestAnimationFrame(step);
      else setAt(text.length);
    };
    frame.current = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame.current);
  }, [text, duration, replay, ascii]);

  const settled = text.slice(0, at);
  const front = [...text.slice(at, at + 2)];
  return (
    <Tag className={className}>
      <span className={styles.srOnly}>{text}</span>
      {/* Every real letter is always in place, so the text wraps as it will in the end and
          nothing around it moves; the stand-ins are drawn over their letters. */}
      <span aria-hidden="true">
        {settled}
        {front.map((char, i) => (
          <span key={i} className={styles.settling} data-glyph={char === " " ? " " : (noise[i] ?? char)}>
            {char}
          </span>
        ))}
        {at + 2 < text.length && <span className={styles.waiting}>{text.slice(at + 2)}</span>}
      </span>
    </Tag>
  );
}

const SPIN = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";

/** A braille spinner and what is loading, for anything that takes a moment. */
export function Spinner({ label = "Loading", className }: { label?: string; className?: string }) {
  const [index, setIndex] = useState(0);
  const ascii = useAscii();
  useEffect(() => {
    if (prefersReducedMotion() || !ascii) return;
    const timer = setInterval(() => setIndex((i) => (i + 1) % SPIN.length), 80);
    return () => clearInterval(timer);
  }, [ascii]);
  if (!ascii)
    return (
      <p className={className ? `${styles.spinner} ${className}` : styles.spinner} role="status">
        {label}…
      </p>
    );
  return (
    <p className={className ? `${styles.spinner} ${className}` : styles.spinner} role="status">
      <span className={styles.spin} aria-hidden="true">
        {SPIN[index]}
      </span>
      {label}
      <span className={styles.dots} aria-hidden="true" />
    </p>
  );
}

const EIGHTHS = " ▏▎▍▌▋▊▉";

/** Progress drawn in block characters, to the eighth of a cell: `██████▋░░░░`. */
export function AsciiBar({ value, cells = 22 }: { value: number; cells?: number }) {
  const ascii = useAscii();
  if (!ascii) return null;
  const exact = Math.max(0, Math.min(1, value)) * cells;
  const full = Math.floor(exact);
  const part = EIGHTHS[Math.floor((exact - full) * 8)].trim();
  const rest = Math.max(0, cells - full - (part ? 1 : 0));
  return (
    <span className={styles.bar} aria-hidden="true">
      <span className={styles.barDone}>{"█".repeat(full) + part}</span>
      <span className={styles.barLeft}>{"░".repeat(rest)}</span>
    </span>
  );
}
