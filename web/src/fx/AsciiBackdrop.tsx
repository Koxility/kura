import { useEffect, useRef } from "react";
import { KURA_GLYPH } from "./glyph";
import { fbm, noise, prefersReducedMotion, randomChar } from "./noise";
import styles from "./fx.module.css";
import { useAscii } from "./scene";

/** Light to dense: the kanji's ink picks from the end, the drifting dust from the start. */
const RAMP = " .:-=+*x#%&@$";
const DUST = " .·:;+";
/** How often the dust over the whole window, and each kanji, are drawn anew; what moves
 *  with the page or the pointer follows the display's own rate. */
const DUST_FPS = 20;
const KANJI_FPS = 30;
const SIZE = 10;

/** Where a kanji is drawn: an element on the page, followed as it scrolls and resizes. */
interface Anchor {
  element: HTMLElement;
  /** When its decode began; set again to play it once more. */
  born: number;
  mask?: { width: number; height: number; cols: number; rows: number; ink: Float32Array; edge: Uint8Array };
  chars: string[];
  /** The kanji drawn ahead of time, its rows renewed a few at a time, and where its ink
   *  is, to clear the dust there. */
  sprite?: { picture: HTMLCanvasElement; holes: HTMLCanvasElement; row: number; width: number; height: number };
  /** Flying in or out: zoom from `from` to `to` over `duration` ms from `start`. */
  fly?: { from: number; to: number; start: number; duration: number; out: boolean };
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
/** The kanji fly towards the viewer and fade, e.g. as a login goes through; resolves once
 *  they are gone. At once when there is no kanji or reduced motion is asked for. */
export function flyAway(): Promise<void> {
  if (anchors.size === 0 || prefersReducedMotion()) return Promise.resolve();
  const start = performance.now();
  for (const anchor of anchors) {
    anchor.fly = { from: 1, to: 6, start, duration: FLY_OUT_MS, out: true };
  }
  return new Promise((done) => setTimeout(done, FLY_OUT_MS));
}

/** How long the kanji take to fly in, and away. */
const FLY_IN_MS = 1100;
const FLY_OUT_MS = 650;

export function KanjiAnchor({
  className,
  pulse,
  intro = false,
}: {
  className?: string;
  pulse?: unknown;
  /** Flies in from afar when it appears, e.g. on the login page. */
  intro?: boolean;
}) {
  const element = useRef<HTMLDivElement>(null);
  const anchor = useRef<Anchor | null>(null);
  const ascii = useAscii();
  useEffect(() => {
    if (!element.current || !ascii) return;
    const born = performance.now();
    const entry: Anchor = {
      element: element.current,
      born,
      chars: [],
      fly: intro ? { from: 0.25, to: 1, start: born, duration: FLY_IN_MS, out: false } : undefined,
    };
    anchor.current = entry;
    anchors.add(entry);
    return () => {
      anchors.delete(entry);
    };
  }, [ascii]);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (anchor.current) anchor.current.born = performance.now();
  }, [pulse]);
  // With ASCII off there is no kanji, and no room kept for it.
  if (!ascii) return null;
  return <div ref={element} className={className} aria-hidden="true" />;
}

/**
 * Kura's backdrop over the whole window: faint ASCII dust drifting everywhere, the kanji 蔵
 * wherever a KanjiAnchor sits, a small lens around the pointer that brightens and rewrites
 * the characters it passes, and now and then a scan line. Behind everything, never in the
 * way. Over something to click, the lens steps aside and that element lights itself up with
 * a spotlight that follows the pointer (data-lit, base.css), so text never sits on ASCII.
 * `dust` off leaves only the kanji, e.g. when the person's own theme draws a background.
 * Still, redrawn only on scroll and resize, when reduced motion is asked for.
 */
