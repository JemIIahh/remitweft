import { describe, expect, it } from "vitest";
import { fakeReader, loadChain, problems, statuses, verifyFixture, check, loadReport } from "./helpers.js";
import { reportHash } from "@remitweft/core";
import { OTHER_VERIFIER, TEST_VERIFIER } from "@remitweft/core/testkit";

const ALL_PASS = "schema:pass ledger:pass payers:pass events:pass references:pass signatures:pass accounting:pass anchor:pass result:pass";

describe("golden: valid fixtures", () => {
  it.each(["s1-ambiguous", "s3-signed", "s4-partial-referenced", "superseded"])("%s is VALID with all nine checks passing", async (name) => {
    const r = await verifyFixture(name);
    expect(statuses(r)).toBe(ALL_PASS);
    expect(r.verdict).toBe("valid");
    expect(r.mode).toBe("local-fixture");
    expect(r.reportHash).toBe(reportHash(loadReport(name)));
    expect(r.view).not.toBeNull();
    expect(r.sources).toEqual({ min: 1, max: 1 });
  });

  it("s1-ambiguous: a valid report can honestly say 'unresolved' (SPEC S1)", async () => {
    const r = await verifyFixture("s1-ambiguous");
    expect(r.view?.invoices.map((i) => i.status)).toEqual(["unresolved", "unresolved"]);
    expect(r.view?.events[0]?.ambiguous).toBe(true);
  });

  it("s3-signed: A settled by a SIGNER allocation, B outstanding (SPEC S3)", async () => {
    const r = await verifyFixture("s3-signed");
    const [a, b] = r.view!.invoices;
    expect([a!.status, a!.allocations.map((x) => x.label)]).toEqual(["settled", ["SIGNER"]]);
    expect(a!.allocations[0]!.signer).toBeDefined();
    expect(b!.status).toBe("outstanding");
  });

  it("s4-partial-referenced: A settled with zero signatures, both allocations CHAIN (SPEC S4)", async () => {
    const r = await verifyFixture("s4-partial-referenced");
    const a = r.view!.invoices[0]!;
    expect(a.status).toBe("settled");
    expect(a.allocations.map((x) => x.label)).toEqual(["CHAIN", "CHAIN"]);
    expect(loadReport("s4-partial-referenced").allocations).toEqual([]);
  });

  it("the result check tags every invoice IMPORTED (with its source) and every allocation CHAIN or SIGNER (with the signer)", async () => {
    const s3 = check(await verifyFixture("s3-signed"), "result").details as { evidence: any[] };
    expect(s3.evidence[0]).toMatchObject({ endToEndId: "INV-A", invoice: { label: "IMPORTED", source: "sample" }, allocations: [{ label: "SIGNER", kind: "treasury-decision", amount: "50000000" }] });
    expect(s3.evidence[0].allocations[0].signer).toMatch(/^0x[0-9a-f]{40}$/);
    expect(s3.evidence[1]).toMatchObject({ endToEndId: "INV-B", invoice: { label: "IMPORTED" }, allocations: [] });
    const s4 = check(await verifyFixture("s4-partial-referenced"), "result").details as { evidence: any[] };
    expect(s4.evidence[0].allocations.map((a: any) => [a.label, a.kind, a.signer])).toEqual([["CHAIN", "chain-reference", undefined], ["CHAIN", "chain-reference", undefined]]);
  });

  it("superseded: valid, with a 'superseded by seq 2' note on the anchor check", async () => {
    const r = await verifyFixture("superseded");
    const anchor = check(r, "anchor");
    expect(anchor.status).toBe("pass");
    expect(anchor.plain).toContain("superseded by seq 2");
    expect(anchor.details).toMatchObject({ superseded: true, latestSeq: 2 });
  });
});

