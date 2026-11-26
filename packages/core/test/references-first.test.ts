/**
 * SPEC §6.2, "chain references win": references are derived first and never depend on signatures; signed
 * allocations that no longer fit are displaced, flagged and excluded from every total; import order never changes
 * the outcome. REVIEW.md R5.
 */
import { describe, expect, it } from "vitest";
import {
  addEvents, addSignedAllocation, checkReportRules, deriveReferences, fromReport, getSignedAllocations, importBatch, precheckAllocation,
  removeSignedAllocation, summarize, toReport,
  type AddAllocationResult, type Hex32, type Instruction, type LedgerState, type LedgerView, type Report, type SignedAllocation,
} from "../src/index.js";
import { TEST_META, freshLedger, keyOf, makeBatch, makeEvent, makeReferencedEvent, mustSign, signFor, tamper, usdc } from "../src/testkit.js";

const must = <T>(x: T | undefined | null): T => {
  if (x === undefined || x === null) throw new Error("unexpected undefined");
  return x;
};
const META = TEST_META;
const codes = (r: { failures: { code: string }[] }) => r.failures.map((f) => f.code);
const inv = (v: LedgerView, k: Hex32) => must(v.invoices.find((i) => i.invoiceKey === k));
const perms = <T>(xs: T[]): T[][] =>
  xs.length <= 1 ? [xs] : xs.flatMap((x, i) => perms([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]));

describe("import order never changes the outcome (REVIEW R5)", () => {
  it("over all 24 orderings of (import A, import B, add E carrying A's reference, sign E to B) the final document, view and validity are one and the same", async () => {
    const base = freshLedger();
    const id = base.cfg.ledger.id;
    const bA = makeBatch(id, "MSG-A", [{ endToEndId: "INV-A", amount: usdc(50) }]);
    const bB = makeBatch(id, "MSG-B", [{ endToEndId: "INV-B", amount: usdc(50) }]);
    const A = must(bA.instructions[0]);
    const B = must(bB.instructions[0]);
    const E = makeReferencedEvent({ id: "E-carries-A", value: usdc(50), instruction: A });
    const full = addEvents(importBatch(importBatch(base, bA).state, bB).state, [E]);
    const sig = await signFor(full, B.invoiceKey, E, usdc(50));

    // the one document every ordering must end up with, signature included
    const assembled: Report = { ...toReport(full, META), allocations: [sig] };
    const expectedCheck = await checkReportRules(assembled);
    const expectedView = summarize(fromReport(assembled));
    expect(expectedCheck.ok).toBe(false);
    expect(codes(expectedCheck)).toEqual(expect.arrayContaining(["reference_displaced", "event_overallocated"]));
    expect(inv(expectedView, A.invoiceKey).status).toBe("settled");
    expect(inv(expectedView, B.invoiceKey)).toMatchObject({ allocated: "0", status: "outstanding" });
    expect(expectedView.issues.map((i) => [i.code, i.invoiceKey])).toEqual([["reference_displaced", A.invoiceKey]]);

    const outcome: Record<string, number> = {};
    for (const ordering of perms(["importA", "importB", "addE", "sign"] as const)) {
      let s: LedgerState = base;
      let signed: AddAllocationResult | null = null;
      for (const op of ordering) {
        if (op === "importA") s = importBatch(s, bA).state;
        else if (op === "importB") s = importBatch(s, bB).state;
        else if (op === "addE") s = addEvents(s, [E]);
        else {
          signed = await addSignedAllocation(s, sig);
          if (signed.ok) s = signed.state;
        }
      }
      const label = ordering.join(" > ");
      const result = must(signed);
      const key = result.ok ? "accepted" : result.code;
      outcome[key] = (outcome[key] ?? 0) + 1;

      // the ledger the engine ends up with, written out: the same document as the hand-assembled one, whatever the order
      const final = toReport(s, META);
      expect({ ...final, allocations: [sig] }, label).toEqual(assembled);
      // without the signature (refused at entry) the report is valid; with it, in ANY order, it is invalid
      if (result.ok) {
        expect(final, label).toEqual(assembled);
        expect(summarize(s), label).toEqual(expectedView);
        expect(await checkReportRules(final), label).toEqual(expectedCheck);
      } else {
        expect(final.allocations, label).toEqual([]);
        expect((await checkReportRules(final)).failures, label).toEqual([]);
        const hand = await checkReportRules({ ...final, allocations: [sig] });
        expect(hand.ok, `${label}: the hand-assembled report must be invalid`).toBe(false);
        expect(hand, label).toEqual(expectedCheck);
      }
      // wherever the instruction was imported, A is paid by CHAIN and B never counts the 50
      expect(deriveReferences(s).map((r) => [r.invoiceKey, r.amount]), label).toEqual(s.instructions.has(A.invoiceKey) ? [[A.invoiceKey, "50000000"]] : []);
    }
    // 2 orderings sign before A exists (accepted, displaced later); 6 sign after everything (refused: the reference holds the event);
    // 16 sign before B or E exists (refused as unknown: the invoice is judged first, so 12 before B and 4 between B and E)
    expect(outcome).toEqual({ accepted: 2, event_overallocated: 6, unknown_invoice: 12, unknown_event: 4 });
  });

  it("the same holds for the opposite pairing: a signature for the REFERENCED invoice itself, accepted early, is displaced only if it no longer fits", async () => {
    const base = freshLedger();
    const bA = makeBatch(base.cfg.ledger.id, "MSG-A", [{ endToEndId: "INV-A", amount: usdc(50) }]);
    const A = must(bA.instructions[0]);
    const E = makeReferencedEvent({ id: "E-A", value: usdc(50), instruction: A });
    const withA = importBatch(base, bA).state;
    const plain = makeEvent({ id: "plain", value: usdc(50), blockNumber: 7 });
    const s0 = addEvents(withA, [E, plain]);
    // A is covered by E's reference; a signature of the plain transfer to A is therefore refused at entry (invoice full)
    expect((await addSignedAllocation(s0, await signFor(s0, A.invoiceKey, plain, usdc(10)))).ok).toBe(false);
    // ...and when E arrives only AFTER that signature, the signature is the one displaced
    const early = await mustSign(addEvents(withA, [plain]), await signFor(withA, A.invoiceKey, plain, usdc(10)));
    expect(inv(summarize(early), A.invoiceKey)).toMatchObject({ status: "partial", allocated: "10000000" });
    const late = addEvents(early, [E]);
    expect(inv(summarize(late), A.invoiceKey)).toMatchObject({ status: "settled", allocated: "50000000" });
    expect(summarize(late).issues.map((i) => i.code)).toEqual(["reference_displaced"]);
    expect(summarize(late).issues[0]).toMatchObject({ invoiceKey: A.invoiceKey, eventKey: keyOf(plain) });
  });
});

