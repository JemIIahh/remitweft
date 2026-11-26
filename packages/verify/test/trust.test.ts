/**
 * R1 (never trust the registry named inside a report), R2/R3 (payer binding), R10 (anchor sequence), as behaviour tests.
 * The same scenarios feed the code-mutation check in trust-mutation.test.ts.
 */
import { describe, expect, it } from "vitest";
import { reportHash, type Address, type Hex32, type Report } from "@remitweft/core";
import { OTHER_VERIFIER, TEST_VERIFIER } from "@remitweft/core/testkit";
import { ChainError } from "@remitweft/chain";
import { LIMITS, ReaderNotLiveError, renderHuman, verifyReport, verifyReportText } from "../src/index.js";
import { anchorRead, check, fakeReader, loadChain, loadReport, payerRead, problems, rpcDown, statuses } from "./helpers.js";
import { mainnetReader, trustProblems } from "./trust-scenarios.js";
import { mainnetSmokeReport } from "./mainnet-report.js";

const registryReads = (calls: string[]) => calls.filter((c) => c.startsWith("anchor:") || c.startsWith("payer:") || c === "latestSeq");

describe("the registry named in a report is never believed (R1)", () => {
  it("the whole scenario set passes on the real verifier", async () => {
    expect(await trustProblems(verifyReport)).toEqual([]);
  });

  it("a forged registry that answers for the real ledger id is INVALID with wrong_verifier, and readAnchor is never called on it", async () => {
    const report = loadReport("wrong-verifier");
    const readAnchorCalls: string[] = [];
    const readPayerCalls: string[] = [];
    const reader = fakeReader(loadChain("wrong-verifier"), {
      // the forger's contract serves a matching anchor and a matching payer binding for the treasury's ledger id
      readAnchor: async (v) => {
        readAnchorCalls.push(v);
        return anchorRead({ hash: reportHash(report) as Hex32, latestSeq: 1 });
      },
      readPayerLedger: async (v) => {
        readPayerCalls.push(v);
        return payerRead({ ledgerId: report.ledger.id });
      },
    });
    const r = await verifyReport(report, { reader, trustedAnchor: TEST_VERIFIER, trustSource: "configured" });
    expect(r.verdict).toBe("invalid");
    expect(problems(r)).toEqual({ ledger: ["wrong_verifier"] });
    expect(readAnchorCalls).toEqual([]);
    expect(readPayerCalls).toEqual([]);
    expect(registryReads(reader.calls)).toEqual([]);
    const f = (check(r, "ledger").details as { failures: { message: string; report: string; chain: string }[] }).failures[0]!;
    expect(f.message).toContain(OTHER_VERIFIER);
    expect(f.message).toContain(TEST_VERIFIER);
    expect(f).toMatchObject({ report: OTHER_VERIFIER, chain: TEST_VERIFIER });
    expect(r.view).toBeNull();
  });

  it("the human output names both addresses, says nothing was read from the untrusted one, and ends in INVALID", async () => {
    const r = await verifyReport(loadReport("wrong-verifier"), { reader: fakeReader(loadChain("wrong-verifier")), trustedAnchor: TEST_VERIFIER });
    const out = renderHuman(r);
    expect(out).toContain(`Registry     ${TEST_VERIFIER}  supplied by the person running this verifier (not pinned)`);
    expect(out).toMatch(/Nothing was read from 0x0+bb/);
    expect(out.trimEnd().split("\n").pop()).toBe("INVALID — 1 check(s) failed: ledger");
  });

  it("a mainnet-mode report with no trusted anchor is UNDETERMINED and reads nothing from any registry", async () => {
    const report = mainnetSmokeReport();
    const reader = mainnetReader(report);
    const r = await verifyReport(report, { reader });
    expect(r.verdict).toBe("undetermined");
    expect(statuses(r)).toBe("schema:pass ledger:unknown payers:skip events:pass references:pass signatures:pass accounting:pass anchor:skip result:skip");
    expect(registryReads(reader.calls)).toEqual([]);
    expect(renderHuman(r)).toContain("Registry     (none given:");
  });

  it("a mainnet-mode report with a recorded (fixture) reader is REFUSED with a typed error, never a verdict, and nothing is read", async () => {
    const report = mainnetSmokeReport();
    const reader = mainnetReader(report, { kind: "fixture" });
    await expect(verifyReport(report, { reader, trustedAnchor: report.verifier })).rejects.toBeInstanceOf(ReaderNotLiveError);
    await expect(verifyReportText(JSON.stringify(report), { reader, trustedAnchor: report.verifier })).rejects.toBeInstanceOf(ReaderNotLiveError);
    await expect(verifyReport(report, { reader })).rejects.toThrow(/can only be verified with a live chain reader/);
    expect(reader.calls).toEqual([]);
  });

  it("a reader that does not say what it is is refused for a mainnet report too", async () => {
    const report = mainnetSmokeReport();
    const reader = mainnetReader(report);
    delete (reader as { kind?: string }).kind;
    await expect(verifyReport(report, { reader, trustedAnchor: report.verifier })).rejects.toBeInstanceOf(ReaderNotLiveError);
  });

  it("the refusal is only for mainnet reports: a local-fixture report is verified with a fixture reader, and a malformed one gets a verdict", async () => {
    expect((await verifyReport(loadReport("s3-signed"), { reader: fakeReader(loadChain("s3-signed"), { kind: "fixture" }) })).verdict).toBe("valid");
    expect((await verifyReport({}, { reader: fakeReader(loadChain("s3-signed"), { kind: "fixture" }) })).verdict).toBe("invalid");
  });

  it("the pin applies to every address form: the report names a lowercase address, the pin may be mixed case", async () => {
    const mixed = ("0x" + TEST_VERIFIER.slice(2, 40) + "Aa") as Address;
    const r = await verifyReport(loadReport("s3-signed"), { reader: fakeReader(loadChain("s3-signed")), trustedAnchor: mixed });
    expect(r.verdict).toBe("valid");
  });

  it("a trusted anchor that differs by one hex digit is wrong_verifier, for every digit position", async () => {
    const report = loadReport("s3-signed");
    for (let pos = 2; pos < 42; pos++) {
      const digit = TEST_VERIFIER[pos] === "f" ? "e" : "f";
      const near = (TEST_VERIFIER.slice(0, pos) + digit + TEST_VERIFIER.slice(pos + 1)) as Address;
      const reader = fakeReader(loadChain("s3-signed"), { trustedAnchor: null });
      const r = await verifyReport(report, { reader, trustedAnchor: near });
      expect(codes(r), `position ${pos}`).toEqual(["wrong_verifier"]);
      expect(registryReads(reader.calls), `position ${pos}`).toEqual([]);
    }
  });

  it("an attacker who serves anchors AND payer bindings for any mutated verifier address still cannot pass the pin", async () => {
    const report = loadReport("s3-signed");
    for (let pos = 2; pos < 42; pos++) {
      const digit = report.verifier[pos] === "f" ? "e" : "f";
      const forged = (report.verifier.slice(0, pos) + digit + report.verifier.slice(pos + 1)) as Address;
      const mutated: Report = { ...report, verifier: forged };
      const reader = fakeReader(loadChain("s3-signed"), {
        readAnchor: async () => anchorRead({ hash: reportHash(mutated) as Hex32, latestSeq: 1 }),
        readPayerLedger: async () => payerRead({ ledgerId: report.ledger.id }),
      });
      const r = await verifyReport(mutated, { reader, trustedAnchor: TEST_VERIFIER });
      expect(r.verdict, `position ${pos}`).toBe("invalid");
      expect(r.checks.find((c) => c.id === "ledger")?.codes, `position ${pos}`).toContain("wrong_verifier");
      expect(registryReads(reader.calls), `position ${pos}`).toEqual([]);
    }
  });

  it("the check list is the nine checks in SPEC order, payers between ledger and events", async () => {
    const r = await verifyReport(loadReport("s3-signed"), { reader: fakeReader(loadChain("s3-signed")) });
    expect(r.checks.map((c) => c.id)).toEqual(["schema", "ledger", "payers", "events", "references", "signatures", "accounting", "anchor", "result"]);
    expect(r.checks.find((c) => c.id === "payers")?.label).toBe("CHAIN");
    expect(r.trust).toEqual({ anchor: TEST_VERIFIER, source: null, basis: "fixture-declared", pinned: false, simulated: true, localChain: false });
  });

  const codes = (r: { checks: { id: string; codes: string[] }[] }) => r.checks.find((c) => c.id === "ledger")?.codes ?? [];
});

