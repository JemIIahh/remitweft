/**
 * The standalone verifier (docs/SPEC.md section 8). ISOMORPHIC: no Node APIs, so the web app imports this file too.
 *
 * Contract:
 *  - Every check runs, in SPEC order, and every failure is collected (no stopping at the first one).
 *  - A check whose prerequisite failed is "skip" with the reason, never "pass".
 *  - Anything that could not be checked (RPC down, reader crashed, internal error) is "unknown": the verdict is
 *    "undetermined", never "valid". "valid" means every one of the nine checks passed.
 *  - The registry contract named INSIDE a report is attacker-controlled input and is never believed: a mainnet report
 *    is verified only against the ReportAnchor address the caller trusts (`trustedAnchor`), and nothing is read
 *    from the report's own `verifier` address (SPEC section 1).
 */
import {
  REPORT_ANCHOR, checkReportRules, fromReport, ledgerIdOf, reportHash as computeReportHash, summarize,
  type Address, type EvidenceLabel, type Hex32, type LedgerView, type Report, type ReportFailure, type ReportMode, type TransferEvent,
} from "@remitweft/core";
import { ChainError, type AnchorRead, type ChainReader, type PayerLedgerRead, type ReadTransferResult } from "@remitweft/chain";
import { parseStrictJson } from "./json.js";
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
  /**
   * Plain sentences that do NOT change the status: something a reader should know about a check that is still a pass
   * (today: a bound paying wallet that is a contract). Built from constants and validated addresses only.
   */
  notes?: string[];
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

/** Where the trusted registry address came from (what the caller claims, checked against the build's pinned address). */
export type TrustSource = "pinned" | "configured" | "user-supplied";

/** One plain phrase per source; the check, the Registry line and the web app all word it from these. */
export const TRUST_SOURCE_PLAIN: Record<TrustSource, string> = {
  pinned: "pinned in this build",
  configured: "configured by whoever deployed this copy of the verifier (not pinned in the code)",
  "user-supplied": "supplied by the person running this verifier (not pinned)",
};

/** Which registry contract the run believed, and why. */
export interface TrustInfo {
  /** the ReportAnchor address trusted for this run (lowercase); null when none was given */
  anchor: Address | null;
  /**
   * The resolved source of `anchor` when a caller named it ("pinned" only ever for the address pinned in this build);
   * null when the chain file named it (basis "fixture-declared") or when no address was trusted.
   */
  source: TrustSource | null;
  /**
   * The older, coarser form of the same fact, unchanged. "pinned": compiled into the verifier build. "supplied": named by
   * someone and not pinned (whether configured by whoever deployed this copy, or by the person running the verifier: `source`
   * tells those two apart). "fixture-declared": the recorded chain file says which (simulated) registry it trusts; the report
   * never does. "none": no address was trusted.
   */
  basis: "pinned" | "supplied" | "fixture-declared" | "none";
  /**
   * True ONLY when this run rests on the registry pinned in this build AND on the live QIE chain: `source` is "pinned", the
   * report is not a local-fixture one and the chain was not a node on this machine (`localChain`: a local node can fake the
   * pinned address and report chain id 1990). A pass that is not `pinned` is a weaker statement (see `simulated`, `localChain`, `source`).
   */
  pinned: boolean;
  /** True when the run read recorded or synthetic chain data (a `mode: "local-fixture"` report): the verdict says nothing about QIE mainnet. */
  simulated: boolean;
  /**
   * True when the caller said every chain read of this run went to a node on this machine (a loopback RPC: a rehearsal on a local
   * chain), so the verdict says nothing about QIE mainnet either. It can only weaken a pass (a local node can fake any address,
   * the pinned one included, so it is never `pinned`), and only the caller can know it (the CLI sets it when every `--rpc` is
   * loopback). Always false for a recorded (local-fixture) run.
   */
  localChain: boolean;
}

