/*
 * Hyperframes — deterministic 60fps motion helpers.
 * Pure functions only: no React, no DOM, no Date.now(). Same inputs always
 * give the same outputs, so every frame is reproducible on any TV.
 */

export const FPS = 60;

export const EASINGS = {
  linear: (t) => t,
  easeInOutCubic: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  easeOutExpo: (t) => (t === 1 ? 1 : 1 - Math.pow(2, -10 * t)),
};

export function ease(name, t) {
  const fn = EASINGS[name] || EASINGS.linear;
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return fn(c);
}

/* FNV-1a string hash -> 32-bit unsigned seed. */
export function hashSeed(str) {
  let h = 0x811c9dc5;
  const s = String(str);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/* mulberry32 — small, fast, deterministic PRNG. Returns floats in [0, 1). */
export function seededRandom(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* Round to sub-pixel precision that is stable across frames (1/100 px). */
export function snap(v) {
  return Math.round(v * 100) / 100;
}

/*
 * Ken Burns: slow zoom from `from` to `to` with a directional pan.
 * Returns a CSS transform string. Pan direction and amount come from the seed,
 * so each photo has its own stable motion.
 */
export function kenBurnsTransform(seed, progress) {
  const rnd = seededRandom(seed);
  const dirX = rnd() > 0.5 ? 1 : -1;
  const dirY = rnd() > 0.5 ? 1 : -1;
  const panX = (rnd() * 3 + 1) * dirX; // 1–4 % of frame width
  const panY = (rnd() * 2 + 0.5) * dirY;
  const zoomFrom = 1.0;
  const zoomTo = 1.07 + rnd() * 0.04;
  const p = ease('easeInOutCubic', progress);
  const scale = snap(zoomFrom + (zoomTo - zoomFrom) * p);
  const tx = snap((panX * p) * -1);
  const ty = snap((panY * p) * -1);
  return `translate3d(${tx}%, ${ty}%, 0) scale(${scale})`;
}

/*
 * Transition envelopes. `t` is the 0–1 progress of the transition window.
 * Returns styles for the OUTGOING and INCOMING layers.
 */
export function transitionStyles(kind, t, seed) {
  const p = ease('easeInOutCubic', t);
  switch (kind) {
    case 'crossfade':
      return { out: { opacity: 1 - p }, inc: { opacity: p } };
    case 'kenburns':
      return {
        out: { opacity: 1 - p },
        inc: { opacity: p, transform: kenBurnsTransform(seed, p) },
      };
    case 'slide': {
      const x = snap((1 - ease('easeOutExpo', t)) * 100);
      return {
        out: { transform: `translate3d(${snap(-x * 0.3)}%,0,0)`, opacity: 1 - p * 0.35 },
        inc: { transform: `translate3d(${x}%,0,0)`, opacity: 1 },
      };
    }
    case 'filmburn':
      return {
        out: { opacity: 1 - p, filter: `brightness(${snap(1 + p * 0.25)})` },
        inc: { opacity: p, filter: `brightness(${snap(1.3 - p * 0.3)}) saturate(${snap(1 + (1 - p) * 0.2)})` },
      };
    case 'split': {
      const inset = snap((1 - ease('easeOutExpo', t)) * 50);
      return {
        out: { opacity: 1 },
        inc: { clipPath: `inset(${inset}% ${inset}% ${inset}% ${inset}%)`, opacity: 1 },
      };
    }
    default:
      return { out: { opacity: 1 - p }, inc: { opacity: p } };
  }
}

export const TRANSITIONS = ['kenburns', 'crossfade', 'slide', 'filmburn', 'split'];
