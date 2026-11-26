/**
 * Turns a verifier failure (stable code + the ids it concerns) into the exact human reason, using the report that was
 * verified for names and amounts. Works on `details.failures` as both the temporary stub and lane/verify produce it.
 */
import { CHAIN_ID, QUSDC, type Report, type ReportMode } from "@remitweft/core";
import { formatQusdc, shortHex } from "../lib/format";
import { chainPlain, describeReportCode } from "./messages";

interface FailureLike {
  code: string;
  message?: string;
  invoiceKey?: string;
  eventKey?: string;
  field?: string;
  report?: unknown;
  chain?: unknown;
}

const UNKNOWN = new Set(["rpc_unavailable", "reader_error", "verifier_error"]);
const lc = (s: string) => s.toLowerCase();
const q = (v: unknown) => `${formatQusdc(String(v))} QUSDC`;
const cap = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);
const list = (xs: string[]) => (xs.length <= 2 ? xs.join(" and ") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const evKey = (e: { txHash: string; logIndex: number }) => `${CHAIN_ID}:${QUSDC}:${lc(e.txHash)}:${e.logIndex}`;

const FIELD_WORD: Record<string, string> = {
  chainId: "chain", token: "token", txHash: "transaction hash", logIndex: "log position", blockNumber: "block number", blockHash: "block",
  from: "sender", to: "recipient", value: "amount", refSuffix: "invoice reference",
};

const isReport = (r: unknown): r is Report =>
  typeof r === "object" && r !== null && Array.isArray((r as Report).events) && Array.isArray((r as Report).batches) && Array.isArray((r as Report).allocations);

function explainOne(f: FailureLike, report: Report | null, mode: ReportMode | null): string {
  const where = mode === "local-fixture" ? "the fixture chain" : "QIE";
  const instructions = report ? report.batches.flatMap((b) => b.instructions) : [];
  const nameOf = (key?: string) => instructions.find((i) => key && lc(i.invoiceKey) === lc(key))?.endToEndId ?? "An invoice";
  const txOf = (key?: string) => {
    const tx = key?.split(":")[2];
    return tx ? shortHex(tx, 6, 4) : "a transfer";
  };
  const claims = report ? [...report.references, ...report.allocations] : [];

  switch (f.code) {
    case "event_overallocated": {
      const ev = report?.events.find((e) => f.eventKey && evKey(e) === lc(f.eventKey));
      if (!report || !ev) return cap(describeReportCode(f.code)) + ".";
      const mine = claims.filter((c) => evKey(c) === evKey(ev));
      const total = mine.reduce((t, c) => t + BigInt(c.amount), 0n);
      const names = [...new Set(mine.map((c) => nameOf(c.invoiceKey)))];
      return `Transfer ${shortHex(ev.txHash, 6, 4)} carries ${q(ev.value)}, but the report assigns ${q(total)}${names.length > 1 ? ` across ${list(names)}` : ""}. A payment can only be counted once.`;
    }
    case "invoice_overallocated": {
      const i = instructions.find((x) => f.invoiceKey && lc(x.invoiceKey) === lc(f.invoiceKey));
      if (!i) return cap(describeReportCode(f.code)) + ".";
      const total = claims.filter((c) => lc(c.invoiceKey) === lc(i.invoiceKey)).reduce((t, c) => t + BigInt(c.amount), 0n);
      return `${i.endToEndId} is for ${q(i.amount)} but the report assigns ${q(total)} to it.`;
    }
    case "event_mismatch":
      return f.field === "value"
        ? `Transfer ${txOf(f.eventKey)} says ${q(f.report)} in the report. ${where === "QIE" ? "QIE" : "The fixture chain"} says ${q(f.chain)}.`
        : `Transfer ${txOf(f.eventKey)} has a different ${FIELD_WORD[f.field ?? ""] ?? f.field ?? "field"}: the report says ${shortHex(String(f.report ?? "none"))}, ${where} says ${shortHex(String(f.chain ?? "none"))}.`;
    case "tx_not_found":
      return `No transaction ${txOf(f.eventKey)} exists on ${where}. The transaction hash in the report points at nothing.`;
    case "report_hash_mismatch":
      return `This file hashes to ${shortHex(String(f.report ?? ""), 8, 6)} but the anchor holds ${shortHex(String(f.chain ?? ""), 8, 6)}. It isn't the report the treasury anchored.`;
    case "not_anchored":
      return "No report is anchored for this ledger at this position, so there is nothing to compare this file with.";
    case "no_contract":
      return report && /^0x0{40}$/i.test(report.verifier)
        ? "This report names no ReportAnchor contract (the address is all zeros), so it can't have been anchored."
        : "There is no contract at the ReportAnchor address in the report, so nothing can be anchored there.";
    case "bad_signature":
      return `The signature on ${nameOf(f.invoiceKey)} doesn't match the signer the report names, or the allocation was changed after it was signed.`;
    case "unauthorized_signer":
      return `${nameOf(f.invoiceKey)} was signed by someone who isn't an authorized signer of this ledger.`;
    case "wrong_ledger":
      return `The signature on ${nameOf(f.invoiceKey)} is genuine, but it was made for another ledger or contract.`;
    case "instruction_hash_mismatch":
      return f.eventKey
        ? `${nameOf(f.invoiceKey)} as disclosed isn't the instruction the signer approved. Its content no longer matches the signed hash.`
        : `${nameOf(f.invoiceKey)} doesn't match its own hash: its content was changed after it was imported.`;
    case "duplicate_pair_conflict":
      return `${nameOf(f.invoiceKey)} is linked to ${txOf(f.eventKey)} more than once.`;
    case "counterparty_mismatch":
      return `Transfer ${txOf(f.eventKey)} wasn't paid by one of the ledger's payers to ${nameOf(f.invoiceKey)}'s supplier.`;
    case "references_mismatch":
      return "The chain references in the report aren't the ones the verified transfers imply.";
    case "ledger_id_mismatch":
      return "The ledger id isn't derived from its owner and salt.";
    case "tx_failed":
    case "not_enough_confirmations":
    case "log_not_found":
    case "not_qusdc_transfer":
    case "malformed_log":
    case "wrong_chain":
      return `Transfer ${txOf(f.eventKey)}: ${chainPlain(f.code)}`;
    case "malformed_report":
      return f.message ? `The file is not a well-formed report. ${cap(f.message.replace(/\.$/, ""))}.` : "The file is not a well-formed report.";
    default:
      return cap(describeReportCode(f.code)) + ".";
  }
}

/** One sentence for a failing check, or null when there is nothing definite to say (the caller keeps the verifier's own sentence). */
export function explainFailures(check: { details?: unknown }, reportInput: unknown, mode: ReportMode | null): string | null {
  const failures = (check.details as { failures?: FailureLike[] } | undefined)?.failures;
  if (!Array.isArray(failures)) return null;
  const definite = failures.filter((f) => !UNKNOWN.has(f.code));
  if (definite.length === 0) return null;
  const report = isReport(reportInput) ? reportInput : null;
  const texts = [...new Set(definite.map((f) => explainOne(f, report, mode)))];
  const first = texts[0] as string;
  return texts.length > 1 ? `${first} (and ${texts.length - 1} more)` : first;
}
