import { describe, expect, it } from "vitest";
import {
  addEvents, addSignedAllocation, checkReportRules, encodeRefSuffix, fromReport, importBatch, summarize, toReport,
  type Address, type Hex32, type Instruction, type LedgerState, type Report, type SignedAllocation, type TransferEvent,
} from "../src/index.js";
import {
  OUTSIDER, SUPPLIER2, TEST_META, accounts, freshLedger, keyOf, makeBatch, makeEvent, makeReferencedEvent, signFor, usdc,
} from "../src/testkit.js";

/** Deterministic PRNG so a failing sequence can be replayed from its number alone. */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
type Rng = () => number;
const pick = <T>(r: Rng, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)] as T;
const shuffle = <T>(r: Rng, xs: readonly T[]): T[] => {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [a[i], a[j]] = [a[j] as T, a[i] as T];
  }
  return a;
};

// ---- the fixed pool every sequence draws from ----------------------------------------------------------------

const ledgerId = freshLedger().cfg.ledger.id;
const B1 = makeBatch(ledgerId, "R1", [
  { endToEndId: "INV-1", amount: usdc(50) }, { endToEndId: "INV-2", amount: usdc(50) }, { endToEndId: "INV-3", amount: usdc(30), creditor: SUPPLIER2 },
]);
const B2 = makeBatch(ledgerId, "R2", [{ endToEndId: "INV-4", amount: usdc(20) }, { endToEndId: "INV-5", amount: usdc(70), creditor: SUPPLIER2 }]);
/** same MsgId as B1: INV-1 conflicts (different amount), INV-6 is new */
const B1x = makeBatch(ledgerId, "R1", [{ endToEndId: "INV-1", amount: usdc(51) }, { endToEndId: "INV-6", amount: usdc(10) }]);
const BATCHES = [B1, B2, B1x];
const INSTR: Instruction[] = [...B1.instructions, ...B2.instructions, ...B1x.instructions.slice(1)];
const inv = (name: string) => INSTR.find((i) => i.endToEndId === name) as Instruction;

const EVENTS: TransferEvent[] = [
  makeEvent({ id: "P1", value: usdc(50), blockNumber: 100 }),
  makeEvent({ id: "P2", value: usdc(30), to: SUPPLIER2, blockNumber: 101 }),
  makeEvent({ id: "P3", value: usdc(20), blockNumber: 102, logIndex: 1 }),
  makeEvent({ id: "P4", value: usdc(100), blockNumber: 100, logIndex: 3 }),
  makeEvent({ id: "P5", value: usdc(50), from: OUTSIDER, blockNumber: 103 }),
  makeEvent({ id: "P6", value: usdc(70), to: SUPPLIER2, blockNumber: 104 }),
  makeReferencedEvent({ id: "R1", value: usdc(25), instruction: inv("INV-1"), blockNumber: 105 }),
  makeReferencedEvent({ id: "R2", value: usdc(40), instruction: inv("INV-1"), blockNumber: 99 }),
  makeReferencedEvent({ id: "R3", value: usdc(80), instruction: inv("INV-5"), blockNumber: 106 }),
  makeReferencedEvent({ id: "R4", value: usdc(10), instruction: inv("INV-3"), blockNumber: 107 }),
  makeReferencedEvent({ id: "R5", value: usdc(50), instruction: inv("INV-1"), from: OUTSIDER, blockNumber: 108 }),
  makeEvent({ id: "R6", value: usdc(15), refSuffix: encodeRefSuffix(("0x" + "66".repeat(16)) as Hex32), blockNumber: 109 }),
  makeReferencedEvent({ id: "R7", value: usdc(30), instruction: inv("INV-4"), blockNumber: 110 }),
];
const AMOUNTS = [0n, 1n, usdc(5), usdc(10), usdc(20), usdc(25), usdc(30), usdc(40), usdc(50), usdc(70)];

const sigCache = new Map<string, Promise<SignedAllocation>>();
function sign(state: LedgerState, i: Instruction, e: TransferEvent, amount: bigint, who: "treasury" | "outsider"): Promise<SignedAllocation> {
  const k = `${i.invoiceKey}|${keyOf(e)}|${amount}|${who}`;
  let p = sigCache.get(k);
  if (!p) {
    p = signFor(state, i.invoiceKey, e, amount, { instructionHash: i.instructionHash, signer: who === "treasury" ? accounts.treasury : accounts.outsider });
    sigCache.set(k, p);
  }
  return p;
}

