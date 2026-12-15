import { useEffect, useRef } from "react";
import { KURA_GLYPH } from "./glyph";
import { fbm, noise, prefersReducedMotion, randomChar } from "./noise";
import styles from "./fx.module.css";

/** Light to dense: the kanji's ink picks from the end, the drifting dust from the start. */
const RAMP = " .:-=+*x#%&@$";
const DUST = " .·:;+";
const FPS = 30;
const SIZE = 10;

/** Where a kanji is drawn: an element on the page, followed as it scrolls and resizes. */
interface Anchor {
  element: HTMLElement;
  /** When its decode began; set again to play it once more. */
  born: number;
  mask?: { width: number; height: number; cols: number; rows: number; ink: Float32Array; edge: Uint8Array };
  chars: string[];
}

const anchors = new Set<Anchor>();

/** What the lens wraps itself around: things to click, and rows marked with data-lens. */
const TARGETS = "[data-lens], a[href], button, summary, label, input, select, textarea, [role=option]";
/** Where the backdrop cannot show, so the lens stays a dot there. */
const COVERED = "header, dialog, [data-lens-ignore]";

/** The element under a point the lens should wrap, if any. Parts marked data-lens-skip hand
 *  over to what holds them, e.g. a title button to its whole row. */
function targetAt(x: number, y: number): HTMLElement | null {
  const hit = document.elementFromPoint(x, y);
  if (!(hit instanceof HTMLElement) || hit.closest(COVERED)) return null;
  let found = hit.closest<HTMLElement>(TARGETS);
  while (found?.hasAttribute("data-lens-skip")) {
    found = found.parentElement?.closest<HTMLElement>(TARGETS) ?? null;
  }
  if (!found || (found as HTMLButtonElement).disabled) return null;
  const box = found.getBoundingClientRect();
  // A whole page section is no target.
  if (box.width * box.height > window.innerWidth * window.innerHeight * 0.4) return null;
  return found;
}

/** Marks the box the kanji 蔵 is drawn into, by the backdrop. `pulse` plays its decode again. */
export function KanjiAnchor({ className, pulse }: { className?: string; pulse?: unknown }) {
  const element = useRef<HTMLDivElement>(null);
  const anchor = useRef<Anchor | null>(null);
  useEffect(() => {
    if (!element.current) return;
    const entry: Anchor = { element: element.current, born: performance.now(), chars: [] };
    anchor.current = entry;
    anchors.add(entry);
    return () => {
      anchors.delete(entry);
    };
  }, []);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (anchor.current) anchor.current.born = performance.now();
  }, [pulse]);
  return <div ref={element} className={className} aria-hidden="true" />;
}

/**
 * Kura's backdrop over the whole window: faint ASCII dust drifting everywhere, the kanji 蔵
 * wherever a KanjiAnchor sits, a small lens around the pointer that brightens and rewrites
 * the characters it passes, and now and then a scan line. Behind everything, never in the
 * way. `dust` off leaves only the kanji, e.g. when the person's own theme draws a background.
 * Still, redrawn only on scroll and resize, when reduced motion is asked for.
 */
