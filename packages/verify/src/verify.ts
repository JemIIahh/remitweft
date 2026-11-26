/**
 * The standalone verifier (docs/SPEC.md section 8). ISOMORPHIC: no Node APIs, so the web app imports this file too.
 *
 * Contract:
 *  - Every check runs, in SPEC order, and every failure is collected (no stopping at the first one).
 *  - A check whose prerequisite failed is "skip" with the reason, never "pass".
 *  - Anything that could not be checked (RPC down, reader crashed, internal error) is "unknown": the verdict is
 *    "undetermined", never "valid". "valid" means every one of the eight checks passed.
 */
import {
  checkReportRules, fromReport, ledgerIdOf, batchIdOf, reportHash as computeReportHash, summarize,
  type EvidenceLabel, type Hex32, type LedgerView, type Report, type ReportFailure, type ReportMode, type TransferEvent,
} from "@remitweft/core";
import { ChainError, type AnchorRead, type ChainReader, type ReadTransferResult } from "@remitweft/chain";
import { parseReportJson } from "./json.js";
import { validateReportShape } from "./schema.js";

// ---------------------------------------------------------------------------------------------------------
// public types

export type CheckStatus = "pass" | "fail" | "skip" | "unknown";
export type Verdict = "valid" | "invalid" | "undetermined";

export interface Check {
  id: string;
  title: string;
  status: CheckStatus;
  label?: EvidenceLabel;
  /** one plain sentence a finance reviewer can read */
  plain: string;
  /** stable machine-readable codes of the problems found (empty unless fail/unknown) */
  codes: string[];
  /** structured detail; failing and unknown checks always carry `{ failures: CheckFailure[] }` */
  details?: unknown;
}

export interface CheckFailure {
  code: string;
  message: string;
  invoiceKey?: string;
  eventKey?: string;
  /** event_mismatch / prev_hash_mismatch ...: what the report says vs what the chain says */
  field?: string;
  report?: unknown;
  chain?: unknown;
  /** schema problems: where in the document */
  path?: string;
}

export interface VerifyResult {
  verdict: Verdict;
  /** keccak256(canonicalJson(report)); null when the report is not well-formed enough to hash */
  reportHash: Hex32 | null;
  mode: ReportMode | null;
  checks: Check[];
  /** the derived ledger view; present ONLY when the verdict is "valid" */
  view: LedgerView | null;
  /** fewest / most independent RPC endpoints behind any chain read that succeeded; null if none did */
  sources: { min: number; max: number } | null;
  limits: { proves: string[]; cannotProve: string[] };
}

export interface VerifyOptions {
  reader: ChainReader;
}

/** SPEC section 8, verbatim (markdown emphasis removed), one bullet per clause. */
export const LIMITS: { proves: string[]; cannotProve: string[] } = {
  proves: [
    "the disclosed ledger is internally consistent",
    "the cited events are real QUSDC transfers on chain 1990",
    "each signed allocation came from an authorized signer",
    "the disclosed report is the one the owner anchored",
  ],
  cannotProve: [
    "that the treasury disclosed every invoice it owes",
    "that an IMPORTED invoice is genuine",
    "that a plain transfer was meant for a given invoice (that is exactly what the signature says)",
  ],
};

export const CHECK_IDS = ["schema", "ledger", "events", "references", "signatures", "accounting", "anchor", "result"] as const;
export type CheckId = (typeof CHECK_IDS)[number];

const TITLES: Record<CheckId, string> = {
  schema: "Report format",
  ledger: "Ledger identity",
  events: "Transfers re-read from QIE",
  references: "Chain references",
  signatures: "Signed allocations",
  accounting: "Accounting rules",
  anchor: "On-chain anchor",
  result: "Invoice result",
};

const LABELS: Partial<Record<CheckId, EvidenceLabel>> = { events: "CHAIN", references: "CHAIN", signatures: "SIGNER", anchor: "CHAIN" };

