/**
 * THE VERIFIER ADAPTER: remitweft-verify (packages/verify) behind a thin seam.
 *
 * The real verifier does the work: every check runs, a check whose prerequisite failed is "skip", anything that could not be
 * checked is "unknown" and the verdict is "undetermined", never "valid". This file only
 *   1. passes the TRUSTED ANCHOR (`resolveTrustedAnchor`: pinned, else configured, else none) to it: a mode:"mainnet" report is
 *      never checked against the ReportAnchor address written inside it, and with none the verdict is "undetermined";
 *   2. maps its result onto what the UI renders (`toVerifyReport`: plain sentences, a summary, statuses by label).
 */
import {
  CHECK_IDS,
  ReportJsonError,
  TrustSourceError,
  peekReportMode,
  verdictLine,
  verifyReport as verifyPackage,
  verifyReportText as verifyPackageText,
  type Check,
  type CheckStatus,
  type TrustSource,
  type VerifyResult,
} from "remitweft-verify";
import type { EvidenceLabel, LedgerView } from "@remitweft/core";
import type { ChainReader } from "@remitweft/chain";
import type { TamperKind, VerifyCheck, VerifyReport } from "./api";
import { explainFailures } from "./explain";
import { resolveTrustedAnchor, type TrustedAnchorInfo } from "./anchor";

export type { Check, CheckStatus, TrustSource, VerifyResult };

/**
 * Where the trusted registry address came from. The verifier's `trust.source` is the one fact: "pinned" (compiled into this
 * app: the verifier refuses the word for any other address), "configured" (this site's configuration, `VITE_ANCHOR_ADDRESS`) or
 * "user-supplied" (typed in by the person, which nothing but their word vouches for); null for a simulated registry a recorded
 * chain file names, or when nothing is trusted. `basis` is the older, coarser name for the same fact and is derived from it here:
 * the verifier's "supplied" (configured or typed in) is split into "supplied" (configured) and "user-supplied", and "pinned" is
 * only ever said of a run the verifier itself calls pinned (`trust.pinned`: the pinned registry AND the live chain).
 *
 * `pinned`, `simulated` and `localChain` are the verifier's own flags: a pass is the strongest kind only when `pinned` AND NOT
 * `localChain` (the pinned registry read from the live QIE chain; this app says "pinned" of nothing else), a run on a recorded chain
 * file (`simulated`) says nothing about QIE mainnet whatever registry it names, and `localChain` (the caller said every read went
 * to a node on this machine) says the same of a rehearsal.
 */
export type TrustBasis = VerifyResult["trust"]["basis"] | "user-supplied";
/** the verifier's own result, with the trust basis derived from its `source` (a VerifyResult is one) */
export type VerifierResult = Omit<VerifyResult, "trust"> & {
  terminalVerdict: string;
  trust: { anchor: VerifyResult["trust"]["anchor"]; source: TrustSource | null; basis: TrustBasis; pinned: boolean; simulated: boolean; localChain: boolean };
};

export interface VerifyContext {
  reader: ChainReader;
  /** default: the pinned / configured one, else none */
  trustedAnchor?: TrustedAnchorInfo;
  /**
   * The caller's statement that every chain read of this run goes to a node on this machine (a rehearsal on a local chain). Only the
   * caller can know it; it is carried to the verifier, which labels the run `trust.localChain` and never lets it make a pass
   * stronger. The browser RPC connection sets it for loopback endpoints.
   */
  localChain?: boolean;
}

type ReportMode = "mainnet" | "local-fixture";
const modeOfInput = (v: unknown): ReportMode | null => {
  const m = typeof v === "object" && v !== null && !Array.isArray(v) ? (v as { mode?: unknown }).mode : undefined;
  return m === "mainnet" || m === "local-fixture" ? m : null;
};