describe("payer binding (R2, R3)", () => {
  const report = loadReport("s3-signed");

  it("every payer is read once at the trusted registry at the same pinned block, and the result says how many wallets are bound", async () => {
    const reader = fakeReader(loadChain("s3-signed"));
    const r = await verifyReport(report, { reader });
    expect(check(r, "payers")).toMatchObject({ status: "pass", details: { total: 1, bound: 1, unread: 0 } });
    expect(check(r, "payers").plain).toMatch(/bound to this ledger on the trusted registry 0x0+aa/);
    expect(reader.registries.filter((a) => a !== TEST_VERIFIER)).toEqual([]);
  });

  it("a wallet bound to another ledger of the same owner cannot count here (one transfer, two ledgers)", async () => {
    const r = await verifyReport(loadReport("payer-not-bound"), { reader: fakeReader(loadChain("payer-not-bound")) });
    expect(r.verdict).toBe("invalid");
    expect(check(r, "payers").plain).toMatch(/never bound itself to this ledger/);
    // every other check is fine: only the binding fails
    expect(statuses(r)).toBe("schema:pass ledger:pass payers:fail events:pass references:pass signatures:pass accounting:pass anchor:pass result:skip");
  });

  it("an unbound wallet says so in plain words", async () => {
    const r = await verifyReport(report, { reader: fakeReader({ ...loadChain("s3-signed"), payerBindings: [] }) });
    const f = (check(r, "payers").details as { failures: { message: string; chain: unknown }[] }).failures[0]!;
    expect(f.message).toMatch(/^0x[0-9a-f]{40} is unbound: it never called bindPayer on 0x0+aa/);
    expect(f.chain).toBeNull();
  });

  it("rpc_unavailable while reading a binding is unknown, never valid", async () => {
    const reader = fakeReader(loadChain("s3-signed"), { readPayerLedger: async () => { throw rpcDown("sources disagree"); } });
    const r = await verifyReport(report, { reader });
    expect(check(r, "payers")).toMatchObject({ status: "unknown", codes: ["rpc_unavailable"] });
    expect(r.verdict).toBe("undetermined");
  });

  it.each(["bad_anchor_response", "wrong_chain"] as const)("a thrown %s is a definite failure of the payers check", async (code) => {
    const reader = fakeReader(loadChain("s3-signed"), { readPayerLedger: async () => { throw new ChainError(code, "nope"); } });
    const r = await verifyReport(report, { reader });
    expect(check(r, "payers")).toMatchObject({ status: "fail", codes: [code] });
    expect(r.verdict).toBe("invalid");
  });

  it("the payers check does not depend on the transfers: it still runs when a transfer is missing", async () => {
    const r = await verifyReport(loadReport("event-not-on-chain"), { reader: fakeReader(loadChain("event-not-on-chain")) });
    expect(check(r, "payers").status).toBe("pass");
    expect(check(r, "events").status).toBe("fail");
  });
});

describe("anchor sequence and what a later report may omit (R10)", () => {
  it("the cannot-prove list carries SPEC section 8's sentence about later reports", () => {
    expect(LIMITS.cannotProve).toContain(
      "that a later report still contains everything an earlier report disclosed (every anchor is permanent, so compare the reports of consecutive sequence numbers yourself)",
    );
  });

  it("the sentence is printed verbatim at the end of every run", async () => {
    const out = renderHuman(await verifyReport(loadReport("s3-signed"), { reader: fakeReader(loadChain("s3-signed")) }));
    expect(out).toContain("that a later report still contains everything an earlier report disclosed");
  });

  it("seq 2 is read against the trusted registry for both anchors, never the report's own", async () => {
    const report = loadReport("wrong-verifier");
    const seq2: Report = { ...JSON.parse(JSON.stringify(report)), seq: 2, prevReportHash: ("0x" + "5".repeat(64)) as Hex32 };
    const reader = fakeReader(loadChain("wrong-verifier"));
    const r = await verifyReport(seq2, { reader, trustedAnchor: TEST_VERIFIER });
    expect(r.verdict).toBe("invalid");
    expect(registryReads(reader.calls)).toEqual([]);
  });
});
