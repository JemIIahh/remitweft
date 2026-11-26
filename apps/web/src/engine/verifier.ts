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

const optionsOf = (ctx: VerifyContext) => {
  const t = ctx.trustedAnchor ?? resolveTrustedAnchor();
  return { reader: ctx.reader, trustedAnchor: t.address, trustedAnchorBasis: t.trust === "pinned" ? ("pinned" as const) : ("supplied" as const) };
};

/** Verifies a report object. Never throws on garbage: malformed input comes back as an invalid result. */
export function verifyReport(input: unknown, ctx: VerifyContext): Promise<VerifyResult> {
  return verifyPackage(input, optionsOf(ctx));
}

/** Verifies report TEXT (strict JSON: duplicate keys are a schema failure). Text that is not JSON at all comes back as an invalid result too. */
export async function verifyReportText(text: string, ctx: VerifyContext): Promise<VerifyResult> {
  try {
    return await verifyPackageText(text, optionsOf(ctx));
  } catch {
    const r = await verifyPackage(undefined, optionsOf(ctx));
    return { ...r, checks: r.checks.map((c) => (c.id === "schema" ? { ...c, plain: "That isn't a JSON file, so it can't be a RemitWeft report." } : c)) };
  }
}

// ---------------------------------------------------------------------------------------------------------------
// the adapter proper: VerifierResult -> what the UI renders. Survives the swap to @remitweft/verify unchanged.

function labelOfInvoice(i: LedgerView["invoices"][number]): EvidenceLabel {
  if (i.allocations.length === 0) return "IMPORTED";
  return i.allocations.some((a) => a.label === "SIGNER") ? "SIGNER" : "CHAIN";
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
    // a definite failure gets the exact human reason; "could not be checked" keeps the verifier's own sentence
    plain: c.status === "fail" ? (explainFailures(c, extra.report, r.mode) ?? c.plain) : r.mode === "local-fixture" && c.status === "pass" && c.id === "anchor" ? `${c.plain} (A SIMULATED anchor: this fixture ledger was never anchored on QIE.)` : r.mode === "local-fixture" && c.status === "pass" && c.id === "payers" ? `${c.plain} (SIMULATED: the fixture chain says so; no real wallet bound itself.)` : c.plain,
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
  };
}