export function AsciiBackdrop({ dust = true, ascii = true }: { dust?: boolean; ascii?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const dustA = useRef<HTMLCanvasElement>(null);
  const dustB = useRef<HTMLCanvasElement>(null);
  const withDust = useRef(dust);
  withDust.current = dust;
  // With ASCII off nothing is drawn; what the pointer is over still lights up.
  const withAscii = useRef(ascii);
  withAscii.current = ascii;
  // While what the pointer is over lights itself up (data-lit), hover fills step aside
  // (tokens.css).
  useEffect(() => {
    const on = !prefersReducedMotion() && window.matchMedia("(hover: hover)").matches;
    document.documentElement.toggleAttribute("data-lens", on);
    return () => document.documentElement.removeAttribute("data-lens");
  }, []);

  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (!element || !context || !dustA.current || !dustB.current) return;
    const still = prefersReducedMotion();
    const glyph = new Path2D(KURA_GLYPH);
    const style = getComputedStyle(element);
    const ink = style.getPropertyValue("--fx-ink").trim() || "#f3f3f6";
    const accent = style.getPropertyValue("--fx-accent").trim() || "#8b7cff";
    const accent2 = style.getPropertyValue("--fx-accent-2").trim() || "#7fe3ff";
    const font = `500 ${SIZE}px ${style.getPropertyValue("--font-mono") || "monospace"}`;

    let width = 0;
    let height = 0;
    let ratio = 1;
    let cellW = SIZE * 0.6;
    const cellH = SIZE * 1.18;
    let cols = 0;
    let rows = 0;
    let dustChars: string[] = [];
    let pointer = { x: -9999, y: -9999 };
    let lensPower = 0;
    // What the pointer is over, lit by the page itself (base.css), not by the backdrop.
    let target: HTMLElement | null = null;
    let frame = 0;
    let lastFrame = 0;
    let visible = !document.hidden;
    // The dust over the whole window drifts slowly: it is drawn anew about thirty times a
    // second, a few rows each frame into a back layer that takes over once complete, so no
    // frame carries the whole of it. The kanji likewise, onto a picture of its own. Each
    // frame only places these where they belong, and draws the few cells around the pointer.
    let front = dustA.current;
    let back = dustB.current;
    back.style.visibility = "hidden";
    // Rectangles drawn on the top layer last frame, cleared at the start of the next.
    let drawn: [number, number, number, number][] = [];
    const page = getComputedStyle(document.body).backgroundColor || "#0a0a0a";
    let dustRow = 0;
    let dustTime = 0;
    let dustScan = -999;

    function layout() {
      if (!element || !context) return;
      width = window.innerWidth;
      height = window.innerHeight;
      ratio = Math.min(window.devicePixelRatio || 1, 2);
      element.width = Math.round(width * ratio);
      element.height = Math.round(height * ratio);
      for (const layer of [front, back]) {
        layer.width = element.width;
        layer.height = element.height;
        layer.getContext("2d")?.setTransform(ratio, 0, 0, ratio, 0, 0);
      }
      dustRow = 0;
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
      anchor.sprite = undefined;
      return anchor.mask;
    }

    /** Lights up what the pointer is over: marks it with data-lit, how depending on what it
     *  is, and tells it where the pointer is inside it, for its spotlight. Called on every
     *  pointer move and scroll, so the light follows the pointer smoothly. */
    function light() {
      const next = pointer.x > -9000 ? targetAt(pointer.x, pointer.y) : null;
      if (next !== target) {
        target?.removeAttribute("data-lit");
        target = next;
        if (target) {
          const fill = getComputedStyle(target).backgroundColor;
          const clear = fill === "transparent" || /rgba\(.*,\s*0\)$/.test(fill);
          const kind = target.querySelector("img")
            ? "cover"
            : clear && !target.matches("input, select, textarea")
              ? "plate"
              : "ring";
          target.setAttribute("data-lit", kind);
        }
      }
      if (target) {
        const r = target.getBoundingClientRect();
        target.style.setProperty("--mx", `${pointer.x - r.left}px`);
        target.style.setProperty("--my", `${pointer.y - r.top}px`);
      }
    }

    /** The dot around the pointer, 0 to 1: bright in the middle, a wobbling edge. It fades
     *  out over what is lit, which has its own light. */
    function lensAt(x: number, y: number, time: number) {
      if (lensPower < 0.01) return 0;
      const distance = Math.hypot(x - pointer.x, y - pointer.y);
      if (distance > 60) return 0;
      const wobble = noise(x * 0.06 + time * 1.4, y * 0.09 - time * 1.1) - 0.5;
      return lensPower * Math.exp(-((distance + wobble * 18) ** 2) / (2 * 18 * 18));
    }

    /** Chance that something happening `perFrame` of the frames at 30 a second happens in a
     *  frame `step` thirtieths long: the same pace at any frame rate. */
    const chance = (perFrame: number, step: number) => 1 - (1 - perFrame) ** step;

    /** Characters grouped by colour, so the canvas changes its fill as rarely as possible. */
    function batch() {
      const groups = new Map<string, number[]>();
      return {
        add(fill: string, x: number, y: number, char: string) {
          if (char === " ") return;
          const list = groups.get(fill);
          if (list) list.push(x, y, char.charCodeAt(0));
          else groups.set(fill, [x, y, char.charCodeAt(0)]);
        },
        draw(target: CanvasRenderingContext2D) {
          for (const [fill, list] of groups) {
            target.fillStyle = fill;
            for (let i = 0; i < list.length; i += 3) {
              target.fillText(String.fromCharCode(list[i + 2]), list[i], list[i + 1]);
            }
          }
        },
      };
    }

    /** A dust cell: its character and colour, with the dot's light on it. */
    function dustCell(x: number, y: number, time: number, scan: number, lens: number, step: number) {
      const px = x * cellW;
      const py = y * cellH;
      const band = Math.max(0, 1 - Math.abs(py - scan) / 30);
      const drift = fbm(x * 0.05 + time * 0.12, y * 0.11 - time * 0.05);
      const level = drift - 0.52 + lens * 0.7 + band * 0.18;
      if (level <= 0.03) return null;
      const index = y * cols + x;
      if (lens > 0.35) {
        if (Math.random() < chance(0.12, step)) dustChars[index] = randomChar();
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
      return { px, py, fill, char: dustChars[index] };
    }

    function swap() {
      [front, back] = [back, front];
      front.style.visibility = "visible";
      back.style.visibility = "hidden";
    }

    /** A share of the dust rows, so all are renewed DUST_FPS times a second, drawn into the
     *  back layer; when the back layer is complete it becomes the front one. */
    function advanceDust(frameMs: number, time: number, scan: number) {
      const paint = back.getContext("2d");
      if (!paint) return;
      if (!withDust.current || !withAscii.current) {
        paint.clearRect(0, 0, width, height);
        swap();
        dustRow = 0;
        return;
      }
      if (dustRow === 0) {
        paint.clearRect(0, 0, width, height);
        dustTime = time;
        dustScan = scan;
      }
      const share = still ? rows : Math.max(1, Math.ceil((rows * frameMs * DUST_FPS) / 1000));
      const last = Math.min(rows, dustRow + share);
      paint.font = font;
      paint.textBaseline = "top";
      const chars = batch();
      for (let y = dustRow; y < last; y++) {
        for (let x = 0; x < cols; x++) {
          const cell = dustCell(x, y, dustTime, dustScan, 0, 1);
          if (cell) chars.add(cell.fill, cell.px, cell.py, cell.char);
        }
      }
      chars.draw(paint);
      dustRow = last;
      if (dustRow >= rows) {
        swap();
        dustRow = 0;
      }
    }

    /** The kanji's picture and the picture of its ink, made when its mask changes. */
    function spriteFor(anchor: Anchor, mask: NonNullable<Anchor["mask"]>) {
      if (anchor.sprite) return anchor.sprite;
      const spriteW = mask.cols * cellW;
      const spriteH = mask.rows * cellH;
      const picture = document.createElement("canvas");
      const holes = document.createElement("canvas");
      for (const layer of [picture, holes]) {
        layer.width = Math.ceil(spriteW * ratio);
        layer.height = Math.ceil(spriteH * ratio);
        layer.getContext("2d")?.setTransform(ratio, 0, 0, ratio, 0, 0);
      }
      const paint = holes.getContext("2d");
      if (paint) {
        paint.fillStyle = page;
        for (let y = 0; y < mask.rows; y++) {
          for (let x = 0; x < mask.cols; x++) {
            if (mask.ink[y * mask.cols + x] > 0.05) paint.fillRect(x * cellW, y * cellH, cellW, cellH);
          }
        }
      }
      anchor.sprite = { picture, holes, row: 0, width: spriteW, height: spriteH };
      return anchor.sprite;
    }

    /** A kanji cell: its character and colour, the dot's light left out (drawn per frame). */
    function kanjiCell(
      anchor: Anchor,
      mask: NonNullable<Anchor["mask"]>,
      x: number,
      y: number,
      now: number,
      time: number,
      screenY: number,
      scan: number,
      lens: number,
      step: number,
    ) {
      const index = y * mask.cols + x;
      const cellInk = mask.ink[index];
      if (cellInk <= 0.05) return null;
      // The kanji decodes from left to right in about two seconds.
      const reveal = still ? 99 : ((now - anchor.born) / 1000) * 0.9;
      const progress = reveal - (x / mask.cols) * 1.1 - noise(x * 0.3, y * 0.3) * 0.35;
      if (progress < 0) {
        if (cellInk <= 0.3) return null;
        if (Math.random() < chance(0.3, step)) anchor.chars[index] = randomChar();
        return { fill: `${accent}44`, char: anchor.chars[index] };
      }
      const settling = progress < 0.3;
      const band = Math.max(0, 1 - Math.abs(screenY - scan) / 30);
      const drift = fbm(x * 0.06 + time * 0.15, y * 0.13 - time * 0.06);
      const level = Math.min(
        1,
        0.45 + cellInk * (0.3 + drift * 0.35) + mask.edge[index] * 0.25 + band * 0.25 + lens * 0.4,
      );
      const flicker = settling ? 0.35 : lens > 0.4 ? 0.3 : 0.003;
      if (Math.random() < chance(flicker, step)) {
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
      return { fill, char: anchor.chars[index] };
    }

    /** One thirtieth of a second's share of a kanji's rows, renewed in its picture. */
    function advanceKanji(
      anchor: Anchor,
      mask: NonNullable<Anchor["mask"]>,
      box: DOMRect,
      frameMs: number,
      now: number,
      time: number,
      scan: number,
    ) {
      const sprite = spriteFor(anchor, mask);
      const paint = sprite.picture.getContext("2d");
      if (!paint) return sprite;
      const share = still ? mask.rows : Math.max(1, Math.ceil((mask.rows * frameMs * KANJI_FPS) / 1000));
      const first = sprite.row;
      const last = Math.min(mask.rows, first + share);
      paint.clearRect(0, first * cellH, sprite.width, (last - first) * cellH);
      paint.font = font;
      paint.textBaseline = "top";
      const chars = batch();
      for (let y = first; y < last; y++) {
        for (let x = 0; x < mask.cols; x++) {
          const cell = kanjiCell(anchor, mask, x, y, now, time, box.top + y * cellH, scan, 0, 1);
          if (cell) chars.add(cell.fill, x * cellW, y * cellH, cell.char);
        }
      }
      chars.draw(paint);
      sprite.row = last >= mask.rows ? 0 : last;
      return sprite;
    }

    /** How far a kanji is zoomed and how visible, for flying in and out (login). */
    function zoomOf(anchor: Anchor, now: number) {
      const fly = anchor.fly;
      if (!fly || still) return { scale: 1, alpha: 1 };
      const t = Math.min(1, Math.max(0, (now - fly.start) / fly.duration));
      const k = fly.out ? t ** 2.2 : 1 - (1 - t) ** 3;
      return {
        scale: fly.from + (fly.to - fly.from) * k,
        alpha: fly.out ? 1 - t : Math.min(1, t * 1.6),
      };
    }

    function render(now: number) {
      if (!context || !element) return;
      const frameMs = Math.min(250, Math.max(1, now - lastFrame));
      // How many thirtieths of a second this frame stands for, so the pace stays the same.
      const step = Math.min(4, (frameMs / 1000) * 30);
      lastFrame = now;
      const time = still ? 0 : now / 1000;
      // A soft scan line crosses the window every twelve seconds.
      const scan = still ? -999 : ((time % 12) / 12) * (height + 300) - 150;
      lensPower += ((pointer.x > -9000 && !target ? 1 : 0) - lensPower) * chance(0.15, step);
      advanceDust(frameMs, time, scan);

      // Only what was drawn last frame is cleared, not the whole window.
      for (const [x, y, w, h] of drawn) context.clearRect(x, y, w, h);
      drawn = [];
      if (!withAscii.current) return;
      context.font = font;
      context.textBaseline = "top";

      // The kanji boxes on screen, where they are this very frame.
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
      const near = lensPower > 0.01 && pointer.x > -9000;

      // The dot over the dust: its few cells cleared and drawn again with its light.
      if (withDust.current && near) {
        const x0 = Math.max(0, Math.floor((pointer.x - 62) / cellW));
        const x1 = Math.min(cols - 1, Math.ceil((pointer.x + 62) / cellW));
        const y0 = Math.max(0, Math.floor((pointer.y - 62) / cellH));
        const y1 = Math.min(rows - 1, Math.ceil((pointer.y + 62) / cellH));
        const chars = batch();
        context.fillStyle = page;
        for (let y = y0; y <= y1; y++) {
          for (let x = x0; x <= x1; x++) {
            const cx = x * cellW + cellW / 2;
            const cy = y * cellH + cellH / 2;
            const lens = lensAt(cx, cy, time);
            if (lens < 0.04 || inkAt(cx, cy)) continue;
            // The dust layer's character here is covered, and drawn again in the dot's light.
            context.fillRect(x * cellW, y * cellH, cellW, cellH);
            const cell = dustCell(x, y, dustTime, dustScan, lens, step);
            if (cell) chars.add(cell.fill, cell.px, cell.py, cell.char);
          }
        }
        chars.draw(context);
        drawn.push([x0 * cellW, y0 * cellH, (x1 - x0 + 1) * cellW, (y1 - y0 + 1) * cellH]);
      }

      for (const { anchor, box, mask } of boxes) {
        const sprite = advanceKanji(anchor, mask, box, frameMs, now, time, scan);
        const { scale, alpha } = zoomOf(anchor, now);
        if (alpha <= 0.01) continue;
        const centreX = box.left + box.width / 2;
        const centreY = box.top + box.height / 2;
        context.save();
        context.translate(centreX, centreY);
        context.scale(scale, scale);
        context.translate(-centreX, -centreY);
        // The dust under the kanji's ink is covered, so its characters stand clear.
        if (withDust.current) context.drawImage(sprite.holes, box.left, box.top, sprite.width, sprite.height);
        context.globalAlpha = alpha;
        context.drawImage(sprite.picture, box.left, box.top, sprite.width, sprite.height);
        // The dot over the kanji: its cells there cleared and drawn again with its light.
        if (near && scale === 1) {
          const x0 = Math.max(0, Math.floor((pointer.x - 62 - box.left) / cellW));
          const x1 = Math.min(mask.cols - 1, Math.ceil((pointer.x + 62 - box.left) / cellW));
          const y0 = Math.max(0, Math.floor((pointer.y - 62 - box.top) / cellH));
          const y1 = Math.min(mask.rows - 1, Math.ceil((pointer.y + 62 - box.top) / cellH));
          const chars = batch();
          for (let y = y0; y <= y1; y++) {
            for (let x = x0; x <= x1; x++) {
              if (mask.ink[y * mask.cols + x] <= 0.05) continue;
              const px = box.left + x * cellW;
              const py = box.top + y * cellH;
              const lens = lensAt(px + cellW / 2, py + cellH / 2, time);
              if (lens < 0.05) continue;
              const cell = kanjiCell(anchor, mask, x, y, now, time, py, scan, lens, step);
              if (!cell) continue;
              context.fillStyle = page;
              context.fillRect(px, py, cellW, cellH);
              chars.add(cell.fill, px, py, cell.char);
            }
          }
          chars.draw(context);
        }
        context.restore();
        // What this kanji covered, zoom included, with a cell to spare.
        const reachX = (box.width * scale) / 2 + cellW;
        const reachY = (box.height * scale) / 2 + cellH;
        drawn.push([centreX - reachX, centreY - reachY, reachX * 2, reachY * 2]);
      }
    }

    function loop(now: number) {
      frame = requestAnimationFrame(loop);
      if (visible) render(now);
    }

    const redraw = () => render(performance.now());
    const onPointer = (event: PointerEvent) => {
      pointer = event.pointerType === "touch" ? { x: -9999, y: -9999 } : { x: event.clientX, y: event.clientY };
      light();
    };
    const onLeave = () => {
      pointer = { x: -9999, y: -9999 };
      light();
    };
    const onScroll = () => light();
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
      window.addEventListener("scroll", onScroll, { passive: true });
      document.documentElement.addEventListener("pointerleave", onLeave);
    }
    return () => {
      target?.removeAttribute("data-lit");
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", redraw);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pointermove", onPointer);
      window.removeEventListener("scroll", onScroll);
      document.documentElement.removeEventListener("pointerleave", onLeave);
    };
  }, []);

  // Two layers of dust, one shown while the other is drawn, and the layer for what moves.
  return (
    <>
      <canvas ref={dustA} className={styles.backdrop} aria-hidden="true" />
      <canvas ref={dustB} className={styles.backdrop} aria-hidden="true" />
      <canvas ref={canvas} className={styles.backdrop} aria-hidden="true" />
    </>
  );
}