describe("references are a pure function of (instructions, events): signatures never reduce them", () => {
  async function twoInvoices() {
    const base = freshLedger();
    const b = makeBatch(base.cfg.ledger.id, "M", [{ endToEndId: "A", amount: usdc(50) }, { endToEndId: "B", amount: usdc(50) }]);
    const [A, B] = b.instructions as [Instruction, Instruction];
    return { s: importBatch(base, b).state, A, B };
  }

  it("deriveReferences is identical with and without signed allocations, and a report built the old signed-first way is rejected", async () => {
    const { s, A } = await twoInvoices();
    const plain = makeEvent({ id: "plain", value: usdc(50) });
    const ref = makeReferencedEvent({ id: "ref", value: usdc(50), instruction: A, blockNumber: 50 });
    const noSig = addEvents(s, [plain]);
    const signed = await mustSign(noSig, await signFor(noSig, A.invoiceKey, plain, usdc(30))); // A: 30 signed
    const before = deriveReferences(addEvents(noSig, [ref]));
    const after = deriveReferences(addEvents(signed, [ref]));
    expect(after).toEqual(before);
    expect(after.map((r) => r.amount)).toEqual(["50000000"]); // the reference does NOT shrink to the 20 the signature left
    // the old reading would have claimed 20; that report is invalid now
    const full = addEvents(signed, [ref]);
    const oldStyle: Report = { ...toReport(full, META), references: [{ ...must(after[0]), amount: "20000000" }] };
    const r = await checkReportRules(oldStyle);
    expect(r.ok).toBe(false);
    expect(codes(r)).toEqual(expect.arrayContaining(["references_mismatch", "reference_displaced"]));
  });

  it("a displaced allocation consumes nothing, so a later one in canonical order can still fit", async () => {
    const { s, A, B } = await twoInvoices();
    const [lo, hi] = [A, B].sort((x, y) => (x.invoiceKey < y.invoiceKey ? -1 : 1)) as [Instruction, Instruction];
    // `lo` is fully covered by a chain reference, so any signature for it is displaced; it is first in canonical order
    const refLo = makeReferencedEvent({ id: "ref-lo", value: usdc(50), instruction: lo, blockNumber: 1 });
    const P = makeEvent({ id: "P", value: usdc(50), blockNumber: 2 });
    const withEv = addEvents(s, [refLo, P]);
    const sLo = await signFor(withEv, lo.invoiceKey, P, usdc(10)); // displaced (invoice full)
    const sHi = await signFor(withEv, hi.invoiceKey, P, usdc(50)); // fits ONLY if the displaced 10 took nothing from P
    const state = fromReport({ ...toReport(withEv, META), allocations: [sHi, sLo] });
    const v = summarize(state);
    const signedOf = (k: Hex32) => inv(v, k).allocations.filter((x) => x.kind === "treasury-decision");
    expect(signedOf(lo.invoiceKey).map((x) => x.conflict)).toEqual(["reference_displaced"]);
    expect(signedOf(hi.invoiceKey).map((x) => x.conflict)).toEqual([undefined]);
    expect(inv(v, hi.invoiceKey)).toMatchObject({ allocated: usdc(50).toString(), status: "settled" });
    expect(v.events.find((e) => e.eventKey === keyOf(P))).toMatchObject({ allocated: usdc(50).toString(), status: "fully_allocated" });
    expect(v.issues.filter((i) => i.code === "reference_displaced")).toEqual([expect.objectContaining({ invoiceKey: lo.invoiceKey, eventKey: keyOf(P) })]);
    // exactly one displacement is reported by the rule check too
    const r = await checkReportRules({ ...toReport(withEv, META), allocations: [sHi, sLo] });
    expect(r.failures.filter((f) => f.code === "reference_displaced")).toHaveLength(1);
  });

  it("displacement is decided by canonical order, not by the order the allocations are listed or were added", async () => {
    const { s, A, B } = await twoInvoices();
    const plain = makeEvent({ id: "plain", value: usdc(50) });
    const withEv = addEvents(s, [plain]);
    const sA = await signFor(withEv, A.invoiceKey, plain, usdc(50));
    const sB = await signFor(withEv, B.invoiceKey, plain, usdc(50));
    const rep = toReport(withEv, META);
    const one = fromReport({ ...rep, allocations: [sA, sB] });
    const two = fromReport({ ...rep, allocations: [sB, sA] });
    expect(summarize(one)).toEqual(summarize(two));
    expect(toReport(one, META)).toEqual(toReport(two, META));
    // two signatures on one plain transfer: no reference is involved, so it is a cap overflow, not a displacement
    expect(summarize(one).issues.map((i) => i.code)).toEqual(["event_overallocated"]);
    // the one that is excluded is the later one in canonical order (invoiceKey ascending), whatever the listing order
    const loser = [sA, sB].sort((x, y) => (x.invoiceKey < y.invoiceKey ? -1 : 1))[1] as SignedAllocation;
    const shown = summarize(one).invoices.flatMap((i) => i.allocations.filter((a) => a.conflict !== undefined));
    expect(shown.map((a) => [a.digest, a.conflict])).toEqual([[loser.digest, "over_cap"]]);
  });
});

