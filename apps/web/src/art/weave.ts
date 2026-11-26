// The cloth itself: warp threads hang down, weft threads run across, and each crossing asks
// "did this transfer pay this invoice?". A model lists the threads that carry the story and what
// each of their crossings shows, on a quieter cloth of plain weave that they are part of.
// `drawWeave` lights it point by point and dithers it into a buffer. Plain arithmetic per pixel.

import { BAYER8, INKS, STEPS, type Ink } from "./dither";

/** One thread, in buffer pixels. A warp's `at` is its x and it runs along y; a weft's is the reverse. */
export interface Thread {
  /** the thread's centre, across its width */
  at: number;
  /** half its width */
  half: number;
  /** where it starts and ends, along its length */
  from: number;
  to: number;
  /** how bright it is, 0 to 1 (1 when left out) */
  gain?: number;
  /** its dye (bone when left out) */
  ink?: Ink;
  /** how much of it has been laid, from `from`: 0 to 1 (a weft on its way across) */
  drawn?: number;
  /** a loose, tapering end past `to` (a warp's fringe) */
  fringe?: number;
  /** a bright tip at the end being laid */
  head?: boolean;
  /** dyed another colour from `from` as far as `to` along its length (a weft the verifier has re-read) */
  dye?: { ink: Ink; to: number };
}

/**
 * What a crossing shows.
 *  plain   the threads pass over and under each other, and nothing more is claimed
 *  hint    a marching dashed outline, and the weft broken inside it: it could fit, and that is not evidence
 *  lit     a darned patch in the evidence's dye (jade CHAIN, periwinkle SIGNER), filled as far as `fill`
 *  reject  a red cross: the rules refused this pairing
 *  displaced  a signer's patch struck out: hatched periwinkle inside a red edge, cut corner to corner. A chain
 *             reference won its place
 *  overcap    a signer's patch that runs over its cap: hatched periwinkle under a red line that runs past both
 *             sides, and red above it. No reference is involved: it simply does not fit
 * Hatched periwinkle is a signature that counts for nothing; the red says why.
 */
export type CrossState = "plain" | "hint" | "lit" | "reject" | "displaced" | "overcap";

export interface Crossing {
  warp: number;
  weft: number;
  state: CrossState;
  ink?: Ink;
  /** how much of the patch is filled, from the bottom: 0 to 1 */
  fill?: number;
  /** extra light, 0 to 1, for a patch that has just arrived */
  glow?: number;
  /** which thread lies on top; by default they alternate like plain weave */
  top?: "warp" | "weft";
}

/**
 * The quiet cloth the story's threads are part of: plain weave on a regular grid. A grid line that
 * a story thread sits on is left to that thread, and the two interlace like any others.
 */
export interface Ground {
  /** a warp's x and a weft's y that the grid passes through, and the distance between threads */
  originX: number;
  originY: number;
  pitch: number;
  /** half a thread's width */
  half: number;
  gain: number;
  /** the rows it covers, and how far it takes to fade in from the top */
  top: number;
  bottom: number;
  fade: number;
  /** the last rows hold no weft: the warps hang loose and taper (the cloth's fringe) */
  fringe?: number;
  /** thins the cloth where words sit on it: 0 (none) to 1 (all) */
  mask?: (x: number, y: number) => number;
  /** crossings of the quiet cloth that are darned in a dye, by `groundKey` */
  lit?: ReadonlyMap<number, Ink>;
}

/** The key of the quiet cloth's crossing at warp `ix`, weft `iy` (grid steps from the origin). */
export const groundKey = (ix: number, iy: number) => (ix + 512) * 1024 + (iy + 512);

export interface WeaveModel {
  warps: Thread[];
  wefts: Thread[];
  crossings: Crossing[];
  /** half the side of a crossing's patch */
  patch: number;
  ground?: Ground;
  /** how strongly a slow light moves over the cloth, 0 to about 0.2 */
  sheen?: number;
}

export interface Near {
  /** the nearest thread to each coordinate, or -1 when there are none */
  idx: Int16Array;
  /** the coordinate less that thread's centre */
  off: Float32Array;
}

/** For each of `n` coordinates, the nearest of `threads` and the signed distance to its centre. */
export function nearest(threads: readonly Thread[], n: number): Near {
  const idx = new Int16Array(n).fill(-1);
  const off = new Float32Array(n);
  for (let c = 0; c < n; c++) {
    let best = -1;
    let bestDistance = Infinity;
    for (let t = 0; t < threads.length; t++) {
      const d = Math.abs(c - (threads[t] as Thread).at);
      if (d < bestDistance) {
        bestDistance = d;
        best = t;
      }
    }
    idx[c] = best;
    off[c] = best < 0 ? 0 : c - (threads[best] as Thread).at;
  }
  return { idx, off };
}