/**
 * Who is trusted as the ReportAnchor registry:
 *  - a mainnet report: the pinned / configured address (`resolveTrustedAnchor`), never the one the report names; none means undetermined.
 *  - a local-fixture report: its own SIMULATED trust root, which is the registry the recorded chain file declares
 *    (`reader.trustedAnchor`); the verifier takes it from the reader, so the mainnet address is NOT offered here. Only an address the
 *    caller names explicitly is passed on, and the verifier then requires it to be the SAME address as the chain file's registry
 *    (otherwise the result is undetermined, code `trust_conflict`, and nothing is read from either).
 */
const optionsOf = (ctx: VerifyContext, mode: ReportMode | null) => {
  const local = ctx.localChain === true ? { localChain: true } : {};
  if (mode === "local-fixture") {
    const t = ctx.trustedAnchor;
    return t?.address ? { reader: ctx.reader, trustedAnchor: t.address, ...sourceOption(t), ...local } : { reader: ctx.reader, ...local };
  }
  const t = ctx.trustedAnchor ?? resolveTrustedAnchor();
  return { reader: ctx.reader, trustedAnchor: t.address, ...sourceOption(t), ...local };
};

/**
 * What this app CLAIMS about where the address came from, passed on as the verifier's `trustSource`. "pinned" is only what
 * `resolveTrustedAnchor` says of the address compiled into `@remitweft/core` (`REPORT_ANCHOR`); the verifier checks that claim
 * and throws `TrustSourceError` for a false one, so no path in this app can call another address pinned.
 */
function sourceOption(t: TrustedAnchorInfo): { trustSource?: TrustSource } {
  if (t.address === null) return {};
  return t.trust === "pinned" || t.trust === "configured" || t.trust === "user-supplied" ? { trustSource: t.trust } : {};
}

const BASIS_OF_SOURCE: Record<Exclude<TrustSource, "pinned">, TrustBasis> = { configured: "supplied", "user-supplied": "user-supplied" };

/**
 * The package's `basis` calls both configured and typed-in addresses "supplied"; its `source` tells them apart, and this says
 * which. "pinned" is said ONLY when the verifier says the run is pinned AND it did not read a local chain
 * (`trust.pinned && !trust.localChain`); the pinned address on a recorded chain file is a simulated registry, so it reads
 * "fixture-declared" (the basis that means "a registry that is not a real one"), and on a local chain it reads "supplied" (an
 * address that was named, not a pinned-and-live run; `source` still says where it came from).
 */
function relabelTrust(r: VerifyResult): VerifierResult {
  const t = r.trust;
  const source = t.source ?? null;
  const simulated = t.simulated === true;
  const localChain = t.localChain === true;
  const pinned = t.pinned === true && !localChain;
  const basis: TrustBasis = source === null ? t.basis : source === "pinned" ? (pinned ? "pinned" : simulated ? "fixture-declared" : "supplied") : BASIS_OF_SOURCE[source];
  return { ...r, terminalVerdict: verdictLine(r), trust: { anchor: t.anchor, source, basis, pinned, simulated, localChain } };
}

/**
 * A false claim about where the trusted address came from (`TrustSourceError`) means a bug in whoever called, never something
 * about the report. It is not a verdict on the report either: every check says it could not be completed, so the result is
 * "undetermined", and nothing was read from any registry. It is never a pass.
 */
async function refusedTrust(ctx: VerifyContext, e: TrustSourceError): Promise<VerifierResult> {
  const template = await verifyPackage(undefined, { reader: ctx.reader });
  const sentence = `Could not be checked: this app named the registry it trusts in a way that is not true (${e.message}). Nothing was read from a registry, and that is not a pass.`;
  const checks: Check[] = CHECK_IDS.map((id, i) => {
    const title = template.checks.find((c) => c.id === id)?.title ?? id;
    return i === 0
      ? { id, title, status: "unknown", plain: sentence, codes: ["trust_source_refused"], details: { failures: [{ code: "trust_source_refused", message: e.message }] } }
      : { id, title, status: "skip", plain: "Not checked: the registry that may be trusted is not settled.", codes: [] };
  });
  return relabelTrust({ ...template, verdict: "undetermined", reportHash: null, mode: null, checks, view: null, sources: null, trust: { anchor: null, source: null, basis: "none", pinned: false, simulated: false, localChain: false } });
}