/** True only for a result that rests on the pinned registry and the live chain: the one kind of pass that deserves the bare word VALID (exit code 0). */
export const isPinnedResult = (r: { mode: ReportMode | null; trust: { pinned?: boolean; simulated?: boolean; localChain?: boolean; source?: string | null } }): boolean =>
  r.mode !== "local-fixture" && r.trust.simulated !== true && r.trust.localChain !== true && r.trust.pinned === true && r.trust.source === "pinned";

export interface VerifyResult {
  verdict: Verdict;
  /** keccak256(canonicalJson(report)); null when the report is not well-formed enough to hash */
  reportHash: Hex32 | null;
  mode: ReportMode | null;
  /** the registry contract this run trusted (never the one the report names, unless they are the same address) */
  trust: TrustInfo;
  checks: Check[];
  /**
   * The bound paying wallets that are contracts (an account with code at the pinned block), lower case. A binding is written by
   * whoever calls `bindPayer`, so for a contract it is only as strong as the contract's own call policy: an open relay can be
   * bound by anyone. Informational: it never changes the verdict. Empty when the payers were not read.
   */
  contractPayers: Address[];
  /** the derived ledger view; present ONLY when the verdict is "valid" */
  view: LedgerView | null;
  /** fewest / most independent RPC endpoints behind any chain read that succeeded; null if none did */
  sources: { min: number; max: number } | null;
  limits: { proves: string[]; cannotProve: string[] };
}

export interface VerifyOptions {
  reader: ChainReader;
  /**
   * The ReportAnchor address the verifier trusts (docs/SPEC.md section 1: `REPORT_ANCHOR`, or one the person running the
   * verifier names). REQUIRED for a `mode: "mainnet"` report: without it the result is UNDETERMINED and nothing is read
   * from the chain's registry. If the report's `verifier` differs, the `ledger` check fails with `wrong_verifier` and no
   * anchor or payer-binding read is made against the report's address. For `mode: "local-fixture"` this must be the same
   * address as the registry the recorded chain file trusts (`reader.trustedAnchor`) when that names one: a disagreement is
   * UNDETERMINED (`trust_conflict`) with nothing read from either; when the chain file names none this is the registry, and
   * when neither exists the result is UNDETERMINED.
   * The report's own `verifier` is never a source of trust.
   */
  trustedAnchor?: Address | null;
  /**
   * Where `trustedAnchor` came from, for the printed result: "pinned" (the address pinned in this build, `REPORT_ANCHOR`),
   * "configured" (set by whoever deployed this copy of the verifier) or "user-supplied" (named by the person running it).
   * Default: "pinned" when `trustedAnchor` is `REPORT_ANCHOR`, otherwise "user-supplied". A claim of "pinned" for any other
   * address (or with no address) is refused with a `TrustSourceError` before anything is read: no caller can label an
   * arbitrary address as pinned.
   */
  trustSource?: TrustSource;
  /** The caller's statement that every chain read goes to a node on this machine (see `TrustInfo.localChain`); only `true` counts. */
  localChain?: boolean;
  /** @deprecated use `trustSource` ("supplied" means "user-supplied"). Subject to the same check as `trustSource`. */
  trustedAnchorBasis?: "pinned" | "supplied";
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
    "that a later report still contains everything an earlier report disclosed (every anchor is permanent, so compare the reports of consecutive sequence numbers yourself)",
  ],
};

export const CHECK_IDS = ["schema", "ledger", "payers", "events", "references", "signatures", "accounting", "anchor", "result"] as const;
export type CheckId = (typeof CHECK_IDS)[number];

const TITLES: Record<CheckId, string> = {
  schema: "Report format",
  ledger: "Ledger identity and registry",
  payers: "Paying wallets bound on chain",
  events: "Transfers re-read from QIE",
  references: "Chain references",
  signatures: "Signed allocations",
  accounting: "Accounting rules",
  anchor: "On-chain anchor",
  result: "Invoice result",
};

