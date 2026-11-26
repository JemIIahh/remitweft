// RemitWeft's art is woven cloth, drawn as a field of light and then dithered to a handful of inks
// with an 8x8 Bayer matrix into a small buffer that the page scales up with hard edges. Nothing
// here touches the DOM, so it runs the same in a test.

/** The 8x8 Bayer matrix, as thresholds between 0 and 1. */
export const BAYER8 = Float32Array.from(
  [
    0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26, 12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30,
    54, 22, 3, 35, 11, 43, 1, 33, 9, 41, 51, 19, 59, 27, 49, 17, 57, 25, 15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23,
    61, 29, 53, 21,
  ],
  (n) => (n + 0.5) / 64,
);

export type Rgb = readonly [number, number, number];

/** Steps of light in a ramp: a lit pixel is shaded by how bright the point under it is. */
export const STEPS = 32;

/** A ramp from `dark` to `light`, as RGBA words for a little-endian ImageData. */
export function ramp(dark: Rgb, light: Rgb): Uint32Array {
  const out = new Uint32Array(STEPS);
  for (let i = 0; i < STEPS; i++) {
    const k = i / (STEPS - 1);
    const r = Math.round(dark[0] + (light[0] - dark[0]) * k);
    const g = Math.round(dark[1] + (light[1] - dark[1]) * k);
    const b = Math.round(dark[2] + (light[2] - dark[2]) * k);
    out[i] = ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0;
  }
  return out;
}

/**
 * The cloth's dyes. Bone is undyed thread. The other four are the evidence colours and mean the
 * same thing here as on every chip: jade CHAIN, periwinkle SIGNER, amber a hint, red a rejection.
 */
export type Ink = "bone" | "jade" | "peri" | "amber" | "red";

export const INKS: Record<Ink, Uint32Array> = {
  bone: ramp([50, 53, 50], [242, 239, 230]),
  jade: ramp([14, 70, 57], [128, 240, 204]),
  peri: ramp([40, 46, 122], [182, 194, 255]),
  amber: ramp([112, 72, 10], [255, 200, 98]),
  red: ramp([118, 26, 20], [255, 128, 112]),
};

/** Whether light `l` (0..1) shows at buffer pixel (x, y). */
export function shows(l: number, x: number, y: number): boolean {
  return l > (BAYER8[((y & 7) << 3) | (x & 7)] as number);
}

/** The RGBA word of `ink` at light `l`. */
export function inkWord(ink: Ink, l: number): number {
  const step = l >= 1 ? STEPS - 1 : l <= 0 ? 0 : Math.floor(l * STEPS);
  return INKS[ink][step] as number;
}
