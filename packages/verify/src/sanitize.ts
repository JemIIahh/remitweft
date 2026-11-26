/**
 * The ONLY way untrusted text reaches a terminal (isomorphic, no Node APIs).
 *
 * A report is attacker-controlled input. Its strings (invoice ids, supplier names, even field names) and the text of
 * RPC errors end up in human output, where an ESC/CSI sequence, a carriage return, a cursor move or a bidi override
 * could overwrite or reorder "INVALID" into "VALID". So:
 *
 *  - `sanitize(value)` is the sole constructor of display text from anything not written in this repository. It shows
 *    control, DEL/C1, line/paragraph-separator, bidi, zero-width and other invisible characters (and lone surrogates)
 *    as visible escapes such as \u001b (tab becomes a space), and caps the length.
 *  - Its result is a `SafeText` object, not a string. `ui` (a tagged template) accepts only `SafeText` and numbers
 *    between its literal parts, so a raw string cannot be interpolated into a line: it fails to compile, and at run
 *    time it throws.
 *
 * The forbidden set is a table of numeric code-point ranges (not a regex full of escapes), so it can be read and
 * reviewed character by character.
 */

/** Inclusive code point ranges that no honest report text contains (the pain.001 parser refuses the same set). */
const FORBIDDEN_RANGES: readonly (readonly [number, number])[] = [
  [0x0000, 0x001f], // C0 controls: NUL, BEL, backspace, TAB, LF, CR, ESC ...
  [0x007f, 0x009f], // DEL and the C1 controls (including the 8-bit CSI, 0x9b)
  [0x061c, 0x061c], // Arabic letter mark
  [0x200b, 0x200f], // zero-width space/joiners, LRM, RLM
  [0x2028, 0x202e], // line and paragraph separators, bidi embeddings and overrides (LRE RLE PDF LRO RLO)
  [0x2060, 0x206f], // word joiner, invisible operators, bidi isolates (LRI RLI FSI PDI), deprecated format controls
  [0xfeff, 0xfeff], // BOM / zero-width no-break space
  [0xfff9, 0xfffb], // interlinear annotation anchors
  [0xd800, 0xdfff], // lone surrogates (a well-formed pair is one code point and never reaches this table)
  [0xe0000, 0xe007f], // invisible tag characters
];

/** Not refused in a report (a name may hold a soft hyphen), but never worth rendering as itself. */
const DISPLAY_ONLY_RANGES: readonly (readonly [number, number])[] = [[0x00ad, 0x00ad]];

const inRanges = (cp: number, ranges: readonly (readonly [number, number])[]): boolean => ranges.some(([lo, hi]) => cp >= lo && cp <= hi);

/** True if this code point may never appear in report text. */
export const isForbiddenCodePoint = (cp: number): boolean => inRanges(cp, FORBIDDEN_RANGES);

/** `\u001b` for BMP code points, `\u{e0041}` beyond. A visible, harmless rendering of one character. */
export function escapeCodePoint(cp: number): string {
  const hex = cp.toString(16);
  return cp <= 0xffff ? "\\u" + hex.padStart(4, "0") : "\\u{" + hex + "}";
}

/** The first forbidden character of `s` as a visible escape (for a schema message), or null if there is none. */
export function firstForbiddenChar(s: string): string | null {
  for (const ch of s) {
    const cp = ch.codePointAt(0) as number;
    if (isForbiddenCodePoint(cp)) return escapeCodePoint(cp);
  }
  return null;
}

/** True if `s` contains any character from the forbidden set. */
export const hasForbiddenChar = (s: string): boolean => firstForbiddenChar(s) !== null;

export const FIELD_MAX = 200;
export const MESSAGE_MAX = 500;

const CREATE = Symbol("SafeText.create");

/** Display text that has been made safe. Only `sanitize`, `own`, `style`, `ui` and `joinSafe` create one. */
export class SafeText {
  /** a private field makes the type nominal: an object literal with a `text` property is not a SafeText */
  readonly #brand = true;
  readonly text: string;
  /** @internal use sanitize(), own(), style(), ui() or joinSafe() */
  constructor(text: string, token: symbol) {
    if (token !== CREATE) throw new TypeError("SafeText can only be created by sanitize(), own(), style(), ui() or joinSafe()");
    this.text = text;
  }
  toString(): string {
    return this.#brand ? this.text : "";
  }
}

/**
 * Untrusted value -> safe display text. Every forbidden character becomes a visible escape (a tab becomes a space) and
 * the result is capped at `max` UTF-16 units (with a trailing "…"), so a huge value cannot push anything off screen.
 */
export function sanitize(value: unknown, max: number = FIELD_MAX): SafeText {
  const s = typeof value === "string" ? value : String(value);
  let out = "";
  for (const ch of s) {
    const cp = ch.codePointAt(0) as number;
    const piece = cp === 0x09 ? " " : isForbiddenCodePoint(cp) || inRanges(cp, DISPLAY_ONLY_RANGES) ? escapeCodePoint(cp) : ch;
    if (out.length + piece.length > max) return new SafeText(out + "…", CREATE);
    out += piece;
  }
  return new SafeText(out, CREATE);
}

/** Text written in this repository (a literal, or a value built only from literals and numbers). Never pass report or RPC text here. */
export const own = (literal: string): SafeText => new SafeText(literal, CREATE);

/** Wrap safe text in our own style codes (the palette's only way in). */
export const style = (t: SafeText, before: string, after: string): SafeText => new SafeText(before + t.text + after, CREATE);

/**
 * Build one line: literal text is ours, and every interpolated value must be SafeText (or a number).
 *   ui`FAIL  ${sanitize(check.title)}`
 * A plain string between the literals does not type-check, and throws at run time.
 */
export function ui(parts: TemplateStringsArray, ...values: (SafeText | number)[]): SafeText {
  let out = parts[0] ?? "";
  values.forEach((v, i) => {
    if (typeof v === "number") out += String(v);
    else if (v instanceof SafeText) out += v.text;
    else throw new TypeError("ui`` accepts only SafeText or numbers: wrap untrusted text in sanitize()");
    out += parts[i + 1] ?? "";
  });
  return new SafeText(out, CREATE);
}

export const joinSafe = (items: readonly SafeText[], separator: string): SafeText => new SafeText(items.map((t) => t.text).join(separator), CREATE);

/**
 * JSON.stringify for `--json`. JSON.stringify already escapes the C0 controls and lone surrogates, but it writes DEL, the
 * C1 controls, U+2028/2029, bidi controls and zero-width characters through as raw bytes. Every such character can only
 * occur inside a JSON string, so replacing it by its \uXXXX escape keeps the text valid JSON that parses to the same
 * value, while no raw control or bidi byte ever reaches the terminal.
 */
export function safeJson(value: unknown, space?: number): string {
  const text = JSON.stringify(value, null, space) ?? "null";
  let out = "";
  for (const ch of text) {
    const cp = ch.codePointAt(0) as number;
    // a raw line feed can only be the indentation JSON.stringify itself wrote (a line feed inside a string is already written as a backslash and an n)
    if (cp !== 0x0a && (isForbiddenCodePoint(cp) || inRanges(cp, DISPLAY_ONLY_RANGES))) {
      for (let i = 0; i < ch.length; i++) out += "\\u" + ch.charCodeAt(i).toString(16).padStart(4, "0");
    } else out += ch;
  }
  return out;
}
