import { useEffect, useRef } from "react";
import { KURA_GLYPH } from "./glyph";
import { fbm, noise, prefersReducedMotion, randomChar } from "./noise";
import styles from "./fx.module.css";

/** Light to dense: the ink of the kanji picks from the end, the drifting dust from the start. */
const RAMP = " .:-=+*x#%&@$";
const DUST = " .·:;+";
const FPS = 30;

interface Cell {
  /** How much of the kanji covers the cell, 0..1. */
  ink: number;
  /** Near an edge of the kanji: drawn brighter, like a stroke caught in light. */
  edge: number;
}

/**
 * Kura's signature: the kanji 蔵 ("storehouse") drawn in drifting ASCII. It decodes out of
 * noise when it appears, reacts to the pointer with a lens that rewrites the characters it
 * passes, and a scan line sweeps through it now and then. `pulse` replays the decode, e.g.
 * when the site switches. Still, one frame, when reduced motion is asked for.
 */
export function AsciiField({
  className,
  pulse,
  align = "center",
  size = 12,
}: {
  className?: string;
  pulse?: unknown;
  /** Where the kanji sits in the field. */
  align?: "center" | "right";
  /** Font size of a character, in CSS pixels. */
  size?: number;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const replay = useRef<() => void>(() => {});

  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (!element || !context) return;
    const still = prefersReducedMotion();
    const glyph = new Path2D(KURA_GLYPH);
    const style = getComputedStyle(element);
    const ink = style.getPropertyValue("--fx-ink").trim() || "#f3f3f6";
    const accent = style.getPropertyValue("--fx-accent").trim() || "#a898ff";
    const accent2 = style.getPropertyValue("--fx-accent-2").trim() || "#7fe3ff";
    const font = `500 ${size}px ${style.getPropertyValue("--font-mono") || "monospace"}`;

    let cols = 0;
    let rows = 0;
    let cellW = 0;
    let cellH = 0;
    let cells: Cell[] = [];
    let chars: string[] = [];
    let born = performance.now();
    let pointer = { x: -999, y: -999, power: 0 };
    let frame = 0;
    let last = 0;
    let visible = true;

    function layout() {
      if (!element || !context) return;
      const { width, height } = element.getBoundingClientRect();
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      element.width = Math.round(width * ratio);
      element.height = Math.round(height * ratio);
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.font = font;
      cellW = context.measureText("M").width || size * 0.6;
      cellH = size * 1.18;
      cols = Math.ceil(width / cellW);
      rows = Math.ceil(height / cellH);

      // The kanji, drawn once into a small mask of one pixel per cell, squeezed by the
      // cell's shape so it looks right once drawn in characters.
      const mask = document.createElement("canvas");
      mask.width = cols * 2;
      mask.height = rows * 2;
      const draw = mask.getContext("2d", { willReadFrequently: true });
      if (!draw) return;
      // As tall as fits, and never wider than the field.
      const glyphRows = Math.min(rows * 0.88, (cols * 0.84 * cellW) / cellH);
      const scale = (glyphRows * 2) / 960;
      const glyphCols = (glyphRows * cellH) / cellW;
      const left = align === "right" ? cols - glyphCols * 1.12 : (cols - glyphCols) / 2;
      const bottom = (rows + glyphRows) / 2;
      draw.setTransform(
        (scale * cellH) / cellW,
        0,
        0,
        -scale,
        left * 2 - 26 * ((scale * cellH) / cellW),
        bottom * 2 - 99 * scale,
      );
      draw.fillStyle = "#fff";
      draw.fill(glyph);
      const pixels = draw.getImageData(0, 0, mask.width, mask.height).data;
      const at = (x: number, y: number) =>
        x < 0 || y < 0 || x >= mask.width || y >= mask.height
          ? 0
          : pixels[(y * mask.width + x) * 4 + 3] / 255;
      cells = [];
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          const px = x * 2;
          const py = y * 2;
          const value = (at(px, py) + at(px + 1, py) + at(px, py + 1) + at(px + 1, py + 1)) / 4;
          const around = (at(px - 2, py) + at(px + 3, py) + at(px, py - 2) + at(px, py + 3)) / 4;
          cells.push({ ink: value, edge: value > 0.2 && around < 0.75 ? 1 : 0 });
        }
      }
      chars = cells.map(() => randomChar());
    }

    function render(now: number) {
      if (!element || !context) return;
      const width = element.width;
      const height = element.height;
      const ratio = width / element.getBoundingClientRect().width || 1;
      context.clearRect(0, 0, width / ratio, height / ratio);
      context.font = font;
      context.textBaseline = "top";
      const t = (now - born) / 1000;
      const time = still ? 0 : now / 1000;
      // The decode sweeps from left to right in about a second and a half.
      const reveal = still ? 99 : t * 1.25;
      // The scan line passes every eight seconds.
      const scan = still ? -99 : ((time % 8) / 8) * (rows + 30) - 15;
      pointer.power += ((pointer.x > -900 ? 1 : 0) - pointer.power) * 0.08;

      // Grouped by colour, so the canvas changes its fill as rarely as possible.
      const groups = new Map<string, number[]>();
      const add = (fill: string, index: number) => {
        const list = groups.get(fill);
        if (list) list.push(index);
        else groups.set(fill, [index]);
      };

      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          const index = y * cols + x;
          const cell = cells[index];
          const drift = fbm(x * 0.06 + time * 0.18, y * 0.13 - time * 0.07);
          const dx = (x - pointer.x) * (cellW / cellH);
          const dy = y - pointer.y;
          const lens = pointer.power * Math.exp(-(dx * dx + dy * dy) / 42);
          const band = Math.max(0, 1 - Math.abs(y - scan) / 2.2);
          const progress = reveal - (x / cols) * 1.1 - noise(x * 0.3, y * 0.3) * 0.35;

          if (progress < 0) {
            // Not decoded yet: a sparse flicker hints at what is coming.
            if (cell.ink > 0.3 && Math.random() < 0.5) {
              chars[index] = randomChar();
              add(`${accent}55`, index);
            }
            continue;
          }
          const settling = progress < 0.25;

          if (cell.ink > 0.05) {
            const level = Math.min(
              1,
              0.45 + cell.ink * (0.3 + drift * 0.35) + cell.edge * 0.25 + band * 0.3 + lens * 0.4,
            );
            if (settling || lens > 0.35 || (band > 0.4 && Math.random() < 0.35)) {
              chars[index] = randomChar();
            } else if (Math.random() < 0.004) {
              chars[index] = randomChar();
            } else {
              chars[index] = RAMP[Math.max(1, Math.floor(level * (RAMP.length - 1)))];
            }
            if (lens > 0.25 || settling) add(lens > 0.55 ? accent2 : accent, index);
            else if (cell.edge || band > 0.3) add(ink, index);
            else add(`${ink}${level > 0.7 ? "c8" : "8a"}`, index);
          } else {
            // The dust around the kanji: sparse, drifting, brighter under the lens.
            const dust = drift - 0.46 + lens * 0.55 + band * 0.25;
            if (dust <= 0.02) continue;
            chars[index] =
              lens > 0.3 && Math.random() < 0.5
                ? randomChar()
                : DUST[Math.min(DUST.length - 1, Math.floor(dust * 2.4 * DUST.length))];
            if (chars[index] === " ") continue;
            add(lens > 0.3 ? `${accent}cc` : band > 0.3 ? `${accent}88` : `${accent}3a`, index);
          }
        }
      }
      for (const [fill, list] of groups) {
        context.fillStyle = fill;
        for (const index of list) {
          const x = index % cols;
          const y = (index - x) / cols;
          context.fillText(chars[index], x * cellW, y * cellH);
        }
      }
    }

    function loop(now: number) {
      frame = requestAnimationFrame(loop);
      if (!visible || now - last < 1000 / FPS) return;
      last = now;
      render(now);
    }

    function onPointer(event: PointerEvent) {
      if (!element) return;
      const box = element.getBoundingClientRect();
      const x = (event.clientX - box.left) / cellW;
      const y = (event.clientY - box.top) / cellH;
      const inside = x > -6 && y > -6 && x < cols + 6 && y < rows + 6;
      pointer = { ...pointer, x: inside ? x : -999, y: inside ? y : -999 };
    }

    let ready = false;
    const start = () => {
      layout();
      born = performance.now();
      ready = true;
      if (still) render(born);
      else frame = requestAnimationFrame(loop);
    };
    // The canvas draws text in Geist Mono, so it waits for the font.
    document.fonts.load(font).then(start, start);

    const resize = new ResizeObserver(() => {
      if (!ready) return;
      layout();
      if (still) render(performance.now());
    });
    resize.observe(element);
    const seen = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting && !document.hidden;
    });
    seen.observe(element);
    const onVisibility = () => {
      visible = !document.hidden;
    };
    document.addEventListener("visibilitychange", onVisibility);
    if (!still) window.addEventListener("pointermove", onPointer, { passive: true });
    replay.current = () => {
      if (!still) born = performance.now();
    };
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      seen.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pointermove", onPointer);
    };
  }, [align, size]);

  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    replay.current();
  }, [pulse]);

  return (
    <canvas
      ref={canvas}
      className={className ? `${styles.field} ${className}` : styles.field}
      aria-hidden="true"
    />
  );
}
