/**
 * Findings of the independent money-path review (REVIEW.md), pinned as tests.
 *
 * Fixed in the engine (R4, R5, R6, R7, R8, T1): each test below asserts the FIXED behaviour.
 * Fixed outside the engine (R1, R2, R3, R9, R10): the matching tests are explicit statements of what
 * `checkReportRules` ALONE does not establish. They must keep passing; the guarantee lives elsewhere
 * (pinned ReportAnchor address, payer binding on chain, canonical-bytes check and anchor chain in the verifier).
 * The last block holds attacks that were tried and never worked.
 */
import { describe, expect, it } from "vitest";
import {
  LedgerInputError, addEvents, addSignedAllocation, canonicalJson, checkReportRules, createLedger, deriveReferences, deriveUetr, fromReport, hashReport,
  importBatch, parseReport, removeSignedAllocation, serializeReport, summarize, toReport,
  type Address, type Hex, type Hex32, type Instruction, type LedgerState, type Report, type TransferEvent,
} from "../src/index.js";
import {
  OUTSIDER, OTHER_SALT, SUPPLIER, TEST_META, TEST_VERIFIER, TREASURY, accounts, freshLedger, keyOf, makeBatch, makeEvent, makeInstruction, makeReferencedEvent,
  mustSign, signFor, testLedgerConfig, usdc,
} from "../src/testkit.js";

const META = TEST_META;
const must = <T>(x: T | undefined | null): T => {
  if (x === undefined || x === null) throw new Error("unexpected undefined");
  return x;
};
const copy = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const statusOf = (s: LedgerState, k: Hex32) => must(summarize(s).invoices.find((i) => i.invoiceKey === k)).status;
const codes = (r: { failures: { code: string }[] }) => r.failures.map((f) => f.code);

/** a QUSDC holder that has nothing to do with the treasury (e.g. another customer of the same supplier) */
const OTHER_CUSTOMER = "0x1111111111111111111111111111111111111111" as Address;
/** any contract that answers the ReportAnchor ABI; the engine pins nothing, the caller names the registry it trusts */
const FAKE_ANCHOR = "0x00000000000000000000000000000000000000ff" as Address;
/** stands in for the ONE real ReportAnchor, which a verifier pins and hands to checkReportRules as `expectedVerifier` */
const REAL_ANCHOR = TEST_VERIFIER;

function oneInvoice(state: LedgerState, msg: string, id: string, amount: bigint, extra: Partial<Parameters<typeof makeBatch>[2][number]> = {}) {
  const batch = makeBatch(state.cfg.ledger.id, msg, [{ endToEndId: id, amount, ...extra }]);
  return { state: importBatch(state, batch).state, ins: must(batch.instructions[0]), batch };
}

