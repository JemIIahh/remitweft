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