export function AsciiBackdrop({ dust = true }: { dust?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const withDust = useRef(dust);
  withDust.current = dust;
  // While the lens lights up what the pointer is over, hover fills step aside (tokens.css).
  useEffect(() => {
    const on = dust && !prefersReducedMotion() && window.matchMedia("(hover: hover)").matches;
    document.documentElement.toggleAttribute("data-lens", on);
    return () => document.documentElement.removeAttribute("data-lens");
  }, [dust]);

  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (!element || !context) return;
    const still = prefersReducedMotion();
    const glyph = new Path2D(KURA_GLYPH);
    const style = getComputedStyle(element);
    const ink = style.getPropertyValue("--fx-ink").trim() || "#f3f3f6";
    const accent = style.getPropertyValue("--fx-accent").trim() || "#8b7cff";
    const accent2 = style.getPropertyValue("--fx-accent-2").trim() || "#7fe3ff";
    const font = `500 ${SIZE}px ${style.getPropertyValue("--font-mono") || "monospace"}`;

    let width = 0;
    let height = 0;
    let cellW = SIZE * 0.6;
    const cellH = SIZE * 1.18;
    let cols = 0;
    let rows = 0;
    let dustChars: string[] = [];
    let pointer = { x: -9999, y: -9999 };
    let lensPower = 0;
    // The lens is a soft rounded box: a small one around the pointer (the dot), or one the
    // size of what the pointer is over. It eases from the box it had to the one it wants,
    // over a fixed time, so a change never jumps.
    let target: HTMLElement | null = null;
    const DOT = 0;
    let shape = { x: 0, y: 0, w: DOT, h: DOT };
    let from = shape;
    let changed = 0;
    let frame = 0;
    let last = 0;
    let visible = !document.hidden;

    function layout() {
      if (!element || !context) return;
      width = window.innerWidth;
      height = window.innerHeight;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      element.width = Math.round(width * ratio);
      element.height = Math.round(height * ratio);
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.font = font;
      cellW = context.measureText("M").width || SIZE * 0.6;
      cols = Math.ceil(width / cellW);
      rows = Math.ceil(height / cellH);
      dustChars = new Array(cols * rows).fill(" ");
      for (const anchor of anchors) anchor.mask = undefined;
    }

    /** The kanji, fitted into an anchor's box, as ink per character cell. */
    function maskFor(anchor: Anchor, boxW: number, boxH: number) {
      const m = anchor.mask;
      if (m && Math.abs(m.width - boxW) < 1 && Math.abs(m.height - boxH) < 1) return m;
      const mc = Math.max(1, Math.floor(boxW / cellW));
      const mr = Math.max(1, Math.floor(boxH / cellH));
      const draw = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
      if (!draw) return undefined;
      draw.canvas.width = mc * 2;
      draw.canvas.height = mr * 2;
      const glyphRows = Math.min(mr * 0.9, (mc * 0.9 * cellW) / cellH);
      const scale = (glyphRows * 2) / 960;
      const glyphCols = (glyphRows * cellH) / cellW;
      const left = (mc - glyphCols) / 2;
      const bottom = (mr + glyphRows) / 2;
      const sx = (scale * cellH) / cellW;
      draw.setTransform(sx, 0, 0, -scale, left * 2 - 26 * sx, bottom * 2 - 99 * scale);
      draw.fillStyle = "#fff";
      draw.fill(glyph);
      const pixels = draw.getImageData(0, 0, mc * 2, mr * 2).data;
      const at = (x: number, y: number) =>
        x < 0 || y < 0 || x >= mc * 2 || y >= mr * 2 ? 0 : pixels[(y * mc * 2 + x) * 4 + 3] / 255;
      const inkGrid = new Float32Array(mc * mr);
      const edge = new Uint8Array(mc * mr);
      for (let y = 0; y < mr; y++) {
        for (let x = 0; x < mc; x++) {
          const px = x * 2;
          const py = y * 2;
          const value = (at(px, py) + at(px + 1, py) + at(px, py + 1) + at(px + 1, py + 1)) / 4;
          const around = (at(px - 2, py) + at(px + 3, py) + at(px, py - 2) + at(px, py + 3)) / 4;
          inkGrid[y * mc + x] = value;
          edge[y * mc + x] = value > 0.2 && around < 0.75 ? 1 : 0;
        }
      }
      anchor.chars = Array.from({ length: mc * mr }, () => randomChar());
      anchor.mask = { width: boxW, height: boxH, cols: mc, rows: mr, ink: inkGrid, edge };
      return anchor.mask;
    }

    /** Where the lens wants to be: the target's box, or the dot at the pointer. */
    function goal() {
      if (target) {
        // The plate reaches this far past the target (base.css, --lit-spread).
        const r = target.getBoundingClientRect();
        return { x: r.left - 6, y: r.top - 6, w: r.width + 12, h: r.height + 12 };
      }
      return { x: pointer.x, y: pointer.y, w: DOT, h: DOT };
    }

    /** Picks the target under the pointer and moves the lens towards it. Once a frame. */
    function updateLens(now: number) {
      lensPower += ((pointer.x > -9000 ? 1 : 0) - lensPower) * 0.12;
      const next = pointer.x > -9000 ? targetAt(pointer.x, pointer.y) : null;
      if (next !== target) {
        target?.removeAttribute("data-lit");
        target = next;
        from = shape;
        changed = now;
        // The target lights up itself (base.css): on a plate of its own if it has no
        // background, else with a ring. The plate covers the backdrop, so its text stays clear.
        if (target && withDust.current) {
          const fill = getComputedStyle(target).backgroundColor;
          const clear = fill === "transparent" || /rgba\(.*,\s*0\)$/.test(fill);
          const field = target.matches("input, select, textarea");
          target.setAttribute("data-lit", clear && !field ? "plate" : "ring");
        }
      }
      // Grows into a box in 0.42 s, back to the dot in 0.3 s, eased out.
      const t = Math.min(1, (now - changed) / (target ? 420 : 300));
      const k = 1 - (1 - t) ** 3;
      const to = goal();
      shape = {
        x: from.x + (to.x - from.x) * k,
        y: from.y + (to.y - from.y) * k,
        w: from.w + (to.w - from.w) * k,
        h: from.h + (to.h - from.h) * k,
      };
    }

    /** How much the lens touches a point, 0 to 1. Around the pointer: the dot, bright in the
     *  middle. Around a target: an aura just outside its plate, wild and flickering, never
     *  behind it, so nothing on the plate has to compete with it. Between the two it blends
     *  by the lens's size. */
    function lensAt(x: number, y: number, time: number) {
      if (lensPower < 0.01) return 0;
      const dx = Math.max(shape.x - x, 0, x - (shape.x + shape.w));
      const dy = Math.max(shape.y - y, 0, y - (shape.y + shape.h));
      const outside = Math.hypot(dx, dy);
      if (outside > 60) return 0;
      const wobble = noise(x * 0.06 + time * 1.4, y * 0.09 - time * 1.1) - 0.5;
      const dot = Math.exp(-((outside + wobble * 18) ** 2) / (2 * 18 * 18));
      const blend = Math.min(1, Math.min(shape.w, shape.h) / 40);
      if (blend === 0) return lensPower * dot;
      const flicker = fbm(x * 0.05 + time * 0.9, y * 0.08 - time * 0.7);
      const aura =
        outside > 0 ? Math.exp(-((outside - 4 + wobble * 6) ** 2) / (2 * 3.5 * 3.5)) * (0.55 + 0.45 * flicker) : 0;
      return lensPower * (dot * (1 - blend) + aura * blend);
    }

    function render(now: number) {
      if (!context) return;
      context.clearRect(0, 0, width, height);
      context.font = font;
      context.textBaseline = "top";
      const time = still ? 0 : now / 1000;
      // A soft scan line crosses the window every twelve seconds.
      const scan = still ? -999 : ((time % 12) / 12) * (height + 300) - 150;
      if (!still) updateLens(now);

      const groups = new Map<string, number[]>();
      const add = (fill: string, x: number, y: number, char: string) => {
        if (char === " ") return;
        const list = groups.get(fill);
        const entry = [x, y, char.charCodeAt(0)];
        if (list) list.push(...entry);
        else groups.set(fill, entry);
      };

      // The kanji boxes on screen, for the dust to leave room for their ink.
      const boxes: { anchor: Anchor; box: DOMRect; mask: NonNullable<Anchor["mask"]> }[] = [];
      for (const anchor of anchors) {
        const box = anchor.element.getBoundingClientRect();
        if (box.width < 20 || box.height < 20 || box.bottom < 0 || box.top > height) continue;
        const mask = maskFor(anchor, box.width, box.height);
        if (mask) boxes.push({ anchor, box, mask });
      }
      const inkAt = (px: number, py: number) => {
        for (const { box, mask } of boxes) {
          if (px < box.left || py < box.top || px >= box.right || py >= box.bottom) continue;
          const cx = Math.floor((px - box.left) / cellW);
          const cy = Math.floor((py - box.top) / cellH);
          if (cx < mask.cols && cy < mask.rows && mask.ink[cy * mask.cols + cx] > 0.05) return true;
        }
        return false;
      };

      if (withDust.current) {
        for (let y = 0; y < rows; y++) {
          const py = y * cellH;
          const band = Math.max(0, 1 - Math.abs(py - scan) / 30);
          for (let x = 0; x < cols; x++) {
            const px = x * cellW;
            const drift = fbm(x * 0.05 + time * 0.12, y * 0.11 - time * 0.05);
            const lens = lensAt(px + cellW / 2, py + cellH / 2, time);
            const level = drift - 0.52 + lens * 0.7 + band * 0.18;
            if (level <= 0.03 || inkAt(px + cellW / 2, py + cellH / 2)) continue;
            const index = y * cols + x;
            if (lens > 0.35) {
              if (Math.random() < 0.12) dustChars[index] = randomChar();
            } else {
              dustChars[index] = DUST[Math.min(DUST.length - 1, Math.floor(level * 2.2 * DUST.length))];
            }
            const fill =
              lens > 0.86
                ? `${accent2}d0`
                : lens > 0.55
                  ? `${accent}b0`
                  : lens > 0.25
                    ? `${accent}80`
                    : band > 0.3
                      ? `${accent}55`
                      : `${accent}2e`;
            add(fill, px, py, dustChars[index]);
          }
        }
      }

      for (const { anchor, box, mask } of boxes) {
        const t = (now - anchor.born) / 1000;
        // The kanji decodes from left to right in about two seconds.
        const reveal = still ? 99 : t * 0.9;
        for (let y = 0; y < mask.rows; y++) {
          const py = box.top + y * cellH;
          if (py < -cellH || py > height) continue;
          const band = Math.max(0, 1 - Math.abs(py - scan) / 30);
          for (let x = 0; x < mask.cols; x++) {
            const index = y * mask.cols + x;
            const cellInk = mask.ink[index];
            if (cellInk <= 0.05) continue;
            const px = box.left + x * cellW;
            const progress = reveal - (x / mask.cols) * 1.1 - noise(x * 0.3, y * 0.3) * 0.35;
            if (progress < 0) {
              if (cellInk > 0.3 && Math.random() < 0.3) add(`${accent}44`, px, py, randomChar());
              continue;
            }
            const settling = progress < 0.3;
            const lens = lensAt(px + cellW / 2, py + cellH / 2, time);
            const drift = fbm(x * 0.06 + time * 0.15, y * 0.13 - time * 0.06);
            const level = Math.min(
              1,
              0.45 + cellInk * (0.3 + drift * 0.35) + mask.edge[index] * 0.25 + band * 0.25 + lens * 0.4,
            );
            if (settling ? Math.random() < 0.35 : lens > 0.4 ? Math.random() < 0.3 : Math.random() < 0.003) {
              anchor.chars[index] = randomChar();
            } else if (!settling && lens <= 0.4) {
              anchor.chars[index] = RAMP[Math.max(1, Math.floor(level * (RAMP.length - 1)))];
            }
            const fill =
              lens > 0.55
                ? accent2
                : lens > 0.25 || settling
                  ? accent
                  : mask.edge[index] || band > 0.3
                    ? ink
                    : `${ink}${level > 0.7 ? "c8" : "8a"}`;
            add(fill, px, py, anchor.chars[index]);
          }
        }
      }

      for (const [fill, list] of groups) {
        context.fillStyle = fill;
        for (let i = 0; i < list.length; i += 3) {
          context.fillText(String.fromCharCode(list[i + 2]), list[i], list[i + 1]);
        }
      }
    }

    function loop(now: number) {
      frame = requestAnimationFrame(loop);
      if (!visible || now - last < 1000 / FPS) return;
      last = now;
      render(now);
    }

    const redraw = () => render(performance.now());
    const onPointer = (event: PointerEvent) => {
      pointer = event.pointerType === "touch" ? { x: -9999, y: -9999 } : { x: event.clientX, y: event.clientY };
    };
    const onLeave = () => {
      pointer = { x: -9999, y: -9999 };
    };
    const onVisibility = () => {
      visible = !document.hidden;
    };
    const onResize = () => {
      layout();
      if (still) redraw();
    };

    let started = false;
    const start = () => {
      if (started) return;
      started = true;
      layout();
      if (still) {
        redraw();
        window.addEventListener("scroll", redraw, { passive: true });
      } else {
        frame = requestAnimationFrame(loop);
      }
    };
    // Drawn in Geist Mono, so it waits for the font.
    document.fonts.load(font).then(start, start);
    window.addEventListener("resize", onResize);
    document.addEventListener("visibilitychange", onVisibility);
    if (!still) {
      window.addEventListener("pointermove", onPointer, { passive: true });
      document.documentElement.addEventListener("pointerleave", onLeave);
    }
    return () => {
      target?.removeAttribute("data-lit");
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", redraw);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pointermove", onPointer);
      document.documentElement.removeEventListener("pointerleave", onLeave);
    };
  }, []);

  return <canvas ref={canvas} className={styles.backdrop} aria-hidden="true" />;
}
