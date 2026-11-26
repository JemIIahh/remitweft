import { describe, expect, it } from "vitest";
import { parseChainFixture } from "@remitweft/chain";
import { hashReport, type Report } from "@remitweft/core";
import { usdc } from "@remitweft/core/testkit";
import type { ScenarioId } from "./api";
import { engine } from "./index";
import { createLedgerSession } from "./session";
import { FIXTURE_META, s1 } from "./fixtures";
import { demoSigner } from "../wallet/signer";

const IDS: ScenarioId[] = ["S1", "S2", "S3", "S4", "S5", "S6"];
const exitOf = (verdict: string) => (verdict === "valid" ? 0 : verdict === "invalid" ? 1 : 2);

describe("a fixture session's chain file: the report it downloads can be verified by anyone", () => {
  it.each(IDS)("%s: the report and its chain file, as text, verify to the very same verdict as the session's own verify()", async (id) => {
    const s = await engine.open(id);
    const own = await s.verify();
    const chainText = s.chainFixtureText();
    expect(chainText, id).not.toBeNull();
    const viaFiles = await engine.verifyReportText(JSON.stringify(s.report()), { chainFixtureText: chainText! });
    expect(viaFiles.verdict, id).toBe(own.verdict);
    expect(viaFiles.checks.map((c) => `${c.id}:${c.status}`), id).toEqual(own.checks.map((c) => `${c.id}:${c.status}`));
    expect(viaFiles.statuses, id).toEqual(own.statuses);
    expect(exitOf(viaFiles.verdict)).toBe(exitOf(own.verdict));
  });

  it("the file is parseable chain-fixture JSON with the registry it trusts, the simulated anchor of the CURRENT report and the payer bindings", async () => {
    const s = await engine.open("S3");
    const text = s.chainFixtureText()!;
    expect(text.endsWith("\n")).toBe(true);
    const fixture = parseChainFixture(JSON.parse(text));
    const report = s.report() as Report;
    expect(fixture.trustedAnchor).toBe(report.verifier);
    const anchor = fixture.anchors?.find((a) => a.ledgerId === report.ledger.id);
    expect(anchor?.hashes[String(report.seq)]).toBe(hashReport(report));
    expect((fixture.payerBindings ?? []).map((b) => b.payer).sort()).toEqual([...report.ledger.payers].sort());
    expect(fixture.transactions.length).toBe(report.events.length);
  });

  it("it follows the ledger: a change gives a different chain file, and the new pair still verifies", async () => {
    const s = await engine.open("S1");
    const before = s.chainFixtureText()!;
    const first = s.view();
    const invoice = first.invoices[0]!;
    const done = await s.allocateWith(demoSigner(), invoice.invoiceKey, first.events[0]!.eventKey, usdc(50).toString());
    expect(done.ok).toBe(true);
    const after = s.chainFixtureText()!;
    expect(after).not.toBe(before);
    const v = await engine.verifyReportText(JSON.stringify(s.report()), { chainFixtureText: after });
    expect(v.verdict).toBe((await s.verify()).verdict);
    // the OLD file no longer matches the new report: the anchor check says so
    const stale = await engine.verifyReportText(JSON.stringify(s.report()), { chainFixtureText: before });
    expect(stale.verdict).toBe("invalid");
    expect(stale.checks.find((c) => c.id === "anchor")!.status).toBe("fail");
  });

  it("a mainnet (live-chain) session has no chain file", () => {
    const start = s1();
    const live = createLedgerSession({ initial: start.state, meta: FIXTURE_META, chain: { kind: "port", port: () => { throw new Error("not used"); } } });
    expect(live.chainFixtureText()).toBeNull();
  });
});