describe("golden: invalid fixtures name the exact failing checks and codes", () => {
  const cases: [string, Record<string, string[]>][] = [
    // the owner anchored this very report; it breaks the accounting rule on its own (SPEC S2)
    ["s2-double-allocation", { accounting: ["event_overallocated"] }],
    // S6: edited after anchoring
    ["s6-tampered-amount", { signatures: ["bad_signature", "digest_mismatch"], anchor: ["report_hash_mismatch"] }],
    ["s6-tampered-txhash", { signatures: ["bad_signature", "digest_mismatch"], accounting: ["unknown_event"], anchor: ["report_hash_mismatch"] }],
    ["s6-tampered-signer", { signatures: ["bad_signature", "unauthorized_signer"], anchor: ["report_hash_mismatch"] }],
    ["s6-invoice-amount", { accounting: ["instruction_hash_mismatch"], anchor: ["report_hash_mismatch"] }],
    // a perfectly signed, perfectly consistent addition: only the anchor can tell
    ["s6-extra-allocation", { anchor: ["report_hash_mismatch"] }],
    ["not-anchored", { anchor: ["not_anchored"] }],
    ["event-not-on-chain", { events: ["tx_not_found"] }],
    // a wallet the ledger lists as a payer is bound to another ledger on the registry
    ["payer-not-bound", { payers: ["payer_not_bound"] }],
    // a genuine signature for money a chain reference is entitled to: references win, and the overflow it causes is named too
    ["displaced-signature", { references: ["reference_displaced"], accounting: ["event_overallocated"] }],
    // two invoices with one UETR: a reference in a payment would not say which invoice it pays
    ["duplicate-uetr", { accounting: ["duplicate_uetr"] }],
  ];
  it.each(cases)("%s", async (name, expected) => {
    const r = await verifyFixture(name);
    expect(r.verdict).toBe("invalid");
    expect(problems(r)).toEqual(expected);
    expect(r.view).toBeNull();
    expect(check(r, "result").status).toBe("skip");
  });

  it("a pure signed-against-signed overflow is event_overallocated ONLY: reference_displaced is reserved for a chain reference that is really the claimant", async () => {
    expect(problems(await verifyFixture("s2-double-allocation"))).toEqual({ accounting: ["event_overallocated"] });
    const d = await verifyFixture("displaced-signature");
    expect(statuses(d)).toBe("schema:pass ledger:pass payers:pass events:pass references:fail signatures:pass accounting:fail anchor:pass result:skip");
    expect(check(d, "references").plain).toMatch(/a signed allocation takes capacity that a chain reference is entitled to/);
    expect(check(await verifyFixture("s2-double-allocation"), "accounting").plain).not.toMatch(/chain reference is entitled/);
    const f = (check(d, "references").details as { failures: { code: string; message: string }[] }).failures;
    expect(f[0]!.message).toContain("INV-SIGNED");
  });

  it("payer-not-bound: names the wallet and the ledger it is bound to, and only the payers check fails", async () => {
    const r = await verifyFixture("payer-not-bound");
    expect(statuses(r)).toBe("schema:pass ledger:pass payers:fail events:pass references:pass signatures:pass accounting:pass anchor:pass result:skip");
    const f = (check(r, "payers").details as { failures: { code: string; message: string; chain: string }[] }).failures;
    expect(f).toHaveLength(1);
    expect(f[0]!.message).toContain(loadReport("payer-not-bound").ledger.payers[0]!);
    expect(f[0]!.message).toMatch(/is bound to ledger 0x[0-9a-f]{64}, not to this ledger/);
    expect(f[0]!.chain).toMatch(/^0x[0-9a-f]{64}$/);
    expect(check(r, "payers").plain).toMatch(/never bound itself to this ledger/);
  });

  it("wrong-verifier: a report that is consistent on ITS OWN registry fails the registry pin, and nothing is read from that registry", async () => {
    const report = loadReport("wrong-verifier");
    expect(report.verifier).toBe(OTHER_VERIFIER);
    // the chain file trusts TEST_VERIFIER, so the report on OTHER_VERIFIER is rejected with nothing but the fixture
    const r = await verifyFixture("wrong-verifier");
    expect(r.verdict).toBe("invalid");
    expect(statuses(r)).toBe("schema:pass ledger:fail payers:skip events:pass references:pass signatures:pass accounting:pass anchor:skip result:skip");
    expect(problems(r)).toEqual({ ledger: ["wrong_verifier"] });
    expect(r.trust).toEqual({ anchor: TEST_VERIFIER, source: null, basis: "fixture-declared", pinned: false, simulated: true, localChain: false });
    // the same, with the address supplied by the person running the verifier (it agrees with the chain file's)
    const s = await verifyFixture("wrong-verifier", report, { trustedAnchor: TEST_VERIFIER });
    expect(problems(s)).toEqual({ ledger: ["wrong_verifier"] });
    expect(s.trust).toEqual({ anchor: TEST_VERIFIER, source: "user-supplied", basis: "supplied", pinned: false, simulated: true, localChain: false });
    // only the trust root can tell: told to trust that registry (and a chain file that names none), the report is valid
    const told = await verifyFixture("wrong-verifier", report, { reader: fakeReader(loadChain("wrong-verifier"), { trustedAnchor: null }), trustedAnchor: OTHER_VERIFIER });
    expect(told.verdict).toBe("valid");
    // a --anchor that disagrees with the chain file's registry is not believed over it: undetermined, nothing read
    const conflict = await verifyFixture("wrong-verifier", report, { trustedAnchor: OTHER_VERIFIER });
    expect(conflict.verdict).toBe("undetermined");
    expect(problems(conflict)).toEqual({ ledger: ["trust_conflict"] });
  });

  it("event-not-on-chain: checks that need verified transfers are skipped with the reason, not passed", async () => {
    const r = await verifyFixture("event-not-on-chain");
    expect(statuses(r)).toBe("schema:pass ledger:pass payers:pass events:fail references:skip signatures:pass accounting:skip anchor:pass result:skip");
    expect(check(r, "references").plain).toMatch(/not confirmed against the chain/);
  });

  it("s6-extra-allocation fails ONLY the anchor: the signature, the rules and the transfers are all fine", async () => {
    const r = await verifyFixture("s6-extra-allocation");
    expect(statuses(r)).toBe("schema:pass ledger:pass payers:pass events:pass references:pass signatures:pass accounting:pass anchor:fail result:skip");
    const f = (check(r, "anchor").details as { failures: { report: string; chain: string }[] }).failures[0]!;
    expect(f.report).toBe(r.reportHash);
    expect(f.chain).not.toBe(r.reportHash);
  });

  it("s6-tampered-amount: the failure lines name the allocation and say why", async () => {
    const r = await verifyFixture("s6-tampered-amount");
    const msgs = (check(r, "signatures").details as { failures: { message: string }[] }).failures.map((f) => f.message).join("\n");
    expect(msgs).toMatch(/signature does not recover to the declared signer/);
    expect(msgs).toMatch(/is not the EIP-712 hash of this allocation/);
  });
});