describe("a displaced allocation never inflates a view (totals never exceed a cap, in any state)", () => {
  it("allocated, remaining, totals and statuses ignore it, while it stays listed with conflict: reference_displaced", async () => {
    const base = freshLedger();
    const b = makeBatch(base.cfg.ledger.id, "M", [{ endToEndId: "A", amount: usdc(50) }, { endToEndId: "B", amount: usdc(50) }]);
    const [A, B] = b.instructions as [Instruction, Instruction];
    let s = importBatch(base, b).state; // A and B both imported ...
    const E = makeReferencedEvent({ id: "E", value: usdc(50), instruction: A });
    // ... but sign B <- E BEFORE the event (and so the reference) exists is impossible, so build the displaced state via a report
    s = addEvents(s, [E]);
    const sig = await signFor(s, B.invoiceKey, E, usdc(50));
    const state = fromReport({ ...toReport(s, META), allocations: [sig] });
    const v = summarize(state);
    expect(v.totals).toEqual({ due: usdc(100).toString(), allocated: usdc(50).toString(), outstanding: usdc(50).toString(), transferred: usdc(50).toString(), unallocatedOnChain: "0" });
    expect(inv(v, B.invoiceKey)).toMatchObject({ allocated: "0", remaining: usdc(50).toString(), status: "outstanding" });
    expect(inv(v, B.invoiceKey).allocations).toEqual([expect.objectContaining({ kind: "treasury-decision", label: "SIGNER", amount: usdc(50).toString(), conflict: "reference_displaced", digest: sig.digest })]);
    expect(v.events[0]).toMatchObject({ allocated: usdc(50).toString(), remaining: "0", status: "fully_allocated" });
    for (const i of v.invoices) expect(BigInt(i.allocated)).toBeLessThanOrEqual(BigInt(i.amount));
  });

  it("the issue names the referenced invoice that claims the money and the invoice that was signed", async () => {
    const base = freshLedger();
    const b = makeBatch(base.cfg.ledger.id, "M", [{ endToEndId: "INV-REF", amount: usdc(50) }, { endToEndId: "INV-SIGNED", amount: usdc(50) }]);
    const [A, B] = b.instructions as [Instruction, Instruction];
    const E = makeReferencedEvent({ id: "E", value: usdc(50), instruction: A });
    const s = addEvents(importBatch(base, b).state, [E]);
    const sig = await signFor(s, B.invoiceKey, E, usdc(50));
    const issue = must(summarize(fromReport({ ...toReport(s, META), allocations: [sig] })).issues.find((i) => i.code === "reference_displaced"));
    expect(issue).toMatchObject({ invoiceKey: A.invoiceKey, eventKey: keyOf(E) });
    expect(issue.message).toContain("INV-REF");
    expect(issue.message).toContain("INV-SIGNED");
    expect(issue.message).toContain("chain reference");
    expect(issue.message).toContain("removeSignedAllocation");
  });

  it("an invoice that is already full displaces a signature on its own account (claimant is the invoice itself)", async () => {
    const base = freshLedger();
    const b = makeBatch(base.cfg.ledger.id, "M", [{ endToEndId: "A", amount: usdc(50) }]);
    const A = must(b.instructions[0]);
    const E1 = makeReferencedEvent({ id: "E1", value: usdc(50), instruction: A, blockNumber: 1 });
    const plain = makeEvent({ id: "plain", value: usdc(50), blockNumber: 2 });
    const s = addEvents(importBatch(base, b).state, [E1, plain]);
    const sig = await signFor(s, A.invoiceKey, plain, usdc(10));
    const state = fromReport({ ...toReport(s, META), allocations: [sig] });
    const issue = must(summarize(state).issues.find((i) => i.code === "reference_displaced"));
    expect(issue).toMatchObject({ invoiceKey: A.invoiceKey, eventKey: keyOf(plain) });
    expect(issue.message).toContain("invoice A");
    expect(summarize(state).events.find((e) => e.eventKey === keyOf(plain))?.allocated).toBe("0");
  });
});