const LABELS: Partial<Record<CheckId, EvidenceLabel>> = { payers: "CHAIN", events: "CHAIN", references: "CHAIN", signatures: "SIGNER", anchor: "CHAIN" };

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
  not_enough_confirmations: "the transaction is not yet confirmed deeply enough: try again in a minute",
  log_not_found: "the transaction has no log at that index",
  not_qusdc_transfer: "that log is not a QUSDC Transfer",
  malformed_log: "the Transfer log on chain is malformed",
  wrong_chain: "the RPC is not on QIE mainnet (chain 1990)",
  rpc_unavailable: "the QIE RPC could not be reached, or its sources disagreed",
  reader_error: "the chain reader failed unexpectedly",
  verifier_error: "the verifier failed unexpectedly on this check",
  no_contract: "there is no contract at the registry address, so nothing can be anchored or bound there",
  not_anchored: "no report is anchored at this position",
  report_hash_mismatch: "this is not the report that was anchored",
  prev_hash_mismatch: "the link to the previous anchored report does not hold",
  bad_anchor_response: "the contract at the registry address does not answer like a ReportAnchor",
  wrong_verifier: "the report names a different registry contract than the one this verifier trusts",
  no_trusted_anchor: "no trusted ReportAnchor address was given, so the registry named in the report cannot be believed",
  reader_not_fixture: "a local-fixture report can only be checked against its recorded chain file",
  trust_conflict: "the registry you named and the registry the chain file trusts are different, so it is unclear which one to believe",
  payer_not_bound: "a paying wallet listed in the report never bound itself to this ledger on chain",
  reference_displaced: "a signed allocation takes capacity that a chain reference is entitled to",
  duplicate_uetr: "two different invoices share one UETR, so a payment's reference would be ambiguous",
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
const UNKNOWN_CODES = new Set(["rpc_unavailable", "reader_error", "verifier_error", "no_trusted_anchor", "reader_not_fixture", "trust_conflict"]);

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

function isPayerRead(a: unknown): a is PayerLedgerRead {
  return (
    isRecord(a) && typeof a.hasCode === "boolean" && typeof a.payerHasCode === "boolean" && (a.ledgerId === null || (typeof a.ledgerId === "string" && /^0x[0-9a-fA-F]{64}$/.test(a.ledgerId))) &&
    Number.isFinite(a.sources) && Number.isSafeInteger(a.atBlock)
  );
}

function classifyThrown(e: unknown): { code: string; detail: string } {
  if (e instanceof ChainError) return { code: e.code, detail: e.detail };
  return { code: "reader_error", detail: errText(e) };
}

// ---------------------------------------------------------------------------------------------------------
// the verifier

/**
 * Verify an already-parsed report (any JSON value). Every problem with the REPORT becomes part of the result; the only
 * things it throws are `ReaderNotLiveError` (a `mode: "mainnet"` report given a reader whose `kind` is not "live") and
 * `TrustSourceError` (a claim that the trusted address is pinned when it is not).
 *
 * The CALLER IS RESPONSIBLE FOR STRICT PARSING: an object that came from JSON.parse has already lost duplicate keys (the
 * last one silently won), so this function cannot see them. Anyone holding the file's text must call `verifyReportText`.
 */
export function verifyReport(input: unknown, opts: VerifyOptions): Promise<VerifyResult> {
  return run(input, opts, []);
}

/**
 * Verify report TEXT, parsed by this package's own strict JSON reader (src/json.ts) instead of JSON.parse: a duplicate
 * key anywhere, a `__proto__` or `constructor` key, and a non-finite or inexact number each fail the format check
 * (`malformed_report`, naming the path). Throws `ReportJsonError` when the text is not JSON at all, and
 * `ReaderNotLiveError` for a mainnet report with a non-live reader, and `TrustSourceError` for a false "pinned" claim.
 */
export async function verifyReportText(text: string, opts: VerifyOptions): Promise<VerifyResult> {
  const { value, issues } = parseStrictJson(text);
  return run(value, opts, issues);
}