// ---- independent oracles (deliberately NOT the engine's code) -------------------------------------------------

type Ref = { invoiceKey: string; txHash: string; logIndex: number; amount: string };

/** Reference derivation re-implemented from SPEC §3 / §6.2 straight off the disclosed report. */
function oracleReferences(r: Report): Ref[] {
  const payers = new Set(r.ledger.payers);
  const instr = r.batches.flatMap((b) => b.instructions);
  const invRem = new Map<string, bigint>(instr.map((i) => [i.invoiceKey, BigInt(i.amount)]));
  const evRem = new Map<string, bigint>(r.events.map((e) => [keyOf(e), BigInt(e.value)]));
  for (const a of r.allocations) {
    invRem.set(a.invoiceKey, (invRem.get(a.invoiceKey) ?? 0n) - BigInt(a.amount));
    evRem.set(keyOf(a), (evRem.get(keyOf(a)) ?? 0n) - BigInt(a.amount));
  }
  const out: Ref[] = [];
  const ordered = [...r.events].sort((a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex || (a.txHash < b.txHash ? -1 : a.txHash > b.txHash ? 1 : 0));
  for (const e of ordered) {
    const s = e.refSuffix;
    if (!s || s.length !== 42 || !s.startsWith("0x52574654")) continue;
    if (!payers.has(e.from)) continue;
    const uetr = "0x" + s.slice(10);
    const hits = instr.filter((i) => i.uetr === uetr && i.creditorWallet === e.to);
    if (hits.length !== 1) continue;
    const target = hits[0] as Instruction;
    const a = [evRem.get(keyOf(e)) ?? 0n, invRem.get(target.invoiceKey) ?? 0n].reduce((x, y) => (x < y ? x : y));
    if (a <= 0n) continue;
    invRem.set(target.invoiceKey, (invRem.get(target.invoiceKey) ?? 0n) - a);
    evRem.set(keyOf(e), (evRem.get(keyOf(e)) ?? 0n) - a);
    out.push({ invoiceKey: target.invoiceKey, txHash: e.txHash, logIndex: e.logIndex, amount: a.toString() });
  }
  return out.sort((a, b) => (a.invoiceKey < b.invoiceKey ? -1 : a.invoiceKey > b.invoiceKey ? 1 : a.txHash < b.txHash ? -1 : a.txHash > b.txHash ? 1 : a.logIndex - b.logIndex));
}

const stats: Record<string, number> = {};
const bump = (k: string) => void (stats[k] = (stats[k] ?? 0) + 1);

async function assertInvariants(state: LedgerState, rng: Rng, where: string) {
  const rep = toReport(state, TEST_META);
  const view = summarize(state);

  // 1. caps, summed straight from the report arrays
  const evTotals = new Map<string, bigint>();
  const invTotals = new Map<string, bigint>();
  for (const a of [...rep.references, ...rep.allocations]) {
    evTotals.set(keyOf(a), (evTotals.get(keyOf(a)) ?? 0n) + BigInt(a.amount));
    invTotals.set(a.invoiceKey, (invTotals.get(a.invoiceKey) ?? 0n) + BigInt(a.amount));
  }
  for (const e of rep.events) expect(evTotals.get(keyOf(e)) ?? 0n, `${where}: event cap ${keyOf(e)}`).toBeLessThanOrEqual(BigInt(e.value));
  for (const i of rep.batches.flatMap((b) => b.instructions)) expect(invTotals.get(i.invoiceKey) ?? 0n, `${where}: invoice cap ${i.endToEndId}`).toBeLessThanOrEqual(BigInt(i.amount));
  // allocations only ever point at things the report contains
  const eventKeys = new Set(rep.events.map(keyOf));
  const invoiceKeys = new Set(rep.batches.flatMap((b) => b.instructions.map((i) => i.invoiceKey)));
  for (const a of [...rep.references, ...rep.allocations]) {
    expect(eventKeys.has(keyOf(a)), `${where}: allocation to unknown event`).toBe(true);
    expect(invoiceKeys.has(a.invoiceKey), `${where}: allocation to unknown invoice`).toBe(true);
  }
  // 2. at most one signed allocation per (invoice, event) pair
  const pairs = rep.allocations.map((a) => `${a.invoiceKey}|${keyOf(a)}`);
  expect(new Set(pairs).size, `${where}: pair uniqueness`).toBe(pairs.length);
  // 3. references equal the independent derivation
  expect(rep.references, `${where}: references vs oracle`).toEqual(oracleReferences(rep));
  if (rep.references.length > 0) bump("sequences-with-references");

  // 4. the read model is arithmetically and logically consistent
  for (const e of view.events) {
    expect(BigInt(e.allocated) + BigInt(e.remaining), `${where}: event arithmetic`).toBe(BigInt(e.value));
    expect(e.status).toBe(BigInt(e.allocated) >= BigInt(e.value) ? "fully_allocated" : BigInt(e.allocated) > 0n ? "partially_allocated" : "unallocated");
    expect(e.ambiguous, `${where}: ambiguous flag`).toBe(BigInt(e.allocated) === 0n && e.candidateInvoices.length >= 2);
    if (BigInt(e.remaining) === 0n) expect(e.candidateInvoices).toEqual([]);
  }
  for (const i of view.invoices) {
    expect(BigInt(i.allocated) + BigInt(i.remaining), `${where}: invoice arithmetic`).toBe(BigInt(i.amount));
    const settled = BigInt(i.allocated) === BigInt(i.amount);
    expect(i.status, `${where}: status of ${i.endToEndId}`).toBe(
      settled ? "settled" : BigInt(i.allocated) > 0n ? "partial" : i.candidateEvents.length > 0 ? "unresolved" : "outstanding",
    );
    expect(i.allocations.reduce((t, a) => t + BigInt(a.amount), 0n)).toBe(BigInt(i.allocated));
    for (const a of i.allocations) expect(a.label).toBe(a.kind === "chain-reference" ? "CHAIN" : "SIGNER");
    if (settled) expect(i.candidateEvents).toEqual([]);
    // candidate relation is symmetric
    for (const e of view.events) {
      expect(i.candidateEvents.includes(e.eventKey), `${where}: candidate symmetry ${i.endToEndId}/${e.eventKey}`).toBe(e.candidateInvoices.includes(i.invoiceKey));
    }
  }
  const t = view.totals;
  expect(BigInt(t.due) - BigInt(t.allocated)).toBe(BigInt(t.outstanding));
  expect(BigInt(t.transferred) - BigInt(t.allocated)).toBe(BigInt(t.unallocatedOnChain));
  // the only issue a state built by the engine can carry is a surplus on a referenced event
  for (const issue of view.issues) {
    expect(issue.code, `${where}: unexpected issue ${issue.message}`).toBe("overpaid_surplus");
    bump("overpaid_surplus-seen");
  }

  // 5. serialisation round trip, and independence from array order
  const viaJson = JSON.parse(JSON.stringify(rep)) as Report;
  expect(viaJson, `${where}: json identity`).toEqual(rep);
  const back = fromReport(viaJson);
  expect(summarize(back), `${where}: summarize round trip`).toEqual(view);
  expect(toReport(back, TEST_META), `${where}: report round trip`).toEqual(rep);
  const scrambled: Report = {
    ...rep,
    batches: shuffle(rng, rep.batches).map((b) => ({ ...b, instructions: shuffle(rng, b.instructions) })),
    events: shuffle(rng, rep.events),
    references: shuffle(rng, rep.references),
    allocations: shuffle(rng, rep.allocations),
  };
  expect(toReport(fromReport(scrambled), TEST_META), `${where}: order independence`).toEqual(rep);

  // 6. the rule check accepts everything the engine itself produced
  const res = await checkReportRules(rep);
  expect(res.failures, `${where}: checkReportRules`).toEqual([]);
}

async function runSequence(seq: number) {
  const rng = mulberry32(0xc0ffee + seq);
  let state = freshLedger();
  const accepted: SignedAllocation[] = [];
  // most sequences start with some evidence in the ledger, so signing has real targets; a minority start empty
  if (rng() < 0.85) {
    state = importBatch(state, pick(rng, [B1, B2, B1])).state;
    state = addEvents(state, shuffle(rng, EVENTS).slice(0, 3 + Math.floor(rng() * 4)));
  }
  const ops = 6 + Math.floor(rng() * 10);
  for (let step = 0; step < ops; step++) {
    const where = `seq ${seq} step ${step}`;
    const roll = rng();
    const before = state;
    if (roll < 0.2) {
      const batch = pick(rng, BATCHES);
      const r = importBatch(state, batch);
      state = r.state;
      bump("import");
      if (r.added.length) bump("import-added");
      if (r.conflicts.length) bump("instruction_conflict");
      if (r.ignored.length) bump("import-ignored");
      if (r.added.length === 0) expect(r.state, `${where}: no-op import returns the same state`).toBe(before);
      // idempotence: importing again never changes anything
      const again = importBatch(state, batch);
      expect(again.added, where).toEqual([]);
      expect(again.state, where).toBe(state);
    } else if (roll < 0.45) {
      const picked = shuffle(rng, EVENTS).slice(0, 1 + Math.floor(rng() * 3));
      state = addEvents(state, picked);
      expect(addEvents(state, picked), `${where}: addEvents idempotent`).toBe(state);
      bump("events");
    } else if (roll < 0.9) {
      // mostly aim at things the ledger knows, and at events that really paid that invoice's creditor; sometimes aim anywhere
      const knownInstr = INSTR.filter((n) => state.instructions.has(n.invoiceKey));
      const knownEvents = EVENTS.filter((n) => state.events.has(keyOf(n)));
      const i = knownInstr.length > 0 && rng() < 0.92 ? pick(rng, knownInstr) : pick(rng, INSTR);
      const matching = knownEvents.filter((n) => n.to === i.creditorWallet && n.from === i.debtorWallet);
      const e = matching.length > 0 && rng() < 0.75 ? pick(rng, matching) : knownEvents.length > 0 && rng() < 0.9 ? pick(rng, knownEvents) : pick(rng, EVENTS);
      const amount = rng() < 0.04 ? 0n : pick(rng, AMOUNTS.slice(1));
      const who = rng() < 0.93 ? "treasury" : "outsider";
      const a = await sign(state, i, e, amount, who);
      const r = await addSignedAllocation(state, a);
      if (r.ok) {
        bump(r.duplicate ? "duplicate" : "accepted");
        if (r.duplicate) expect(r.state, `${where}: duplicate keeps the same state`).toBe(before);
        else accepted.push(a);
        state = r.state;
      } else {
        bump(r.code);
        expect(state, `${where}: a rejection leaves the state untouched`).toBe(before);
      }
    } else if (accepted.length > 0) {
      const a = pick(rng, accepted);
      const r = await addSignedAllocation(state, { ...a });
      bump("replay");
      expect(r, `${where}: replay`).toMatchObject({ ok: true, duplicate: true });
      expect((r as { state: LedgerState }).state).toBe(state);
    }
    // evidence only ever accumulates
    const grow = (s: LedgerState) => [s.instructions.size, s.events.size, s.signed.length];
    grow(state).forEach((n, k) => expect(n, `${where}: monotonic`).toBeGreaterThanOrEqual(grow(before)[k] as number));
    await assertInvariants(state, rng, where);
  }
}

describe("randomized engine invariants (seeded, replayable by sequence number)", () => {
  const SEQUENCES = 600;

  it(`holds the accounting invariants over ${SEQUENCES} random op sequences`, async () => {
    for (let seq = 0; seq < SEQUENCES; seq++) await runSequence(seq);

    if (process.env.RW_STATS) console.log("random-walk coverage", JSON.stringify(stats));
    // the walk must actually have exercised every path, otherwise passing proves little
    for (const k of [
      "import-added", "import-ignored", "instruction_conflict", "events", "accepted", "duplicate", "replay", "duplicate_pair_conflict", "event_overallocated",
      "invoice_overallocated", "unauthorized_signer", "counterparty_mismatch", "unknown_event", "unknown_invoice", "zero_amount", "sequences-with-references", "overpaid_surplus-seen",
    ]) {
      expect(stats[k] ?? 0, `coverage: ${k} (${JSON.stringify(stats)})`).toBeGreaterThan(0);
    }
    expect(stats.accepted ?? 0).toBeGreaterThan(200);
  }, 300_000);

  it("is reproducible: the same sequence number yields the same final report", async () => {
    const final = async (seq: number) => {
      const rng = mulberry32(0xc0ffee + seq);
      let state = freshLedger();
      for (let n = 0; n < 8; n++) {
        state = importBatch(state, pick(rng, BATCHES)).state;
        state = addEvents(state, shuffle(rng, EVENTS).slice(0, 3));
        const r = await addSignedAllocation(state, await sign(state, pick(rng, INSTR), pick(rng, EVENTS), pick(rng, AMOUNTS), "treasury"));
        if (r.ok) state = r.state;
      }
      return toReport(state, TEST_META);
    };
    expect(await final(7)).toEqual(await final(7));
    expect(await final(7)).not.toEqual(await final(8));
  });
});

// keep the Address import used even if a pool entry changes
export type _Unused = Address;