/** runs the verifier, turning only a refused trust claim into an undetermined result (everything else, notably `ReaderNotLiveError`, propagates) */
async function run<T extends VerifyResult>(ctx: VerifyContext, go: () => Promise<T>): Promise<VerifierResult> {
  try {
    return relabelTrust(await go());
  } catch (e) {
    if (e instanceof TrustSourceError) return refusedTrust(ctx, e);
    throw e;
  }
}

/**
 * Verifies a report object. Never throws on garbage: malformed input comes back as an invalid result. The one thing that does throw
 * is the verifier's `ReaderNotLiveError` (a mainnet report handed a chain reader that is not live): that is a caller's mistake, not
 * a verdict, and it is never turned into a message about the report.
 */
export async function verifyReport(input: unknown, ctx: VerifyContext): Promise<VerifierResult> {
  return run(ctx, () => verifyPackage(input, optionsOf(ctx, modeOfInput(input))));
}

/**
 * Verifies report TEXT with the verifier's own strict reader (duplicate keys are a schema failure; a single leading byte-order mark
 * is accepted, exactly as the command line accepts it). The mode that decides whose trust applies is read by that same reader, so
 * this adapter and the verifier can never disagree about what the file says. Text that is not JSON at all comes back as an invalid
 * result; `ReaderNotLiveError` is not swallowed (see `verifyReport`).
 */
export async function verifyReportText(text: string, ctx: VerifyContext): Promise<VerifierResult> {
  let mode: ReportMode | null = null;
  try {
    mode = modeOfInput({ mode: peekReportMode(text) });
  } catch (e) {
    if (!(e instanceof ReportJsonError)) throw e;
    // not JSON at all: the verifier says so below
  }
  try {
    return await run(ctx, () => verifyPackageText(text, optionsOf(ctx, mode)));
  } catch (e) {
    if (!(e instanceof ReportJsonError)) throw e;
    const r = await run(ctx, () => verifyPackage(undefined, optionsOf(ctx, null)));
    return { ...r, checks: r.checks.map((c) => (c.id === "schema" ? { ...c, plain: "That isn't a JSON file, so it can't be a RemitWeft report." } : c)) };
  }
}

// ---------------------------------------------------------------------------------------------------------------
// the adapter proper: VerifierResult -> what the UI renders. Survives the swap to @remitweft/verify unchanged.

function labelOfInvoice(i: LedgerView["invoices"][number]): EvidenceLabel {
  if (i.allocations.length === 0) return "IMPORTED";
  return i.allocations.some((a) => a.label === "SIGNER") ? "SIGNER" : "CHAIN";
}

/** one sentence under the verdict: which registry was believed and why (constants plus a validated address) */
export function trustPlain(t: VerifierResult["trust"]): string {
  if (t.anchor === null) return "No registry is trusted for this run, so nothing was read from one.";
  // the pinned address, read from a local chain: still the pinned address, but not the strongest kind of run
  const sentence = t.source === "pinned" && !t.pinned && !t.simulated ? `The registry trusted here is ${t.anchor}, the address pinned in this app's code.` : trustSentence(t);
  // a run on a recorded chain file, or on a chain on this machine, says nothing about QIE mainnet, whichever registry it names
  if (t.simulated && t.basis !== "fixture-declared") return `${sentence} SIMULATED: this run read a recorded chain file, not QIE mainnet.`;
  if (t.localChain) return `${sentence} This run was read from a local chain, not QIE mainnet.`;
  return sentence;
}

function trustSentence(t: VerifierResult["trust"]): string {
  switch (t.basis) {
    case "pinned":
      return `The registry trusted here is ${t.anchor}, pinned in this app's code.`;
    case "supplied":
      return `The registry trusted here is ${t.anchor}, set in this site's configuration. It is not pinned in the code.`;
    case "user-supplied":
      return `The registry trusted here is ${t.anchor}: the registry address was supplied by you, not pinned or configured. Nothing but your word says it is the real ReportAnchor.`;
    case "fixture-declared":
      return `The registry trusted here is ${t.anchor}, a SIMULATED contract named by the recorded chain file. It is not a real registry.`;
    default:
      return `The registry trusted here is ${t.anchor}.`;
  }
}