interface Reads {
  sources: number[];
}

/**
 * Thrown (never a verdict) when a `mode: "mainnet"` report is handed a reader that is not live QIE RPC: recorded or
 * synthetic data can never confirm a mainnet report, so the combination is a caller error that must not be mistaken for a
 * result. Reports of any other mode are unaffected.
 */
export class ReaderNotLiveError extends Error {
  constructor(readonly readerKind: unknown) {
    super(`a mode "mainnet" report can only be verified with a live chain reader (reader.kind "live"), but this reader says ${JSON.stringify(readerKind ?? null)}`);
    this.name = "ReaderNotLiveError";
  }
}

/**
 * Thrown (never a verdict) when the caller's claim about where the trusted address came from cannot be true: `"pinned"`
 * for an address that is not the one pinned in this build (or while none is pinned), an unknown source, or two
 * options that contradict each other. The word "pinned" must mean pinned, whoever is asking.
 */
export class TrustSourceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TrustSourceError";
  }
}

const TRUST_SOURCES: readonly string[] = ["pinned", "configured", "user-supplied"];

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

type Trust =
  | { ok: true; address: Address; info: TrustInfo }
  | { ok: false; code: "wrong_verifier" | "no_trusted_anchor" | "reader_not_fixture" | "trust_conflict"; message: string; info: TrustInfo };

/** the registry a RECORDED chain file says it trusts; a live reader never gets to say (the field is ignored on it) */
function fixtureTrustedAnchor(reader: ChainReader): Address | null {
  const v = reader.kind === "fixture" ? (reader as { trustedAnchor?: unknown }).trustedAnchor : null;
  return typeof v === "string" && ADDRESS.test(v) ? (lc(v) as Address) : null;
}

/** the claim about where `trustedAnchor` came from, checked against what is really pinned in this build (throws TrustSourceError) */
function resolveTrustSource(opts: VerifyOptions): TrustSource | null {
  const given = typeof opts.trustedAnchor === "string" && ADDRESS.test(opts.trustedAnchor) ? lc(opts.trustedAnchor) : null;
  let claimed: unknown = opts.trustSource;
  if (claimed !== undefined && (typeof claimed !== "string" || !TRUST_SOURCES.includes(claimed))) {
    throw new TrustSourceError(`trustSource must be "pinned", "configured" or "user-supplied", not ${JSON.stringify(claimed) ?? String(claimed)}`);
  }
  const legacy = opts.trustedAnchorBasis;
  if (legacy !== undefined) {
    if (legacy !== "pinned" && legacy !== "supplied") throw new TrustSourceError(`trustedAnchorBasis must be "pinned" or "supplied", not ${JSON.stringify(legacy) ?? String(legacy)}`);
    const mapped: TrustSource = legacy === "pinned" ? "pinned" : "user-supplied";
    if (claimed !== undefined && claimed !== mapped) throw new TrustSourceError(`trustSource ${JSON.stringify(claimed)} contradicts trustedAnchorBasis ${JSON.stringify(legacy)}`);
    claimed = mapped;
  }
  const pinned = REPORT_ANCHOR === null ? null : lc(REPORT_ANCHOR);
  if (claimed === "pinned" && (given === null || pinned === null || given !== pinned)) {
    throw new TrustSourceError(
      `the trusted address is claimed to be pinned in this build, but ${given === null ? "no usable address was given" : `${given} is not the pinned ReportAnchor`} (${pinned === null ? "this build pins none yet" : `this build pins ${pinned}`})`,
    );
  }
  if (given === null) return null;
  return (claimed as TrustSource | undefined) ?? (given === pinned ? "pinned" : "user-supplied");
}

const BASIS_OF: Record<TrustSource, TrustInfo["basis"]> = { pinned: "pinned", configured: "supplied", "user-supplied": "supplied" };