/** Whether the warp lies over the weft at a crossing: as it is told, or alternating like plain weave. */
export function warpOnTop(warp: number, weft: number, crossing?: Crossing): boolean {
  if (crossing?.top !== undefined) return crossing.top === "warp";
  return ((warp + weft) & 1) === 0;
}

/**
 * The light of a round, twisted thread at `d` across it (-1 to 1) and `along` its length: bright
 * down the middle, lit from the low side, with the faint diagonal of a twist.
 */
function strand(d: number, along: number): number {
  const body = Math.sqrt(Math.max(0, 1 - d * d));
  return 0.13 + 0.68 * body * (1 - 0.32 * d) + 0.08 * Math.sin(along * 1.15 + d * 2.4);
}

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);

/** Draws `model` into `pixels` (w x h RGBA words; an unlit pixel is clear) as it is at `time` seconds. */
export function drawWeave(model: WeaveModel, w: number, h: number, time: number, pixels: Uint32Array): void {
  const { warps, wefts, patch: P, ground: g } = model;
  const weftCount = wefts.length;
  const overWarp = nearest(warps, w);
  const overWeft = nearest(wefts, h);
  const grid: Array<Crossing | undefined> = new Array(warps.length * weftCount);
  for (const c of model.crossings) {
    if (c.warp >= 0 && c.warp < warps.length && c.weft >= 0 && c.weft < weftCount) grid[c.warp * weftCount + c.weft] = c;
  }
  const sheen = model.sheen ?? 0;
  const march = Math.floor(time * 7);
  const mini = Math.max(2, Math.round(P / 3));

  // The quiet cloth: which of its grid lines a story thread has taken.
  const T = g ? (2 * g.half) / g.pitch : 0;
  const takenCols = new Set<number>();
  const takenRows = new Set<number>();
  if (g) {
    for (const t of warps) takenCols.add(Math.round((t.at - g.originX) / g.pitch));
    for (const t of wefts) takenRows.add(Math.round((t.at - g.originY) / g.pitch));
  }
  const fringeFrom = g ? g.bottom - (g.fringe ?? 0) : 0;

  for (let y = 0; y < h; y++) {
    const fi = overWeft.idx[y] as number;
    const dy = overWeft.off[y] as number;
    const ady = Math.abs(dy);
    const weft = fi >= 0 ? (wefts[fi] as Thread) : undefined;
    const weftDrawn = weft ? (weft.drawn ?? 1) : 0;
    const weftEnd = weft ? weft.from + weftDrawn * (weft.to - weft.from) : 0;
    const bayerRow = (y & 7) << 3;
    const row = y * w;

    // This row of the quiet cloth.
    let iy = 0;
    let fy = 0;
    let rowWeft = false;
    let envelope = 0;
    let taper = 1;
    if (g && y >= g.top && y < g.bottom) {
      const gy = (y - g.originY) / g.pitch;
      iy = Math.round(gy);
      fy = (gy - iy) * 2;
      const edge = (y - g.top) / g.fade;
      envelope = edge >= 1 ? 1 : edge * edge * (3 - 2 * edge);
      if (y >= fringeFrom && g.fringe) {
        const k = (y - fringeFrom) / g.fringe;
        taper = 1 - 0.6 * k;
        envelope *= 1 - 0.75 * k * k;
      } else {
        rowWeft = Math.abs(fy) < T && !takenRows.has(iy);
      }
    }

    for (let x = 0; x < w; x++) {
      const wi = overWarp.idx[x] as number;
      const dx = overWarp.off[x] as number;
      const adx = Math.abs(dx);
      const warp = wi >= 0 ? (warps[wi] as Thread) : undefined;
      let l = 0;
      let ink: Ink = "bone";

      // Is a story thread here? A warp tapers and sways a little along its fringe.
      let warpHere = false;
      let dwx = dx;
      let warpHalf = warp?.half ?? 1;
      if (warp) {
        if (y >= warp.from && y <= warp.to) warpHere = adx <= warpHalf;
        else if (warp.fringe && y > warp.to && y <= warp.to + warp.fringe) {
          const k = (y - warp.to) / warp.fringe;
          dwx = dx - Math.sin(y * 0.55 + wi * 1.7) * 1.1 * k;
          warpHalf = warp.half * (1 - 0.6 * k);
          warpHere = Math.abs(dwx) <= warpHalf;
        }
      }
      const weftHere = weft !== undefined && weftDrawn > 0 && ady <= weft.half && x >= weft.from && x <= weftEnd;
      const warpInk: Ink = warp ? (warp.dye && y <= warp.dye.to ? warp.dye.ink : (warp.ink ?? "bone")) : "bone";
      const weftInk: Ink = weft ? (weft.dye && x <= weft.dye.to ? weft.dye.ink : (weft.ink ?? "bone")) : "bone";

      const cross = warp && weft ? grid[wi * weftCount + fi] : undefined;
      const state = cross?.state ?? "plain";
      const inPatch = cross !== undefined && state !== "plain" && adx <= P && ady <= P;
      const warpTop = warpOnTop(wi, fi, cross);

      // This column of the quiet cloth.
      let ix = 0;
      let fx = 0;
      let colWarp = false;
      if (g && envelope > 0) {
        const gx = (x - g.originX) / g.pitch;
        ix = Math.round(gx);
        fx = (gx - ix) * 2;
        colWarp = Math.abs(fx) < T * taper && !takenCols.has(ix);
      }
      const quiet = g && envelope > 0 ? g.gain * envelope * (g.mask ? 1 - g.mask(x, y) : 1) : 0;

      if (warpHere && weftHere && warp && weft) {
        // A crossing of two story threads: the one on top is seen, a touch raised.
        if (warpTop) {
          l = strand(dwx / warpHalf, y) * (warp.gain ?? 1) * 1.08;
          ink = warpInk;
        } else {
          l = strand(dy / weft.half, x) * (weft.gain ?? 1) * 1.08;
          ink = weftInk;
        }
      } else if (warpHere && warp) {
        l = strand(dwx / warpHalf, y) * (warp.gain ?? 1);
        ink = warpInk;
        // It dips into shadow where a story weft lies over it.
        if (weft && weftDrawn > 0 && !warpTop && x >= weft.from && x <= weftEnd && ady < weft.half * 2.6) {
          l *= 0.4 + 0.6 * clamp01((ady - weft.half) / (weft.half * 1.6));
        } else if (g && quiet > 0 && !inPatch && y < fringeFrom && !takenRows.has(iy)) {
          // It is woven into the quiet cloth: under every other weft of it, and in shadow beside those.
          const over = ((Math.round((warp.at - g.originX) / g.pitch) + iy) & 1) === 0;
          if (!over) {
            const afy = Math.abs(fy);
            if (afy < T) {
              l = strand(fy / T, x) * quiet;
              ink = "bone";
            } else l *= 0.45 + 0.55 * clamp01((afy - T) / (1 - T));
          }
        }
      } else if (weftHere && weft) {
        l = strand(dy / weft.half, x) * (weft.gain ?? 1);
        ink = weftInk;
        if (warp && warpTop && y >= warp.from && y <= warp.to && adx < warp.half * 2.6) {
          l *= 0.4 + 0.6 * clamp01((adx - warp.half) / (warp.half * 1.6));
        }
        // Over the quiet cloth a story weft floats: it is one unbroken thread from end to end.
        // Unresolved: the weft is broken inside the outline. Nothing ties it to this warp.
        if (inPatch && state === "hint" && ((x >> 1) & 1) === 0) l = 0;
      }

      // A signature over its cap: the cap is a line a third of the way down the patch, a little wider than it.
      const capY = -Math.round(P * 0.3);
      if (cross && state === "overcap" && Math.abs(dy - capY) < 1.4 && adx <= P + Math.round(P * 0.32)) {
        l = 0.97;
        ink = "red";
      } else if (inPatch && cross) {
        const m = adx > ady ? adx : ady;
        const onRing = m > P - 1;
        if (state === "lit") {
          const dye = cross.ink ?? "jade";
          const filled = dy >= P - 2 * P * (cross.fill ?? 1) - 0.5;
          if (onRing) {
            l = filled ? 0.98 : ((x + y) & 1) === 0 ? 0.72 : 0;
            ink = dye;
          } else if (filled) {
            // Darned in: a tight little weave of its own, in the evidence's dye.
            const ux = (dx + P) / mini;
            const uy = (dy + P) / mini;
            const cx = Math.floor(ux);
            const cy = Math.floor(uy);
            const t = ((cx + cy) & 1) === 0 ? (ux - cx) * 2 - 1 : (uy - cy) * 2 - 1;
            l = (0.44 + 0.5 * Math.sqrt(Math.max(0, 1 - t * t))) * (0.92 + 0.2 * (cross.glow ?? 0));
            ink = dye;
          }
        } else if (state === "hint") {
          if (onRing) {
            // Where the point is around the outline, so that the dashes march one way.
            let s: number;
            if (ady >= adx) s = dy < 0 ? dx + P : 5 * P - dx;
            else s = dx > 0 ? 3 * P + dy : 7 * P - dy;
            const dash = (((Math.floor(s) - march) % 6) + 6) % 6;
            l = dash < 3 ? 0.94 : 0;
            ink = "amber";
          }
        } else if (state === "displaced") {
          if (onRing) {
            l = 0.96;
            ink = "red";
          } else if (Math.abs(dx + dy) < 1.3) {
            // struck through, corner to corner
            l = 0.95;
            ink = "red";
          } else if ((((Math.round(dx - dy) % 5) + 5) % 5) < 2) {
            l = 0.5;
            ink = "peri";
          } else l *= 0.35;
        } else if (state === "overcap") {
          const hatch = (((Math.round(dx - dy) % 5) + 5) % 5) < 2;
          if (dy < capY) {
            // above the cap: what does not fit
            if (onRing) {
              l = ((x + y) & 1) === 0 ? 0.92 : 0;
              ink = "red";
            } else if (hatch) {
              l = 0.8;
              ink = "red";
            } else l *= 0.3;
          } else if (onRing) {
            l = 0.6;
            ink = "peri";
          } else if (hatch) {
            l = 0.5;
            ink = "peri";
          } else l *= 0.35;
        } else if (state === "reject") {
          const glow = cross.glow ?? 1;
          if (onRing) {
            l = 0.96;
            ink = "red";
          } else if (Math.abs(adx - ady) < 1.25 && m < P - 2) {
            l = 0.62 + 0.36 * glow;
            ink = "red";
          } else {
            l *= 0.55;
          }
        }
      }

      // The tip of a weft on its way across.
      if (weft?.head && weftDrawn > 0 && weftDrawn < 1) {
        const hx = x - weftEnd;
        const r = weft.half * 1.9;
        if (hx * hx + dy * dy < r * r) {
          l = 1;
          ink = weftInk;
        }
      }

      // A crossing that claims something glows a little onto the dark around it.
      if (l === 0 && cross && state !== "plain") {
        const ox = adx > P ? adx - P : 0;
        const oy = ady > P ? ady - P : 0;
        const d = Math.sqrt(ox * ox + oy * oy);
        const reach = P * 0.9;
        if (d < reach && d > 0) {
          const glow = cross.glow ?? 0;
          const strength = state === "lit" ? 0.2 + 0.26 * glow : state === "reject" ? 0.14 + 0.3 * glow : state === "displaced" || state === "overcap" ? 0.16 : 0.1;
          l = strength * (1 - d / reach);
          // an over-cap patch glows red only above its cap: under it, it is still a signer's patch
          ink = state === "lit" ? (cross.ink ?? "jade") : state === "hint" ? "amber" : state === "overcap" && dy > capY ? "peri" : "red";
        }
      }

      // The quiet cloth, where no story thread is: plain weave, each thread in shadow where it goes under.
      if (l === 0 && g && quiet > 0 && (colWarp || rowWeft)) {
        const over = ((ix + iy) & 1) === 0;
        const dyed = colWarp && rowWeft ? g.lit?.get(groundKey(ix, iy)) : undefined;
        if (colWarp && (!rowWeft || over)) {
          l = strand(fx / (T * taper), y);
          if (!rowWeft && !over && y < fringeFrom && !takenRows.has(iy)) l *= 0.45 + 0.55 * clamp01((Math.abs(fy) - T) / (1 - T));
        } else {
          l = strand(fy / T, x);
          if (!colWarp && over && !takenCols.has(ix)) l *= 0.45 + 0.55 * clamp01((Math.abs(fx) - T) / (1 - T));
        }
        if (dyed) {
          l *= Math.min(1, quiet * 1.45);
          ink = dyed;
        } else l *= quiet;
      }

      if (l > 0 && sheen > 0) l *= 1 + sheen * Math.sin(x * 0.045 - y * 0.03 - time * 1.2);

      pixels[row + x] =
        l > (BAYER8[bayerRow | (x & 7)] as number) ? (INKS[ink][l >= 1 ? STEPS - 1 : Math.floor(l * STEPS)] as number) : 0;
    }
  }
}
