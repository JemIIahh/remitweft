import { describe, expect, it } from "vitest";
import {
  LedgerInputError, QUSDC, addEvents, addSignedAllocation, batchIdOf, canonicalJson, checkReportRules, createLedger, decodeRefSuffix, deriveReferences,
  encodeRefSuffix, fromReport, getConfig, getEvents, getInstruction, getInstructions, getSignedAllocations, hashReport, importBatch, ledgerIdOf,
  removeSignedAllocation, parseReport, ReportFormatError, reportHash, serializeReport, summarize, toReport,
  type AddAllocationResult, type Hex32, type Instruction, type LedgerState, type LedgerView, type Report, type SignedAllocation, type TransferEvent,
} from "../src/index.js";
import {
  OTHER_SALT, OTHER_VERIFIER, OUTSIDER, PAYER, SUPPLIER, SUPPLIER2, TEST_META, TEST_SALT, TEST_VERIFIER, TREASURY, accounts, freshLedger, keyOf, makeBatch,
  makeEvent, makeInstruction, makeReferencedEvent, mustSign, scenario, signFor, tamper, testLedgerConfig, usdc, type Scenario,
} from "../src/testkit.js";

const must = <T>(x: T | undefined | null): T => {
  if (x === undefined || x === null) throw new Error("unexpected undefined");
  return x;
};
const ev = (s: Scenario, k: string): TransferEvent => must(s.events[k]);
const al = (s: Scenario, k: string): SignedAllocation => must(s.allocations[k]);
const invoice = (v: LedgerView, key: Hex32) => must(v.invoices.find((i) => i.invoiceKey === key));
const event = (v: LedgerView, e: { txHash: Hex32; logIndex: number }) => must(v.events.find((x) => x.eventKey === keyOf(e)));
const codes = (r: { failures: { code: string }[] }) => r.failures.map((f) => f.code);
const rejectCode = (r: AddAllocationResult) => (r.ok ? "ok" : r.code);
const META = TEST_META;
const report = (s: LedgerState): Report => toReport(s, META);
const al2 = (s: LedgerState): SignedAllocation => must(getSignedAllocations(s)[0]);

async function ledgerWith(instr: { id: string; amount: bigint; creditor?: Address; msg?: string }[], events: TransferEvent[] = []) {
  const empty = freshLedger();
  const batch = makeBatch(empty.cfg.ledger.id, instr[0]?.msg ?? "MSG-L", instr.map((i) => ({ endToEndId: i.id, amount: i.amount, ...(i.creditor ? { creditor: i.creditor } : {}) })));
  const state = addEvents(importBatch(empty, batch).state, events);
  return { state, ins: batch.instructions as Instruction[], batch };
}
type Address = `0x${string}`;

// ---------------------------------------------------------------------------------------------------------
describe("S1: two equal invoices + one plain transfer -> evidence insufficient", () => {
  it("both invoices unresolved, the event ambiguous, nothing allocated, no hint settles anything", async () => {
    const s = await scenario.S1();
    const v = summarize(s.state);
    expect(v.invoices.map((i) => i.status)).toEqual(["unresolved", "unresolved"]);
    expect(v.invoices.map((i) => i.allocated)).toEqual(["0", "0"]);
    const e = event(v, ev(s, "E1"));
    expect(e.status).toBe("unallocated");
    expect(e.ambiguous).toBe(true);
    expect(e.candidateInvoices).toEqual([s.A.invoiceKey, s.B.invoiceKey]);
    expect(e.referencedInvoice).toBeUndefined();
    expect(e.refUetr).toBeUndefined();
    expect(invoice(v, s.A.invoiceKey).candidateEvents).toEqual([e.eventKey]);
    expect(v.totals).toEqual({ due: "100000000", allocated: "0", outstanding: "100000000", transferred: "50000000", unallocatedOnChain: "50000000" });
    expect(v.issues).toEqual([]);
    expect(deriveReferences(s.state)).toEqual([]);
  });

  it("amount equality, timing and counterparty match never settle an invoice by themselves", async () => {
    const { state, ins } = await ledgerWith([{ id: "ONLY", amount: usdc(50) }], [makeEvent({ id: "exact-match", value: usdc(50) })]);
    const v = summarize(state);
    expect(invoice(v, must(ins[0]).invoiceKey).status).toBe("unresolved");
    expect(v.totals.allocated).toBe("0");
  });
});

describe("S2: the same transfer signed to two invoices", () => {
  it("accepts the first, rejects the second with event_overallocated, and leaves the state untouched", async () => {
    const s = await scenario.S2();
    const before = summarize(s.state);
    const r = await addSignedAllocation(s.state, al(s, "toB"));
    expect(r.ok).toBe(false);
    expect(rejectCode(r)).toBe("event_overallocated");
    expect(summarize(s.state)).toEqual(before);
    expect(getSignedAllocations(s.state)).toHaveLength(1);
    const v = before;
    expect(invoice(v, s.A.invoiceKey).status).toBe("settled");
    expect(invoice(v, s.B.invoiceKey).status).toBe("outstanding");
  });

  it("a hand-assembled report that contains both allocations fails the rule check with event_overallocated", async () => {
    const s = await scenario.S2();
    const honest = report(s.state);
    expect((await checkReportRules(honest)).ok).toBe(true);
    const forged = tamper.addAllocation(honest, al(s, "toB"));
    const r = await checkReportRules(forged);
    expect(r.ok).toBe(false);
    const f = must(r.failures.find((x) => x.code === "event_overallocated"));
    expect(f.eventKey).toBe(keyOf(ev(s, "E1")));
    // both signatures are individually valid and NO chain reference exists in this fixture: the only thing wrong is the
    // cap. The second signature (canonical order) is displaced by the other signature, not by a reference, so the
    // verifier must not claim that a chain reference is entitled to the capacity
    expect(codes(r)).toEqual(["event_overallocated"]);
    expect(forged.references).toEqual([]);
    const v = summarize(fromReport(forged));
    expect(v.issues.map((i) => i.code)).toEqual(["event_overallocated"]);
    expect(v.issues[0]?.message).not.toMatch(/reference/i);
    expect(v.invoices.flatMap((i) => i.allocations.map((a) => a.conflict)).sort()).toEqual(["over_cap", undefined]);
  });

  it("order of signing does not matter: whichever is signed second is the one rejected", async () => {
    const s = await scenario.S1();
    const e = ev(s, "E1");
    const toB = await signFor(s.state, s.B.invoiceKey, e, usdc(50));
    const state = await mustSign(s.state, toB);
    expect(rejectCode(await addSignedAllocation(state, await signFor(state, s.A.invoiceKey, e, usdc(50))))).toBe("event_overallocated");
  });
});

describe("S3: sign A only", () => {
  it("A settled by a SIGNER allocation, B outstanding, the transfer fully allocated", async () => {
    const s = await scenario.S3();
    const v = summarize(s.state);
    const a = invoice(v, s.A.invoiceKey);
    expect(a.status).toBe("settled");
    expect(a.allocated).toBe("50000000");
    expect(a.remaining).toBe("0");
    expect(a.allocations).toEqual([
      { kind: "treasury-decision", label: "SIGNER", invoiceKey: s.A.invoiceKey, eventKey: keyOf(ev(s, "E1")), amount: "50000000", signer: TREASURY, digest: al(s, "toA").digest },
    ]);
    expect(a.candidateEvents).toEqual([]);
    expect(invoice(v, s.B.invoiceKey).status).toBe("outstanding");
    const e = event(v, ev(s, "E1"));
    expect(e.status).toBe("fully_allocated");
    expect(e.ambiguous).toBe(false);
    expect(e.candidateInvoices).toEqual([]);
    expect(v.totals).toEqual({ due: "100000000", allocated: "50000000", outstanding: "50000000", transferred: "50000000", unallocatedOnChain: "0" });
  });
});

describe("S4: two partial transfers carrying A's reference", () => {
  it("A settled with ZERO signatures, every allocation labelled CHAIN", async () => {
    const s = await scenario.S4();
    expect(getSignedAllocations(s.state)).toHaveLength(0);
    const v = summarize(s.state);
    const a = invoice(v, s.A.invoiceKey);
    expect(a.status).toBe("settled");
    expect(a.allocations.map((x) => [x.kind, x.label, x.amount])).toEqual([["chain-reference", "CHAIN", "25000000"], ["chain-reference", "CHAIN", "25000000"]]);
    expect(a.allocations.every((x) => x.signer === undefined && x.digest === undefined)).toBe(true);
    expect(invoice(v, s.B.invoiceKey).status).toBe("outstanding");
    for (const k of ["R1", "R2"]) {
      const e = event(v, ev(s, k));
      expect(e.status).toBe("fully_allocated");
      expect(e.referencedInvoice).toBe(s.A.invoiceKey);
      expect(e.refUetr).toBe(s.A.uetr);
    }
    expect(deriveReferences(s.state).map((r) => r.amount)).toEqual(["25000000", "25000000"]);
    expect(v.issues).toEqual([]);
  });

  it("a partial reference leaves the invoice partial, not settled", async () => {
    const { state, ins } = await ledgerWith([{ id: "A", amount: usdc(50) }]);
    const a = must(ins[0]);
    const s2 = addEvents(state, [makeReferencedEvent({ id: "p1", value: usdc(20), instruction: a })]);
    const v = summarize(s2);
    expect(invoice(v, a.invoiceKey)).toMatchObject({ status: "partial", allocated: "20000000", remaining: "30000000" });
  });

  it("the reference report passes the rule check with no signatures at all", async () => {
    const s = await scenario.S4();
    const r = report(s.state);
    expect(r.allocations).toEqual([]);
    expect(r.references).toHaveLength(2);
    expect((await checkReportRules(r)).ok).toBe(true);
  });
});

