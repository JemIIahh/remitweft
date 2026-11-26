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
  verifyReport as verifyPackage,
  verifyReportText as verifyPackageText,
  type Check,
  type CheckStatus,
  type VerifyResult,
} from "remitweft-verify";
import type { EvidenceLabel, LedgerView } from "@remitweft/core";
import type { ChainReader } from "@remitweft/chain";
import type { TamperKind, VerifyCheck, VerifyReport } from "./api";
import { explainFailures } from "./explain";
import { resolveTrustedAnchor, type TrustedAnchorInfo } from "./anchor";

export type { Check, CheckStatus, VerifyResult };
/** what `toVerifyReport` takes (the verifier's own result type) */
export type VerifierResult = VerifyResult;

export interface VerifyContext {
  reader: ChainReader;
  /** default: the pinned / configured one, else none */
  trustedAnchor?: TrustedAnchorInfo;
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
 *    caller names explicitly is passed on (the verifier then insists the chain file agrees).
 */
const optionsOf = (ctx: VerifyContext, mode: ReportMode | null) => {
  if (mode === "local-fixture") {
    const t = ctx.trustedAnchor;
    return t?.address ? { reader: ctx.reader, trustedAnchor: t.address, trustedAnchorBasis: t.trust === "pinned" ? ("pinned" as const) : ("supplied" as const) } : { reader: ctx.reader };
  }
  const t = ctx.trustedAnchor ?? resolveTrustedAnchor();
  return { reader: ctx.reader, trustedAnchor: t.address, trustedAnchorBasis: t.trust === "pinned" ? ("pinned" as const) : ("supplied" as const) };
};

/** Verifies a report object. Never throws on garbage: malformed input comes back as an invalid result. */
export function verifyReport(input: unknown, ctx: VerifyContext): Promise<VerifyResult> {
  return verifyPackage(input, optionsOf(ctx, modeOfInput(input)));
}

/** Verifies report TEXT (strict JSON: duplicate keys are a schema failure). Text that is not JSON at all comes back as an invalid result too. */
export async function verifyReportText(text: string, ctx: VerifyContext): Promise<VerifyResult> {
  // only the mode is read here (to decide whose trust applies); the verifier parses the text strictly itself
  let mode: ReportMode | null = null;
  try {
    mode = modeOfInput(JSON.parse(text));
  } catch {
    /* not JSON: the verifier says so below */
  }
  try {
    return await verifyPackageText(text, optionsOf(ctx, mode));
  } catch {
    const r = await verifyPackage(undefined, optionsOf(ctx, null));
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
export function trustPlain(t: VerifyResult["trust"]): string {
  if (t.anchor === null) return "No registry is trusted for this run, so nothing was read from one.";
  switch (t.basis) {
    case "pinned":
      return `The registry trusted here is ${t.anchor}, pinned in this app's code.`;
    case "supplied":
      return `The registry trusted here is ${t.anchor}, set in this site's configuration. It is not pinned in the code.`;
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
    trust: { anchor: r.trust.anchor, basis: r.trust.basis, plain: trustPlain(r.trust) },
  };
}