function trustInfoOf(mode: ReportMode | null, opts: VerifyOptions, source: TrustSource | null): TrustInfo {
  const given = typeof opts.trustedAnchor === "string" && ADDRESS.test(opts.trustedAnchor) ? (lc(opts.trustedAnchor) as Address) : null;
  const simulated = mode === "local-fixture";
  const localChain = !simulated && opts.localChain === true;
  if (given !== null) return { anchor: given, source, basis: BASIS_OF[source ?? "user-supplied"], pinned: source === "pinned" && !simulated && !localChain, simulated, localChain };
  const recorded = simulated ? fixtureTrustedAnchor(opts.reader) : null;
  if (recorded !== null) return { anchor: recorded, source: null, basis: "fixture-declared", pinned: false, simulated, localChain };
  return { anchor: null, source: null, basis: "none", pinned: false, simulated, localChain };
}

/**
 * Which registry contract may this run believe? NEVER the one the report names: that field is attacker-controlled input.
 *  - mainnet: only the address the caller trusts (pinned in the build, or supplied), and a live reader (checked in `run`).
 *  - local-fixture: the address the caller passes, else the one the recorded chain file says it trusts; and the reader
 *    must really be a recorded file (the mode is read from the report, so it cannot decide how much to trust).
 * No trusted address at all means "could not find out", not "fine".
 */
function resolveTrust(rep: Report, opts: VerifyOptions, source: TrustSource | null): Trust {
  const info = trustInfoOf(rep.mode, opts, source);
  if (rep.mode === "local-fixture" && opts.reader.kind !== "fixture") {
    return { ok: false, code: "reader_not_fixture", message: "a local-fixture report can only be checked against its recorded chain file, and this chain reader is not one (it would read a real chain)", info };
  }
  const passed = opts.trustedAnchor;
  if (rep.mode === "local-fixture" && typeof passed === "string" && ADDRESS.test(passed)) {
    // two sources name a registry for this recorded run: they must be the same address, or it is unclear which to believe
    const recorded = fixtureTrustedAnchor(opts.reader);
    if (recorded !== null && recorded !== lc(passed)) {
      return {
        ok: false, code: "trust_conflict", info: { anchor: null, source: null, basis: "none", pinned: false, simulated: true, localChain: false },
        message: `the registry you named is ${lc(passed)}, but this chain file says it trusts ${recorded}: they must be the same address, otherwise it is unclear which registry to believe. Nothing was read from either registry`,
      };
    }
  }
  if (passed !== undefined && passed !== null && !(typeof passed === "string" && ADDRESS.test(passed))) {
    // an address was passed in but is unusable: never fall back to another source silently
    return { ok: false, code: "no_trusted_anchor", message: "the trusted ReportAnchor address that was passed in is not a 20-byte hex address, so it cannot be used", info: { anchor: null, source: null, basis: "none", pinned: false, simulated: rep.mode === "local-fixture", localChain: rep.mode !== "local-fixture" && opts.localChain === true } };
  }
  if (info.anchor === null) {
    return {
      ok: false, code: "no_trusted_anchor", info,
      message: rep.mode === "local-fixture"
        ? "this chain file names no trusted registry, and none was passed in: the registry named in the report is never read on its own say-so. Pass --anchor <address> to name the one you trust"
        : "no trusted ReportAnchor address was given: the registry named in a mainnet report is attacker-controlled input and is never read on its own say-so",
    };
  }
  if (lc(rep.verifier) !== info.anchor) {
    return {
      ok: false, code: "wrong_verifier", info,
      message: `the report names ${rep.verifier} as its ReportAnchor, but the registry ${info.basis === "fixture-declared" ? "this chain file trusts" : "this verifier trusts"} is ${info.anchor}. Nothing was read from ${rep.verifier}: any contract can claim to hold a report's anchor`,
    };
  }
  return { ok: true, address: info.anchor, info };
}

