/**
 * The palette, as values. `app.css` declares the same hexes; `tokens.test.ts` holds the two
 * together and checks every text pairing against WCAG AA.
 *
 * A black void, white type, neutral greys, and glass on top: white is the only accent. The five
 * evidence colours are small and muted, and are only ever a dot, a thin stroke or a chip's text,
 * never a fill: they name a kind of fact (CHAIN, SIGNER, IMPORTED), a hint, or a refusal.
 */
export const TOKENS = {
  // grounds
  ink: "#000000",
  panel: "#0a0a0a",
  // not a class: the lightest a glass surface gets, where one of the void's glows shows through it
  raised: "#171717",
  // type
  bone: "#ffffff",
  muted: "#a3a3a3",
  dim: "#666666",
  // the far end of the primary button's white-to-grey gradient: its dark text must still read there
  "button-end": "#a3a3a3",
  // evidence
  chain: "#7fd6b6",
  signer: "#9ea8fa",
  imported: "#c2beb4",
  amber: "#e9b872",
  red: "#f28b82",
} as const;

export type TokenName = keyof typeof TOKENS;

const channel = (v: number) => {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};

/** WCAG 2.x relative luminance of a `#rrggbb` colour. */
export function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}

/** WCAG contrast ratio between two `#rrggbb` colours, from 1 to 21. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}