/** One plain sentence per stable code. */
export const CODE_PLAIN: Record<string, string> = {
  malformed_report: "the report is not well-formed",
  ledger_id_mismatch: "the ledger id is not derived from its owner and salt",
  invoice_key_mismatch: "an invoice key does not match its identifiers and this ledger",
  instruction_hash_mismatch: "an invoice or allocation does not match the instruction it refers to",
  instruction_conflict: "the same invoice appears more than once",
  duplicate_event: "the same transfer is listed more than once",
  unknown_invoice: "an allocation names an invoice that is not in the report",
  unknown_event: "an allocation names a transfer that is not in the report",
  zero_amount: "an allocation has no amount",
  bad_signature: "a signature does not match the signer it names, or the allocation was changed after signing",
  unauthorized_signer: "an allocation was signed by someone who is not an authorized signer of this ledger",
  digest_mismatch: "an allocation's digest is not the EIP-712 hash of its own fields",
  wrong_ledger: "a signature was made for a different ledger or contract",
  counterparty_mismatch: "a transfer was not paid by one of the ledger's payers to the invoice's supplier",
  duplicate_pair_conflict: "the same invoice and transfer are allocated more than once",
  event_overallocated: "more was allocated out of a transfer than the transfer moved",
  invoice_overallocated: "more was allocated to an invoice than it is worth",
  references_mismatch: "the chain-reference allocations in the report are not the ones the verified transfers imply",
  event_mismatch: "a transfer in the report differs from what is on chain",
  tx_not_found: "the transaction was not found on chain (unknown, pending or dropped)",
  tx_failed: "the transaction reverted, so no transfer happened",
  not_enough_confirmations: "the transaction is not yet confirmed deeply enough: retry in a minute",
  log_not_found: "the transaction has no log at that index",
  not_qusdc_transfer: "that log is not a QUSDC Transfer",
  malformed_log: "the Transfer log on chain is malformed",
  wrong_chain: "the RPC is not on QIE mainnet (chain 1990)",
  rpc_unavailable: "the QIE RPC could not be reached, or its sources disagreed",
  reader_error: "the chain reader failed unexpectedly",
  verifier_error: "the verifier failed unexpectedly on this check",
  no_contract: "there is no contract at the verifier address, so nothing can be anchored there",
  not_anchored: "no report is anchored at this position",
  report_hash_mismatch: "this is not the report that was anchored",
  prev_hash_mismatch: "the link to the previous anchored report does not hold",
  bad_anchor_response: "the contract at the verifier address does not answer like a ReportAnchor",
};

export const describeCode = (code: string): string => CODE_PLAIN[code] ?? code;

// ---------------------------------------------------------------------------------------------------------
// small helpers

const lc = (s: string) => s.toLowerCase();
const uniq = <T>(xs: T[]): T[] => [...new Set(xs)];
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const errText = (e: unknown) => (e instanceof ChainError ? e.detail : e instanceof Error ? e.message : String(e));
const short = (h: string) => (h.length > 18 ? `${h.slice(0, 10)}…${h.slice(-6)}` : h);
const shown = (v: unknown) => (v === undefined || v === null ? "(none)" : String(v));

/** codes that mean "could not find out", as opposed to "found out and it is wrong" */
const UNKNOWN_CODES = new Set(["rpc_unavailable", "reader_error", "verifier_error"]);

const eventKeyText = (e: { chainId: number; token: string; txHash: string; logIndex: number }) => `${e.chainId}:${lc(e.token)}:${lc(e.txHash)}:${e.logIndex}`;

function build(id: CheckId, status: CheckStatus, plain: string, failures: CheckFailure[] = [], extra: Record<string, unknown> = {}): Check {
  const label = LABELS[id];
  const details = failures.length > 0 || Object.keys(extra).length > 0 ? { ...extra, failures } : undefined;
  return { id, title: TITLES[id], status, ...(label ? { label } : {}), plain, codes: uniq(failures.map((f) => f.code)), ...(details ? { details } : {}) };
}