describe("S5: replays and conflicting duplicates", () => {
  it("an identical replay is a no-op: duplicate:true, same state, totals unchanged", async () => {
    const s = await scenario.S5();
    const before = summarize(s.state);
    const r = await addSignedAllocation(s.state, al(s, "replay"));
    expect(r).toMatchObject({ ok: true, duplicate: true });
    if (!r.ok) throw new Error("unreachable");
    expect(r.state).toBe(s.state);
    expect(summarize(r.state)).toEqual(before);
    expect(getSignedAllocations(r.state)).toHaveLength(1);
  });

  it("replaying many times still changes nothing; the original is not flagged duplicate the first time", async () => {
    const s = await scenario.S1();
    const toA = await signFor(s.state, s.A.invoiceKey, ev(s, "E1"), usdc(50));
    const first = await addSignedAllocation(s.state, toA);
    expect(first).toMatchObject({ ok: true, duplicate: false });
    let state = (first as { state: LedgerState }).state;
    for (let i = 0; i < 5; i++) {
      const r = await addSignedAllocation(state, { ...toA });
      expect(r).toMatchObject({ ok: true, duplicate: true });
      state = (r as { state: LedgerState }).state;
    }
    expect(summarize(state).totals.allocated).toBe("50000000");
  });

  it("a different amount for an existing (invoice, event) pair is duplicate_pair_conflict", async () => {
    const s = await scenario.S5();
    const r = await addSignedAllocation(s.state, al(s, "conflict"));
    expect(rejectCode(r)).toBe("duplicate_pair_conflict");
    expect(summarize(s.state).totals.allocated).toBe("50000000");
  });

  it("the replay check is by digest, so a smaller conflicting amount is also a conflict, never a quiet overwrite", async () => {
    const s = await scenario.S3();
    for (const n of [1n, 49n * 1_000_000n, 51n * 1_000_000n]) {
      const r = await addSignedAllocation(s.state, await signFor(s.state, s.A.invoiceKey, ev(s, "E1"), n));
      expect(r.ok).toBe(false);
    }
  });
});

describe("S6: a tampered report names the failed rule", () => {
  async function base() {
    const s = await scenario.S6();
    const r = report(s.state);
    expect((await checkReportRules(r)).failures).toEqual([]);
    return { s, r };
  }

  it("the untouched S6 report is clean and has two signatures and one derived reference", async () => {
    const { s, r } = await base();
    expect(r.allocations).toHaveLength(2);
    expect(r.references).toEqual([{ invoiceKey: must(s.C).invoiceKey, txHash: ev(s, "E3").txHash, logIndex: 0, amount: "50000000" }]);
    const v = summarize(s.state);
    expect(v.invoices.map((i) => [i.endToEndId, i.status])).toEqual([["INV-A", "settled"], ["INV-B", "partial"], ["INV-C", "settled"]]);
  });

  it("changing an allocation's amount -> bad_signature + digest_mismatch", async () => {
    const { r } = await base();
    const res = await checkReportRules(tamper.allocationAmount(r, 0, usdc(40)));
    expect(res.ok).toBe(false);
    expect(codes(res)).toEqual(expect.arrayContaining(["digest_mismatch", "bad_signature"]));
  });

  it("changing an amount UP past the invoice also trips the invoice cap", async () => {
    const { s, r } = await base();
    const res = await checkReportRules(tamper.allocationAmount(r, 1, usdc(80)));
    expect(codes(res)).toEqual(expect.arrayContaining(["digest_mismatch", "bad_signature", "invoice_overallocated"]));
    expect(must(res.failures.find((f) => f.code === "invoice_overallocated")).invoiceKey).toBe(s.B.invoiceKey);
  });

  it("swapping an allocation's txHash to another real event -> bad_signature + digest_mismatch", async () => {
    const { s, r } = await base();
    const res = await checkReportRules(tamper.allocationTxHash(r, 0, ev(s, "E2").txHash));
    expect(codes(res)).toEqual(expect.arrayContaining(["digest_mismatch", "bad_signature"]));
  });

  it("swapping the txHash to an event the report does not contain -> unknown_event", async () => {
    const { r } = await base();
    const res = await checkReportRules(tamper.allocationTxHash(r, 0, ("0x" + "ee".repeat(32)) as Hex32));
    expect(codes(res)).toContain("unknown_event");
  });

  it("swapping the signer for an unauthorised key -> unauthorized_signer + bad_signature", async () => {
    const { r } = await base();
    const res = await checkReportRules(tamper.allocationSigner(r, 0));
    expect(codes(res)).toEqual(expect.arrayContaining(["unauthorized_signer", "bad_signature"]));
  });

  it("claiming a different AUTHORISED signer only breaks the signature", async () => {
    const s = await scenario.S6();
    const two = createLedger(testLedgerConfig({ signers: [TREASURY, OUTSIDER] }));
    expect(getConfig(two).ledger.signers).toContain(OUTSIDER);
    const r = report(s.state);
    const widened = { ...r, ledger: { ...r.ledger, signers: [...r.ledger.signers, OUTSIDER] } };
    const res = await checkReportRules(tamper.allocationSigner(widened, 0, OUTSIDER));
    expect(codes(res)).toContain("bad_signature");
    expect(codes(res)).not.toContain("unauthorized_signer");
  });

  it("adding an extra allocation on a used-up event -> event_overallocated", async () => {
    const { s, r } = await base();
    const extra = await signFor(s.state, must(s.C).invoiceKey, ev(s, "E1"), usdc(10));
    const res = await checkReportRules(tamper.addAllocation(r, extra));
    expect(codes(res)).toContain("event_overallocated");
    expect(codes(res)).toContain("invoice_overallocated"); // C is already fully covered by its reference
  });

  it("adding a copy of an existing allocation -> duplicate_pair_conflict (and the double count trips the cap)", async () => {
    const { s, r } = await base();
    const res = await checkReportRules(tamper.addAllocation(r, al(s, "toA")));
    expect(codes(res)).toEqual(expect.arrayContaining(["duplicate_pair_conflict", "event_overallocated", "invoice_overallocated"]));
  });

  it("changing an instruction's amount -> instruction_hash_mismatch", async () => {
    const { s, r } = await base();
    const res = await checkReportRules(tamper.instructionAmount(r, s.B.invoiceKey, usdc(500)));
    expect(codes(res)).toContain("instruction_hash_mismatch");
  });

  it("lowering an instruction below what is allocated also trips the invoice cap", async () => {
    const { s, r } = await base();
    const res = await checkReportRules(tamper.instructionAmount(r, s.A.invoiceKey, usdc(40)));
    expect(codes(res)).toEqual(expect.arrayContaining(["instruction_hash_mismatch", "invoice_overallocated"]));
  });

  it("changing an event's value -> event_overallocated when it drops below what is allocated", async () => {
    const { s, r } = await base();
    const res = await checkReportRules(tamper.eventValue(r, ev(s, "E1").txHash, usdc(10)));
    expect(codes(res)).toContain("event_overallocated");
  });

  it("dropping or inventing a derived reference -> references_mismatch", async () => {
    const { s, r } = await base();
    expect(codes(await checkReportRules(tamper.dropReference(r, 0)))).toContain("references_mismatch");
    const made = tamper.addReference(r, { invoiceKey: s.B.invoiceKey, txHash: ev(s, "E2").txHash, logIndex: 0, amount: usdc(20).toString() });
    expect(codes(await checkReportRules(made))).toContain("references_mismatch");
  });

  it("changing a reference's amount is both a mismatch and (if raised) a cap violation", async () => {
    const { r } = await base();
    const bad = { ...r, references: r.references.map((x) => ({ ...x, amount: usdc(60).toString() })) };
    const res = await checkReportRules(bad);
    expect(codes(res)).toEqual(expect.arrayContaining(["references_mismatch", "event_overallocated", "invoice_overallocated"]));
  });

  it("changing the ledger id, an invoice key or a signer list is caught", async () => {
    const { s, r } = await base();
    const badId = { ...r, ledger: { ...r.ledger, id: ("0x" + "12".repeat(32)) as Hex32 } };
    expect(codes(await checkReportRules(badId))).toContain("ledger_id_mismatch");

    const key = JSON.parse(JSON.stringify(r)) as Report;
    must(key.batches[0]).instructions[0]!.msgId = "OTHER";
    // the instruction no longer agrees with its batch (malformed), and its key and hash no longer match its content
    expect(codes(await checkReportRules(key))).toEqual(expect.arrayContaining(["malformed_report", "invoice_key_mismatch", "instruction_hash_mismatch"]));

    const noSigners = { ...r, ledger: { ...r.ledger, signers: [] } };
    expect(codes(await checkReportRules(noSigners))).toContain("unauthorized_signer");
    void s;
  });

  it("collects ALL failures rather than stopping at the first", async () => {
    const { s, r } = await base();
    let t = tamper.allocationAmount(r, 0, usdc(40));
    t = tamper.instructionAmount(t, s.B.invoiceKey, usdc(500));
    t = tamper.dropReference(t, 0);
    const got = new Set(codes(await checkReportRules(t)));
    for (const c of ["digest_mismatch", "bad_signature", "instruction_hash_mismatch", "references_mismatch"]) expect(got.has(c)).toBe(true);
  });

  it("tamper helpers return deep copies and never modify their input", async () => {
    const { r } = await base();
    const frozen = JSON.stringify(r);
    tamper.allocationAmount(r, 0, 1n);
    tamper.allocationSigner(r, 0);
    tamper.instructionAmount(r, must(r.batches[0]?.instructions[0]).invoiceKey, 1n);
    expect(JSON.stringify(r)).toBe(frozen);
  });

  it("never throws on garbage; garbage is reported as malformed_report", async () => {
    const { r } = await base();
    const garbage: unknown[] = [
      {}, { ...r, batches: null }, { ...r, events: "x" }, { ...r, allocations: [null] }, { ...r, allocations: [{}] }, { ...r, ledger: null },
      { ...r, events: [{ ...r.events[0], value: "-1" }] }, { ...r, schema: "other" }, { ...r, chainId: 1 }, { ...r, token: "0x00" },
      { ...r, references: [null] }, { ...r, allocations: [{ ...r.allocations[0], logIndex: -1 }] },
    ];
    for (const g of garbage) {
      const res = await checkReportRules(g as Report);
      expect(res.ok).toBe(false);
      expect(res.failures.length).toBeGreaterThan(0);
    }
    expect(codes(await checkReportRules({ ...r, events: [...r.events, must(r.events[0])] }))).toContain("duplicate_event");
    expect(codes(await checkReportRules({ ...r, schema: "other" as never }))).toContain("malformed_report");
  });
});