describe("removeSignedAllocation", () => {
  async function withSignature() {
    const base = freshLedger();
    const b = makeBatch(base.cfg.ledger.id, "M", [{ endToEndId: "A", amount: usdc(50) }, { endToEndId: "B", amount: usdc(50) }]);
    const [A, B] = b.instructions as [Instruction, Instruction];
    const plain = makeEvent({ id: "plain", value: usdc(50) });
    const s0 = addEvents(importBatch(base, b).state, [plain]);
    const sig = await signFor(s0, A.invoiceKey, plain, usdc(50));
    return { s: await mustSign(s0, sig), s0, sig, A, B, plain };
  }

  it("withdraws a counted signature by digest: the invoice is unsettled again and the event is free", async () => {
    const { s, sig, A, B, plain } = await withSignature();
    expect(inv(summarize(s), A.invoiceKey).status).toBe("settled");
    const r = removeSignedAllocation(s, sig.digest);
    expect(r.removed).toBe(true);
    expect(getSignedAllocations(r.state)).toEqual([]);
    expect(inv(summarize(r.state), A.invoiceKey).status).toBe("unresolved");
    expect(summarize(r.state).events[0]).toMatchObject({ allocated: "0", status: "unallocated", ambiguous: true });
    // the freed event can be signed to the other invoice
    expect((await addSignedAllocation(r.state, await signFor(r.state, B.invoiceKey, plain, usdc(50)))).ok).toBe(true);
    // and the original can be signed again (it was withdrawn, so it is not a duplicate)
    const again = await addSignedAllocation(r.state, sig);
    expect(again).toMatchObject({ ok: true, duplicate: false });
  });

  it("is case-insensitive, idempotent, never touches the input state, and unknown digests are a no-op returning the same state", async () => {
    const { s, sig } = await withSignature();
    const upper = sig.digest.toUpperCase().replace("0X", "0x") as Hex32;
    const frozen = JSON.stringify(getSignedAllocations(s));
    const r = removeSignedAllocation(s, upper);
    expect(r.removed).toBe(true);
    expect(JSON.stringify(getSignedAllocations(s))).toBe(frozen);
    const twice = removeSignedAllocation(r.state, sig.digest);
    expect(twice).toEqual({ state: r.state, removed: false });
    expect(twice.state).toBe(r.state);
    const unknown = removeSignedAllocation(s, ("0x" + "00".repeat(32)) as Hex32);
    expect(unknown.removed).toBe(false);
    expect(unknown.state).toBe(s);
    for (const junk of [undefined, null, 5, "", "0x"]) expect(removeSignedAllocation(s, junk as never).removed).toBe(false);
  });

  it("removes only the named allocation and leaves references and other signatures alone", async () => {
    const base = freshLedger();
    const b = makeBatch(base.cfg.ledger.id, "M", [{ endToEndId: "A", amount: usdc(50) }, { endToEndId: "B", amount: usdc(20) }, { endToEndId: "C", amount: usdc(30) }]);
    const [A, B, C] = b.instructions as [Instruction, Instruction, Instruction];
    const E = makeReferencedEvent({ id: "E", value: usdc(50), instruction: A });
    const p1 = makeEvent({ id: "p1", value: usdc(20), blockNumber: 8 });
    const p2 = makeEvent({ id: "p2", value: usdc(30), blockNumber: 9 });
    let s = addEvents(importBatch(base, b).state, [E, p1, p2]);
    const sB = await signFor(s, B.invoiceKey, p1, usdc(20));
    const sC = await signFor(s, C.invoiceKey, p2, usdc(30));
    s = await mustSign(await mustSign(s, sB), sC);
    const r = removeSignedAllocation(s, sB.digest);
    expect(getSignedAllocations(r.state).map((x) => x.digest)).toEqual([sC.digest]);
    expect(deriveReferences(r.state)).toEqual(deriveReferences(s));
    const v = summarize(r.state);
    expect([A, B, C].map((i) => inv(v, i.invoiceKey).status)).toEqual(["settled", "unresolved", "settled"]);
  });

  it("is how a displaced allocation is cleared: the report turns valid and every counted figure stays the same", async () => {
    const { s0, A, B, plain } = await withSignature();
    const E = makeReferencedEvent({ id: "E", value: usdc(50), instruction: B, blockNumber: 99 });
    const sig = await signFor(s0, A.invoiceKey, plain, usdc(50));
    const signedFirst = await mustSign(s0, sig);
    const late = addEvents(signedFirst, [E]); // B's reference arrives; A's signature still fits (different event, different invoice)
    expect((await checkReportRules(toReport(late, META))).ok).toBe(true);
    // now a second reference for A arrives and A's signature can no longer fit
    const E2 = makeReferencedEvent({ id: "E2", value: usdc(50), instruction: A, blockNumber: 100 });
    const displaced = addEvents(late, [E2]);
    expect((await checkReportRules(toReport(displaced, META))).ok).toBe(false);
    const countedBefore = summarize(displaced).invoices.map((i) => [i.invoiceKey, i.allocated]);
    const healed = removeSignedAllocation(displaced, sig.digest).state;
    expect((await checkReportRules(toReport(healed, META))).failures).toEqual([]);
    expect(summarize(healed).invoices.map((i) => [i.invoiceKey, i.allocated])).toEqual(countedBefore);
  });
});

