/**
 * The real engine behind `EngineApi`: the SPEC §9 scenarios (S1-S6) built from the engine's own testkit, run through
 * packages/core for every rule and through the verifier adapter for every check. No rule lives in the UI.
 *
 * These are LOCAL FIXTURE ledgers (`mode: "local-fixture"`): made-up transactions on an in-memory chain, a made-up
 * ReportAnchor address, and a SIMULATED anchor for whatever the current report hashes to.
 */
import type { EngineApi, ScenarioId, ScenarioMeta } from "./api";
import { FIXTURE_META, scenarioStart } from "./fixtures";
import { createLedgerSession, type LedgerSession } from "./session";
import { loadBundledFixtures } from "./bundled";
import { verifyAnyReport, verifyAnyReportText } from "./verify-any";

export const SCENARIOS: ScenarioMeta[] = [
  { id: "S1", title: "Two invoices, one payment", start: "INV-A and INV-B, 50.00 QUSDC each, and one plain 50.00 transfer to the same supplier." },
  { id: "S2", title: "Try to count it twice", start: "Same as S1. The UI tries to assign the full amount to both invoices." },
  { id: "S3", title: "Sign one allocation", start: "Same as S1. A treasury signer assigns the transfer to INV-A." },
  { id: "S4", title: "Two partial payments", start: "INV-P is paid by two 25.00 transfers that each carry its reference. INV-Q is untouched." },
  { id: "S5", title: "Replay a signature", start: "S1 with INV-A already signed. Signing the same pair again, or with another amount." },
  { id: "S6", title: "Tamper with the report", start: "S1 with INV-A already signed, ready to be modified and verified." },
];

export async function openScenario(id: ScenarioId): Promise<LedgerSession> {
  const start = await scenarioStart(id);
  return createLedgerSession({ initial: start.state, meta: FIXTURE_META, chain: { kind: "fixture", truth: start.truth } });
}

export const realEngine: EngineApi = {
  scenarios: () => SCENARIOS,
  open: openScenario,
  verifyReport: (report, opts) => verifyAnyReport(report, opts ?? {}),
  verifyReportText: (text, opts) => verifyAnyReportText(text, opts ?? {}),
  fixtures: loadBundledFixtures,
};