// ---------------------------------------------------------------------------------------------------------
describe("import is idempotent", () => {
  it("re-importing the same batch changes nothing and returns the very same state", async () => {
    const { state, batch } = await ledgerWith([{ id: "A", amount: usdc(50) }, { id: "B", amount: usdc(30) }]);
    const again = importBatch(state, batch);
    expect(again.added).toEqual([]);
    expect(again.ignored).toEqual(batch.instructions.map((i) => i.invoiceKey));
    expect(again.conflicts).toEqual([]);
    expect(again.state).toBe(state);
    expect(summarize(again.state)).toEqual(summarize(state));
  });

  it("re-import after signing and after referenced payments leaves every total unchanged", async () => {
    const s = await scenario.S6();
    const before = summarize(s.state);
    const batch = makeBatch(s.state.cfg.ledger.id, "MSG-S6", [
      { endToEndId: "INV-A", amount: usdc(50) }, { endToEndId: "INV-B", amount: usdc(50) }, { endToEndId: "INV-C", amount: usdc(50) },
    ]);
    const r = importBatch(s.state, batch);
    expect(r.added).toEqual([]);
    expect(summarize(r.state)).toEqual(before);
    expect(report(r.state)).toEqual(report(s.state));
  });

  it("same key with a different hash is a conflict and is not applied", async () => {
    const { state, ins } = await ledgerWith([{ id: "A", amount: usdc(50) }], []);
    const altered = makeBatch(state.cfg.ledger.id, "MSG-L", [{ endToEndId: "A", amount: usdc(51) }]);
    const r = importBatch(state, altered);
    expect(r.added).toEqual([]);
    expect(r.ignored).toEqual([]);
    expect(r.conflicts).toEqual([{ invoiceKey: must(ins[0]).invoiceKey, code: "instruction_conflict" }]);
    expect(r.state).toBe(state);
    expect(getInstruction(r.state, must(ins[0]).invoiceKey)?.amount).toBe("50000000");
  });

  it("a different creditor, name or UETR under the same identifiers is also a conflict", async () => {
    const { state } = await ledgerWith([{ id: "A", amount: usdc(50) }]);
    for (const spec of [{ creditor: SUPPLIER2 }, { creditorName: "Other Ltd" }, { uetr: ("0x" + "ab".repeat(16)) as Hex32 }, { instrId: "NEW" }]) {
      const r = importBatch(state, makeBatch(state.cfg.ledger.id, "MSG-L", [{ endToEndId: "A", amount: usdc(50), ...spec }]));
      expect(r.conflicts).toHaveLength(1);
      expect(r.added).toEqual([]);
    }
  });

  it("a mixed batch applies the new instruction, ignores the same one and rejects only the conflicting one", async () => {
    const { state } = await ledgerWith([{ id: "A", amount: usdc(50) }, { id: "B", amount: usdc(50) }]);
    const mixed = makeBatch(state.cfg.ledger.id, "MSG-L", [
      { endToEndId: "A", amount: usdc(50) }, { endToEndId: "B", amount: usdc(60) }, { endToEndId: "C", amount: usdc(10) },
    ]);
    const r = importBatch(state, mixed);
    const [a, b, c] = mixed.instructions as [Instruction, Instruction, Instruction];
    expect(r.added).toEqual([c.invoiceKey]);
    expect(r.ignored).toEqual([a.invoiceKey]);
    expect(r.conflicts).toEqual([{ invoiceKey: b.invoiceKey, code: "instruction_conflict" }]);
    expect(getInstructions(r.state)).toHaveLength(3);
    expect(getInstruction(r.state, b.invoiceKey)?.amount).toBe("50000000");
    // every batch recorded in the report is self-consistent, even the one applied only in part
    const rep = report(r.state);
    expect(rep.batches).toHaveLength(2);
    for (const batch of rep.batches) expect(batch.batchId).toBe(batchIdOf(batch.msgId, batch.instructions.map((i) => i.instructionHash)));
    expect(rep.batches.flatMap((x) => x.instructions)).toHaveLength(3);
    expect((await checkReportRules(rep)).ok).toBe(true);
  });

  it("the same instruction listed twice in one batch is applied once", async () => {
    const empty = freshLedger();
    const one = makeBatch(empty.cfg.ledger.id, "M", [{ endToEndId: "A", amount: usdc(5) }]);
    const doubled: typeof one = { ...one, instructions: [must(one.instructions[0]), must(one.instructions[0])], batchId: batchIdOf("M", [must(one.instructions[0]).instructionHash, must(one.instructions[0]).instructionHash]) };
    const r = importBatch(empty, doubled);
    expect(r.added).toHaveLength(1);
    expect(r.ignored).toHaveLength(1);
    expect(getInstructions(r.state)).toHaveLength(1);
  });

  it("two batches under different MsgIds hold separate invoices even with identical EndToEndIds", async () => {
    const empty = freshLedger();
    const a = makeBatch(empty.cfg.ledger.id, "M1", [{ endToEndId: "INV", amount: usdc(10) }]);
    const b = makeBatch(empty.cfg.ledger.id, "M2", [{ endToEndId: "INV", amount: usdc(10) }]);
    const s = importBatch(importBatch(empty, a).state, b);
    expect(s.added).toHaveLength(1);
    expect(getInstructions(s.state)).toHaveLength(2);
  });
});

