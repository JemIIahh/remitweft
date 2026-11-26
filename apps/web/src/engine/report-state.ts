/**
 * A report becomes a ledger in exactly one place: here. core's `fromReport` THROWS on anything malformed (strict: unknown
 * fields, bad hex, non-canonical numbers), and a report comes from a browser's saved draft, a dropped file, a bundled fixture
 * or the published mainnet report, all untrusted. Callers get `{ ok:false, code, plain }` instead, never an exception.
 */
import { LedgerInputError, fromReport, type LedgerState, type Report } from "@remitweft/core";
import { inputPlain } from "./messages";

export type ReportStateResult = { ok: true; state: LedgerState } | { ok: false; code: string; plain: string };

export function stateFromReport(report: Report): ReportStateResult {
  try {
    return { ok: true, state: fromReport(report) };
  } catch (e) {
    if (e instanceof LedgerInputError) return { ok: false, code: e.code, plain: inputPlain(e) };
    return { ok: false, code: "report_invalid", plain: "That report couldn't be loaded as a ledger." };
  }
}