describe("entry checks sit beside the references and the allocations that count", () => {
  it("addSignedAllocation and precheckAllocation both refuse what does not fit beside a chain reference, with the same code", async () => {
    const base = freshLedger();
    const b = makeBatch(base.cfg.ledger.id, "M", [{ endToEndId: "A", amount: usdc(50) }, { endToEndId: "B", amount: usdc(50) }]);
    const [A, B] = b.instructions as [Instruction, Instruction];
    const E = makeReferencedEvent({ id: "E", value: usdc(50), instruction: A });
    const s = addEvents(importBatch(base, b).state, [E]);
    for (const [target, amount, code] of [[B, usdc(1), "event_overallocated"], [A, usdc(1), "event_overallocated"]] as const) {
      const sig = await signFor(s, target.invoiceKey, E, amount);
      const added = await addSignedAllocation(s, sig);
      const pre = precheckAllocation(s, { invoiceKey: target.invoiceKey, txHash: E.txHash, logIndex: E.logIndex, amount });
      expect(added.ok ? "ok" : added.code).toBe(code);
      expect(pre.ok ? "ok" : pre.code).toBe(code);
    }
  });

  it("a displaced allocation holds no capacity at entry: a new, smaller allocation that fits beside what counts is accepted", async () => {
    const base = freshLedger();
    const b = makeBatch(base.cfg.ledger.id, "M", [{ endToEndId: "A", amount: usdc(50) }, { endToEndId: "B", amount: usdc(50) }]);
    const [A, B] = b.instructions as [Instruction, Instruction];
    const E = makeReferencedEvent({ id: "E", value: usdc(50), instruction: A });
    const s = addEvents(importBatch(base, b).state, [E]);
    const big = await signFor(s, B.invoiceKey, E, usdc(50));
    const displaced = fromReport({ ...toReport(s, META), allocations: [big] });
    expect(summarize(displaced).issues.map((i) => i.code)).toContain("reference_displaced");
    // another transfer arrives: its capacity is free, the displaced 50 does not occupy anything
    const more = addEvents(displaced, [makeEvent({ id: "later", value: usdc(50), blockNumber: 500 })]);
    const later = getSignedAllocations(more).length === 1 ? more.events.get(keyOf(makeEvent({ id: "later", value: usdc(50), blockNumber: 500 }))) : undefined;
    const r = await addSignedAllocation(more, await signFor(more, B.invoiceKey, must(later), usdc(50)));
    expect(r.ok).toBe(true);
    // but the SAME pair again with another amount is still a conflict, never a quiet replacement
    const conflict = await addSignedAllocation(displaced, await signFor(displaced, B.invoiceKey, E, usdc(10)));
    expect(conflict.ok ? "ok" : conflict.code).toBe("duplicate_pair_conflict");
    // and an exact replay of the displaced one is a no-op
    expect(await addSignedAllocation(displaced, big)).toMatchObject({ ok: true, duplicate: true });
  });
});