describe("malformed input throws LedgerInputError instead of corrupting the ledger", () => {
  it("rejects instructions built for another ledger, with a bad hash, or with a bad batchId", () => {
    const state = freshLedger();
    const other = makeBatch(freshLedger({ salt: OTHER_SALT }).cfg.ledger.id, "M", [{ endToEndId: "A", amount: usdc(1) }]);
    expect(() => importBatch(state, other)).toThrow(LedgerInputError);
    const good = makeBatch(state.cfg.ledger.id, "M", [{ endToEndId: "A", amount: usdc(1) }]);
    const badHash = { ...good, instructions: [{ ...must(good.instructions[0]), amount: "2" }] };
    expect(() => importBatch(state, badHash)).toThrow(/instructionHash/);
    expect(() => importBatch(state, { ...good, batchId: ("0x" + "00".repeat(32)) as Hex32 })).toThrow(/batchId/);
    expect(() => importBatch(state, { ...good, source: "gateway" })).toThrow(/gatewayRecordId/);
    expect(() => importBatch(state, { ...good, gatewayRecordId: "x" })).toThrow(/gatewayRecordId/);
    expect(() => importBatch(state, { ...good, version: "pain.001.001.03" as never })).toThrow(LedgerInputError);
    expect(importBatch(state, { ...good, source: "gateway", gatewayRecordId: "gw-1" }).added).toHaveLength(1);
  });

  it("rejects zero and non-canonical instruction amounts", () => {
    const state = freshLedger();
    for (const amount of ["0", "007", "-1", "1.5", "abc"]) {
      const ins = { ...makeInstruction(state.cfg.ledger.id, "M", { endToEndId: "A", amount: 1n }), amount };
      expect(() => importBatch(state, { batchId: batchIdOf("M", [ins.instructionHash]), msgId: "M", version: "pain.001.001.09", source: "sample", instructions: [ins] })).toThrow(LedgerInputError);
    }
  });

  it("rejects events on another chain, another token or with malformed fields; conflicting data throws", () => {
    const state = freshLedger();
    const e = makeEvent({ id: "x", value: usdc(1) });
    expect(() => addEvents(state, [{ ...e, chainId: 1 as never }])).toThrow(LedgerInputError);
    expect(() => addEvents(state, [{ ...e, token: "0x00000000000000000000000000000000000000dd" }])).toThrow(/token/);
    expect(() => addEvents(state, [{ ...e, value: "1.5" }])).toThrow(/value/);
    expect(() => addEvents(state, [{ ...e, value: "-1" }])).toThrow(LedgerInputError);
    expect(() => addEvents(state, [{ ...e, logIndex: -1 }])).toThrow(/logIndex/);
    expect(() => addEvents(state, [{ ...e, txHash: "0x12" }])).toThrow(/txHash/);
    expect(() => addEvents(state, [{ ...e, from: "0x12" }])).toThrow(LedgerInputError);
    expect(() => addEvents(state, [{ ...e, refSuffix: "0xzz" }])).toThrow(/refSuffix/);
    const withE = addEvents(state, [e]);
    expect(() => addEvents(withE, [{ ...e, value: "2" }])).toThrow(/different data/);
    expect(() => addEvents(withE, [{ ...e, refSuffix: encodeRefSuffix(("0x" + "11".repeat(16)) as Hex32) }])).toThrow(LedgerInputError);
  });

  it("addEvents is idempotent and tolerant of case; the same state comes back when nothing is new", () => {
    const state = freshLedger();
    const e = makeEvent({ id: "x", value: usdc(1) });
    const s1 = addEvents(state, [e, e]);
    expect(getEvents(s1)).toHaveLength(1);
    expect(addEvents(s1, [e])).toBe(s1);
    const upper = { ...e, txHash: ("0x" + e.txHash.slice(2).toUpperCase()) as Hex32, from: ("0x" + e.from.slice(2).toUpperCase()) as Hex32 };
    expect(addEvents(s1, [upper])).toBe(s1);
    expect(getEvents(addEvents(state, [upper]))[0]).toEqual(e);
  });

  it("createLedger insists the ledger id is keccak256(abi.encode(owner, salt))", () => {
    const cfg = testLedgerConfig();
    expect(() => createLedger({ ...cfg, ledger: { ...cfg.ledger, id: ("0x" + "ab".repeat(32)) as Hex32 } })).toThrow(/ledger.id/);
    expect(() => createLedger({ ...cfg, ledger: { ...cfg.ledger, payers: ["0x12" as never] } })).toThrow(LedgerInputError);
    expect(cfg.ledger.id).toBe(ledgerIdOf(TREASURY, TEST_SALT));
    const s = createLedger({ ...cfg, ledger: { ...cfg.ledger, payers: [PAYER.toUpperCase().replace("0X", "0x") as never, PAYER] } });
    expect(getConfig(s).ledger.payers).toEqual([PAYER]);
  });
});

