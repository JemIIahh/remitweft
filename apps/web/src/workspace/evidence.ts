/**
 * "Mainnet evidence": the report from the real QIE mainnet run, shipped with the site as `mainnet/report.json`, loaded
 * and then verified LIVE in this browser (every transfer re-read from QIE, the anchor read from the contract).
 *
 * The file is data, not a claim: nothing is shown as verified until the verifier has actually re-read the chain, and a file
 * that is missing is shown as "awaiting the mainnet run", never replaced with something made up.
 */
import { parseReport, type Report } from "@remitweft/core";
import { createLedgerSession, type LedgerSession } from "../engine/session";
import { stateFromReport } from "../engine/report-state";
import type { LiveChain } from "../engine/rpc";
import type { TrustedAnchorInfo } from "../engine/anchor";

export const EVIDENCE_URL = "./mainnet/report.json";

export type EvidenceLoad =
  | { state: "absent" }
  | { state: "invalid"; plain: string }
  | { state: "present"; report: Report; /** the file exactly as shipped: hand it to `engine.verifyReportText` so duplicate keys are caught */ text: string };

export async function loadMainnetEvidence(fetchFn: typeof fetch = (...a) => fetch(...a), url = EVIDENCE_URL): Promise<EvidenceLoad> {
  let text: string;
  try {
    const res = await fetchFn(url, { cache: "no-store" });
    if (!res.ok) return { state: "absent" };
    text = await res.text();
  } catch {
    return { state: "absent" };
  }
  // A dev server (and some static hosts) answer a missing file with the app's own index.html
  if (/^\s*</.test(text)) return { state: "absent" };
  try {
    const report = parseReport(text);
    if (report.mode !== "mainnet") return { state: "invalid", plain: `This report says it is "${report.mode}", not a mainnet report, so it isn't shown here.` };
    return { state: "present", report, text };
  } catch {
    return { state: "invalid", plain: "The mainnet report that came with this build couldn't be read as a RemitWeft report (remitweft.report/v1)." };
  }
}

/**
 * A read-only session on a published report. Its bytes are exactly what `report()` returns and verification reads the live chain.
 * `trustedAnchor` defaults to the pinned / configured ReportAnchor: the address written inside a published report is never trusted.
 * A report the engine's strict loader refuses comes back as `{ ok: false, code, plain }`, never as an exception.
 */
export function evidenceSession(report: Report, chain: LiveChain, trustedAnchor?: TrustedAnchorInfo): { ok: true; session: LedgerSession } | { ok: false; code: string; plain: string } {
  const loaded = stateFromReport(report);
  if (!loaded.ok) return { ok: false, code: loaded.code, plain: `The published report couldn't be opened as a ledger. ${loaded.plain}` };
  return {
    ok: true,
    session: createLedgerSession({
      initial: loaded.state,
      meta: { seq: report.seq, prevReportHash: report.prevReportHash, nonce: report.nonce, createdAt: report.createdAt },
      chain: { kind: "port", port: () => chain.port(), rpc: () => chain.rpc() },
      fixedReport: report,
      ...(trustedAnchor ? { trustedAnchor } : {}),
    }),
  };
}