// ---------------------------------------------------------------------------------------------------------
describe("R1 (critical): an outsider forges a fully consistent report under the treasury's own ledger id", () => {
  it("checkReportRules alone does NOT establish who runs the registry: an outsider-signed report on a fake verifier passes unless the caller pins one", async () => {
    // The outsider copies (owner, salt) from any report the treasury ever disclosed. ledger.id = keccak(owner, salt)
    // is unchanged, but the outsider names THEMSELVES as the signer and a contract THEY deployed as the verifier.
    const real = testLedgerConfig();
    const forgedCfg = testLedgerConfig({ signers: [OUTSIDER], verifier: FAKE_ANCHOR });
    expect(forgedCfg.ledger.id).toBe(real.ledger.id);
    expect(forgedCfg.ledger.owner).toBe(TREASURY);

    let s = createLedger(forgedCfg);
    const { state, ins: A } = oneInvoice(s, "MSG-FORGED", "INV-A", usdc(50));
    s = addEvents(state, [makeEvent({ id: "a-real-payment-to-the-supplier", value: usdc(50) })]);
    const E = must(s.events.values().next().value as TransferEvent | undefined);
    s = await mustSign(s, await signFor(s, A.invoiceKey, E, usdc(50), { signer: accounts.outsider }));

    const report = toReport(s, META);
    // WITHOUT a pinned registry the engine cannot tell: the report is internally consistent. The engine pins nothing
    // (REPORT_ANCHOR lives in constants and is read by the verifier, never here).
    expect((await checkReportRules(report)).ok).toBe(true);
    expect(report.ledger.owner).toBe(TREASURY);
    expect(statusOf(fromReport(report), A.invoiceKey)).toBe("settled");
    // FIXED: the caller that pins the real ReportAnchor gets exactly one failure, wrong_verifier
    const pinned = await checkReportRules(report, { expectedVerifier: REAL_ANCHOR });
    expect(pinned.ok).toBe(false);
    expect(codes(pinned)).toContain("wrong_verifier");
    expect(hashReport(report)).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it("the same forgery works with no signer at all (references only); only the pinned registry stops it", async () => {
    let s = createLedger(testLedgerConfig({ signers: [], verifier: FAKE_ANCHOR }));
    // the outsider invents an instruction carrying the UETR of a real referenced payment it saw on chain
    const { state, ins: A } = oneInvoice(s, "MSG-INVENTED", "INV-INVENTED", usdc(50));
    s = addEvents(state, [makeReferencedEvent({ id: "real-referenced-payment", value: usdc(50), instruction: A })]);
    const report = toReport(s, META);
    expect((await checkReportRules(report)).ok).toBe(true);
    expect(statusOf(fromReport(report), A.invoiceKey)).toBe("settled");
    expect(codes(await checkReportRules(report, { expectedVerifier: REAL_ANCHOR }))).toEqual(["wrong_verifier"]);
  });

  it("the expected registry is compared case-insensitively and an absent expectation changes nothing", async () => {
    const { state } = oneInvoice(freshLedger(), "MSG-1", "INV-A", usdc(50));
    const report = toReport(state, META);
    expect(await checkReportRules(report, { expectedVerifier: REAL_ANCHOR.toUpperCase().replace("0X", "0x") as Address })).toEqual({ ok: true, failures: [] });
    expect(await checkReportRules(report, {})).toEqual({ ok: true, failures: [] });
    expect(codes(await checkReportRules(report, { expectedVerifier: FAKE_ANCHOR }))).toEqual(["wrong_verifier"]);
  });
});

// ---------------------------------------------------------------------------------------------------------
describe("R2 (high): ledger.payers is self-declared", () => {
  it("checkReportRules alone does NOT establish that the treasury controls every payer: that is the on-chain payer binding, checked by the verifier", async () => {
    let s = freshLedger({ payers: [accounts.payer.address.toLowerCase() as Address, OTHER_CUSTOMER] });
    const { state, ins: A } = oneInvoice(s, "MSG-1", "INV-A", usdc(50));
    // a real 50 QUSDC transfer from OTHER_CUSTOMER to the supplier (paying OTHER_CUSTOMER's own bill)
    const theirs = makeEvent({ id: "other-customer-pays-supplier", value: usdc(50), from: OTHER_CUSTOMER });
    s = await mustSign(addEvents(state, [theirs]), await signFor(addEvents(state, [theirs]), A.invoiceKey, theirs, usdc(50)));
    const report = toReport(s, META);
    expect((await checkReportRules(report)).ok).toBe(true); // by design: the rule check has no chain access, so `bindPayer` is the verifier's job (payer_not_bound)
    expect(statusOf(s, A.invoiceKey)).toBe("settled");
  });
});

// ---------------------------------------------------------------------------------------------------------
describe("R3 (medium): the same on-chain transfer in two ledgers of the same owner", () => {
  it("checkReportRules alone does NOT establish cross-ledger uniqueness: event caps are per ledger (the exclusive on-chain payer binding closes this)", async () => {
    const E = makeEvent({ id: "one-50-payment", value: usdc(50) });
    const settleIn = async (salt?: Hex32) => {
      const base = freshLedger(salt ? { salt } : {});
      const { state, ins } = oneInvoice(base, "MSG-X", salt ? "INV-B" : "INV-A", usdc(50));
      const s = addEvents(state, [E]);
      return { s: await mustSign(s, await signFor(s, ins.invoiceKey, E, usdc(50))), ins };
    };
    const one = await settleIn();
    const two = await settleIn(OTHER_SALT);
    expect(one.s.cfg.ledger.id).not.toBe(two.s.cfg.ledger.id);
    expect((await checkReportRules(toReport(one.s, META))).ok).toBe(true);
    expect((await checkReportRules(toReport(two.s, META))).ok).toBe(true);
    expect(statusOf(one.s, one.ins.invoiceKey)).toBe("settled");
    expect(statusOf(two.s, two.ins.invoiceKey)).toBe("settled"); // by design here: each ledger is judged alone; one payer belongs to one ledger on chain
  });
});

// ---------------------------------------------------------------------------------------------------------
describe("R4 (medium): a UETR is unique per ledger, so a later import cannot orphan a CHAIN reference", () => {
  it("a decoy instruction with A's UETR and creditor (any amount, another MsgId) is refused as duplicate_uetr and A keeps its reference", async () => {
    let s = freshLedger();
    const b1 = makeBatch(s.cfg.ledger.id, "MSG-1", [{ endToEndId: "INV-A", amount: usdc(50) }, { endToEndId: "INV-B", amount: usdc(50) }]);
    s = importBatch(s, b1).state;
    const [A, B] = b1.instructions as [Instruction, Instruction];
    const E = makeReferencedEvent({ id: "pays-A-with-A-uetr", value: usdc(50), instruction: A });
    s = addEvents(s, [E]);
    expect(statusOf(s, A.invoiceKey)).toBe("settled"); // CHAIN-referenced

    const decoy = makeBatch(s.cfg.ledger.id, "MSG-2", [{ endToEndId: "DECOY", amount: 1n, uetr: A.uetr }]);
    const imp = importBatch(s, decoy);
    expect(imp.conflicts).toEqual([{ invoiceKey: must(decoy.instructions[0]).invoiceKey, code: "duplicate_uetr" }]);
    expect(imp.added).toEqual([]);
    expect(imp.state).toBe(s); // not applied at all
    expect(deriveReferences(imp.state)).toHaveLength(1); // the reference is still there
    // ...so the payment that carried A's UETR cannot be re-signed to B
    const toB = await addSignedAllocation(imp.state, await signFor(imp.state, B.invoiceKey, E, usdc(50)));
    expect(toB.ok ? "ok" : toB.code).toBe("event_overallocated");
    expect(statusOf(imp.state, A.invoiceKey)).toBe("settled");
    expect(statusOf(imp.state, B.invoiceKey)).not.toBe("settled");
    expect((await checkReportRules(toReport(imp.state, META))).ok).toBe(true);
  });

  it("honest variant: the same invoice re-sent under a new MsgId without a UETR derives the SAME UETR and is refused, so INV-7 stays settled", async () => {
    let s = freshLedger();
    const uetr = deriveUetr(1990, "INV-7"); // what the parser derives from EndToEndId when the file has no UETR
    const first = oneInvoice(s, "MSG-2026-11-01", "INV-7", usdc(50), { uetr });
    s = addEvents(first.state, [makeReferencedEvent({ id: "pays-INV-7", value: usdc(50), instruction: first.ins })]);
    expect(statusOf(s, first.ins.invoiceKey)).toBe("settled");
    const resentBatch = makeBatch(s.cfg.ledger.id, "MSG-2026-11-02", [{ endToEndId: "INV-7", amount: usdc(50), uetr }]); // new MsgId -> new invoiceKey, same UETR
    const resent = importBatch(s, resentBatch);
    expect(resent.conflicts.map((c) => c.code)).toEqual(["duplicate_uetr"]); // an explicit import conflict, not a silent un-settle
    expect(statusOf(resent.state, first.ins.invoiceKey)).toBe("settled");
  });

  it("two instructions with one UETR inside a single batch: the first is applied, the second is refused", async () => {
    const s = freshLedger();
    const uetr = ("0x" + "9c".repeat(16)) as Hex32;
    const batch = makeBatch(s.cfg.ledger.id, "MSG-1", [{ endToEndId: "X", amount: usdc(5), uetr }, { endToEndId: "Y", amount: usdc(6), uetr }]);
    const r = importBatch(s, batch);
    expect(r.added).toEqual([must(batch.instructions[0]).invoiceKey]);
    expect(r.conflicts).toEqual([{ invoiceKey: must(batch.instructions[1]).invoiceKey, code: "duplicate_uetr" }]);
    // the recorded batch holds only what was applied and stays self-consistent
    const rep = toReport(r.state, META);
    expect(rep.batches).toHaveLength(1);
    expect(rep.batches[0]?.instructions).toHaveLength(1);
    expect((await checkReportRules(rep)).ok).toBe(true);
  });

  it("a report that contains two invoices with one UETR fails duplicate_uetr", async () => {
    const s = freshLedger();
    const uetr = ("0x" + "9c".repeat(16)) as Hex32;
    const b1 = makeBatch(s.cfg.ledger.id, "MSG-1", [{ endToEndId: "X", amount: usdc(5), uetr }]);
    const b2 = makeBatch(s.cfg.ledger.id, "MSG-2", [{ endToEndId: "Y", amount: usdc(6), uetr }]);
    const rep = copy(toReport(importBatch(s, b1).state, META));
    rep.batches.push(copy(b2));
    rep.batches.sort((x, y) => (x.batchId < y.batchId ? -1 : 1));
    const r = await checkReportRules(rep);
    expect(r.ok).toBe(false);
    expect(codes(r)).toEqual(["duplicate_uetr"]);
    expect(r.failures[0]?.invoiceKey).toBeDefined();
  });
});

// ---------------------------------------------------------------------------------------------------------
describe("R5 (medium): chain references win, whatever the import order", () => {
  it("a signature accepted before the referenced instruction was imported is displaced and flagged, never silently preferred", async () => {
    let s = freshLedger();
    const bA = makeBatch(s.cfg.ledger.id, "MSG-A", [{ endToEndId: "INV-A", amount: usdc(50) }]);
    const bB = makeBatch(s.cfg.ledger.id, "MSG-B", [{ endToEndId: "INV-B", amount: usdc(50) }]);
    const [A, B] = [must(bA.instructions[0]), must(bB.instructions[0])];
    s = importBatch(s, bB).state;
    const E = makeReferencedEvent({ id: "carries-A-uetr", value: usdc(50), instruction: A });
    s = addEvents(s, [E]);
    const toB = await signFor(s, B.invoiceKey, E, usdc(50));
    s = await mustSign(s, toB); // accepted at entry: A is not imported yet, so there is no reference to respect
    s = importBatch(s, bA).state;

    const v = summarize(s);
    const ev = must(v.events[0]);
    expect(ev.referencedInvoice).toBe(A.invoiceKey); // the chain says A
    expect(statusOf(s, A.invoiceKey)).toBe("settled"); // ...and A is paid, by CHAIN
    expect(statusOf(s, B.invoiceKey)).not.toBe("settled"); // the signature does not count
    expect(must(v.invoices.find((i) => i.invoiceKey === B.invoiceKey)).allocated).toBe("0");
    expect(must(v.invoices.find((i) => i.invoiceKey === B.invoiceKey)).allocations).toEqual([expect.objectContaining({ amount: "50000000", conflict: "reference_displaced" })]);
    expect(v.totals.allocated).toBe(usdc(50).toString()); // 50 paid, 50 counted: never 100
    expect(v.issues).toEqual([expect.objectContaining({ code: "reference_displaced", invoiceKey: A.invoiceKey, eventKey: keyOf(E) })]);
    expect(must(v.issues[0]).message).toContain("INV-A");
    expect(must(v.issues[0]).message).toContain("INV-B");
    // a report that still contains the displaced signature is INVALID
    const bad = await checkReportRules(toReport(s, META));
    expect(bad.ok).toBe(false);
    expect(codes(bad)).toEqual(expect.arrayContaining(["reference_displaced", "event_overallocated"]));
    // the treasury resolves it by withdrawing that signature
    const healed = removeSignedAllocation(s, toB.digest);
    expect(healed.removed).toBe(true);
    expect((await checkReportRules(toReport(healed.state, META))).failures).toEqual([]);
    // the other order refuses the same signature at entry: both orders end with B unpaid and A settled
    const direct = await addSignedAllocation(addEvents(importBatch(importBatch(freshLedger(), bA).state, bB).state, [E]), toB);
    expect(direct.ok ? "ok" : direct.code).toBe("event_overallocated");
    expect(statusOf(healed.state, A.invoiceKey)).toBe("settled");
    expect(statusOf(healed.state, B.invoiceKey)).not.toBe("settled");
  });
});

// ---------------------------------------------------------------------------------------------------------
describe("R6 (medium): checkReportRules validates events exactly like addEvents, so one on-chain log cannot be listed twice", () => {
  it('logIndex "00" (a string) is malformed, not a second event key: one 25 referenced transfer can never settle 50', async () => {
    let s = freshLedger();
    const { state, ins: A } = oneInvoice(s, "MSG-1", "INV-A", usdc(50));
    const R = makeReferencedEvent({ id: "one-25-ref", value: usdc(25), instruction: A });
    s = addEvents(state, [R]);
    const r = copy(toReport(s, META));
    r.events.push({ ...copy(R), logIndex: "00" as unknown as number });
    r.references.push({ invoiceKey: A.invoiceKey, txHash: R.txHash, logIndex: "00" as unknown as number, amount: usdc(25).toString() });

    const check = await checkReportRules(r);
    expect(check.ok).toBe(false);
    const malformed = check.failures.filter((f) => f.code === "malformed_report").map((f) => f.message);
    expect(malformed.some((m) => m.startsWith("events[1]:") && m.includes("logIndex"))).toBe(true); // names the path
    expect(malformed.some((m) => m.startsWith("references[1]:") && m.includes("logIndex"))).toBe(true);
    // and the engine will not load it either, so nothing downstream can summarise it as settled
    expect(() => fromReport(r)).toThrow(LedgerInputError);
    // the engine's own entry point refuses the same event
    expect(() => addEvents(s, [{ ...copy(R), logIndex: "00" as unknown as number }])).toThrow(LedgerInputError);
  });

  it("every other way of mis-typing an event is refused with its path: strings for numbers, floats, negatives, ranges, casing, extra fields", async () => {
    const { state, ins: A } = oneInvoice(freshLedger(), "MSG-1", "INV-A", usdc(50));
    const R = makeReferencedEvent({ id: "typed", value: usdc(25), instruction: A });
    const base = toReport(addEvents(state, [R]), META);
    const mutate = (f: (e: Record<string, unknown>) => void) => {
      const r = copy(base);
      f(r.events[0] as unknown as Record<string, unknown>);
      return r;
    };
    const cases: [string, (e: Record<string, unknown>) => void][] = [
      ["logIndex string", (e) => void (e.logIndex = "0")],
      ["logIndex float", (e) => void (e.logIndex = 0.5)],
      ["logIndex negative", (e) => void (e.logIndex = -1)],
      ["logIndex above uint32", (e) => void (e.logIndex = 2 ** 32)],
      ["blockNumber string", (e) => void (e.blockNumber = "5")],
      ["value with a leading zero", (e) => void (e.value = "025000000")],
      ["value as a number", (e) => void (e.value = 25_000_000)],
      ["value above uint256", (e) => void (e.value = (1n << 256n).toString())],
      ["value with an exponent", (e) => void (e.value = "1e7")],
      ["uppercase txHash", (e) => void (e.txHash = String(e.txHash).toUpperCase().replace("0X", "0x"))],
      ["short blockHash", (e) => void (e.blockHash = "0x1234")],
      ["from not an address", (e) => void (e.from = "0x12")],
      ["wrong chain", (e) => void (e.chainId = 1)],
      ["another token", (e) => void (e.token = "0x" + "11".repeat(20))],
      ["unknown field", (e) => void (e.note = "hi")],
    ];
    for (const [name, f] of cases) {
      const r = await checkReportRules(mutate(f));
      expect(r.ok, name).toBe(false);
      expect(codes(r), name).toContain("malformed_report");
      expect(r.failures.some((x) => x.message.startsWith("events[0]:")), `${name}: path`).toBe(true);
    }
    expect((await checkReportRules(base)).ok).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------
describe("R7-R10 (low)", () => {
  it('R7: source "gateway" without a gatewayRecordId is malformed, and the engine refuses it on import too', async () => {
    const { state, batch } = (() => {
      const o = oneInvoice(freshLedger(), "MSG-1", "INV-A", usdc(50));
      return { state: o.state, batch: o.batch };
    })();
    const r = copy(toReport(state, META));
    must(r.batches[0]).source = "gateway"; // SPEC §2.1: gateway is only allowed with a real gateway record id
    const res = await checkReportRules(r);
    expect(res.ok).toBe(false);
    expect(res.failures.some((f) => f.code === "malformed_report" && f.message.startsWith("batches[0]:") && f.message.includes("gatewayRecordId"))).toBe(true);
    expect(() => fromReport(r)).toThrow(LedgerInputError);
    expect(() => importBatch(freshLedger(), { ...copy(batch), source: "gateway" })).toThrow(/gatewayRecordId/);
    // the reverse: a record id on a non-gateway batch
    const r2 = copy(toReport(state, META));
    must(r2.batches[0]).gatewayRecordId = "rec-1";
    expect(codes(await checkReportRules(r2))).toContain("malformed_report");
    // and a real gateway batch (with its record id) is fine
    const ok = copy(toReport(state, META));
    must(ok.batches[0]).source = "gateway";
    must(ok.batches[0]).gatewayRecordId = "rec-1";
    expect((await checkReportRules(ok)).ok).toBe(true);
  });

  it("R8: an instruction amount above uint256 is malformed (never summarised as 0), at its exact path", async () => {
    const s = freshLedger();
    const huge = makeInstruction(s.cfg.ledger.id, "MSG-1", { endToEndId: "INV-HUGE", amount: 1n << 256n });
    const r = copy(toReport(s, META));
    r.batches.push({ batchId: ("0x" + "11".repeat(32)) as Hex32, msgId: "MSG-1", version: "pain.001.001.09", source: "uploaded", instructions: [huge] });
    const res = await checkReportRules(r);
    expect(res.ok).toBe(false);
    expect(res.failures.some((f) => f.code === "malformed_report" && f.message.startsWith("batches[0].instructions[0]:") && f.message.includes("amount"))).toBe(true);
    expect(() => fromReport(r)).toThrow(LedgerInputError); // so no view can ever show it as "0"
    // the boundary: uint256 max itself is representable and accepted by the engine's import
    const edge = makeBatch(s.cfg.ledger.id, "MSG-EDGE", [{ endToEndId: "INV-EDGE", amount: (1n << 256n) - 1n }]);
    expect(importBatch(s, edge).added).toHaveLength(1);
    expect(() => importBatch(s, makeBatch(s.cfg.ledger.id, "MSG-OVER", [{ endToEndId: "INV-OVER", amount: 1n << 256n }]))).toThrow(LedgerInputError);
  });

  it("R9: the disclosed JSON may carry duplicate keys; checkReportRules alone cannot see that (the verifier requires canonical bytes)", async () => {
    const { state } = oneInvoice(freshLedger(), "MSG-1", "INV-A", usdc(50));
    const text = serializeReport(toReport(state, META));
    const doctored = text.replace(`"amount":"50000000"`, `"amount":"999000000","amount":"50000000"`);
    expect(doctored).not.toBe(text);
    const parsed = parseReport(doctored); // accepted: JSON.parse keeps the last duplicate
    expect(hashReport(parsed)).toBe(hashReport(parseReport(text))); // same anchored hash, two different documents
    expect(canonicalJson(parsed)).not.toBe(doctored); // so `text === serializeReport(parseReport(text))` is the check that catches it
  });

  it("R10: checkReportRules alone does NOT chain reports: seq 1 with a predecessor, or seq 7 with none, both pass (the verifier reads anchorOf(seq-1))", async () => {
    const { state } = oneInvoice(freshLedger(), "MSG-1", "INV-A", usdc(50));
    const a = toReport(state, { ...META, seq: 1, prevReportHash: ("0x" + "ab".repeat(32)) as Hex32 });
    const b = toReport(state, { ...META, seq: 7, prevReportHash: null });
    expect((await checkReportRules(a)).ok).toBe(true);
    expect((await checkReportRules(b)).ok).toBe(true);
    expect(parseReport(serializeReport(b)).seq).toBe(7);
  });
});

// ---------------------------------------------------------------------------------------------------------
describe("T1: the SIGNATURE itself must bind instructionHash (not only a field compare)", () => {
  it("a signature made over another instruction version is refused even when the allocation claims the current hash", async () => {
    const { state, ins: A } = oneInvoice(freshLedger(), "MSG-1", "INV-A", usdc(50));
    const E = makeEvent({ id: "plain-50", value: usdc(50) });
    const s = addEvents(state, [E]);
    const otherVersion = ("0x" + "77".repeat(32)) as Hex32;
    const signedOverOther = await signFor(s, A.invoiceKey, E, usdc(50), { instructionHash: otherVersion });
    const claimed = { ...signedOverOther, instructionHash: A.instructionHash }; // field fixed up, signature not
    const r = await addSignedAllocation(s, claimed);
    expect(r.ok).toBe(false); // with instructionHash removed from the EIP-712 type this would be accepted
    const rep = copy(toReport(s, META));
    rep.allocations.push(copy(claimed));
    expect((await checkReportRules(rep)).ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------------
describe("attacks that were tried and did not work", () => {
  const n = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n; // secp256k1 order
  const highS = (sig: Hex): Hex => {
    const r = sig.slice(2, 66);
    const sv = BigInt("0x" + sig.slice(66, 130));
    const v = Number.parseInt(sig.slice(130, 132), 16);
    return ("0x" + r + (n - sv).toString(16).padStart(64, "0") + (v === 27 ? "1c" : "1b")) as Hex;
  };
  const vBit = (sig: Hex): Hex => ("0x" + sig.slice(2, 130) + (Number.parseInt(sig.slice(130, 132), 16) - 27).toString(16).padStart(2, "0")) as Hex;

  async function signedA() {
    const { state, ins: A } = oneInvoice(freshLedger(), "MSG-1", "INV-A", usdc(50));
    const E = makeEvent({ id: "plain-50", value: usdc(50) });
    const s = addEvents(state, [E]);
    const a = await signFor(s, A.invoiceKey, E, usdc(50));
    return { s: await mustSign(s, a), a, A, E };
  }

  it("signature variants (high-s, v 0/1, uppercase hex) recover the same signer but are the same pair: no double count", async () => {
    const { s, a } = await signedA();
    for (const sig of [highS(a.signature), vBit(a.signature), a.signature.toUpperCase().replace("0X", "0x") as Hex]) {
      const r = await addSignedAllocation(s, { ...a, signature: sig });
      expect(r.ok && r.duplicate).toBe(true);
      if (r.ok) expect(r.state).toBe(s);
      const rep = copy(toReport(s, META));
      rep.allocations.push({ ...copy(a), signature: sig });
      expect(codes(await checkReportRules(rep))).toContain("duplicate_pair_conflict");
    }
  });

  it("mixed-case keys and hashes in a report do not create a second invoice, event or pair", async () => {
    const { s, a } = await signedA();
    const rep = copy(toReport(s, META));
    rep.allocations.push({ ...copy(a), invoiceKey: a.invoiceKey.toUpperCase().replace("0X", "0x") as Hex32, txHash: a.txHash.toUpperCase().replace("0X", "0x") as Hex32 });
    expect(codes(await checkReportRules(rep))).toEqual(expect.arrayContaining(["duplicate_pair_conflict", "event_overallocated", "invoice_overallocated"]));
    const rep2 = copy(toReport(s, META));
    rep2.events.push({ ...copy(must(rep2.events[0])), txHash: must(rep2.events[0]).txHash.toUpperCase().replace("0X", "0x") as Hex32 });
    expect(codes(await checkReportRules(rep2))).toContain("duplicate_event");
  });

  it("an allocation signed for one ledger / verifier / instruction version / amount does not verify anywhere else", async () => {
    const { s, a } = await signedA();
    for (const tweak of [
      (r: Report) => { r.verifier = FAKE_ANCHOR; },
      (r: Report) => { must(r.allocations[0]).amount = "49999999"; },
      (r: Report) => { must(r.allocations[0]).logIndex = 1; },
    ]) {
      const rep = copy(toReport(s, META));
      tweak(rep);
      expect((await checkReportRules(rep)).ok).toBe(false);
    }
    expect(a.digest).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it("a duplicated reference always trips a cap too (why mutation M16, the duplicate-references check, survives)", async () => {
    let s = freshLedger();
    const { state, ins: A } = oneInvoice(s, "MSG-1", "INV-A", usdc(50));
    s = addEvents(state, [
      makeReferencedEvent({ id: "ref-30", value: usdc(30), instruction: A, blockNumber: 5_000_001 }), // ref 30 = event remainder
      makeReferencedEvent({ id: "ref-40", value: usdc(40), instruction: A, blockNumber: 5_000_002 }), // ref 20 = invoice remainder
    ]);
    const base = toReport(s, META);
    expect(base.references.map((r) => r.amount)).toEqual(expect.arrayContaining(["30000000", "20000000"]));
    for (const i of [0, 1]) {
      const r = copy(base);
      r.references.push(copy(must(r.references[i])));
      expect(codes(await checkReportRules(r)).some((c) => c === "event_overallocated" || c === "invoice_overallocated")).toBe(true);
    }
  });

  it("a reference never routes to an invoice whose creditor differs from the transfer's recipient", async () => {
    let s = freshLedger();
    const b = makeBatch(s.cfg.ledger.id, "MSG-1", [{ endToEndId: "INV-A", amount: usdc(50) }]);
    s = importBatch(s, b).state;
    const A = must(b.instructions[0]);
    s = addEvents(s, [makeReferencedEvent({ id: "to-someone-else", value: usdc(50), instruction: { uetr: A.uetr, creditorWallet: OUTSIDER } })]);
    expect(deriveReferences(s)).toEqual([]);
    expect(SUPPLIER).not.toBe(OUTSIDER);
  });
});