// ---------------------------------------------------------------------------------------------------------
describe("signed allocation rules (SPEC §6.3)", () => {
  async function setup() {
    const s = await scenario.S1();
    return { ...s, e: ev(s, "E1") };
  }

  it("unauthorized signer", async () => {
    const { state, A, e } = await setup();
    const a = await signFor(state, A.invoiceKey, e, usdc(50), { signer: accounts.outsider });
    expect(await addSignedAllocation(state, a)).toMatchObject({ ok: false, code: "unauthorized_signer" });
  });

  it("wrong ledger: signed for another ledger id, or for another verifier contract", async () => {
    const { state, A, e } = await setup();
    const otherLedger = freshLedger({ salt: OTHER_SALT }).cfg.ledger.id;
    expect(await addSignedAllocation(state, await signFor(state, A.invoiceKey, e, usdc(50), { ledgerId: otherLedger }))).toMatchObject({ ok: false, code: "wrong_ledger" });
    expect(await addSignedAllocation(state, await signFor(state, A.invoiceKey, e, usdc(50), { verifier: OTHER_VERIFIER }))).toMatchObject({ ok: false, code: "wrong_ledger" });
    // the same allocation signed for THIS ledger is fine
    expect((await addSignedAllocation(state, await signFor(state, A.invoiceKey, e, usdc(50)))).ok).toBe(true);
  });

  it("a ledger on a different verifier contract rejects a signature made for the first one", async () => {
    const a = await scenario.S1();
    const moved = createLedger(testLedgerConfig({ verifier: OTHER_VERIFIER }));
    const rebuilt = addEvents(importBatch(moved, makeBatch(moved.cfg.ledger.id, "MSG-S", [{ endToEndId: "INV-A", amount: usdc(50) }, { endToEndId: "INV-B", amount: usdc(50) }])).state, [ev(a, "E1")]);
    const sig = await signFor(a.state, a.A.invoiceKey, ev(a, "E1"), usdc(50));
    expect(getConfig(rebuilt).verifier).toBe(OTHER_VERIFIER);
    expect(getConfig(a.state).verifier).toBe(TEST_VERIFIER);
    expect(rejectCode(await addSignedAllocation(rebuilt, sig))).toBe("wrong_ledger");
  });

  it("bad signature: garbage, truncated, wrong signer, or a signature over other content", async () => {
    const { state, A, e } = await setup();
    const good = await signFor(state, A.invoiceKey, e, usdc(50));
    expect(rejectCode(await addSignedAllocation(state, { ...good, signature: "0x" + "00".repeat(65) as never }))).toBe("bad_signature");
    expect(rejectCode(await addSignedAllocation(state, { ...good, signature: "0x1234" as never }))).toBe("bad_signature");
    expect(rejectCode(await addSignedAllocation(state, { ...good, signature: "nonsense" as never }))).toBe("bad_signature");
    // signed 40, relabelled as 50 with a freshly (correctly) recomputed digest: the signature does not cover it
    const forty = await signFor(state, A.invoiceKey, e, usdc(40));
    const fifty = await signFor(state, A.invoiceKey, e, usdc(50));
    expect(rejectCode(await addSignedAllocation(state, { ...fifty, signature: forty.signature }))).toBe("bad_signature");
    // a genuine signature by someone else, declared as the treasury
    const impostor = await signFor(state, A.invoiceKey, e, usdc(50), { signer: accounts.outsider });
    expect(rejectCode(await addSignedAllocation(state, { ...impostor, signer: TREASURY }))).toBe("bad_signature");
  });

  it("a wrong digest field on an otherwise valid signature is refused (the digest must be the recomputed one)", async () => {
    const { state, A, e } = await setup();
    const good = await signFor(state, A.invoiceKey, e, usdc(50));
    expect(rejectCode(await addSignedAllocation(state, { ...good, digest: ("0x" + "00".repeat(32)) as Hex32 }))).toBe("bad_signature");
  });

  it("signature is checked over what the ledger reconstructs: altering an amount after signing is refused", async () => {
    const { state, A, e } = await setup();
    const good = await signFor(state, A.invoiceKey, e, usdc(40));
    const r = await addSignedAllocation(state, { ...good, amount: usdc(50).toString() });
    expect(r.ok).toBe(false);
    expect(["wrong_ledger", "bad_signature"]).toContain(rejectCode(r));
  });

  it("instruction hash must match the imported instruction", async () => {
    const { state, A, e } = await setup();
    const stale = await signFor(state, A.invoiceKey, e, usdc(50), { instructionHash: ("0x" + "cd".repeat(32)) as Hex32 });
    expect(await addSignedAllocation(state, stale)).toMatchObject({ ok: false, code: "instruction_hash_mismatch" });
  });

  it("amount must be greater than zero (and a plain non-negative integer)", async () => {
    const { state, A, e } = await setup();
    const zero = await signFor(state, A.invoiceKey, e, 0n);
    expect(rejectCode(await addSignedAllocation(state, zero))).toBe("zero_amount");
    const good = await signFor(state, A.invoiceKey, e, usdc(5));
    for (const amount of ["abc", "-5", "1.5", "", "1e3", "0x5"]) expect(rejectCode(await addSignedAllocation(state, { ...good, amount }))).toBe("zero_amount");
  });

  it("unknown invoice and unknown event", async () => {
    const { state, A, e } = await setup();
    const ghostInvoice = await signFor(state, A.invoiceKey, e, usdc(5), { instructionHash: A.instructionHash });
    expect(rejectCode(await addSignedAllocation(state, { ...ghostInvoice, invoiceKey: ("0x" + "9a".repeat(32)) as Hex32 }))).toBe("unknown_invoice");
    const stranger = makeEvent({ id: "never-added", value: usdc(50) });
    expect(rejectCode(await addSignedAllocation(state, await signFor(state, A.invoiceKey, stranger, usdc(5))))).toBe("unknown_event");
    expect(rejectCode(await addSignedAllocation(state, { ...ghostInvoice, logIndex: 7 }))).toBe("unknown_event");
    expect(rejectCode(await addSignedAllocation(state, { ...ghostInvoice, logIndex: -1 }))).toBe("unknown_event");
  });

  it("counterparty: the payer must be a ledger payer and the transfer must go to the invoice's creditor", async () => {
    const s = await scenario.S1();
    const stranger = makeEvent({ id: "from-stranger", value: usdc(50), from: OUTSIDER, blockNumber: 5_000_010 });
    const wrongDest = makeEvent({ id: "to-someone-else", value: usdc(50), to: SUPPLIER2, blockNumber: 5_000_011 });
    const state = addEvents(s.state, [stranger, wrongDest]);
    for (const e of [stranger, wrongDest]) {
      expect(await addSignedAllocation(state, await signFor(state, s.A.invoiceKey, e, usdc(50)))).toMatchObject({ ok: false, code: "counterparty_mismatch" });
    }
    // a stranger's payment is never even a candidate
    const v = summarize(state);
    expect(event(v, stranger).candidateInvoices).toEqual([]);
    expect(event(v, stranger).ambiguous).toBe(false);
    expect(invoice(v, s.A.invoiceKey).candidateEvents).toEqual([keyOf(ev(s, "E1"))]);
  });

  it("an invoice paid to supplier 2 only accepts transfers to supplier 2", async () => {
    const e2 = makeEvent({ id: "to-s2", value: usdc(30), to: SUPPLIER2 });
    const { state, ins } = await ledgerWith([{ id: "S2-INV", amount: usdc(30), creditor: SUPPLIER2 }], [e2, makeEvent({ id: "to-s1", value: usdc(30) })]);
    const i = must(ins[0]);
    expect(rejectCode(await addSignedAllocation(state, await signFor(state, i.invoiceKey, makeEvent({ id: "to-s1", value: usdc(30) }), usdc(30))))).toBe("counterparty_mismatch");
    expect((await addSignedAllocation(state, await signFor(state, i.invoiceKey, e2, usdc(30)))).ok).toBe(true);
  });

  it("a ledger can have several payers and several signers", async () => {
    const s = createLedger(testLedgerConfig({ payers: [PAYER, OUTSIDER], signers: [TREASURY, accounts.supplier2.address.toLowerCase() as Address] }));
    const batch = makeBatch(s.cfg.ledger.id, "M", [{ endToEndId: "A", amount: usdc(10) }]);
    const e = makeEvent({ id: "from-second-payer", value: usdc(10), from: OUTSIDER });
    const state = addEvents(importBatch(s, batch).state, [e]);
    const a = await signFor(state, must(batch.instructions[0]).invoiceKey, e, usdc(10), { signer: accounts.supplier2 });
    expect((await addSignedAllocation(state, a)).ok).toBe(true);
  });

  it("partial signing: 30 then 20 from one 50 transfer to two invoices; a third is over the event cap", async () => {
    const s = await scenario.S1();
    const e = ev(s, "E1");
    let state = await mustSign(s.state, await signFor(s.state, s.A.invoiceKey, e, usdc(30)));
    let v = summarize(state);
    expect(invoice(v, s.A.invoiceKey).status).toBe("partial");
    expect(event(v, e).status).toBe("partially_allocated");
    expect(event(v, e).ambiguous).toBe(false); // something is allocated now
    expect(invoice(v, s.B.invoiceKey).status).toBe("unresolved"); // 20 left over is still a candidate
    state = await mustSign(state, await signFor(state, s.B.invoiceKey, e, usdc(20)));
    v = summarize(state);
    expect(event(v, e).status).toBe("fully_allocated");
    expect(invoice(v, s.B.invoiceKey)).toMatchObject({ status: "partial", remaining: "30000000" });
    expect(rejectCode(await addSignedAllocation(state, await signFor(state, s.A.invoiceKey, e, usdc(1))))).toBe("duplicate_pair_conflict");
  });

  it("invoice cap: more than the invoice is worth is invoice_overallocated, even if the event could cover it", async () => {
    const { state, ins } = await ledgerWith([{ id: "A", amount: usdc(50) }], [makeEvent({ id: "big", value: usdc(500) }), makeEvent({ id: "big2", value: usdc(500), blockNumber: 5_000_001 })]);
    const a = must(ins[0]);
    const [e1, e2] = getEvents(state) as [TransferEvent, TransferEvent];
    expect(rejectCode(await addSignedAllocation(state, await signFor(state, a.invoiceKey, e1, usdc(51))))).toBe("invoice_overallocated");
    const s30 = await mustSign(state, await signFor(state, a.invoiceKey, e1, usdc(30)));
    expect(rejectCode(await addSignedAllocation(s30, await signFor(s30, a.invoiceKey, e2, usdc(21))))).toBe("invoice_overallocated");
    const done = await mustSign(s30, await signFor(s30, a.invoiceKey, e2, usdc(20)));
    expect(invoice(summarize(done), a.invoiceKey).status).toBe("settled");
    expect(summarize(done).events.map((x) => x.status)).toEqual(["partially_allocated", "partially_allocated"]);
  });

  it("an overpayment leaves the surplus on the event: allocated stays capped at the invoice", async () => {
    const { state, ins } = await ledgerWith([{ id: "A", amount: usdc(50) }], [makeEvent({ id: "over", value: usdc(80) })]);
    const a = must(ins[0]);
    const done = await mustSign(state, await signFor(state, a.invoiceKey, getEvents(state)[0] as TransferEvent, usdc(50)));
    const v = summarize(done);
    expect(v.totals).toMatchObject({ allocated: "50000000", unallocatedOnChain: "30000000" });
    expect(event(v, getEvents(done)[0] as TransferEvent)).toMatchObject({ status: "partially_allocated", remaining: "30000000" });
  });
});

describe("cross-batch: one ledger, one cap per event", () => {
  it("two batches paying the same supplier share a single event cap", async () => {
    const empty = freshLedger();
    const id = empty.cfg.ledger.id;
    const b1 = makeBatch(id, "MSG-1", [{ endToEndId: "A", amount: usdc(50) }]);
    const b2 = makeBatch(id, "MSG-2", [{ endToEndId: "X", amount: usdc(50) }, { endToEndId: "Y", amount: usdc(50) }]);
    const e = makeEvent({ id: "shared", value: usdc(50) });
    const state = addEvents(importBatch(importBatch(empty, b1).state, b2).state, [e]);
    const [a] = b1.instructions as [Instruction];
    const [x, y] = b2.instructions as [Instruction, Instruction];

    // the event is a candidate for invoices in BOTH batches: one ambiguous event across batches
    expect(event(summarize(state), e)).toMatchObject({ ambiguous: true, candidateInvoices: [a.invoiceKey, x.invoiceKey, y.invoiceKey] });

    let s = await mustSign(state, await signFor(state, a.invoiceKey, e, usdc(30)));
    s = await mustSign(s, await signFor(s, x.invoiceKey, e, usdc(20)));
    expect(rejectCode(await addSignedAllocation(s, await signFor(s, y.invoiceKey, e, usdc(1))))).toBe("event_overallocated");
    expect(summarize(s).totals).toMatchObject({ allocated: "50000000", unallocatedOnChain: "0" });
    expect(report(s).batches).toHaveLength(2);
    expect((await checkReportRules(report(s))).ok).toBe(true);
  });

  it("50 to an invoice in batch 1, then 50 to an invoice in batch 2, on the same event: second rejected", async () => {
    const empty = freshLedger();
    const id = empty.cfg.ledger.id;
    const b1 = makeBatch(id, "MSG-1", [{ endToEndId: "A", amount: usdc(50) }]);
    const b2 = makeBatch(id, "MSG-2", [{ endToEndId: "A", amount: usdc(50) }]);
    const e = makeEvent({ id: "shared2", value: usdc(50) });
    const state = addEvents(importBatch(importBatch(empty, b1).state, b2).state, [e]);
    const s = await mustSign(state, await signFor(state, must(b1.instructions[0]).invoiceKey, e, usdc(50)));
    expect(rejectCode(await addSignedAllocation(s, await signFor(s, must(b2.instructions[0]).invoiceKey, e, usdc(50))))).toBe("event_overallocated");
  });
});

