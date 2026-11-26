// What the cloth shows in each place it appears: the landing's hero (a ledger of two invoices and
// one transfer, walked through five stages) and the small still swatches at the head of a page.
// The ledger board builds its own model from the real ledger (components/board/boardModel.ts).

import type { Ink } from "./dither";
import { groundKey, type Crossing, type Thread, type WeaveModel } from "./weave";

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
export const easeOut = (x: number) => 1 - (1 - clamp01(x)) ** 3;
export const easeInOut = (x: number) => {
  const k = clamp01(x);
  return k * k * (3 - 2 * k);
};

// ---- The hero --------------------------------------------------------------------------------

/** The five stages of the hero, in order. */
export const HERO_STAGES = ["instructed", "paid", "unresolved", "signed", "verified"] as const;
export type HeroStage = (typeof HERO_STAGES)[number];

/** Which invoice the signer picks in the "signed" stage's what-if. `both` is refused by the rules. */
export type HeroChoice = "A" | "B" | "both";

/**
 * Where the hero's threads sit, as fractions of the band, so that the labels the page puts over
 * the art (HeroBoard) and the art itself agree at every width.
 */
export interface HeroLayout {
  /** x of the two invoice warps */
  warpX: readonly [number, number];
  /** y of the transfer weft, and where it starts */
  weftY: number;
  weftFrom: number;
  /** y at which the warps begin, under their tags */
  warpTop: number;
  /** the distance between the cloth's threads, in CSS pixels (about: it is fitted to the warps) */
  pitch: number;
  /** how bright the quiet cloth is */
  gain: number;
}

// The cloth is the hero's one focal object, so it sits in the middle of its band: the weft runs
// nearly edge to edge and the two invoices hang either side of the centre. On a phone the cloth
// behind them is fainter still, so that two threads and a crossing are all there is to read.
export const HERO_WIDE: HeroLayout = { warpX: [0.4, 0.6], weftY: 0.6, weftFrom: 0.07, warpTop: 0.27, pitch: 48, gain: 0.3 };
export const HERO_NARROW: HeroLayout = { warpX: [0.3, 0.72], weftY: 0.64, weftFrom: 0.045, warpTop: 0.3, pitch: 42, gain: 0.16 };

export interface HeroState {
  stage: HeroStage;
  /** when the stage began, on the art's clock */
  since: number;
  choice: HeroChoice;
  /** when the choice was last made */
  choiceAt: number;
  layout: HeroLayout;
}

/** What each crossing of the hero is, for the words the page puts under it. */
export type HeroCrossing = "none" | "plain" | "hint" | "signer" | "reject";

export function heroCrossings(stage: HeroStage, choice: HeroChoice): [HeroCrossing, HeroCrossing] {
  if (stage === "instructed") return ["none", "none"];
  if (stage === "paid") return ["plain", "plain"];
  if (stage === "unresolved") return ["hint", "hint"];
  if (stage === "signed" && choice === "both") return ["signer", "reject"];
  // Verified shows a report that verifies: the refused second signature never got into it.
  const picked = choice === "B" ? 1 : 0;
  return picked === 0 ? ["signer", "plain"] : ["plain", "signer"];
}

/** The hero's cloth at `t`: the warps fall, the weft is shot across, and the crossings say what is known. */
export function heroModel(w: number, h: number, cell: number, t: number, state: HeroState): WeaveModel {
  const { stage, layout } = state;
  const at = Math.max(0, t - state.since);
  const x0 = Math.round(w * layout.warpX[0]);
  const x1 = Math.round(w * layout.warpX[1]);
  // The cloth's grid is fitted between the two invoices, so that both are threads of it.
  const steps = Math.max(2, Math.round((x1 - x0) / (layout.pitch / cell)));
  const pitch = (x1 - x0) / steps;
  const half = Math.max(2, Math.round(pitch * 0.33));
  const patch = Math.max(5, Math.round(pitch * 0.74));
  const top = Math.round(h * layout.warpTop);
  const fringe = Math.round(pitch * 1.4);
  const bottom = h - fringe - 2;
  const weftY = Math.round(h * layout.weftY);

  const warps: Thread[] = [x0, x1].map((x, i) => {
    // In the first stage the invoices are hung: each warp falls from its tag, the second a beat later.
    const fall = stage === "instructed" ? easeOut((at - i * 0.18) / 0.9) : 1;
    return { at: x, half: half + 1, from: top, to: top + (bottom - top) * fall, fringe: fall >= 1 ? fringe : 0 };
  });

  const from = Math.round(w * layout.weftFrom);
  const to = w - Math.round(w * 0.03);
  const drawn = stage === "instructed" ? 0 : stage === "paid" ? easeInOut(at / 1.15) : 1;
  const weft: Thread = { at: weftY, half: half + 1, from, to, drawn, head: stage === "paid" };
  // Verified: the verifier re-reads the transfer from the chain, and the weft takes the chain's dye.
  if (stage === "verified") weft.dye = { ink: "jade", to: from + (to - from) * easeInOut(at / 1.3) };

  const crossings: Crossing[] = [];
  const kinds = heroCrossings(stage, state.choice);
  const sinceChoice = Math.max(0, t - Math.max(state.since, state.choiceAt));
  kinds.forEach((kind, warp) => {
    // The weft lies over both invoices alike: nothing in the cloth prefers one of them.
    const base = { warp, weft: 0, top: "weft" as const };
    if (kind === "hint") crossings.push({ ...base, state: "hint" });
    else if (kind === "signer") {
      const fresh = stage === "signed";
      crossings.push({ ...base, state: "lit", ink: "peri", fill: fresh ? easeOut(sinceChoice / 0.7) : 1, glow: fresh ? 1 - clamp01(sinceChoice / 1.6) : 0 });
    } else if (kind === "reject") crossings.push({ ...base, state: "reject", glow: 0.25 + 0.75 * (1 - clamp01(sinceChoice / 1.2)) });
    else crossings.push({ ...base, state: "plain" });
  });

  // The quiet cloth thins out toward both ends of the band, so that the eye rests on the crossing.
  const edge = w * 0.2;
  const mask = (x: number) => {
    const d = Math.min(x, w - x) / edge;
    return d >= 1 ? 0 : 1 - d * d * (3 - 2 * d);
  };

  return {
    warps,
    wefts: [weft],
    crossings,
    patch,
    sheen: 0.1,
    ground: { originX: x0, originY: weftY, pitch, half, gain: layout.gain, top: 0, bottom: h - 2, fade: h * 0.22, fringe, mask },
  };
}

