import { getAddress } from "viem";
import type { Address, Hex32 } from "@remitweft/core";

/** EIP-55 checksummed address for display (data stays lowercase). */
export const checksum = (a: string): string => {
  try {
    return getAddress(a);
  } catch {
    return a;
  }
};

/** 0x1234…abcd */
export const shortHex = (h: string, head = 6, tail = 4): string => (h.length > head + tail + 3 ? `${h.slice(0, 2 + head)}…${h.slice(-tail)}` : h);
export const shortAddr = (a: Address | string): string => shortHex(checksum(a), 4, 4);

export const shortTx = (txHash: Hex32 | string, logIndex?: number): string => `${shortHex(txHash, 8, 6)}${logIndex === undefined ? "" : `#${logIndex}`}`;

export type Align = "l" | "r";

/** Plain left/right aligned columns, two spaces apart, no trailing spaces. */
export function table(rows: string[][], align: Align[], indent = 2): string[] {
  const widths: number[] = [];
  for (const r of rows) r.forEach((c, i) => (widths[i] = Math.max(widths[i] ?? 0, c.length)));
  return rows.map((r) =>
    (" ".repeat(indent) + r.map((c, i) => (align[i] === "r" ? c.padStart(widths[i] ?? 0) : c.padEnd(widths[i] ?? 0))).join("  ")).trimEnd(),
  );
}

export const plural = (n: number, one: string, many = one + "s"): string => `${n} ${n === 1 ? one : many}`;

/** bytes of a 0x-hex string */
export const byteLength = (h: string): number => Math.max(0, (h.length - 2) / 2);