/** the sentence for a check that could not run because of whose registry may be believed; null for every other check */
function trustUnknownPlain(c: Check, mode: VerifyResult["mode"]): string | null {
  if (c.status !== "unknown") return null;
  if (c.codes.includes("reader_not_fixture")) {
    return "Could not be checked: a local-fixture report can only be checked against its own recorded chain file, and this chain connection is a live one. Nothing was read from it, and that is not a pass.";
  }
  if (c.codes.includes("no_trusted_anchor")) {
    return mode === "local-fixture"
      ? "Could not be checked: this chain file names no trusted registry, so the registry named in the report can't be believed and nothing was read from it. That is not a pass."
      : "Could not be checked: no trusted ReportAnchor address is configured, so the registry named in the report can't be believed and nothing was read from it. That is not a pass.";
  }
  return null;
}

/** a definite failure gets the exact human reason; "could not be checked" keeps the verifier's sentence unless it is about trust; a simulated pass says so */
function plainOf(c: Check, mode: VerifyResult["mode"], report: unknown): string {
  if (c.status === "fail") return explainFailures(c, report, mode) ?? c.plain;
  const trust = trustUnknownPlain(c, mode);
  if (trust) return trust;
  if (mode === "local-fixture" && c.status === "pass") {
    if (c.id === "anchor") return `${c.plain} (A SIMULATED anchor: this fixture ledger was never anchored on QIE.)`;
    if (c.id === "payers") return `${c.plain} (SIMULATED: the fixture chain says so; no real wallet bound itself.)`;
  }
  return c.plain;
}

export function toVerifyReport(
  r: VerifierResult,
  extra: { report?: unknown; tampered?: { kind: TamperKind; what: string }; rpc?: VerifyReport["rpc"] } = {},
): VerifyReport {
  const checks: VerifyCheck[] = r.checks.map((c) => ({
    id: c.id,
    title: c.title,
    status: c.status,
    ...(c.label ? { label: c.label } : {}),
    plain: plainOf(c, r.mode, extra.report),
    ...(c.codes[0] ? { code: c.codes[0], codes: c.codes } : {}),
    ...(c.notes && c.notes.length > 0 ? { notes: [...c.notes] } : {}),
  }));
  const n = (s: CheckStatus) => r.checks.filter((c) => c.status === s).length;
  const summary =
    r.verdict === "valid"
      ? `${n("pass")} checks passed${n("skip") ? `, ${n("skip")} not applicable` : ""}.`
      : r.verdict === "invalid"
        ? `${n("fail")} of ${r.checks.length} checks failed${n("unknown") ? `, ${n("unknown")} could not be completed` : ""}.`
        : `${n("unknown")} of ${r.checks.length} checks could not be completed, and none failed. That is not a pass.`;
  return {
    verdict: r.verdict,
    terminalVerdict: r.terminalVerdict,
    ok: r.verdict === "valid",
    mode: r.mode ?? "local-fixture",
    summary,
    checks,
    statuses: r.view ? r.view.invoices.map((i) => ({ invoice: i.endToEndId, status: i.status, label: labelOfInvoice(i) })) : [],
    limits: r.limits,
    reportHash: r.reportHash,
    sources: r.sources,
    ...(extra.rpc ? { rpc: extra.rpc } : {}),
    ...(extra.tampered ? { tampered: extra.tampered } : {}),
    trust: { anchor: r.trust.anchor, source: r.trust.source, basis: r.trust.basis, pinned: r.trust.pinned, simulated: r.trust.simulated, localChain: r.trust.localChain, plain: trustPlain(r.trust) },
    contractPayers: [...r.contractPayers],
  };
}
