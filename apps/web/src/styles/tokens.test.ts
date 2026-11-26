import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TOKENS, contrast } from "./tokens";

const css = readFileSync(new URL("./app.css", import.meta.url), "utf8");
const cssValue = (name: string) => css.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, "i"))?.[1]?.toLowerCase();

describe("tokens", () => {
  it("app.css declares the same ground and type colours", () => {
    for (const name of ["ink", "panel", "bone", "muted", "dim", "button-end"] as const) {
      expect(cssValue(`color-${name}`), name).toBe(TOKENS[name]);
    }
  });

  it("app.css declares the same evidence colours", () => {
    expect(cssValue("ev-chain")).toBe(TOKENS.chain);
    expect(cssValue("ev-signer")).toBe(TOKENS.signer);
    expect(cssValue("ev-imported")).toBe(TOKENS.imported);
    expect(cssValue("ev-hint")).toBe(TOKENS.amber);
    expect(cssValue("ev-bad")).toBe(TOKENS.red);
  });

  it("text is AA (4.5:1) on every ground it sits on", () => {
    // Glass lets the void's glows through, so the lightest ground a word can sit on is `raised`.
    for (const ground of ["ink", "panel", "raised"] as const) {
      for (const text of ["bone", "muted", "chain", "signer", "imported", "amber", "red"] as const) {
        expect(contrast(TOKENS[text], TOKENS[ground]), `${text} on ${ground}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("the primary button's dark words are AA from its white end to its grey end", () => {
    expect(contrast(TOKENS.ink, TOKENS.bone)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(TOKENS.ink, TOKENS["button-end"])).toBeGreaterThanOrEqual(4.5);
  });

  it("a field's edge and a quiet group label are 3:1 on the ground (WCAG 1.4.11 and large text)", () => {
    for (const ground of ["ink", "panel", "raised"] as const) {
      expect(contrast(TOKENS.dim, TOKENS[ground]), `dim on ${ground}`).toBeGreaterThanOrEqual(3);
    }
  });

  it("the two evidence colours differ in lightness, not only in hue", () => {
    // Told apart without colour vision: CHAIN is clearly lighter than SIGNER on the dark ground.
    expect(contrast(TOKENS.chain, TOKENS.signer)).toBeGreaterThanOrEqual(1.2);
  });
});
