import { QUSDC_DECIMALS } from "@remitweft/core";

/** Thrown for an amount the user typed that cannot be a QUSDC amount. The message is a plain sentence. */
export class AmountError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AmountError";
  }
}

/** Largest amount accepted at the keyboard, in base units (10^30, the same ceiling the pain.001 parser uses). */
export const MAX_BASE_UNITS = 10n ** 30n;

const clip = (s: string) => (s.length > 40 ? s.slice(0, 40) + "…" : s);

export interface ParseOptions {
  /** accept 0 (default: the amount must be greater than zero) */
  allowZero?: boolean;
  /** how the amount is called in error messages, e.g. "--amount" */
  what?: string;
}

/**
 * QUSDC decimal string -> integer base units (6 decimals), by string math only: never a float, never an exponent.
 * Accepts `5`, `5.5`, `5.50`, `0.000001`, `1000000`. Rejects signs, exponents, thousands separators, a bare `.`,
 * a trailing `.`, hex, whitespace inside, and more than 6 fraction digits (that would be sub-unit dust).
 */
export function parseQusdc(raw: string, opts: ParseOptions = {}): bigint {
  const what = opts.what ?? "amount";
  const text = typeof raw === "string" ? raw.trim() : "";
  if (text === "") throw new AmountError(`${what} is empty: write a QUSDC amount such as 5 or 2.50`);
  const m = /^(\d+)(?:\.(\d+))?$/.exec(text);
  if (!m) {
    throw new AmountError(
      `${what} "${clip(text)}" is not a QUSDC amount: use plain digits with an optional decimal point, e.g. 5 or 2.50 (no sign, no commas, no exponent)`,
    );
  }
  const whole = m[1] as string;
  const frac = m[2] ?? "";
  if (frac.length > QUSDC_DECIMALS) {
    throw new AmountError(`${what} "${clip(text)}" has more than ${QUSDC_DECIMALS} decimal places; QUSDC cannot be split finer than 0.000001`);
  }
  if (whole.length > 40) throw new AmountError(`${what} "${clip(text)}" is too large`);
  const units = BigInt(whole + frac.padEnd(QUSDC_DECIMALS, "0"));
  if (units > MAX_BASE_UNITS) throw new AmountError(`${what} "${clip(text)}" is too large`);
  if (units === 0n && !opts.allowZero) throw new AmountError(`${what} must be greater than zero`);
  return units;
}

/**
 * Base units -> QUSDC decimal string, at least 2 fraction digits and at most 6 (trailing zeros beyond the
 * second are dropped): 50000000 -> "50.00", 2500000 -> "2.50", 1 -> "0.000001". Accepts a bigint or a
 * non-negative integer decimal string, as stored in a report.
 */
export function formatQusdc(units: bigint | string): string {
  let n: bigint;
  if (typeof units === "bigint") n = units;
  else if (/^\d+$/.test(units)) n = BigInt(units);
  else throw new AmountError(`"${clip(String(units))}" is not an integer amount of base units`);
  const negative = n < 0n;
  const abs = negative ? -n : n;
  const s = abs.toString().padStart(QUSDC_DECIMALS + 1, "0");
  const whole = s.slice(0, s.length - QUSDC_DECIMALS);
  let frac = s.slice(s.length - QUSDC_DECIMALS);
  while (frac.length > 2 && frac.endsWith("0")) frac = frac.slice(0, -1);
  return `${negative ? "-" : ""}${whole}.${frac}`;
}