describe("the report rule: references recomputed references-first must equal report.references", () => {
  it("every way of misreporting a reference or a displaced signature is named", async () => {
    const base = freshLedger();
    const b = makeBatch(base.cfg.ledger.id, "M", [{ endToEndId: "A", amount: usdc(50) }, { endToEndId: "B", amount: usdc(50) }]);
    const [A, B] = b.instructions as [Instruction, Instruction];
    const E = makeReferencedEvent({ id: "E", value: usdc(50), instruction: A });
    const s = addEvents(importBatch(base, b).state, [E]);
    const good = toReport(s, META);
    expect((await checkReportRules(good)).ok).toBe(true);
    // dropping the reference
    expect(codes(await checkReportRules(tamper.dropReference(good, 0)))).toEqual(["references_mismatch"]);
    // a signature for the referenced event: displaced (and over the event cap), the reference untouched
    const sig = await signFor(s, B.invoiceKey, E, usdc(50));
    const r = await checkReportRules({ ...good, allocations: [sig] });
    expect(codes(r).sort()).toEqual(["event_overallocated", "reference_displaced"]);
    expect(must(r.failures.find((f) => f.code === "reference_displaced"))).toMatchObject({ invoiceKey: A.invoiceKey, eventKey: keyOf(E) });
  });
});

