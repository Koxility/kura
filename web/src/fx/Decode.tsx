import { type ElementType, useEffect, useRef, useState } from "react";
import { prefersReducedMotion, randomChar } from "./noise";
import styles from "./fx.module.css";

/**
 * Text that decodes out of random characters, left to right, whenever it changes or `replay`
 * changes. Screen readers read the final text at once; the flicker is hidden from them.
 */
export function Decode({
  text,
  as: Tag = "span",
  className,
  duration = 700,
  replay,
}: {
  text: string;
  as?: ElementType;
  className?: string;
  /** For the whole text, in milliseconds. */
  duration?: number;
  replay?: unknown;
}) {
  const [shown, setShown] = useState(text);
  const frame = useRef(0);

  useEffect(() => {
    if (prefersReducedMotion() || !text) {
      setShown(text);
      return;
    }
    const start = performance.now();
    const step = (now: number) => {
      const done = Math.min(1, (now - start) / duration);
      // Each letter settles a little after the one before it, with a short scramble first.
      const settled = Math.floor(done * text.length * 1.15 - text.length * 0.15);
      let next = "";
      for (let i = 0; i < text.length; i++) {
        const char = text[i];
        if (i < settled || char === " ") next += char;
        else if (i < settled + 8) next += randomChar();
        else next += char === " " ? " " : " ";
      }
      setShown(next);
      if (done < 1) frame.current = requestAnimationFrame(step);
      else setShown(text);
    };
    frame.current = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame.current);
  }, [text, duration, replay]);

  return (
    <Tag className={className}>
      <span className={styles.srOnly}>{text}</span>
      <span aria-hidden="true">{shown}</span>
    </Tag>
  );
}

const SPIN = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";

/** A braille spinner and what is loading, for anything that takes a moment. */
export function Spinner({ label = "Loading", className }: { label?: string; className?: string }) {
  const [index, setIndex] = useState(0);
  useEffect(() => {
    if (prefersReducedMotion()) return;
    const timer = setInterval(() => setIndex((i) => (i + 1) % SPIN.length), 80);
    return () => clearInterval(timer);
  }, []);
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