async function run(input: unknown, opts: VerifyOptions, preIssues: { path: string; message: string }[]): Promise<VerifyResult> {
  const reader = opts.reader;
  const source = resolveTrustSource(opts); // a false claim of "pinned" is a caller error: refused before anything else happens
  if (typeof input === "object" && input !== null && (input as { mode?: unknown }).mode === "mainnet" && reader.kind !== "live") {
    throw new ReaderNotLiveError(reader.kind);
  }
  const modeOf = (v: unknown): ReportMode | null => {
    const m = typeof v === "object" && v !== null ? (v as { mode?: unknown }).mode : undefined;
    return m === "mainnet" || m === "local-fixture" ? m : null;
  };
  const contractPayers: Address[] = [];
  const finish = (checks: Check[], hash: Hex32 | null, mode: ReportMode | null, trust: TrustInfo, reads: Reads, view: LedgerView | null): VerifyResult => {
    const verdict: Verdict = checks.some((c) => c.status === "fail") ? "invalid" : checks.every((c) => c.status === "pass") ? "valid" : "undetermined";
    return {
      verdict,
      reportHash: hash,
      mode,
      trust,
      checks,
      contractPayers: [...contractPayers],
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
    return finish(checks, null, modeOf(input), trustInfoOf(modeOf(input), opts, source), reads, null);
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
  // The registry decision is made BEFORE the rule engine runs (it reads nothing), and the trusted address is handed to the
  // engine as `expectedVerifier`: two independent comparisons, which must agree (checked below). The engine's own format
  // check (`malformed_report`) is stricter than C1 (canonical form, sorted lists, shared import validators); what it finds
  // is a format problem, so it fails the FORMAT check and nothing else is judged.
  const trust = resolveTrust(rep, opts, source);
  let rules: { ok: boolean; failures: ReportFailure[] } | null = null;
  let rulesError: string | null = null;
  try {
    rules = await checkReportRules(rep, trust.info.anchor !== null ? { expectedVerifier: trust.info.anchor } : {});
  } catch (e) {
    rulesError = errText(e);
  }
  const engineMalformed = (rules?.failures ?? []).filter((f) => f.code === "malformed_report");
  if (engineMalformed.length > 0) {
    const failures = engineMalformed.map((f): CheckFailure => {
      const at = /^([A-Za-z0-9_.[\]]+): /.exec(f.message);
      return { code: "malformed_report", message: f.message, ...(at ? { path: at[1] as string } : {}) };
    });
    const why = "the report is not a well-formed remitweft.report/v1";
    const checks = [
      build("schema", "fail", `The file is not a well-formed remitweft.report/v1 (${plural(failures.length, "problem")}); first: ${failures[0]?.message ?? "unknown"}.`, failures),
      ...CHECK_IDS.slice(1).map((id) => skip(id, why)),
    ];
    return finish(checks, null, rep.mode, trust.info, reads, null);
  }
  const c2 = await guard("ledger", () => {
    const failures: CheckFailure[] = [];
    if (!trust.ok) failures.push({ code: trust.code, message: trust.message, field: "verifier", report: rep.verifier, chain: trust.info.anchor });
    const want = lc(ledgerIdOf(rep.ledger.owner, rep.ledger.salt));
    if (want !== lc(rep.ledger.id)) {
      failures.push({ code: "ledger_id_mismatch", message: `ledger.id is ${rep.ledger.id} but keccak256(owner, salt) is ${want}`, field: "ledger.id", report: rep.ledger.id, chain: want });
    }
    for (const f of rules?.failures ?? []) {
      if (f.code === "ledger_id_mismatch" && !failures.some((x) => x.code === "ledger_id_mismatch")) failures.push({ code: f.code, message: f.message });
      if (f.code === "wrong_verifier" && !failures.some((x) => x.code === "wrong_verifier")) failures.push({ code: f.code, message: f.message });
    }
    // defence in depth: our own pin check and the rule engine's `expectedVerifier` check must agree about the registry
    if (rules !== null && trust.info.anchor !== null && (trust.ok || trust.code === "wrong_verifier")) {
      const engineSaysWrong = rules.failures.some((f) => f.code === "wrong_verifier");
      if (engineSaysWrong === trust.ok) {
        failures.push({ code: "verifier_error", message: `the verifier's own registry check (${trust.ok ? "trusted" : "wrong registry"}) and the rule engine's (${engineSaysWrong ? "wrong registry" : "trusted"}) disagree about ${rep.verifier}`, field: "verifier" });
      }
    }
    const basis = trust.info.source !== null ? `the ReportAnchor ${TRUST_SOURCE_PLAIN[trust.info.source]}` : "the registry the recorded chain file says it trusts (simulated, not a pinned registry)";
    return failures.length > 0
      ? fromFailures("ledger", failures, { trustedAnchor: trust.info.anchor, trustBasis: trust.info.basis, trustSource: trust.info.source })
      : build("ledger", "pass", `ledger.id is keccak256(owner, salt) (${short(rep.ledger.id)}), and the report's registry ${rep.verifier} is ${basis}.`, [], { trustedAnchor: trust.info.anchor, trustBasis: trust.info.basis, trustSource: trust.info.source });
  });

  // ---- payers: every wallet the ledger lists must have bound ITSELF to this ledger on the trusted registry --------
  const cPayers = await guard("payers", async () => {
    if (!trust.ok) return skip("payers", "the registry contract is not trusted, so nothing is read from it");
    const registry = trust.address;
    const failures: CheckFailure[] = [];
    let unread = 0;
    let boundCount = 0;
    let atBlock: number | null = null;
    const notes: string[] = [];
    const payers = rep.ledger.payers;
    for (let i = 0; i < payers.length; i++) {
      const payer = payers[i] as Address;
      let r: unknown;
      try {
        r = await reader.readPayerLedger(registry, payer);
        if (!isPayerRead(r)) throw new Error("the chain reader returned something that is not a payer-binding read result");
      } catch (e) {
        const { code, detail } = classifyThrown(e);
        failures.push({ code, message: `${payer}: reading its binding: ${describeCode(code)} (${detail})` });
        if (UNKNOWN_CODES.has(code)) {
          unread = payers.length - i - 1;
          if (unread > 0) failures.push({ code, message: `${plural(unread, "further wallet")} not read because the RPC is not answering` });
          break;
        }
        continue;
      }
      const read = r as PayerLedgerRead;
      reads.sources.push(read.sources);
      atBlock = read.atBlock;
      if (!read.hasCode) {
        failures.push({ code: "no_contract", message: `there is no contract code at the trusted registry ${registry} (read at block ${read.atBlock}), so no wallet can be bound there` });
        break;
      }
      if (read.ledgerId !== null && lc(read.ledgerId) === lc(rep.ledger.id)) {
        boundCount++;
        if (read.payerHasCode) {
          // not a failure (a guarded multisig is a legitimate payer), but a reader must know what the binding is worth
          contractPayers.push(lc(payer) as Address);
          notes.push(`${lc(payer)} is a contract: its binding is only as strong as the contract's own call policy (an open relay can be bound by anyone).`);
        }
        continue;
      }
      failures.push({
        code: "payer_not_bound",
        message:
          read.ledgerId === null
            ? `${payer} is unbound: it never called bindPayer on ${registry} (read at block ${read.atBlock}), so its transfers cannot count for ledger ${short(rep.ledger.id)}`
            : `${payer} is bound to ledger ${read.ledgerId}, not to this ledger ${rep.ledger.id} (read at block ${read.atBlock}): a wallet belongs to exactly one ledger`,
        field: "ledger.payers", report: rep.ledger.id, chain: read.ledgerId,
      });
    }
    const extra = { registry, total: payers.length, bound: boundCount, unread, atBlock, contractPayers: [...contractPayers] };
    const withNotes = (c: Check): Check => (notes.length > 0 ? { ...c, notes } : c);
    if (failures.length > 0) return withNotes(fromFailures("payers", failures, extra));
    if (payers.length === 0) return build("payers", "pass", "The ledger lists no paying wallets, so there was no binding to check.", [], extra);
    return withNotes(
      build(
        "payers", "pass",
        `${payers.length === 1 ? "The 1 paying wallet is" : `All ${payers.length} paying wallets are`} bound to this ledger on the trusted registry ${registry} (each wallet called bindPayer itself; read at block ${atBlock}).`,
        [], extra,
      ),
    );
  });

  // ---- C3 events (sequential reads) ------------------------------------------------------------------------
  const c3 = await guard("events", async () => {
    // a local-fixture report is never checked against a reader that is not a recorded file: no chain read at all
    if (!trust.ok && trust.code === "reader_not_fixture") return skip("events", "the chain reader is not a recorded chain file, and a local-fixture report is only ever checked against one");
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
    if (f.code === "ledger_id_mismatch" || f.code === "wrong_verifier") return "ledger";
    if (f.code === "references_mismatch" || f.code === "reference_displaced") return "references";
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
    if (failures.length > 0) return fromFailures("accounting", failures);
    if (!eventsOk) return skip("accounting", "caps and counterparties depend on the transfers, which were not confirmed against the chain");
    return build(
      "accounting", "pass",
      `Rules hold over the whole ledger: no transfer or invoice is over-allocated, no invoice/transfer pair is allocated twice, counterparties and keys are consistent (${plural(counts.instructions, "invoice")}, ${plural(counts.events, "transfer")}).`,
    );
  });

  // ---- C7 anchor -------------------------------------------------------------------------------------------
  const c7 = await guard("anchor", async () => {
    // never a read against the address the report names, unless that address IS the trusted registry
    if (!trust.ok) return skip("anchor", "the registry contract is not trusted, so the anchor cannot be read from it");
    const registry = trust.address;
    const failures: CheckFailure[] = [];
    const readAnchor = async (seq: number): Promise<AnchorRead | null> => {
      try {
        const a: unknown = await reader.readAnchor(registry, rep.ledger.id, seq);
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
        failures.push({ code: "no_contract", message: `there is no contract code at the trusted registry ${registry} (read at block ${a.atBlock}), so nothing can be anchored there` });
      } else {
        if (a.hash === null) {
          failures.push({ code: "not_anchored", message: `nothing is anchored for ledger ${short(rep.ledger.id)} at seq ${rep.seq} on ${registry} (latest anchored seq: ${a.latestSeq}, read at block ${a.atBlock})` });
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
    const base = `Report hash ${short(reportHash)} is anchored at seq ${rep.seq} in ReportAnchor ${registry}, read at block ${at.atBlock} from ${plural(at.sources, "independent RPC source")}`;
    return build("anchor", "pass", note ? `${base}. Note: ${note}.` : `${base}.`, [], extra);
  });

  // ---- C8 result -------------------------------------------------------------------------------------------
  const before = [c1, c2, cPayers, c3, c4, c5, c6, c7];
  let c8: Check;
  let view: LedgerView | null = null;
  const notPassed = before.filter((c) => c.status !== "pass").map((c) => c.id);
  if (notPassed.length > 0) {
    c8 = skip("result", `verification did not pass (${notPassed.join(", ")}), so no invoice status is shown: statuses from an unverified report would mislead`);
  } else {
    c8 = await guard("result", () => {
      try {
        view = summarize(fromReport(rep));
      } catch (e) {
        // C1 and the engine's format check have already accepted this report, so this should be unreachable: if the
        // engine still refuses it, say so as a format failure (never an internal crash, never a pass)
        if (e instanceof Error && e.name === "LedgerInputError") {
          return fromFailures("result", [{ code: "malformed_report", message: `the rule engine could not rebuild the ledger from this report: ${errText(e)}` }]);
        }
        throw e;
      }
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

  return finish([c1, c2, cPayers, c3, c4, c5, c6, c7, c8], reportHash, rep.mode, trust.info, reads, view);
}
