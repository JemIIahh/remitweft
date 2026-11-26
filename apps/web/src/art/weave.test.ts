import { describe, expect, it } from "vitest";
import { INKS } from "./dither";
import { heroCrossings, heroModel, HERO_WIDE, swatchModel } from "./scenes";
import { drawWeave, nearest, warpOnTop, type WeaveModel } from "./weave";

const W = 96;
const H = 64;
const draw = (model: WeaveModel, time = 0) => {
  const pixels = new Uint32Array(W * H);
  drawWeave(model, W, H, time, pixels);
  return pixels;
};
const inks = (pixels: Uint32Array, ink: keyof typeof INKS) => {
  const set = new Set(INKS[ink]);
  let n = 0;
  for (const p of pixels) if (p !== 0 && set.has(p)) n += 1;
  return n;
};
const litIn = (pixels: Uint32Array, x0: number, x1: number, y0: number, y1: number) => {
  let n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (pixels[y * W + x] !== 0) n += 1;
  return n;
};

const warp = { at: 48, half: 3, from: 4, to: 56 };
const weft = { at: 32, half: 3, from: 8, to: 88 };

describe("nearest", () => {
  it("finds the closest thread and the signed distance to it", () => {
    const near = nearest([{ at: 10, half: 2, from: 0, to: 9 }, { at: 30, half: 2, from: 0, to: 9 }], 40);
    expect(near.idx[0]).toBe(0);
    expect(near.idx[25]).toBe(1);
    expect(near.off[12]).toBe(2);
    expect(near.off[27]).toBe(-3);
  });
  it("says there is no thread when there is none", () => {
    expect(nearest([], 4).idx[2]).toBe(-1);
  });
});

describe("drawWeave", () => {
  it("lights a warp where it hangs and nothing far from it", () => {
    const pixels = draw({ warps: [warp], wefts: [], crossings: [], patch: 6 });
    expect(litIn(pixels, 45, 52, 10, 50)).toBeGreaterThan(100);
    expect(litIn(pixels, 0, 30, 0, H)).toBe(0);
    expect(litIn(pixels, 45, 52, 60, H)).toBe(0);
  });

  it("lays a weft only as far as it has been drawn", () => {
    const half = draw({ warps: [], wefts: [{ ...weft, drawn: 0.5 }], crossings: [], patch: 6 });
    expect(litIn(half, 10, 46, 29, 36)).toBeGreaterThan(50);
    expect(litIn(half, 56, 88, 29, 36)).toBe(0);
    const none = draw({ warps: [], wefts: [{ ...weft, drawn: 0 }], crossings: [], patch: 6 });
    expect(litIn(none, 0, W, 0, H)).toBe(0);
  });

  it("darns a lit crossing in the evidence's dye and leaves a plain one undyed", () => {
    const plain = draw({ warps: [warp], wefts: [weft], crossings: [{ warp: 0, weft: 0, state: "plain" }], patch: 6 });
    expect(inks(plain, "jade") + inks(plain, "peri")).toBe(0);
    const chain = draw({ warps: [warp], wefts: [weft], crossings: [{ warp: 0, weft: 0, state: "lit", ink: "jade", fill: 1 }], patch: 6 });
    expect(inks(chain, "jade")).toBeGreaterThan(60);
    expect(inks(chain, "peri")).toBe(0);
    const signer = draw({ warps: [warp], wefts: [weft], crossings: [{ warp: 0, weft: 0, state: "lit", ink: "peri", fill: 1 }], patch: 6 });
    expect(inks(signer, "peri")).toBeGreaterThan(60);
  });

  it("fills a part-paid crossing part of the way", () => {
    const full = inks(draw({ warps: [warp], wefts: [weft], crossings: [{ warp: 0, weft: 0, state: "lit", ink: "jade", fill: 1 }], patch: 6 }), "jade");
    const half = inks(draw({ warps: [warp], wefts: [weft], crossings: [{ warp: 0, weft: 0, state: "lit", ink: "jade", fill: 0.5 }], patch: 6 }), "jade");
    expect(half).toBeLessThan(full * 0.8);
    expect(half).toBeGreaterThan(full * 0.3);
  });

  it("outlines a hint in amber and crosses a refusal in red, and neither is an evidence dye", () => {
    const hint = draw({ warps: [warp], wefts: [weft], crossings: [{ warp: 0, weft: 0, state: "hint" }], patch: 6 });
    expect(inks(hint, "amber")).toBeGreaterThan(10);
    expect(inks(hint, "jade") + inks(hint, "peri")).toBe(0);
    const reject = draw({ warps: [warp], wefts: [weft], crossings: [{ warp: 0, weft: 0, state: "reject", glow: 1 }], patch: 6 });
    expect(inks(reject, "red")).toBeGreaterThan(30);
  });

  it("draws the two signatures that count for nothing apart from each other, and from one that counts", () => {
    const at = (state: "lit" | "displaced" | "overcap") => draw({ warps: [warp], wefts: [weft], crossings: [{ warp: 0, weft: 0, state, ink: "peri", fill: 1 }], patch: 8 });
    const set = (ink: keyof typeof INKS) => new Set(INKS[ink]);
    // how much of an ink lies above and below the crossing's middle, inside the patch's columns
    const split = (pixels: Uint32Array, ink: keyof typeof INKS) => {
      const dye = set(ink);
      let above = 0;
      let below = 0;
      for (let y = 20; y < 44; y++) for (let x = 36; x < 60; x++) if (dye.has(pixels[y * W + x]!)) y < 32 ? (above += 1) : (below += 1);
      return { above, below };
    };
    const counted = at("lit");
    const displaced = at("displaced");
    const over = at("overcap");
    // a signature that counts has no red at all
    expect(inks(counted, "red")).toBe(0);
    // both of the others keep the signer's periwinkle, thinner than a patch that counts, and say why in red
    for (const pixels of [displaced, over]) {
      expect(inks(pixels, "red")).toBeGreaterThan(20);
      expect(inks(pixels, "peri")).toBeGreaterThan(10);
      expect(inks(pixels, "peri")).toBeLessThan(inks(counted, "peri"));
      expect(inks(pixels, "jade")).toBe(0);
    }
    // displaced: struck corner to corner, so its red is spread evenly above and below
    const d = split(displaced, "red");
    expect(Math.abs(d.above - d.below)).toBeLessThan((d.above + d.below) * 0.25);
    // over the cap: the red is the cap and what rises past it, so it sits in the upper part, and the cap runs wider than the patch
    const o = split(over, "red");
    expect(o.above).toBeGreaterThan(o.below * 4);
    const capRow = 32 - Math.round(8 * 0.3);
    const red = set("red");
    expect(red.has(over[capRow * W + 48 + 10]!)).toBe(true);
    expect(red.has(displaced[capRow * W + 48 + 10]!)).toBe(false);
    expect(over).not.toEqual(displaced);
  });

  it("dyes a weft only as far as it is told", () => {
    const pixels = draw({ warps: [], wefts: [{ ...weft, dye: { ink: "jade", to: 40 } }], crossings: [], patch: 6 });
    expect(inks(pixels, "jade")).toBeGreaterThan(40);
    const right = new Uint32Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 60; x < W; x++) right[y * W + x] = pixels[y * W + x] as number;
    expect(inks(right, "jade")).toBe(0);
  });

  it("is the same picture for the same model and time", () => {
    const model = heroModel(W, H, 3, 12, { stage: "unresolved", since: 0, choice: "A", choiceAt: 0, layout: HERO_WIDE });
    expect([...draw(model, 3)]).toEqual([...draw(model, 3)]);
  });
});