const skip = (id: CheckId, why: string): Check => build(id, "skip", `Not checked: ${why}`);

/** a failing/unknown check from its failures: fail if any failure is definitive, else unknown */
function fromFailures(id: CheckId, failures: CheckFailure[], extra: Record<string, unknown> = {}): Check {
  const definite = failures.filter((f) => !UNKNOWN_CODES.has(f.code));
  const status: CheckStatus = definite.length > 0 ? "fail" : "unknown";
  const shownFailures = definite.length > 0 ? definite : failures;
  const reasons = uniq(shownFailures.map((f) => describeCode(f.code)));
  const lead = status === "fail" ? plural(definite.length, "problem") : "could not be checked";
  return build(id, status, `${lead}: ${reasons.join("; ")}.`, failures, extra);
}

/** run one check; a crash inside it is an "unknown" with code verifier_error, never a pass and never a thrown error */
async function guard(id: CheckId, f: () => Promise<Check> | Check): Promise<Check> {
  try {
    return await f();
  } catch (e) {
    return fromFailures(id, [{ code: "verifier_error", message: `internal error while running this check: ${errText(e)}` }]);
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/** a reader is third-party code (or a network): what it hands back is checked before anything is concluded from it */
function isReadResult(r: unknown): r is ReadTransferResult {
  if (!isRecord(r)) return false;
  if (r.ok === false) return typeof r.code === "string" && typeof r.detail === "string";
  return r.ok === true && isRecord(r.event) && Number.isFinite(r.sources) && Number.isFinite(r.confirmations);
}

function isAnchorRead(a: unknown): a is AnchorRead {
  return (
    isRecord(a) && typeof a.hasCode === "boolean" && (a.hash === null || typeof a.hash === "string") &&
    Number.isSafeInteger(a.latestSeq) && Number.isFinite(a.sources) && Number.isSafeInteger(a.atBlock)
  );
}

function classifyThrown(e: unknown): { code: string; detail: string } {
  if (e instanceof ChainError) return { code: e.code, detail: e.detail };
  return { code: "reader_error", detail: errText(e) };
}

// ---------------------------------------------------------------------------------------------------------
// the verifier

/** Verify an already-parsed report (any JSON value). Never throws; every problem becomes part of the result. */
export function verifyReport(input: unknown, opts: VerifyOptions): Promise<VerifyResult> {
  return run(input, opts, []);
}

/**
 * Verify report TEXT: like verifyReport, but a key that appears twice in the same JSON object is a schema failure
 * (JSON.parse would silently keep the last one). Throws only when the text is not JSON at all.
 */
export async function verifyReportText(text: string, opts: VerifyOptions): Promise<VerifyResult> {
  const { value, duplicateKeys } = parseReportJson(text);
  return run(value, opts, duplicateKeys.map((p) => ({ path: p, message: "this key appears more than once in the same object; a reader and the verifier could see different values" })));
}

interface Reads {
  sources: number[];
}

async function run(input: unknown, opts: VerifyOptions, preIssues: { path: string; message: string }[]): Promise<VerifyResult> {
  const reader = opts.reader;
  const modeOf = (v: unknown): ReportMode | null => {
    const m = typeof v === "object" && v !== null ? (v as { mode?: unknown }).mode : undefined;
    return m === "mainnet" || m === "local-fixture" ? m : null;
  };
  const finish = (checks: Check[], hash: Hex32 | null, mode: ReportMode | null, reads: Reads, view: LedgerView | null): VerifyResult => {
    const verdict: Verdict = checks.some((c) => c.status === "fail") ? "invalid" : checks.every((c) => c.status === "pass") ? "valid" : "undetermined";
    return {
      verdict,
      reportHash: hash,
      mode,
      checks,
      view: verdict === "valid" ? view : null,
      sources: reads.sources.length > 0 ? { min: Math.min(...reads.sources), max: Math.max(...reads.sources) } : null,
      limits: { proves: [...LIMITS.proves], cannotProve: [...LIMITS.cannotProve] },
    };
  };
  const reads: Reads = { sources: [] };

  // ---- C1 schema -------------------------------------------------------------------------------------------
  let issues = [...preIssues, ...validateReportShape(input)];
  let hash: Hex32 | null = null;
  let report: Report | null = null;
  if (issues.length === 0) {
    try {
      report = JSON.parse(JSON.stringify(input)) as Report; // our own copy: later steps cannot be affected by the caller
      hash = computeReportHash(report);
    } catch (e) {
      report = null;
      issues = [{ path: "report", message: `cannot be canonicalised: ${errText(e)}` }];
    }
  }
  if (issues.length > 0 || report === null) {
    const failures = issues.map((i): CheckFailure => ({ code: "malformed_report", message: `${i.path}: ${i.message}`, path: i.path }));
    const why = "the report is not a well-formed remitweft.report/v1";
    const checks = [
      build("schema", "fail", `The file is not a well-formed remitweft.report/v1 (${plural(failures.length, "problem")}); first: ${failures[0]?.message ?? "unknown"}.`, failures),
      ...CHECK_IDS.slice(1).map((id) => skip(id, why)),
    ];
    return finish(checks, null, modeOf(input), reads, null);
  }
  const rep: Report = report;
  const reportHash = hash as Hex32;
  const counts = {
    batches: rep.batches.length,
    instructions: rep.batches.reduce((n, b) => n + b.instructions.length, 0),
    events: rep.events.length,
    allocations: rep.allocations.length,
  };
  const c1 = build(
    "schema", "pass",
    `Well-formed remitweft.report/v1 (${plural(counts.instructions, "invoice")}, ${plural(counts.events, "transfer")}, ${plural(counts.allocations, "signed allocation")}). Report hash ${reportHash}.`,
    [], { reportHash, counts },
  );

  // ---- C2 ledger id ----------------------------------------------------------------------------------------
  // The core rule check reports the same condition under ledger_id_mismatch; both sources feed this one check.
  let rules: { ok: boolean; failures: ReportFailure[] } | null = null;
  let rulesError: string | null = null;
  try {
    rules = await checkReportRules(rep);
  } catch (e) {
    rulesError = errText(e);
  }
  const c2 = await guard("ledger", () => {
    const failures: CheckFailure[] = [];
    const want = lc(ledgerIdOf(rep.ledger.owner, rep.ledger.salt));
    if (want !== lc(rep.ledger.id)) {
      failures.push({ code: "ledger_id_mismatch", message: `ledger.id is ${rep.ledger.id} but keccak256(owner, salt) is ${want}`, field: "ledger.id", report: rep.ledger.id, chain: want });
    }
    for (const f of rules?.failures ?? []) {
      if (f.code === "ledger_id_mismatch" && failures.length === 0) failures.push({ code: f.code, message: f.message });
    }
    return failures.length > 0
      ? fromFailures("ledger", failures)
      : build("ledger", "pass", `ledger.id is keccak256(owner, salt) (${short(rep.ledger.id)}).`);
  });

  // ---- C3 events (sequential reads) ------------------------------------------------------------------------
  const c3 = await guard("events", async () => {
    const failures: CheckFailure[] = [];
    const perEvent: { eventKey: string; sources: number; confirmations: number }[] = [];
    let matched = 0;
    let unread = 0;
    for (let i = 0; i < rep.events.length; i++) {
      const e = rep.events[i] as TransferEvent;
      const key = eventKeyText(e);
      let r: ReadTransferResult;
      try {
        r = await reader.readTransferEvent(e.txHash, e.logIndex);
      } catch (err) {
        const { code, detail } = classifyThrown(err);
        r = { ok: false, code: code as never, detail };
      }
      if (!isReadResult(r)) r = { ok: false, code: "reader_error" as never, detail: "the chain reader returned something that is not a transfer read result" };
      if (!r.ok) {
        failures.push({ code: r.code, message: `${key}: ${describeCode(r.code)} (${r.detail})`, eventKey: key });
        if (UNKNOWN_CODES.has(r.code)) {
          // the RPCs are not answering: stop hammering them, and say how many transfers were never read
          unread = rep.events.length - i - 1;
          if (unread > 0) failures.push({ code: r.code, message: `${plural(unread, "further transfer")} not read because the RPC is not answering` });
          break;
        }
        continue;
      }
      reads.sources.push(r.sources);
      perEvent.push({ eventKey: key, sources: r.sources, confirmations: r.confirmations });
      const ev = r.event;
      const pairs: [string, unknown, unknown][] = [
        ["chainId", e.chainId, ev.chainId], ["token", lc(e.token), lc(ev.token)], ["txHash", lc(e.txHash), lc(ev.txHash)], ["logIndex", e.logIndex, ev.logIndex],
        ["blockNumber", e.blockNumber, ev.blockNumber], ["blockHash", lc(e.blockHash), lc(ev.blockHash)], ["from", lc(e.from), lc(ev.from)],
        ["to", lc(e.to), lc(ev.to)], ["value", e.value, ev.value],
        ["refSuffix", e.refSuffix === undefined ? null : lc(e.refSuffix), ev.refSuffix === undefined ? null : lc(ev.refSuffix)],
      ];
      const diffs = pairs.filter(([, a, b]) => a !== b);
      if (diffs.length === 0) matched++;
      for (const [field, a, b] of diffs) {
        failures.push({
          code: "event_mismatch",
          message: `${key}: ${field}: the report says ${shown(a)}, the chain says ${shown(b)}`,
          eventKey: key, field, report: a, chain: b,
        });
      }
    }
    const srcs = perEvent.map((p) => p.sources);
    const extra = { total: rep.events.length, matched, unread, reads: perEvent };
    if (failures.length > 0) {
      return fromFailures("events", failures, extra);
    }
    if (rep.events.length === 0) return build("events", "pass", "The report cites no transfers, so there was nothing to re-read.", [], extra);
    const srcText = srcs.length > 0 ? (Math.min(...srcs) === Math.max(...srcs) ? `${plural(Math.min(...srcs), "independent RPC source")}` : `${Math.min(...srcs)} to ${Math.max(...srcs)} independent RPC sources`) : "";
    const one = rep.events.length === 1;
    return build(
      "events", "pass",
      `${one ? "The 1 transfer was" : `All ${rep.events.length} transfers were`} re-read by transaction hash from chain 1990 and ${one ? "matches" : "match"} the report field by field (${srcText} per read).`,
      [], extra,
    );
  });
  const eventsOk = c3.status === "pass";

  // ---- C4 references, C5 signatures, C6 accounting ---------------------------------------------------------
  const SIGNATURE_CODES = new Set(["bad_signature", "unauthorized_signer", "digest_mismatch", "wrong_ledger"]);
  const route = (f: ReportFailure): "ledger" | "references" | "signatures" | "accounting" => {
    if (f.code === "ledger_id_mismatch") return "ledger";
    if (f.code === "references_mismatch") return "references";
    if (SIGNATURE_CODES.has(f.code)) return "signatures";
    // an allocation bound to another version of its instruction (allocation failures always carry an eventKey)
    if (f.code === "instruction_hash_mismatch" && f.eventKey !== undefined) return "signatures";
    return "accounting";
  };
  const toFailure = (f: ReportFailure): CheckFailure => ({
    code: f.code, message: f.message, ...(f.invoiceKey !== undefined ? { invoiceKey: f.invoiceKey } : {}), ...(f.eventKey !== undefined ? { eventKey: f.eventKey } : {}),
  });
  const rulesUnknown = (id: CheckId): Check => fromFailures(id, [{ code: "verifier_error", message: `the rule engine failed: ${rulesError ?? "no result"}` }]);

  const c4 = await guard("references", () => {
    if (!eventsOk) return skip("references", "the transfers were not confirmed against the chain, and chain references are derived from verified transfers only");
    if (!rules) return rulesUnknown("references");
    const failures = rules.failures.filter((f) => route(f) === "references").map(toFailure);
    const n = rep.references.length;
    if (failures.length > 0) return fromFailures("references", failures);
    return n === 0
      ? build("references", "pass", "The report claims no chain-reference allocations, and the verified transfers imply none.")
      : build("references", "pass", `The ${n === 1 ? "1 chain-reference allocation" : `${n} chain-reference allocations`} in the report ${n === 1 ? "equals the one" : "equal the ones"} recomputed from the verified transfers.`);
  });

  const c5 = await guard("signatures", () => {
    if (!rules) return rulesUnknown("signatures");
    const failures = rules.failures.filter((f) => route(f) === "signatures").map(toFailure);
    const n = rep.allocations.length;
    if (failures.length > 0) return fromFailures("signatures", failures);
    return n === 0
      ? build("signatures", "pass", "The report contains no signed allocations, so there was no signature to check.")
      : build("signatures", "pass", `${plural(n, "signed allocation")}: every EIP-712 signature recovers to an authorized signer and matches its disclosed invoice and transfer.`);
  });

  const c6 = await guard("accounting", () => {
    if (!rules) return rulesUnknown("accounting");
    const failures = rules.failures.filter((f) => route(f) === "accounting").map(toFailure);
    // batch bookkeeping the rule engine does not look at (importBatch enforces both when a batch is imported)
    for (const b of rep.batches) {
      if (lc(batchIdOf(b.msgId, b.instructions.map((i) => i.instructionHash))) !== lc(b.batchId)) {
        failures.push({ code: "malformed_report", message: `batch ${short(b.batchId)} (${b.msgId}): batchId does not match its msgId and instructions` });
      }
      for (const i of b.instructions) {
        if (i.msgId !== b.msgId) failures.push({ code: "malformed_report", message: `invoice ${i.endToEndId}: msgId ${i.msgId} differs from its batch's msgId ${b.msgId}`, invoiceKey: i.invoiceKey });
      }
    }
    if (failures.length > 0) return fromFailures("accounting", failures);
    if (!eventsOk) return skip("accounting", "caps and counterparties depend on the transfers, which were not confirmed against the chain");
    return build(
      "accounting", "pass",
      `Rules hold over the whole ledger: no transfer or invoice is over-allocated, no invoice/transfer pair is allocated twice, counterparties and keys are consistent (${plural(counts.instructions, "invoice")}, ${plural(counts.events, "transfer")}).`,
    );
  });

  // ---- C7 anchor -------------------------------------------------------------------------------------------
  const c7 = await guard("anchor", async () => {
    const failures: CheckFailure[] = [];
    const readAnchor = async (seq: number): Promise<AnchorRead | null> => {
      try {
        const a: unknown = await reader.readAnchor(rep.verifier, rep.ledger.id, seq);
        if (!isAnchorRead(a)) throw new Error("the chain reader returned something that is not an anchor read result");
        reads.sources.push(a.sources);
        return a;
      } catch (e) {
        const { code, detail } = classifyThrown(e);
        failures.push({ code, message: `reading the anchor at seq ${seq}: ${describeCode(code)} (${detail})` });
        return null;
      }
    };

    if (rep.seq === 1 && rep.prevReportHash !== null) {
      failures.push({ code: "prev_hash_mismatch", message: `seq is 1, so prevReportHash must be null, but it is ${rep.prevReportHash}`, field: "prevReportHash", report: rep.prevReportHash, chain: null });
    }
    const a = await readAnchor(rep.seq);
    let note: string | null = null;
    if (a) {
      if (!a.hasCode) {
        failures.push({ code: "no_contract", message: `there is no contract code at the verifier address ${rep.verifier} (read at block ${a.atBlock}), so nothing can be anchored there` });
      } else {
        if (a.hash === null) {
          failures.push({ code: "not_anchored", message: `nothing is anchored for ledger ${short(rep.ledger.id)} at seq ${rep.seq} on ${rep.verifier} (latest anchored seq: ${a.latestSeq}, read at block ${a.atBlock})` });
        } else if (lc(a.hash) !== lc(reportHash)) {
          failures.push({
            code: "report_hash_mismatch",
            message: `the chain holds ${a.hash} at seq ${rep.seq}, but this report hashes to ${reportHash}: it is not the report the owner anchored`,
            field: "reportHash", report: reportHash, chain: a.hash,
          });
        }
        if (rep.seq > 1) {
          const p = await readAnchor(rep.seq - 1);
          if (p) {
            if (p.hash === null || rep.prevReportHash === null || lc(p.hash) !== lc(rep.prevReportHash)) {
              failures.push({
                code: "prev_hash_mismatch",
                message: `prevReportHash is ${shown(rep.prevReportHash)}, but the chain holds ${shown(p.hash)} at seq ${rep.seq - 1}`,
                field: "prevReportHash", report: rep.prevReportHash, chain: p.hash,
              });
            }
          }
        }
        if (a.latestSeq > rep.seq) note = `superseded by seq ${a.latestSeq}: a newer report has been anchored for this ledger, and this one is still checked as disclosed`;
      }
    }
    const extra = a ? { atBlock: a.atBlock, sources: a.sources, latestSeq: a.latestSeq, superseded: a.latestSeq > rep.seq, anchoredHash: a.hash } : {};
    if (failures.length > 0) return fromFailures("anchor", failures, extra);
    const at = a as AnchorRead;
    const base = `Report hash ${short(reportHash)} is anchored at seq ${rep.seq} in ReportAnchor ${rep.verifier}, read at block ${at.atBlock} from ${plural(at.sources, "independent RPC source")}`;
    return build("anchor", "pass", note ? `${base}. Note: ${note}.` : `${base}.`, [], extra);
  });

  // ---- C8 result -------------------------------------------------------------------------------------------
  const before = [c1, c2, c3, c4, c5, c6, c7];
  let c8: Check;
  let view: LedgerView | null = null;
  const notPassed = before.filter((c) => c.status !== "pass").map((c) => c.id);
  if (notPassed.length > 0) {
    c8 = skip("result", `verification did not pass (${notPassed.join(", ")}), so no invoice status is shown: statuses from an unverified report would mislead`);
  } else {
    c8 = await guard("result", () => {
      view = summarize(fromReport(rep));
      const by = (s: string) => view?.invoices.filter((i) => i.status === s).length ?? 0;
      const parts = (["settled", "partial", "unresolved", "outstanding"] as const).filter((s) => by(s) > 0).map((s) => `${by(s)} ${s}`);
      return build(
        "result", "pass",
        `${plural(view.invoices.length, "invoice")}${parts.length > 0 ? `: ${parts.join(", ")}` : ""}. Statuses come from the allocations above; each is tagged CHAIN, SIGNER or IMPORTED.`,
        [], {
          counts: { settled: by("settled"), partial: by("partial"), unresolved: by("unresolved"), outstanding: by("outstanding") },
          totals: view.totals,
          issues: view.issues,
          // every invoice is IMPORTED (with where it was imported from); every allocation is CHAIN (a reference in the payment's
          // calldata) or SIGNER (with the signer's address)
          evidence: view.invoices.map((i) => ({
            invoiceKey: i.invoiceKey,
            endToEndId: i.endToEndId,
            invoice: { label: "IMPORTED", source: i.source },
            allocations: i.allocations.map((a) => ({
              label: a.label, kind: a.kind, amount: a.amount, eventKey: a.eventKey, ...(a.signer !== undefined ? { signer: a.signer } : {}),
            })),
          })),
        },
      );
    });
    if (c8.status !== "pass") view = null;
  }

  return finish([c1, c2, c3, c4, c5, c6, c7, c8], reportHash, rep.mode, reads, view);
}