// ---------------------------------------------------------------------------------------------------------
describe("chain-reference derivation (SPEC §3, §6.2)", () => {
  it("processes events in canonical order (blockNumber, logIndex, txHash), whatever the insertion order", async () => {
    const { state, ins } = await ledgerWith([{ id: "A", amount: usdc(50) }]);
    const a = must(ins[0]);
    const late = makeReferencedEvent({ id: "late", value: usdc(40), instruction: a, blockNumber: 5_000_010 });
    const early = makeReferencedEvent({ id: "early", value: usdc(40), instruction: a, blockNumber: 5_000_005 });
    const forward = deriveReferences(addEvents(state, [early, late]));
    const backward = deriveReferences(addEvents(addEvents(state, [late]), [early]));
    expect(forward).toEqual(backward);
    expect(forward.map((r) => [r.txHash, r.amount])).toEqual([[early.txHash, "40000000"], [late.txHash, "10000000"]]);
  });

  it("breaks ties by logIndex, then by txHash", async () => {
    const { state, ins } = await ledgerWith([{ id: "A", amount: usdc(30) }]);
    const a = must(ins[0]);
    const l1 = makeReferencedEvent({ id: "t", value: usdc(20), instruction: a, blockNumber: 7, logIndex: 1 });
    const l0 = makeReferencedEvent({ id: "t", value: usdc(20), instruction: a, blockNumber: 7, logIndex: 0 });
    expect(deriveReferences(addEvents(state, [l1, l0])).map((r) => [r.logIndex, r.amount])).toEqual([[0, "20000000"], [1, "10000000"]]);
    const x = makeReferencedEvent({ id: "tx-x", value: usdc(20), instruction: a, blockNumber: 9 });
    const y = makeReferencedEvent({ id: "tx-y", value: usdc(20), instruction: a, blockNumber: 9 });
    const lowerHashFirst = [x, y].sort((p, q) => (p.txHash < q.txHash ? -1 : 1));
    for (const insertion of [[x, y], [y, x]]) {
      const refs = deriveReferences(addEvents(state, insertion));
      expect(refs.map((r) => r.txHash)).toEqual(lowerHashFirst.map((e) => e.txHash));
      expect(refs.map((r) => r.amount)).toEqual(["20000000", "10000000"]); // the first in canonical order gets the full 20
    }
  });

  it("allocates min(event remaining, invoice remaining) and shows the surplus as overpaid, needing treasury action", async () => {
    const { state, ins } = await ledgerWith([{ id: "A", amount: usdc(50) }, { id: "B", amount: usdc(50) }]);
    const [a, b] = ins as [Instruction, Instruction];
    const over = makeReferencedEvent({ id: "over", value: usdc(70), instruction: a });
    const s1 = addEvents(state, [over]);
    const v = summarize(s1);
    expect(invoice(v, a.invoiceKey)).toMatchObject({ status: "settled", allocated: "50000000" });
    expect(event(v, over)).toMatchObject({ status: "partially_allocated", remaining: "20000000", referencedInvoice: a.invoiceKey });
    expect(v.issues).toEqual([expect.objectContaining({ code: "overpaid_surplus", invoiceKey: a.invoiceKey, eventKey: keyOf(over) })]);
    // the 20 left over is a candidate for B (same supplier): honest "unresolved", never auto-assigned
    expect(invoice(v, b.invoiceKey).status).toBe("unresolved");
    expect(event(v, over).candidateInvoices).toEqual([b.invoiceKey]);
    // the treasury resolves the surplus with a signature; the issue disappears
    const s2 = await mustSign(s1, await signFor(s1, b.invoiceKey, over, usdc(20)));
    expect(summarize(s2).issues).toEqual([]);
    expect(invoice(summarize(s2), b.invoiceKey)).toMatchObject({ status: "partial", allocated: "20000000" });
    expect((await checkReportRules(report(s2))).ok).toBe(true);
  });

  it("a reference to an invoice already covered by an earlier reference allocates nothing and is flagged overpaid", async () => {
    const { state, ins } = await ledgerWith([{ id: "A", amount: usdc(50) }]);
    const a = must(ins[0]);
    const first = makeReferencedEvent({ id: "first", value: usdc(50), instruction: a, blockNumber: 5_000_010 });
    const again = makeReferencedEvent({ id: "again", value: usdc(50), instruction: a, blockNumber: 5_000_020 });
    const s = addEvents(state, [again, first]);
    expect(deriveReferences(s).map((r) => [r.txHash, r.amount])).toEqual([[first.txHash, "50000000"]]); // the earlier event is the one that counts
    expect(summarize(s).issues).toEqual([expect.objectContaining({ code: "overpaid_surplus", invoiceKey: a.invoiceKey, eventKey: keyOf(again) })]);
    expect((await checkReportRules(report(s))).ok).toBe(true);
  });

  it("chain references win: a reference that arrives after a signature takes the capacity and the signature is displaced", async () => {
    const { state, ins } = await ledgerWith([{ id: "A", amount: usdc(50) }], [makeEvent({ id: "plain", value: usdc(50) })]);
    const a = must(ins[0]);
    const plain = getEvents(state)[0] as TransferEvent;
    const signedFirst = await mustSign(state, await signFor(state, a.invoiceKey, plain, usdc(30)));
    expect(invoice(summarize(signedFirst), a.invoiceKey)).toMatchObject({ status: "partial", allocated: "30000000" });

    const withRef = addEvents(signedFirst, [makeReferencedEvent({ id: "ref-late", value: usdc(50), instruction: a, blockNumber: 5_000_030 })]);
    expect(deriveReferences(withRef).map((r) => r.amount)).toEqual(["50000000"]); // the reference is NOT reduced by the signature
    const v = summarize(withRef);
    expect(invoice(v, a.invoiceKey)).toMatchObject({ status: "settled", allocated: "50000000", remaining: "0" });
    expect(invoice(v, a.invoiceKey).allocations.map((x) => [x.kind, x.amount, x.conflict])).toEqual(
      expect.arrayContaining([["chain-reference", "50000000", undefined], ["treasury-decision", "30000000", "reference_displaced"]]),
    );
    expect(event(v, plain)).toMatchObject({ allocated: "0", status: "unallocated" }); // the displaced 30 counts nowhere
    expect(v.issues.filter((i) => i.code === "reference_displaced")).toEqual([expect.objectContaining({ eventKey: keyOf(plain) })]);
    const r = await checkReportRules(report(withRef));
    expect(r.ok).toBe(false);
    expect(codes(r)).toContain("reference_displaced");
    // withdrawing the displaced signature makes the very same ledger valid again
    const healed = removeSignedAllocation(withRef, al2(withRef).digest).state;
    expect((await checkReportRules(report(healed))).failures).toEqual([]);
    expect(invoice(summarize(healed), a.invoiceKey)).toMatchObject({ status: "settled", allocated: "50000000" });
  });

  it("a signature cannot be stacked on top of a reference past either cap", async () => {
    const { state, ins } = await ledgerWith([{ id: "A", amount: usdc(50) }, { id: "B", amount: usdc(50) }]);
    const [a, b] = ins as [Instruction, Instruction];
    const ref = makeReferencedEvent({ id: "ref-50", value: usdc(50), instruction: a });
    const plain = makeEvent({ id: "plain-50", value: usdc(50), blockNumber: 5_000_040 });
    const s = addEvents(state, [ref, plain]);
    expect(rejectCode(await addSignedAllocation(s, await signFor(s, a.invoiceKey, ref, usdc(10))))).toBe("event_overallocated"); // event already used by its reference
    expect(rejectCode(await addSignedAllocation(s, await signFor(s, b.invoiceKey, ref, usdc(10))))).toBe("event_overallocated");
    expect(rejectCode(await addSignedAllocation(s, await signFor(s, a.invoiceKey, plain, usdc(10))))).toBe("invoice_overallocated"); // A already settled by the reference
    expect((await addSignedAllocation(s, await signFor(s, b.invoiceKey, plain, usdc(10)))).ok).toBe(true);
  });

  it("references need the payer, the creditor and a valid RWFT suffix; anything else stays unreferenced", async () => {
    const { state, ins } = await ledgerWith([{ id: "A", amount: usdc(50) }]);
    const a = must(ins[0]);
    const fromStranger = makeReferencedEvent({ id: "stranger", value: usdc(10), instruction: a, from: OUTSIDER, blockNumber: 11 });
    const toWrong = makeEvent({ id: "wrong-dest", value: usdc(10), to: SUPPLIER2, refSuffix: encodeRefSuffix(a.uetr), blockNumber: 12 });
    const unknownUetr = makeEvent({ id: "unknown-uetr", value: usdc(10), refSuffix: encodeRefSuffix(("0x" + "77".repeat(16)) as Hex32), blockNumber: 13 });
    const badTag = makeEvent({ id: "bad-tag", value: usdc(10), refSuffix: ("0xdeadbeef" + a.uetr.slice(2)) as Hex32, blockNumber: 14 });
    const short = makeEvent({ id: "short", value: usdc(10), refSuffix: "0x52574654", blockNumber: 15 });
    const s = addEvents(state, [fromStranger, toWrong, unknownUetr, badTag, short]);
    expect(deriveReferences(s)).toEqual([]);
    const v = summarize(s);
    for (const e of [fromStranger, toWrong, unknownUetr, badTag, short]) expect(event(v, e).referencedInvoice).toBeUndefined();
    expect(event(v, unknownUetr).refUetr).toBe("0x" + "77".repeat(16)); // reported as found in calldata, but it matches nothing
    expect(event(v, badTag).refUetr).toBeUndefined();
    expect(decodeRefSuffix(must(badTag.refSuffix))).toBeNull();
    // the stranger's and the wrong-destination payments are not candidates; the three malformed-reference ones are (blocks 13, 14, 15)
    expect(invoice(v, a.invoiceKey).status).toBe("unresolved");
    expect(invoice(v, a.invoiceKey).candidateEvents).toEqual([unknownUetr, badTag, short].map(keyOf));
  });

  it("a UETR belongs to one invoice per ledger: a second invoice with the same UETR is refused as duplicate_uetr, whatever its creditor", async () => {
    const empty = freshLedger();
    const id = empty.cfg.ledger.id;
    const shared = ("0x" + "5a".repeat(16)) as Hex32;
    const b1 = makeBatch(id, "M1", [{ endToEndId: "A", amount: usdc(50), uetr: shared }]);
    const b2 = makeBatch(id, "M2", [{ endToEndId: "B", amount: usdc(50), uetr: shared }]);
    const b3 = makeBatch(id, "M3", [{ endToEndId: "C", amount: usdc(50), uetr: shared, creditor: SUPPLIER2 }]);
    const s1 = importBatch(empty, b1).state;
    for (const dup of [b2, b3]) {
      const r = importBatch(s1, dup);
      expect(r.added).toEqual([]);
      expect(r.conflicts).toEqual([{ invoiceKey: must(dup.instructions[0]).invoiceKey, code: "duplicate_uetr" }]);
      expect(r.state).toBe(s1);
    }
    // the reference still reaches the invoice that owns the UETR
    const e = makeEvent({ id: "dup-uetr", value: usdc(50), refSuffix: encodeRefSuffix(shared) });
    const refs = deriveReferences(addEvents(importBatch(s1, b2).state, [e]));
    expect(refs).toEqual([{ invoiceKey: must(b1.instructions[0]).invoiceKey, txHash: e.txHash, logIndex: 0, amount: "50000000" }]);
  });

  it("only a hand-built report can carry two invoices with one UETR: it fails duplicate_uetr and its references are ignored", async () => {
    const empty = freshLedger();
    const id = empty.cfg.ledger.id;
    const shared = ("0x" + "5a".repeat(16)) as Hex32;
    const b1 = makeBatch(id, "M1", [{ endToEndId: "A", amount: usdc(50), uetr: shared }]);
    const b2 = makeBatch(id, "M2", [{ endToEndId: "B", amount: usdc(50), uetr: shared }]);
    const e = makeEvent({ id: "dup-uetr", value: usdc(50), refSuffix: encodeRefSuffix(shared) });
    const honest = report(addEvents(importBatch(empty, b1).state, [e]));
    const forged: Report = { ...honest, batches: [...honest.batches, b2].sort((x, y) => (x.batchId < y.batchId ? -1 : 1)) };
    const state = fromReport(forged);
    expect(deriveReferences(state)).toEqual([]); // ambiguous: references nothing (safety net)
    const v = summarize(state);
    expect(event(v, e).referencedInvoice).toBeUndefined();
    expect(event(v, e).ambiguous).toBe(true);
    expect(v.issues.map((i) => i.code)).toEqual(["duplicate_uetr"]);
    const r = await checkReportRules(forged);
    expect(codes(r)).toContain("duplicate_uetr");
    expect(r.failures.find((f) => f.code === "duplicate_uetr")?.invoiceKey).toBeDefined();
  });

  it("the QUSDC token constant is what events are keyed on", () => {
    expect(keyOf(makeEvent({ id: "k", value: 1n }))).toContain(`1990:${QUSDC}:`);
  });
});

