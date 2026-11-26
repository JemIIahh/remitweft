import { getAddress, type Address } from "viem";
import { EXPLORER_URL, QUSDC_DECIMALS } from "@remitweft/core";

const ONE = 10n ** BigInt(QUSDC_DECIMALS);

/**
 * Base units -> display string. Always at least 2 decimals, never more than 6, no float math.
 * "50000000" -> "50.00", "25500000" -> "25.50", "1" -> "0.000001", thousands separated by thin commas.
 */
export function formatQusdc(units: string | bigint, opts: { group?: boolean } = {}): string {
  const v = typeof units === "bigint" ? units : BigInt(units);
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const whole = abs / ONE;
  let frac = (abs % ONE).toString().padStart(QUSDC_DECIMALS, "0").replace(/0+$/, "");
  if (frac.length < 2) frac = frac.padEnd(2, "0");
  const w = opts.group === false ? whole.toString() : whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${neg ? "−" : ""}${w}.${frac}`;
}

export type ParsedAmount = { ok: true; units: bigint } | { ok: false; error: string };

/** Display string typed by a person -> base units. Rejects >6 decimals, negatives, junk. No floats. */
export function parseQusdc(input: string): ParsedAmount {
  const s = input.trim().replace(/,/g, "");
  if (s === "") return { ok: false, error: "Enter an amount." };
  if (s.startsWith("-")) return { ok: false, error: "Amount can't be negative." };
  if (!/^\d*\.?\d*$/.test(s) || s === ".") return { ok: false, error: "Use digits and one decimal point, like 25.00." };
  const [w = "0", f = ""] = s.split(".");
  if (f.length > QUSDC_DECIMALS) return { ok: false, error: `QUSDC has ${QUSDC_DECIMALS} decimals; use at most ${QUSDC_DECIMALS}.` };
  return { ok: true, units: BigInt(w === "" ? "0" : w) * ONE + BigInt(f.padEnd(QUSDC_DECIMALS, "0") || "0") };
}

/** 0..1 as a number for CSS only (never for accounting). */
export function ratio(part: string | bigint, whole: string | bigint): number {
  const p = BigInt(part);
  const w = BigInt(whole);
  if (w <= 0n || p <= 0n) return 0;
  if (p >= w) return 1;
  return Number((p * 10000n) / w) / 10000;
}

export function shortHex(h: string, head = 6, tail = 4): string {
  return h.length <= head + tail + 2 ? h : `${h.slice(0, 2 + head)}…${h.slice(-tail)}`;
}

export function checksum(a: string): Address {
  try {
    return getAddress(a);
  } catch {
    return a as Address;
  }
}

export const explorerTx = (hash: string) => `${EXPLORER_URL}/tx/${hash}`;
export const explorerAddr = (a: string) => `${EXPLORER_URL}/address/${a}`;

/** "1990:0x3f43…:0xabc…:0" -> parts */
export function splitEventKey(k: string) {
  const [chainId = "", token = "", txHash = "", logIndex = "0"] = k.split(":");
  return { chainId: Number(chainId), token, txHash, logIndex: Number(logIndex) };
}

export const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;
