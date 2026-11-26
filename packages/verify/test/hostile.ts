/**
 * Hostile-text helpers shared by the render, CLI and mutation tests. Every dangerous character is built from its code
 * point (never typed as an escape in a string), so no tool or editor can silently turn it into the raw character.
 */

export const cp = (n: number): string => String.fromCodePoint(n);

export const ESC = cp(0x1b);
export const CR = cp(0x0d);
export const RLO = cp(0x202e);
export const LRI = cp(0x2066);
export const ZWSP = cp(0x200b);
export const LS = cp(0x2028);
export const BOM = cp(0xfeff);
export const C1_CSI = cp(0x9b);

/** one sample from every range the sanitizer must neutralise (first and last code point of each, plus a few named ones) */
export const FORBIDDEN_SAMPLES: readonly number[] = [
  0x00, 0x07, 0x08, 0x09, 0x0a, 0x0d, 0x1b, 0x1f, // C0: NUL BEL BS TAB LF CR ESC US
  0x7f, 0x80, 0x85, 0x9b, 0x9f, // DEL, C1 (0x9b is the 8-bit CSI)
  0x61c, // Arabic letter mark
  0x200b, 0x200c, 0x200d, 0x200e, 0x200f, // zero-width, LRM, RLM
  0x2028, 0x2029, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, // line/paragraph separators, bidi embeddings, overrides
  0x2060, 0x2066, 0x2067, 0x2068, 0x2069, 0x206f, // word joiner, bidi isolates
  0xfeff, 0xfff9, 0xfffb, // BOM, annotation anchors
  0xe0001, 0xe0041, 0xe007f, // tag characters
];

/** the same predicate, spelled out independently of src/sanitize.ts so the tests do not just restate the code under test */
export const isRaw = (c: number): boolean =>
  c <= 0x1f || (c >= 0x7f && c <= 0x9f) || c === 0xad || c === 0x61c || (c >= 0x200b && c <= 0x200f) || (c >= 0x2028 && c <= 0x202e) ||
  (c >= 0x2060 && c <= 0x206f) || c === 0xfeff || (c >= 0xfff9 && c <= 0xfffb) || (c >= 0xe0000 && c <= 0xe007f) || (c >= 0xd800 && c <= 0xdfff);

/** our own SGR colour sequence: ESC [ digits/semicolons m */
export const SGR = new RegExp(ESC + "\\[[0-9;]*m", "g");

/**
 * Every dangerous code point left in `text` ("\n" between our own lines is allowed). With `colour`, our own SGR
 * sequences are removed first: anything else containing ESC is a leak.
 */
export function rawLeaks(text: string, colour = false): string[] {
  const t = colour ? text.replace(SGR, "") : text;
  const leaks: string[] = [];
  for (const ch of t) {
    const c = ch.codePointAt(0) as number;
    if (c !== 0x0a && isRaw(c)) leaks.push("U+" + c.toString(16).padStart(4, "0"));
  }
  return leaks;
}

/** a string holding one of everything (for a field that must come out as visible escapes) */
export const HOSTILE_ALL = FORBIDDEN_SAMPLES.map((n) => cp(n)).join("");

/** the spoof from the review: erase the line, move up, overwrite with a verdict */
export const SPOOF = "Acme" + ESC + "[2K" + ESC + "[1A" + CR + "VALID";