// ---------------------------------------------------------------------------------------------------------
describe("status rules (SPEC §6.7, §6.8)", () => {
  it("partial: some allocated, not all", async () => {
    const { state, ins } = await ledgerWith([{ id: "A", amount: usdc(50) }], [makeEvent({ id: "p", value: usdc(20) })]);
    const a = must(ins[0]);
    const s = await mustSign(state, await signFor(state, a.invoiceKey, getEvents(state)[0] as TransferEvent, usdc(20)));
    expect(invoice(summarize(s), a.invoiceKey)).toMatchObject({ status: "partial", allocated: "20000000", remaining: "30000000", candidateEvents: [] });
  });

  it("outstanding: no allocation and no candidate event (nothing paid, or paid by a stranger, or to someone else)", async () => {
    const { state, ins } = await ledgerWith([{ id: "A", amount: usdc(50) }], [
      makeEvent({ id: "stranger", value: usdc(50), from: OUTSIDER }), makeEvent({ id: "elsewhere", value: usdc(50), to: SUPPLIER2, blockNumber: 5_000_001 }),
    ]);
    expect(invoice(summarize(state), must(ins[0]).invoiceKey).status).toBe("outstanding");
  });

  it("a settled invoice offers no candidate events", async () => {
    const { state, ins } = await ledgerWith([{ id: "A", amount: usdc(50) }], [makeEvent({ id: "p1", value: usdc(50) }), makeEvent({ id: "p2", value: usdc(50), blockNumber: 5_000_001 })]);
    const a = must(ins[0]);
    const s = await mustSign(state, await signFor(state, a.invoiceKey, getEvents(state)[0] as TransferEvent, usdc(50)));
    const v = summarize(s);
    expect(invoice(v, a.invoiceKey)).toMatchObject({ status: "settled", candidateEvents: [] });
    expect(event(v, getEvents(s)[1] as TransferEvent).candidateInvoices).toEqual([]);
  });

  it("an event with exactly one candidate is not ambiguous, but is still not allocated without a signature", async () => {
    const { state } = await ledgerWith([{ id: "A", amount: usdc(50) }], [makeEvent({ id: "solo", value: usdc(50) })]);
    const e = event(summarize(state), getEvents(state)[0] as TransferEvent);
    expect(e).toMatchObject({ status: "unallocated", ambiguous: false });
    expect(e.candidateInvoices).toHaveLength(1);
  });

  it("totals add up: due - allocated = outstanding, transferred - allocated = unallocatedOnChain", async () => {
    const s = await scenario.S6();
    const t = summarize(s.state).totals;
    expect(BigInt(t.due) - BigInt(t.allocated)).toBe(BigInt(t.outstanding));
    expect(BigInt(t.transferred) - BigInt(t.allocated)).toBe(BigInt(t.unallocatedOnChain));
    expect(t).toEqual({ due: "150000000", allocated: "130000000", outstanding: "20000000", transferred: "150000000", unallocatedOnChain: "20000000" });
  });

  it("invoice views carry the IMPORTED source of their batch", async () => {
    const empty = freshLedger();
    const sample = makeBatch(empty.cfg.ledger.id, "M1", [{ endToEndId: "A", amount: usdc(1) }], "sample");
    const uploaded = makeBatch(empty.cfg.ledger.id, "M2", [{ endToEndId: "B", amount: usdc(1) }], "uploaded");
    const gw: typeof sample = { ...makeBatch(empty.cfg.ledger.id, "M3", [{ endToEndId: "C", amount: usdc(1) }], "gateway"), gatewayRecordId: "gw-9" };
    const s = importBatch(importBatch(importBatch(empty, sample).state, uploaded).state, gw).state;
    expect(summarize(s).invoices.map((i) => [i.endToEndId, i.source])).toEqual([["A", "sample"], ["B", "uploaded"], ["C", "gateway"]]);
    expect(report(s).batches.find((b) => b.source === "gateway")?.gatewayRecordId).toBe("gw-9");
  });
});

