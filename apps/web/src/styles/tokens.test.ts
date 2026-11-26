import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TOKENS, contrast } from "./tokens";

const css = readFileSync(new URL("./app.css", import.meta.url), "utf8");
const cssValue = (name: string) => css.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, "i"))?.[1]?.toLowerCase();

describe("tokens", () => {
  it("app.css declares the same ground and type colours", () => {
    for (const name of ["ink", "panel", "raised", "line", "bone", "paper", "muted", "dim", "jade"] as const) {
      expect(cssValue(`color-${name}`), name).toBe(TOKENS[name]);
    }
  });

  it("app.css declares the same evidence colours, dark and on paper", () => {
    const dark = css.slice(css.indexOf(":root {"), css.indexOf(".on-paper {"));
    const paper = css.slice(css.indexOf(".on-paper {"), css.indexOf("@theme inline"));
    const read = (block: string, name: string) => block.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, "i"))?.[1]?.toLowerCase();
    expect(read(dark, "ev-chain")).toBe(TOKENS.jade);
    expect(read(dark, "ev-signer")).toBe(TOKENS.peri);
    expect(read(dark, "ev-imported")).toBe(TOKENS.imported);
    expect(read(dark, "ev-hint")).toBe(TOKENS.amber);
    expect(read(dark, "ev-bad")).toBe(TOKENS.red);
    expect(read(paper, "ev-chain")).toBe(TOKENS["jade-deep"]);
    expect(read(paper, "ev-signer")).toBe(TOKENS["peri-deep"]);
    expect(read(paper, "ev-imported")).toBe(TOKENS["imported-deep"]);
    expect(read(paper, "ev-hint")).toBe(TOKENS["amber-deep"]);
    expect(read(paper, "ev-bad")).toBe(TOKENS["red-deep"]);
  });

  it("text is AA (4.5:1) on every ground it sits on", () => {
    for (const ground of ["ink", "panel", "raised"] as const) {
      for (const text of ["bone", "muted", "jade", "peri", "imported", "amber", "red"] as const) {
        expect(contrast(TOKENS[text], TOKENS[ground]), `${text} on ${ground}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    for (const text of ["ink", "jade-deep", "peri-deep", "imported-deep", "amber-deep", "red-deep"] as const) {
      expect(contrast(TOKENS[text], TOKENS.paper), `${text} on paper`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("a field's edge and a quiet group label are 3:1 on the ground (WCAG 1.4.11 and large text)", () => {
    expect(contrast(TOKENS.dim, TOKENS.ink)).toBeGreaterThanOrEqual(3);
    expect(contrast(TOKENS.dim, TOKENS.panel)).toBeGreaterThanOrEqual(3);
  });

  it("the two evidence dyes differ in lightness, not only in hue", () => {
    // Told apart without colour vision: jade is clearly lighter than periwinkle on the dark ground.
    expect(contrast(TOKENS.jade, TOKENS.peri)).toBeGreaterThanOrEqual(1.2);
  });
});