// ---- Still swatches --------------------------------------------------------------------------

/** A small piece of cloth for the head of a page. Each page has its own, so they are told apart. */
export type SwatchName = "demo" | "board" | "ledger" | "verify" | "how" | "evidence" | "empty" | "fact-chain" | "fact-signer" | "fact-imported" | "veil";

interface SwatchPlan {
  /** crossings already darned in a dye, in grid steps from the swatch's own crossing */
  lit: ReadonlyArray<readonly [number, number, "jade" | "peri"]>;
  /** what the swatch's own crossing shows; `none` leaves the warps hanging with no weft across them */
  own: "hint" | "reject" | "jade" | "peri" | "plain" | "none";
  /** the swatch's own weft is dyed jade from end to end: a transfer read from the chain */
  chainWeft?: boolean;
}

const SWATCHES: Record<SwatchName, SwatchPlan> = {
  demo: { own: "hint", lit: [[-2, -1, "jade"], [1, -2, "jade"], [2, 1, "peri"], [-3, 1, "jade"]] },
  board: { own: "peri", lit: [[-2, -1, "jade"], [2, -1, "jade"], [-1, 1, "jade"], [3, 1, "jade"]] },
  ledger: { own: "jade", lit: [[-3, -1, "jade"], [-1, 1, "jade"], [2, -2, "jade"], [1, 2, "peri"]] },
  verify: { own: "jade", chainWeft: true, lit: [[-3, -1, "jade"], [-2, 1, "jade"], [-1, -2, "jade"], [2, -1, "jade"], [1, 1, "peri"]] },
  how: { own: "hint", lit: [[-2, 1, "jade"], [2, -1, "peri"]] },
  evidence: { own: "jade", lit: [[-2, -1, "peri"], [2, 1, "jade"], [-3, 1, "jade"]] },
  empty: { own: "hint", lit: [] },
  // The three kinds of fact, each as cloth: a weft the chain vouches for, a crossing a signer
  // darned in, and warps that hang on the file's word alone.
  "fact-chain": { own: "plain", chainWeft: true, lit: [] },
  "fact-signer": { own: "peri", lit: [] },
  "fact-imported": { own: "none", lit: [] },
  veil: { own: "none", lit: [] },
};

/**
 * A still swatch that fills a `w` x `h` buffer: a piece of the quiet cloth with its fringe, a few
 * crossings already darned in, and one bright warp and weft whose crossing is the page's subject.
 */
export function swatchModel(w: number, h: number, cell: number, name: SwatchName): WeaveModel {
  // The veil is the quiet cloth alone, faint, for the ground behind a headline.
  if (name === "veil") {
    const pitch = Math.max(8, Math.round(48 / cell));
    return {
      warps: [],
      wefts: [],
      crossings: [],
      patch: 4,
      ground: { originX: Math.round(w * 0.5), originY: Math.round(h * 0.5), pitch, half: Math.max(2, Math.round(pitch * 0.33)), gain: 0.15, top: 0, bottom: h, fade: h * 0.3 },
    };
  }
  const plan = SWATCHES[name];
  const pitch = Math.max(8, Math.round(39 / cell));
  const half = Math.max(2, Math.round(pitch * 0.33));
  const hanging = plan.own === "none";
  const fringe = hanging ? h : Math.round(pitch * 1.3);
  const cx = Math.round(w * 0.6);
  const cy = Math.round((h - Math.round(pitch * 1.3)) * 0.48);
  const bottom = hanging ? Math.round(h * 0.42) : h - fringe - 2;
  const own = plan.own;
  const lit = new Map<number, Ink>();
  for (const [ix, iy, ink] of plan.lit) lit.set(groundKey(ix, iy), ink);
  const crossings: Crossing[] =
    own === "none"
      ? []
      : own === "plain"
        ? [{ warp: 0, weft: 0, state: "plain", top: "weft" }]
        : own === "hint"
          ? [{ warp: 0, weft: 0, state: "hint", top: "weft" }]
          : own === "reject"
            ? [{ warp: 0, weft: 0, state: "reject", glow: 0.7 }]
            : [{ warp: 0, weft: 0, state: "lit", ink: own, fill: 1 }];
  const weft: Thread = { at: cy, half, from: Math.round(w * 0.08), to: w - 3 };
  if (plan.chainWeft) weft.ink = "jade";
  return {
    warps: [{ at: cx, half, from: 2, to: bottom, fringe: hanging ? Math.round(h * 0.5) : fringe }],
    wefts: hanging ? [] : [weft],
    crossings,
    patch: Math.max(5, Math.round(pitch * 0.7)),
    ground: { originX: cx, originY: cy, pitch, half, gain: 0.5, top: 0, bottom: h - 2, fade: h * 0.18, fringe, lit },
  };
}