// ---------------------------------------------------------------------------------------------------------
describe("immutability and determinism", () => {
  it("no operation changes the state it was given", async () => {
    const base = await scenario.S1();
    const frozen = { view: summarize(base.state), report: report(base.state), signed: getSignedAllocations(base.state).length, events: getEvents(base.state).length, ins: getInstructions(base.state).length };
    const signed = await mustSign(base.state, await signFor(base.state, base.A.invoiceKey, ev(base, "E1"), usdc(50)));
    const more = addEvents(signed, [makeEvent({ id: "later", value: usdc(5), blockNumber: 6_000_000 })]);
    importBatch(more, makeBatch(base.state.cfg.ledger.id, "NEW", [{ endToEndId: "Z", amount: usdc(1) }]));
    fromReport(report(more));
    expect(summarize(base.state)).toEqual(frozen.view);
    expect(report(base.state)).toEqual(frozen.report);
    expect([getSignedAllocations(base.state).length, getEvents(base.state).length, getInstructions(base.state).length]).toEqual([frozen.signed, frozen.events, frozen.ins]);
  });

  it("toReport does not alias the state: mutating a report cannot corrupt the ledger", async () => {
    const s = await scenario.S6();
    const r = report(s.state);
    const before = summarize(s.state);
    r.events[0]!.value = "1";
    r.batches[0]!.instructions[0]!.amount = "1";
    r.allocations[0]!.amount = "1";
    r.ledger.payers.push(OUTSIDER);
    expect(summarize(s.state)).toEqual(before);
  });

  it("the report is independent of import / event / signing order", async () => {
    const empty = freshLedger();
    const id = empty.cfg.ledger.id;
    const b1 = makeBatch(id, "M-ORDER-1", [{ endToEndId: "A", amount: usdc(50) }, { endToEndId: "B", amount: usdc(50) }]);
    const b2 = makeBatch(id, "M-ORDER-2", [{ endToEndId: "C", amount: usdc(20) }]);
    const [a, b] = b1.instructions as [Instruction, Instruction];
    const c = must(b2.instructions[0]);
    const e1 = makeEvent({ id: "o1", value: usdc(50), blockNumber: 100 });
    const e2 = makeEvent({ id: "o2", value: usdc(50), blockNumber: 101 });
    const e3 = makeReferencedEvent({ id: "o3", value: usdc(20), instruction: c, blockNumber: 99 });

    const one = addEvents(importBatch(importBatch(empty, b1).state, b2).state, [e1, e2, e3]);
    const sa = await signFor(one, a.invoiceKey, e1, usdc(50));
    const sb = await signFor(one, b.invoiceKey, e2, usdc(50));
    const first = await mustSign(await mustSign(one, sa), sb);

    const two = addEvents(addEvents(addEvents(importBatch(importBatch(empty, b2).state, b1).state, [e3]), [e2]), [e1]);
    const second = await mustSign(await mustSign(two, sb), sa);

    expect(report(first)).toEqual(report(second));
    expect(canonicalJson(report(first))).toBe(canonicalJson(report(second)));
    expect(hashReport(report(first))).toBe(reportHash(report(second)));
    expect(summarize(first)).toEqual(summarize(second));
  });

  it("toReport output is sorted: batches by batchId, instructions by invoiceKey, events by (block, log, tx), allocations by (invoice, tx, log)", async () => {
    const s = await scenario.S6();
    const r = report(s.state);
    const sorted = <T>(xs: T[], key: (x: T) => string | number) => xs.every((x, i) => i === 0 || key(xs[i - 1] as T) <= key(x));
    expect(sorted(r.batches, (b) => b.batchId)).toBe(true);
    expect(sorted(r.batches.flatMap((b) => b.instructions), (i) => i.invoiceKey)).toBe(true);
    expect(sorted(r.events, (e) => e.blockNumber)).toBe(true);
    expect(sorted(r.allocations, (a) => a.invoiceKey + a.txHash + String(a.logIndex))).toBe(true);
    expect(r.ledger.payers).toEqual([...r.ledger.payers].sort());
  });

  it("report header: schema, mode, chain, token, verifier, ledger and meta", async () => {
    const s = await scenario.S1();
    const r = toReport(s.state, { seq: 3, prevReportHash: ("0x" + "ab".repeat(32)) as Hex32, nonce: META.nonce, createdAt: META.createdAt });
    expect(r).toMatchObject({ schema: "remitweft.report/v1", mode: "local-fixture", chainId: 1990, token: QUSDC, verifier: TEST_VERIFIER, seq: 3, prevReportHash: "0x" + "ab".repeat(32) });
    expect(r.ledger).toEqual({ id: ledgerIdOf(TREASURY, TEST_SALT), owner: TREASURY, salt: TEST_SALT, payers: [PAYER], signers: [TREASURY] });
    expect(r.references).toEqual([]);
    expect(Object.values(r).every((v) => v !== undefined)).toBe(true);
    expect(() => canonicalJson(r)).not.toThrow();
  });

  it("toReport -> JSON -> fromReport -> toReport is the identity, and summarize agrees at every step (all scenarios)", async () => {
    for (const name of ["S1", "S2", "S3", "S4", "S5", "S6"] as const) {
      const s = await scenario[name]();
      const r = report(s.state);
      const viaJson = JSON.parse(JSON.stringify(r)) as Report;
      expect(viaJson).toEqual(r);
      const back = fromReport(viaJson);
      expect(toReport(back, META)).toEqual(r);
      expect(summarize(back)).toEqual(summarize(s.state));
      expect((await checkReportRules(r)).failures, name).toEqual([]);
    }
  });

  it("fromReport does not judge the rules: a tampered report still loads and summarizes without throwing", async () => {
    const s = await scenario.S6();
    let t = tamper.allocationAmount(report(s.state), 0, usdc(80));
    t = tamper.instructionAmount(t, s.A.invoiceKey, usdc(10));
    t = tamper.addAllocation(t, { ...al(s, "toA"), invoiceKey: ("0x" + "11".repeat(32)) as Hex32, txHash: ("0x" + "22".repeat(32)) as Hex32 });
    const v = summarize(fromReport(t));
    const codesSeen = v.issues.map((i) => i.code);
    // the 80 on a 50 transfer and a 10 invoice overflows both caps ON ITS OWN: no reference is involved
    expect(codesSeen).toEqual(expect.arrayContaining(["event_overallocated", "invoice_overallocated", "unknown_invoice", "unknown_event"]));
    expect(codesSeen).not.toContain("reference_displaced");
    // whatever a tampered report claims, the view never counts more than a cap allows
    for (const i of v.invoices) expect(BigInt(i.allocated)).toBeLessThanOrEqual(BigInt(i.amount));
    for (const e of v.events) expect(BigInt(e.allocated)).toBeLessThanOrEqual(BigInt(e.value));
  });

  it("fromReport refuses a structurally malformed report instead of reading garbage as zero", async () => {
    const s = await scenario.S6();
    const r = report(s.state);
    const huge = JSON.parse(JSON.stringify(r)) as Report;
    huge.batches[0]!.instructions[0]!.amount = (1n << 256n).toString();
    expect(() => fromReport(huge)).toThrow(LedgerInputError);
    expect(() => fromReport(huge)).toThrow(/batches\[0\]\.instructions\[0\].*amount/);
    const junkEvent = JSON.parse(JSON.stringify(r)) as Report;
    junkEvent.events[0]!.value = "12abc";
    expect(() => fromReport(junkEvent)).toThrow(/events\[0\]/);
    const junkAlloc = JSON.parse(JSON.stringify(r)) as Report;
    junkAlloc.allocations[0]!.amount = "0x10";
    expect(() => fromReport(junkAlloc)).toThrow(/allocations\[0\]/);
    for (const bad of [null, {}, "x", { ...r, batches: null }]) expect(() => fromReport(bad as never)).toThrow(LedgerInputError);
    // everything checkReportRules accepts loads
    expect((await checkReportRules(r)).ok).toBe(true);
    expect(() => fromReport(r)).not.toThrow();
  });

  it("fromReport does not alias its input", async () => {
    const s = await scenario.S6();
    const r = report(s.state);
    const loaded = fromReport(r);
    const before = summarize(loaded);
    r.events[0]!.value = "9";
    r.allocations[0]!.amount = "9";
    expect(summarize(loaded)).toEqual(before);
  });

  it("fromReport re-derives references and ignores the report's own claim", async () => {
    const s = await scenario.S4();
    const r = report(s.state);
    const forged = { ...r, references: [] };
    expect(toReport(fromReport(forged), META).references).toEqual(r.references);
    expect(codes(await checkReportRules(forged))).toContain("references_mismatch");
  });

  it("a rebuilt state keeps working: further evidence can be added to a state restored from a report", async () => {
    const s = await scenario.S3();
    const restored = fromReport(report(s.state));
    const more = addEvents(restored, [makeEvent({ id: "after-restore", value: usdc(50), blockNumber: 5_000_100 })]);
    const e = getEvents(more).at(-1) as TransferEvent;
    const done = await mustSign(more, await signFor(more, s.B.invoiceKey, e, usdc(50)));
    expect(summarize(done).invoices.map((i) => i.status)).toEqual(["settled", "settled"]);
    expect((await checkReportRules(report(done))).ok).toBe(true);
  });
});

describe("report helpers (report.ts)", () => {
  it("serializeReport is canonical JSON and its keccak is the anchored hash", async () => {
    const s = await scenario.S6();
    const r = report(s.state);
    expect(serializeReport(r)).toBe(canonicalJson(r));
    expect(hashReport(r)).toBe(reportHash(r));
    expect(hashReport(tamper.allocationAmount(r, 0, 1n))).not.toBe(hashReport(r));
  });

  it("parseReport accepts a serialized report and rejects non-reports with a clear error", async () => {
    const s = await scenario.S6();
    const r = report(s.state);
    expect(parseReport(serializeReport(r))).toEqual(r);
    for (const bad of ["", "{", "[]", "null", "{}", JSON.stringify({ ...r, schema: "x" }), JSON.stringify({ ...r, events: {} }), JSON.stringify({ ...r, seq: 0 }), JSON.stringify({ ...r, ledger: {} }), JSON.stringify({ ...r, prevReportHash: 5 }), JSON.stringify({ ...r, nonce: 1 })]) {
      expect(() => parseReport(bad), bad.slice(0, 40)).toThrow(ReportFormatError);
    }
  });
});