describe("reference_displaced is raised only when a chain reference is a claimant; a plain overflow gets the cap codes", () => {
  async function ledger(invoices: { id: string; amount: bigint }[]) {
    const base = freshLedger();
    const b = makeBatch(base.cfg.ledger.id, "MX", invoices.map((i) => ({ endToEndId: i.id, amount: i.amount })));
    return { s: importBatch(base, b).state, ins: b.instructions };
  }
  /** the issues about displaced allocations (a referenced event with an unallocated remainder also raises overpaid_surplus, which is another matter) */
  const displacedCodes = (v: LedgerView) => v.issues.map((i) => i.code).filter((c) => c !== "overpaid_surplus").sort();
  const isCapIssue = (c: string) => c === "event_overallocated" || c === "invoice_overallocated";
  const conflictsOf = (v: LedgerView) => v.invoices.flatMap((i) => i.allocations.filter((a) => a.conflict !== undefined).map((a) => [a.digest, a.conflict] as const));
  /** two ids whose transactions sort `first` < `second` by hash, so a test can say which signature is canonically earlier */
  const byHash = (a: string, b: string): [string, string] => (makeEvent({ id: a, value: 1n }).txHash < makeEvent({ id: b, value: 1n }).txHash ? [a, b] : [b, a]);

  it("event cap: two signatures on one plain transfer (fixture s2 shape) fail with exactly event_overallocated", async () => {
    const { s, ins } = await ledger([{ id: "A", amount: usdc(50) }, { id: "B", amount: usdc(50) }]);
    const [A, B] = ins as [Instruction, Instruction];
    const plain = makeEvent({ id: "plain", value: usdc(50) });
    const withEv = addEvents(s, [plain]);
    const sA = await signFor(withEv, A.invoiceKey, plain, usdc(50));
    const sB = await signFor(withEv, B.invoiceKey, plain, usdc(50));
    const rep: Report = { ...toReport(withEv, META), allocations: [sA, sB] };
    expect(rep.references).toEqual([]);
    const r = await checkReportRules(rep);
    expect(r.ok).toBe(false);
    expect(codes(r)).toEqual(["event_overallocated"]);
    const v = summarize(fromReport(rep));
    expect(v.issues).toHaveLength(1);
    const issue = must(v.issues[0]);
    expect(issue.code).toBe("event_overallocated");
    expect(issue.eventKey).toBe(keyOf(plain));
    // it names the transfer and what is taken of it, and never a chain reference
    expect(issue.message).toContain("exceeds the event: the transfer is 50000000 and earlier signed allocations already take 50000000 of it, leaving 0. Withdraw it (removeSignedAllocation)");
    expect(issue.message).toContain("signed allocation of 50000000 to invoice");
    expect(issue.message).not.toMatch(/reference/i);
    // the later one (canonical order) is excluded from the totals and marked over_cap
    const loser = sA.invoiceKey < sB.invoiceKey ? sB : sA;
    expect(issue.invoiceKey).toBe(loser.invoiceKey);
    expect(conflictsOf(v)).toEqual([[loser.digest, "over_cap"]]);
    expect(v.events[0]).toMatchObject({ allocated: usdc(50).toString(), remaining: "0" });
    expect(BigInt(v.totals.allocated)).toBe(usdc(50));
    // withdrawing it makes the report valid again
    const healed = removeSignedAllocation(fromReport(rep), loser.digest as Hex32).state;
    expect((await checkReportRules(toReport(healed, META))).failures).toEqual([]);
  });

  it("invoice cap: two signatures, from two plain transfers, into one invoice fail with exactly invoice_overallocated", async () => {
    const { s, ins } = await ledger([{ id: "A", amount: usdc(50) }]);
    const A = must(ins[0]);
    const [i1, i2] = byHash("p1", "p2");
    const e1 = makeEvent({ id: i1, value: usdc(50) });
    const e2 = makeEvent({ id: i2, value: usdc(50) });
    const withEv = addEvents(s, [e1, e2]);
    const s1 = await signFor(withEv, A.invoiceKey, e1, usdc(50));
    const s2 = await signFor(withEv, A.invoiceKey, e2, usdc(50));
    const rep: Report = { ...toReport(withEv, META), allocations: [s2, s1] };
    const r = await checkReportRules(rep);
    expect(r.ok).toBe(false);
    expect(codes(r)).toEqual(["invoice_overallocated"]);
    const v = summarize(fromReport(rep));
    expect(v.issues.map((i) => i.code)).toEqual(["invoice_overallocated"]);
    const issue = must(v.issues[0]);
    expect(issue).toMatchObject({ invoiceKey: A.invoiceKey, eventKey: keyOf(e2) });
    expect(issue.message).toContain("exceeds the invoice: it is for 50000000 and earlier signed allocations already take 50000000 of it, leaving 0. Withdraw it (removeSignedAllocation)");
    expect(issue.message).not.toMatch(/reference/i);
    expect(conflictsOf(v)).toEqual([[s2.digest, "over_cap"]]); // e2 sorts after e1: the later one is the one that does not fit
    expect(inv(v, A.invoiceKey)).toMatchObject({ allocated: usdc(50).toString(), remaining: "0", status: "settled" });
  });

  it("a genuine displacement (a chain reference holds the capacity) is still reference_displaced, and only that issue", async () => {
    const { s, ins } = await ledger([{ id: "A", amount: usdc(50) }, { id: "B", amount: usdc(50) }]);
    const [A, B] = ins as [Instruction, Instruction];
    const E = makeReferencedEvent({ id: "E-A", value: usdc(50), instruction: A });
    const withEv = addEvents(s, [E]);
    const sig = await signFor(withEv, B.invoiceKey, E, usdc(50));
    const rep: Report = { ...toReport(withEv, META), allocations: [sig] };
    const r = await checkReportRules(rep);
    expect([...new Set(codes(r))].sort()).toEqual(["event_overallocated", "reference_displaced"]);
    const v = summarize(fromReport(rep));
    expect(v.issues.map((i) => i.code)).toEqual(["reference_displaced"]);
    expect(must(v.issues[0]).message).toMatch(/chain reference/);
    expect(conflictsOf(v)).toEqual([[sig.digest, "reference_displaced"]]);
  });

  it("BOTH when it would not fit without the references either and a reference also holds the capacity", async () => {
    // B is full after x (plain transfer, canonically first); y then asks B for another 50 out of E2, which a reference holds
    const { s, ins } = await ledger([{ id: "A", amount: usdc(50) }, { id: "B", amount: usdc(50) }]);
    const [A, B] = ins as [Instruction, Instruction];
    const [idPlain, idRef] = byHash("m-plain", "m-ref");
    const E1 = makeEvent({ id: idPlain, value: usdc(50) });
    const E2 = makeReferencedEvent({ id: idRef, value: usdc(50), instruction: A });
    const withEv = addEvents(s, [E1, E2]);
    const x = await signFor(withEv, B.invoiceKey, E1, usdc(50));
    const y = await signFor(withEv, B.invoiceKey, E2, usdc(50));
    const rep: Report = { ...toReport(withEv, META), allocations: [x, y] };
    expect(rep.references).toEqual([expect.objectContaining({ invoiceKey: A.invoiceKey, txHash: E2.txHash, amount: usdc(50).toString() })]);
    const r = await checkReportRules(rep);
    expect(r.ok).toBe(false);
    // y: reference on its event (event cap), x + y over B (invoice cap), and y is displaced by the reference
    expect([...codes(r)].sort()).toEqual(["event_overallocated", "invoice_overallocated", "reference_displaced"]);
    const v = summarize(fromReport(rep));
    expect(v.issues.map((i) => i.code).sort()).toEqual(["invoice_overallocated", "reference_displaced"]);
    const cap = must(v.issues.find((i) => i.code === "invoice_overallocated"));
    expect(cap.message).toContain("exceeds the invoice: it is for 50000000 and earlier signed allocations already take 50000000 of it, leaving 0.");
    expect(cap.message).not.toMatch(/reference/i);
    // the cap issue points at the allocation's own invoice (B); the reference issue at the invoice the reference belongs to (A)
    expect(cap).toMatchObject({ invoiceKey: B.invoiceKey, eventKey: keyOf(E2) });
    const refIssue = must(v.issues.find((i) => i.code === "reference_displaced"));
    expect(refIssue).toMatchObject({ invoiceKey: A.invoiceKey, eventKey: keyOf(E2) });
    expect(refIssue.message).toMatch(/chain reference/);
    // one value per allocation in the view: the one that names a reference
    expect(conflictsOf(v)).toEqual([[y.digest, "reference_displaced"]]);
    expect(inv(v, B.invoiceKey)).toMatchObject({ allocated: usdc(50).toString(), status: "settled" });
  });

  it("a reference on the same event that is not what the allocation lacks does not make it a reference displacement", async () => {
    // E carries A's reference for 20 and has 80 left; y asks 50 of it for B, but B is already full from x: B's own cap, not the reference
    const { s, ins } = await ledger([{ id: "A", amount: usdc(20) }, { id: "B", amount: usdc(50) }]);
    const [A, B] = ins as [Instruction, Instruction];
    const [idPlain, idRef] = byHash("n-plain", "n-ref");
    const P = makeEvent({ id: idPlain, value: usdc(50) });
    const E = makeReferencedEvent({ id: idRef, value: usdc(100), instruction: A });
    const withEv = addEvents(s, [P, E]);
    const x = await signFor(withEv, B.invoiceKey, P, usdc(50));
    const y = await signFor(withEv, B.invoiceKey, E, usdc(50));
    const rep: Report = { ...toReport(withEv, META), allocations: [x, y] };
    expect(rep.references).toEqual([expect.objectContaining({ txHash: E.txHash, amount: usdc(20).toString() })]);
    expect(codes(await checkReportRules(rep))).toEqual(["invoice_overallocated"]);
    const v = summarize(fromReport(rep));
    expect(displacedCodes(v)).toEqual(["invoice_overallocated"]);
    expect(conflictsOf(v)).toEqual([[y.digest, "over_cap"]]);
  });

  it("an allocation that is over a cap on its own, with a reference on the event, is both", async () => {
    const { s, ins } = await ledger([{ id: "A", amount: usdc(40) }, { id: "B", amount: usdc(200) }]);
    const [A, B] = ins as [Instruction, Instruction];
    const E = makeReferencedEvent({ id: "E-big", value: usdc(100), instruction: A });
    const withEv = addEvents(s, [E]);
    const sig = await signFor(withEv, B.invoiceKey, E, usdc(120)); // more than the whole transfer
    const rep: Report = { ...toReport(withEv, META), allocations: [sig] };
    const v = summarize(fromReport(rep));
    expect(displacedCodes(v)).toEqual(["event_overallocated", "reference_displaced"]);
    expect(conflictsOf(v)).toEqual([[sig.digest, "reference_displaced"]]);
    expect([...new Set(codes(await checkReportRules(rep)))].sort()).toEqual(["event_overallocated", "reference_displaced"]);
  });

  it("knock-on: an allocation that fits only because a reference displaced an earlier signature is reference_displaced, never left without a code", async () => {
    // Without the reference on E2, s1 (C <- E2, 10) would take C, so s2 (C <- E, 5) would not fit and s3 (D <- E, 7) would.
    // With it, s1 is displaced, s2 fits and takes 5 of E, so s3 (7) no longer fits: no reference holds E, yet the references
    // are why s3 is displaced. The rule "would have fit without the references" makes it reference_displaced; it must not
    // fall between the two codes (it fits without references, so it is not a cap overflow either).
    const { s, ins } = await ledger([{ id: "X", amount: usdc(6) }, { id: "I1", amount: usdc(10) }, { id: "I2", amount: usdc(10) }]);
    const X = must(ins.find((i) => i.endToEndId === "X"));
    const [C, D] = ins.filter((i) => i.endToEndId !== "X").sort((a, b) => (a.invoiceKey < b.invoiceKey ? -1 : 1)) as [Instruction, Instruction];
    const [idRef, idPlain] = byHash("k-ref", "k-plain"); // E2's transaction sorts before E's, so s1 is canonically before s2 (same invoice C)
    const E2 = makeReferencedEvent({ id: idRef, value: usdc(10), instruction: X });
    const E = makeEvent({ id: idPlain, value: usdc(10) });
    const withEv = addEvents(s, [E2, E]);
    const s1 = await signFor(withEv, C.invoiceKey, E2, usdc(10));
    const s2 = await signFor(withEv, C.invoiceKey, E, usdc(5));
    const s3 = await signFor(withEv, D.invoiceKey, E, usdc(7));
    const rep: Report = { ...toReport(withEv, META), allocations: [s3, s2, s1] };
    expect(rep.references).toEqual([expect.objectContaining({ invoiceKey: X.invoiceKey, txHash: E2.txHash, amount: usdc(6).toString() })]);
    const v = summarize(fromReport(rep));
    // s2 counts; s1 and s3 are displaced, and both by the references
    expect(conflictsOf(v).map(([d, c]) => [d, c]).sort()).toEqual([[s1.digest, "reference_displaced"], [s3.digest, "reference_displaced"]].sort());
    expect(v.issues.filter((i) => i.code === "reference_displaced")).toHaveLength(2);
    expect(inv(v, C.invoiceKey)).toMatchObject({ allocated: usdc(5).toString() });
    expect(inv(v, D.invoiceKey)).toMatchObject({ allocated: "0" });
    // s3 has no cap issue of its own: it fits without the references
    expect(v.issues.some((i) => isCapIssue(i.code) && i.invoiceKey === D.invoiceKey)).toBe(false);
    const r = await checkReportRules(rep);
    expect(codes(r).filter((c) => c === "reference_displaced")).toHaveLength(2);
    // the caps over everything the report claims: E2 (6 + 10), E (5 + 7), C (10 + 5)
    expect(codes(r).filter((c) => c === "event_overallocated")).toHaveLength(2);
    expect(codes(r).filter((c) => c === "invoice_overallocated")).toHaveLength(1);
  });
});
