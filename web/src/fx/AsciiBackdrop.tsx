import { useEffect, useRef } from "react";
import { KURA_GLYPH } from "./glyph";
import { fbm, noise, prefersReducedMotion, randomChar } from "./noise";
import styles from "./fx.module.css";

/** Light to dense: the kanji's ink picks from the end, the drifting dust from the start. */
const RAMP = " .:-=+*x#%&@$";
const DUST = " .·:;+";
const FPS = 24;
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
    // The lens around a target: how far it has turned from dot to frame, the frame's box as
    // it eases towards the target's, its corner radius, when it was entered, and where on
    // the frame the pointer came in (as a distance along it).
    let target: HTMLElement | null = null;
    let morph = 0;
    let box = { x: 0, y: 0, w: 0, h: 0 };
    let radius = 0;
    let since = 0;
    let entryPoint = { x: 0, y: 0 };
    let drawn = 0;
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

    /** Where a point lies along a box's edge, clockwise from its top left, in pixels. */
    function along(x: number, y: number, b: typeof box) {
      const left = x - b.x;
      const top = y - b.y;
      const right = b.x + b.w - x;
      const bottom = b.y + b.h - y;
      const nearest = Math.min(Math.abs(top), Math.abs(right), Math.abs(bottom), Math.abs(left));
      if (nearest === Math.abs(top)) return Math.max(0, Math.min(b.w, left));
      if (nearest === Math.abs(right)) return b.w + Math.max(0, Math.min(b.h, top));
      if (nearest === Math.abs(bottom)) return b.w + b.h + Math.max(0, Math.min(b.w, right));
      return 2 * b.w + b.h + Math.max(0, Math.min(b.h, bottom));
    }

    /** Follows the pointer: over a target the dot grows into a frame around it, which draws
     *  itself both ways round from where the pointer came in, then stays with a faint glow
     *  inside. Called once a frame. */
    function updateLens(now: number) {
      lensPower += ((pointer.x > -9000 ? 1 : 0) - lensPower) * 0.1;
      const next = pointer.x > -9000 ? targetAt(pointer.x, pointer.y) : null;
      if (next !== target) {
        target = next;
        if (target) {
          if (morph < 0.05) box = { x: pointer.x, y: pointer.y, w: 0, h: 0 };
          radius = Math.min(16, parseFloat(getComputedStyle(target).borderTopLeftRadius) || 0);
          since = now;
          drawn = 0;
          entryPoint = { ...pointer };
        }
      }
      morph += ((target ? 1 : 0) - morph) * 0.18;
      const goal = target
        ? (() => {
            const r = target.getBoundingClientRect();
            return { x: r.left, y: r.top, w: r.width, h: r.height };
          })()
        : { x: pointer.x, y: pointer.y, w: 0, h: 0 };
      const ease = 0.28;
      box = {
        x: box.x + (goal.x - box.x) * ease,
        y: box.y + (goal.y - box.y) * ease,
        w: box.w + (goal.w - box.w) * ease,
        h: box.h + (goal.h - box.h) * ease,
      };
      // The frame draws itself in 0.6 s, eased.
      const t = Math.min(1, (now - since) / 600);
      drawn = target ? 1 - (1 - t) ** 3 : drawn;
    }

    /** The frame around the lens's target, in ASCII (+---+) a few pixels outside its edge:
     *  drawn both ways round from where the pointer came in, its two ends flickering until
     *  they meet, then steady. */
    function drawFrame(add: (fill: string, x: number, y: number, char: string) => void) {
      const pad = 7;
      const b = { x: box.x - pad, y: box.y - pad, w: box.w + pad * 2, h: box.h + pad * 2 };
      if (b.w < cellW * 3 || b.h < cellH * 2) return;
      const perimeter = 2 * (b.w + b.h);
      const reach = (drawn * perimeter) / 2;
      const alpha = Math.round(Math.min(1, morph) * 255).toString(16).padStart(2, "0");
      const put = (x: number, y: number, char: string) => {
        let from = Math.abs(along(x, y, b) - along(entryPoint.x, entryPoint.y, b));
        from = Math.min(from, perimeter - from);
        if (from > reach) return;
        const end = drawn < 1 && reach - from < 26;
        add(end ? accent2 : `${accent}${alpha}`, x - cellW / 2, y - cellH / 2, end ? randomChar() : char);
      };
      const right = b.x + b.w;
      const bottom = b.y + b.h;
      const across = Math.max(1, Math.round(b.w / cellW));
      for (let i = 1; i < across; i++) {
        const x = b.x + (i * b.w) / across;
        put(x, b.y, "-");
        put(x, bottom, "-");
      }
      const down = Math.max(1, Math.round(b.h / cellH));
      for (let i = 1; i < down; i++) {
        const y = b.y + (i * b.h) / down;
        put(b.x, y, "|");
        put(right, y, "|");
      }
      put(b.x, b.y, "+");
      put(right, b.y, "+");
      put(b.x, bottom, "+");
      put(right, bottom, "+");
    }

    /** How much the lens touches a point, 0 to 1: a small dot around the pointer, or the
     *  frame around what it is over. */
    function lensAt(x: number, y: number) {
      const dx = x - pointer.x;
      const dy = y - pointer.y;
      const dot = lensPower * Math.exp(-(dx * dx + dy * dy) / (2 * 18 * 18)) * (1 - morph);
      if (morph < 0.02) return dot;
      // Signed distance to the box's rounded edge: below 0 inside.
      const r = Math.min(radius, box.w / 2, box.h / 2);
      const qx = Math.abs(x - (box.x + box.w / 2)) - (box.w / 2 - r);
      const qy = Math.abs(y - (box.y + box.h / 2)) - (box.h / 2 - r);
      const edge = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
      if (edge > 24) return dot;
      // Inside, a faint glow; the frame itself is drawn on top, in box characters.
      const glow = edge < 0 ? 0.2 : Math.exp(-(edge ** 2) / (2 * 8 * 8)) * 0.12;
      return Math.max(dot, morph * glow);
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
            const lens = lensAt(px + cellW / 2, py + cellH / 2);
            const level = drift - 0.52 + lens * 0.7 + band * 0.18;
            if (level <= 0.03 || inkAt(px + cellW / 2, py + cellH / 2)) continue;
            const index = y * cols + x;
            if (lens > 0.35) {
              if (Math.random() < 0.12) dustChars[index] = randomChar();
            } else {
              dustChars[index] = DUST[Math.min(DUST.length - 1, Math.floor(level * 2.2 * DUST.length))];
            }
            const fill = lens > 0.8 ? accent2 : lens > 0.25 ? `${accent}cc` : band > 0.3 ? `${accent}55` : `${accent}2e`;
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
            const lens = lensAt(px + cellW / 2, py + cellH / 2);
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

      if (!still && morph > 0.02 && target) drawFrame(add);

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
