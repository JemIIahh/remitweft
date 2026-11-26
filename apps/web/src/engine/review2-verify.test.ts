/**
 * review2 F5 and F1 (engine adapter), INVERTED. The adapter used JSON.parse to pick the reader and the trust while the verifier
 * parses strictly (and accepts a leading byte-order mark); a BOM'd report was shown as invalid / "not well-formed". Now one strict
 * reader answers for both, and a reader that is not live is never mistaken for a malformed report.
 */
import { describe, expect, it } from "vitest";
import { ReaderNotLiveError, verifyReportText as verifyPackageText } from "remitweft-verify";
import { fixtureReader, parseChainFixture } from "@remitweft/chain";
import { REPORT_ANCHOR, createLedger, ledgerIdOf, toReport } from "@remitweft/core";
import { engine } from "./index";
import { verifyAnyReportText } from "./verify-any";
import { verifyReportText } from "./verifier";
import { createLiveChain } from "./rpc";
import { FakeQie } from "../workspace/fake-qie";

const BOM = "﻿";
const B = "0x2222222222222222222222222222222222222222" as const;

function mainnetReportText() {
  const owner = "0x00000000000000000000000000000000000000a1" as const;
  const salt = ("0x" + "11".repeat(32)) as `0x${string}`;
  const state = createLedger({ ledger: { id: ledgerIdOf(owner, salt), owner, salt, payers: [owner], signers: [owner] }, verifier: B, mode: "mainnet" });
  return JSON.stringify(toReport(state, { seq: 1, prevReportHash: null, nonce: ("0x" + "22".repeat(32)) as `0x${string}`, createdAt: "2026-01-01T00:00:00.000Z" }));
}

