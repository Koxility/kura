import { useEffect, useRef } from "react";
import { KURA_GLYPH } from "./glyph";
import { fbm, noise, prefersReducedMotion, randomChar } from "./noise";
import styles from "./fx.module.css";
import { useAscii } from "./scene";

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
  const ascii = useAscii();
  useEffect(() => {
    if (!element.current || !ascii) return;
    const entry: Anchor = { element: element.current, born: performance.now(), chars: [] };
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

/** The picture whose colours the dust takes on, e.g. a title's cover on its page. */
let tint: string | null = null;

/** Colours the backdrop's dust with a picture while mounted, as a blurred wash showing
 *  through the characters. */
export function useBackdropTint(url: string | null | undefined) {
  useEffect(() => {
    if (!url) return;
    tint = url;
    return () => {
      if (tint === url) tint = null;
    };
  }, [url]);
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
    // What the pointer is over, lit by the page itself (base.css), not by the backdrop.
    let target: HTMLElement | null = null;
    let frame = 0;
    let last = 0;
    let visible = !document.hidden;

    // The tint picture, blurred and stretched over the window, as a fill for characters.
    // Drawing a picture from another site taints the canvas, which only stops reading it back.
    let tintFor: string | null = null;
    let tintImage: HTMLImageElement | null = null;
    let tintFill: CanvasPattern | null = null;
    function tintPattern(): CanvasPattern | null {
      if (tint !== tintFor) {
        tintFor = tint;
        tintFill = null;
        tintImage = null;
        const wanted = tint;
        if (wanted) {
          const image = new Image();
          image.referrerPolicy = "no-referrer";
          image.onload = () => {
            if (tintFor === wanted) tintImage = image;
          };
          image.src = wanted;
        }
      }
      if (!tintFill && tintImage && context) {
        const wash = document.createElement("canvas");
        wash.width = Math.max(1, Math.round(width / 2));
        wash.height = Math.max(1, Math.round(height / 2));
        const paint = wash.getContext("2d");
        if (!paint) return null;
        const scale = Math.max(wash.width / tintImage.width, wash.height / tintImage.height) * 1.15;
        const w = tintImage.width * scale;
        const h = tintImage.height * scale;
        paint.filter = "blur(18px) saturate(1.7) brightness(1.35)";
        paint.drawImage(tintImage, (wash.width - w) / 2, (wash.height - h) * 0.3, w, h);
        tintFill = context.createPattern(wash, "no-repeat");
        tintFill?.setTransform(new DOMMatrix().scale(2));
      }
      return tint ? tintFill : null;
    }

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
      tintFill = null;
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
     *  out over what is lit, which has its own light. Called once a frame. */
    function updateLens() {
      lensPower += ((pointer.x > -9000 && !target ? 1 : 0) - lensPower) * 0.15;
    }

    function lensAt(x: number, y: number, time: number) {
      if (lensPower < 0.01) return 0;
      const distance = Math.hypot(x - pointer.x, y - pointer.y);
      if (distance > 60) return 0;
      const wobble = noise(x * 0.06 + time * 1.4, y * 0.09 - time * 1.1) - 0.5;
      return lensPower * Math.exp(-((distance + wobble * 18) ** 2) / (2 * 18 * 18));
    }

    function render(now: number) {
      if (!context) return;
      context.clearRect(0, 0, width, height);
      context.font = font;
      context.textBaseline = "top";
      const time = still ? 0 : now / 1000;
      // A soft scan line crosses the window every twelve seconds.
      const scan = still ? -999 : ((time % 12) / 12) * (height + 300) - 150;
      if (!still) updateLens();

      if (!withAscii.current) return;
      const tinted = tintPattern();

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
            const level = drift - (tinted ? 0.47 : 0.52) + lens * 0.7 + band * 0.18;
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
                    : tinted
                      ? // Strongest at the top, like the cover's glow it replaces.
                        `T${((band > 0.3 ? 0.8 : 0.58) * (1 - Math.min(1, py / height) * 0.6)).toFixed(2)}`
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
        // "T" and an opacity: the tint picture, showing through the characters.
        const picture = fill.startsWith("T") && tinted;
        context.fillStyle = picture ? tinted : fill;
        context.globalAlpha = picture ? Number(fill.slice(1)) : 1;
        for (let i = 0; i < list.length; i += 3) {
          context.fillText(String.fromCharCode(list[i + 2]), list[i], list[i + 1]);
        }
      }
      context.globalAlpha = 1;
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

  return <canvas ref={canvas} className={styles.backdrop} aria-hidden="true" />;
}
