/**
 * The palette, as values. `app.css` declares the same hexes in `@theme`; `tokens.test.ts` holds the two
 * together and checks every text pairing against WCAG AA.
 *
 * One dark ground, bone type, and ONE accent: jade. Jade is also the colour of CHAIN evidence
 * ("what the chain proves"). The evidence colours are never used as decoration.
 */
export const TOKENS = {
  ink: "#090b0b",
  panel: "#101312",
  raised: "#171b1a",
  line: "#232927",
  bone: "#ece9e0",
  paper: "#e4e2d9",
  muted: "#9b9c93",
  dim: "#666962",
  jade: "#5fd4b1",
  peri: "#9aa8ff",
  imported: "#b9b5aa",
  amber: "#f0b34a",
  red: "#ff7566",
  // the same five on the one light (paper) card
  "jade-deep": "#0f5b49",
  "peri-deep": "#3b47b5",
  "imported-deep": "#55534c",
  "amber-deep": "#7d5200",
  "red-deep": "#ad2418",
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