describe("review2 F5: the adapter and the verifier read the file the same way (a leading BOM is accepted by both)", () => {
  it("a valid local-fixture report saved with a UTF-8 BOM, dropped with its chain file, is VALID, exactly as the verifier says", async () => {
    const f = (await engine.fixtures()).find((x) => x.id === "s3-signed")!;
    expect((await engine.verifyReportText(f.reportText, { chainFixtureText: f.chainFixtureText })).verdict).toBe("valid");
    // the verifier itself accepts the very same bytes (the CLI says VALID)
    const direct = await verifyPackageText(BOM + f.reportText, { reader: fixtureReader(parseChainFixture(JSON.parse(f.chainFixtureText))) });
    expect(direct.verdict).toBe("valid");
    const r = await engine.verifyReportText(BOM + f.reportText, { chainFixtureText: f.chainFixtureText });
    expect(r.verdict).toBe("valid");
    expect(r.checks.find((c) => c.id === "events")!.status).toBe("pass");
    expect(r.checks.every((c) => c.status === "pass" || c.status === "skip")).toBe(true);
  });

  it("a mainnet report with a BOM gets the very same result as without it (it is read live from QIE), not a 'not a well-formed report'", async () => {
    const text = mainnetReportText();
    const deps = { chain: createLiveChain({ reader: new FakeQie().port() }), trustedAnchor: { address: B, trust: "configured" as const } };
    const plain = await verifyAnyReportText(text, {}, deps);
    expect(plain.checks.find((c) => c.id === "schema")!.status).toBe("pass");
    const bom = await verifyAnyReportText(BOM + text, {}, deps);
    expect(bom.checks.find((c) => c.id === "schema")!.status).toBe("pass");
    expect(bom.checks.map((c) => [c.id, c.status])).toEqual(plain.checks.map((c) => [c.id, c.status]));
    expect(bom.verdict).toBe(plain.verdict);
    expect(bom.checks.some((c) => /not a well-formed report/.test(c.plain))).toBe(false);
  });

  it("a reader that is not live is NEVER turned into a message about the report: ReaderNotLiveError comes out as itself", async () => {
    const f = (await engine.fixtures()).find((x) => x.id === "s3-signed")!;
    const fixtureKind = fixtureReader(parseChainFixture(JSON.parse(f.chainFixtureText)));
    for (const text of [mainnetReportText(), BOM + mainnetReportText()]) {
      await expect(verifyReportText(text, { reader: fixtureKind, trustedAnchor: { address: B, trust: "configured" } })).rejects.toBeInstanceOf(ReaderNotLiveError);
    }
  });

  it("text that is not JSON at all still comes back as an invalid result with the plain sentence, not a throw", async () => {
    const r = await verifyReportText("{ nope", { reader: new FakeQie().port() });
    expect(r.verdict).toBe("invalid");
    expect(r.checks.find((c) => c.id === "schema")!.plain).toMatch(/isn't a JSON file/);
  });
});

describe("review2 F1: the trust line says where the registry address came from", () => {
  const fixtureText = async () => {
    const f = (await engine.fixtures()).find((x) => x.id === "s3-signed")!;
    return { text: f.reportText, reader: fixtureReader(parseChainFixture(JSON.parse(f.chainFixtureText))), anchor: parseChainFixture(JSON.parse(f.chainFixtureText)).trustedAnchor! };
  };
  it("an address the person typed is basis 'user-supplied' with a sentence that says so, never 'set in this site's configuration'", async () => {
    const { text, reader, anchor } = await fixtureText();
    const typed = await verifyReportText(text, { reader, trustedAnchor: { address: anchor, trust: "user-supplied" } });
    expect(typed.trust.basis).toBe("user-supplied");
    expect(typed.trust.source).toBe("user-supplied");
    const configured = await verifyReportText(text, { reader, trustedAnchor: { address: anchor, trust: "configured" } });
    expect(configured.trust.basis).toBe("supplied");
    expect(configured.trust.source).toBe("configured");
  });

  it("the verifier's own source is carried onto the UI's VerifyReport, so the chip and the check sentence cannot disagree", async () => {
    const text = mainnetReportText();
    for (const [trust, plainPart] of [["user-supplied", /supplied by you/], ["configured", /this site's configuration/]] as const) {
      const deps = { chain: createLiveChain({ reader: new FakeQie().port() }), trustedAnchor: { address: B, trust } };
      const r = await verifyAnyReportText(text, {}, deps);
      expect(r.trust).toMatchObject({ anchor: B, source: trust, basis: trust === "configured" ? "supplied" : "user-supplied" });
      expect(r.trust!.plain).toMatch(plainPart);
      // the verifier's own sentence on the ledger check names the same source
      expect(r.checks.find((c) => c.id === "ledger")!.plain).toMatch(trust === "configured" ? /configured by whoever deployed/ : /supplied by the person running/);
    }
  });

  it("a recorded chain file's simulated registry has no source (null), and 'fixture-declared' basis", async () => {
    const f = (await engine.fixtures()).find((x) => x.id === "s3-signed")!;
    const r = await engine.verifyReportText(f.reportText, { chainFixtureText: f.chainFixtureText });
    expect(r.trust).toMatchObject({ source: null, basis: "fixture-declared" });
  });
});

describe("review2 F1: no path in the app can call another address 'pinned'", () => {
  const A = "0x1111111111111111111111111111111111111111" as const;

  it("claiming 'pinned' for an address that is not the one compiled into the app is refused: an undetermined result that says so, never a pass", async () => {
    // (REPORT_ANCHOR is the only address that may be called pinned; A is not it)
    expect(REPORT_ANCHOR === null || REPORT_ANCHOR.toLowerCase() !== A).toBe(true);
    const qie = new FakeQie();
    const r = await verifyReportText(mainnetReportText(), { reader: qie.port(), trustedAnchor: { address: A, trust: "pinned" } });
    expect(r.verdict).toBe("undetermined");
    expect(r.view).toBeNull();
    expect(r.trust).toEqual({ anchor: null, source: null, basis: "none" });
    expect(r.checks.map((c) => c.status)).toEqual(["unknown", ...Array(r.checks.length - 1).fill("skip")]);
    const first = r.checks[0]!;
    expect(first.codes).toEqual(["trust_source_refused"]);
    expect(first.plain).toMatch(/not a pass/);
    expect(first.plain).toMatch(/not the pinned ReportAnchor|pinned/);
  });

  it("the same refusal comes out of the engine as a VerifyReport that is undetermined and not ok", async () => {
    const deps = { chain: createLiveChain({ reader: new FakeQie().port() }), trustedAnchor: { address: A, trust: "pinned" as const } };
    const r = await verifyAnyReportText(mainnetReportText(), {}, deps);
    expect(r.verdict).toBe("undetermined");
    expect(r.ok).toBe(false);
    expect(r.statuses).toEqual([]);
    expect(r.trust).toMatchObject({ anchor: null, source: null, basis: "none" });
    expect(r.checks.find((c) => c.code === "trust_source_refused")!.plain).toMatch(/not a pass/);
  });

  it("an object report is refused the same way, and a recorded-chain (local-fixture) report too", async () => {
    const f = (await engine.fixtures()).find((x) => x.id === "s3-signed")!;
    const reader = fixtureReader(parseChainFixture(JSON.parse(f.chainFixtureText)));
    const r = await verifyReportText(f.reportText, { reader, trustedAnchor: { address: A, trust: "pinned" } });
    expect(r.verdict).toBe("undetermined");
    expect(r.checks[0]!.codes).toEqual(["trust_source_refused"]);
  });

  it("when the build pins an address, claiming it is accepted as pinned (skipped while none is pinned yet)", async () => {
    if (REPORT_ANCHOR === null) return;
    const deps = { chain: createLiveChain({ reader: new FakeQie().port() }), trustedAnchor: { address: REPORT_ANCHOR, trust: "pinned" as const } };
    const r = await verifyAnyReportText(mainnetReportText(), {}, deps);
    expect(r.trust).toMatchObject({ anchor: REPORT_ANCHOR.toLowerCase(), source: "pinned", basis: "pinned" });
  });
});