describe("warpOnTop", () => {
  it("alternates like plain weave unless a crossing says otherwise", () => {
    expect(warpOnTop(0, 0)).toBe(true);
    expect(warpOnTop(0, 1)).toBe(false);
    expect(warpOnTop(0, 0, { warp: 0, weft: 0, state: "plain", top: "weft" })).toBe(false);
  });
});

describe("the hero's story", () => {
  it("claims nothing before the transfer, and only hints once it has arrived", () => {
    expect(heroCrossings("instructed", "A")).toEqual(["none", "none"]);
    expect(heroCrossings("paid", "A")).toEqual(["plain", "plain"]);
    expect(heroCrossings("unresolved", "A")).toEqual(["hint", "hint"]);
  });
  it("lights one crossing for the signer, and refuses the second when both are asked for", () => {
    expect(heroCrossings("signed", "A")).toEqual(["signer", "plain"]);
    expect(heroCrossings("signed", "B")).toEqual(["plain", "signer"]);
    expect(heroCrossings("signed", "both")).toEqual(["signer", "reject"]);
    expect(heroCrossings("verified", "both")).toEqual(["signer", "plain"]);
  });
  it("never dyes an invoice's warp: an IMPORTED thread is not shown as verified", () => {
    for (const stage of ["instructed", "paid", "unresolved", "signed", "verified"] as const) {
      const model = heroModel(480, 125, 3, 1e6, { stage, since: 0, choice: "A", choiceAt: 0, layout: HERO_WIDE });
      for (const thread of model.warps) {
        expect(thread.ink ?? "bone").toBe("bone");
        expect(thread.dye).toBeUndefined();
      }
    }
  });
  it("dyes the transfer jade only once it has been verified", () => {
    const at = (stage: "signed" | "verified") => heroModel(480, 125, 3, 1e6, { stage, since: 0, choice: "A", choiceAt: 0, layout: HERO_WIDE }).wefts[0]?.dye;
    expect(at("signed")).toBeUndefined();
    expect(at("verified")?.ink).toBe("jade");
  });
  it("builds a swatch for every page", () => {
    for (const name of ["demo", "board", "ledger", "verify", "how", "evidence", "empty"] as const) {
      const model = swatchModel(110, 60, 3, name);
      expect(model.warps).toHaveLength(1);
      expect(model.crossings).toHaveLength(1);
    }
  });
});
