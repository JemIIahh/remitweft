import { canonicalJson } from "./canonical.js";
import { REPORT_SCHEMA } from "./constants.js";
import { reportHash } from "./hash.js";
import type { Hex32, Report } from "./types.js";

/** Thrown by parseReport when the text is not a report-shaped JSON document. */
export class ReportFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReportFormatError";
  }
}

/** The exact bytes whose keccak256 is anchored on chain (docs/SPEC.md §7). */
export function serializeReport(report: Report): string {
  return canonicalJson(report);
}

export function hashReport(report: Report): Hex32 {
  return reportHash(report);
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * JSON text -> Report, with a SHAPE check only (right top-level keys and container types). It does not check any
 * accounting rule or signature: run `checkReportRules` (and the chain checks in the verifier) on the result.
 */
export function parseReport(json: string): Report {
  let v: unknown;
  try {
    v = JSON.parse(json);
  } catch {
    throw new ReportFormatError("report is not valid JSON");
  }
  if (!isObj(v)) throw new ReportFormatError("report must be a JSON object");
  if (v.schema !== REPORT_SCHEMA) throw new ReportFormatError(`schema must be "${REPORT_SCHEMA}"`);
  for (const k of ["batches", "events", "references", "allocations"] as const) {
    if (!Array.isArray(v[k])) throw new ReportFormatError(`${k} must be an array`);
  }
  if (!isObj(v.ledger) || !Array.isArray(v.ledger.payers) || !Array.isArray(v.ledger.signers)) {
    throw new ReportFormatError("ledger must be an object with payers[] and signers[]");
  }
  for (const k of ["verifier", "token", "nonce", "createdAt", "mode"] as const) {
    if (typeof v[k] !== "string") throw new ReportFormatError(`${k} must be a string`);
  }
  if (typeof v.seq !== "number" || !Number.isInteger(v.seq) || v.seq < 1) throw new ReportFormatError("seq must be an integer >= 1");
  if (v.prevReportHash !== null && typeof v.prevReportHash !== "string") throw new ReportFormatError("prevReportHash must be a string or null");
  return v as unknown as Report;
}

/**
 * Everything that must never reach a terminal, a log line or a text node as itself: C0 and C1 controls (incl.
 * newline, ESC, DEL), bidi controls (U+061C, U+200E/200F, U+202A-202E, U+2066-2069), line/paragraph separators
 * (U+2028/2029), zero-width and invisible characters (U+200B-200D, U+2060-206F, U+FEFF, U+FFF9-FFFB, the tag block)
 * and the backtick (it would close a markdown code span).
 */
const UNSAFE_CHAR = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb\u{e0000}-\u{e007f}`]/u;

/**
 * Make an UNTRUSTED value safe to quote inside a message (a rule failure, an issue, an error): every character in
 * UNSAFE_CHAR, and every lone surrogate, becomes a visible `\uXXXX` escape (`\u{XXXXX}` above the BMP), and the
 * text is cut to `max` code points with a trailing "…". Message text only: nothing stored is ever changed. Anything
 * that is not a string is rendered with JSON.stringify (String as a fallback). Idempotent on its own output.
 */
export function displayText(value: unknown, max = 80): string {
  let text: string;
  if (typeof value === "string") text = value;
  else {
    try {
      text = JSON.stringify(value) ?? String(value);
    } catch {
      text = String(value);
    }
  }
  const points = Array.from(text);
  const limit = Number.isFinite(max) ? Math.max(0, Math.floor(max)) : 80;
  const cut = points.length > limit;
  const body = (cut ? points.slice(0, limit) : points)
    .map((c) => {
      const cp = c.codePointAt(0) as number;
      if (!UNSAFE_CHAR.test(c) && !(cp >= 0xd800 && cp <= 0xdfff)) return c;
      const hex = cp.toString(16).toUpperCase();
      return cp > 0xffff ? `\\u{${hex}}` : `\\u${hex.padStart(4, "0")}`;
    })
    .join("");
  return cut ? body + "…" : body;
}
