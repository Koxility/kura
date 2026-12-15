/** Small, fast value noise for the ASCII scenes: smooth, repeatable, no dependencies. */

function hash(x: number, y: number): number {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

/** Noise in 0..1 at a point; neighbouring points give neighbouring values. */
export function noise(x: number, y: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = smooth(x - xi);
  const yf = smooth(y - yi);
  const a = hash(xi, yi);
  const b = hash(xi + 1, yi);
  const c = hash(xi, yi + 1);
  const d = hash(xi + 1, yi + 1);
  return a + (b - a) * xf + (c - a) * yf + (a - b - c + d) * xf * yf;
}

/** Two octaves, for a little more grain. */
export function fbm(x: number, y: number): number {
  return noise(x, y) * 0.68 + noise(x * 2.3 + 17, y * 2.3 - 9) * 0.32;
}

/** Characters for random flicker while text or a scene decodes. */
export const GLITCH = "!<>-_\\/[]{}=+*^?#$%&@01ｱｸﾗ";
export const GLITCH_ASCII = "!<>-_\\/[]{}=+*^?#$%&@01";

export function randomChar(set = GLITCH_ASCII): string {
  return set[Math.floor(Math.random() * set.length)];
}

export function prefersReducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}
