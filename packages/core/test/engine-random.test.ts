import { describe, expect, it } from "vitest";
import {
  addEvents, addSignedAllocation, checkReportRules, encodeRefSuffix, fromReport, getSignedAllocations, importBatch, removeSignedAllocation, summarize, toReport,
  type Address, type Hex32, type Instruction, type LedgerState, type LedgerView, type Report, type SignedAllocation, type TransferEvent,
} from "../src/index.js";
import {
  OUTSIDER, SUPPLIER2, TEST_META, TEST_VERIFIER, OTHER_VERIFIER, accounts, freshLedger, keyOf, makeBatch, makeEvent, makeReferencedEvent, signFor, usdc,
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
/** a decoy that re-uses INV-1's UETR under another MsgId (REVIEW R4): whichever is imported second is refused as duplicate_uetr */
const B3 = makeBatch(ledgerId, "R3", [{ endToEndId: "DECOY", amount: usdc(1), uetr: B1.instructions[0]!.uetr }]);
const BATCHES = [B1, B2, B1x, B3];
const INSTR: Instruction[] = [...B1.instructions, ...B2.instructions, ...B1x.instructions.slice(1), ...B3.instructions];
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

type Ref = { invoiceKey: string; txHash: Hex32; logIndex: number; amount: string };

interface Oracle {
  refs: Ref[];
  /** digests of the signed allocations that fit beside the references (SPEC §6.2) */
  applied: Set<string>;
  /** digests of the signed allocations that do not fit: displaced */
  displaced: Set<string>;
  /** displaced AND a chain reference is a claimant: it fits when the references are removed, or a reference holds capacity where it is short */
  byRef: Set<string>;
  /** displaced AND it does not fit even when the references are removed (signed against signed, or against the invoice) */
  overCap: Set<string>;
  /** the cap issues the list must carry for the overCap ones, as "code|invoiceKey|eventKey": one per dimension that is short in the reference-free run, on the allocation's OWN invoice */
  capIssues: string[];
  /** the cap failures checkReportRules must give: one per event / invoice whose references + ALL signed allocations exceed it */
  capFailureCodes: string[];
  evUsed: Map<string, bigint>;
  invUsed: Map<string, bigint>;
}

const cmpStr = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * SPEC §6.2 re-implemented straight off the disclosed report arrays (nothing imported from the engine):
 *   1. chain references FIRST, ignoring every signed allocation, events in (blockNumber, logIndex, txHash) order,
 *      each allocating min(event remaining, invoice remaining);
 *   2. then signed allocations in (invoiceKey, txHash, logIndex) order; one that does not fit what is left of its
 *      event AND its invoice is displaced and consumes nothing;
 *   3. the same signed allocations once more WITHOUT any reference (each one that fits holds capacity): a displaced
 *      allocation that fits there was displaced by the references; one that does not is over a cap on its own. A
 *      reference that holds capacity where the allocation is short is a claimant too (so both can be true).
 */
function oracle(r: Report): Oracle {
  const payers = new Set(r.ledger.payers);
  const instr = r.batches.flatMap((b) => b.instructions);
  const invRem = new Map<string, bigint>(instr.map((i) => [i.invoiceKey, BigInt(i.amount)]));
  const evRem = new Map<string, bigint>(r.events.map((e) => [keyOf(e), BigInt(e.value)]));
  const evCap = new Map(evRem);
  const invCap = new Map(invRem);
  const refs: Ref[] = [];
  const ordered = [...r.events].sort((a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex || cmpStr(a.txHash, b.txHash));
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
    refs.push({ invoiceKey: target.invoiceKey, txHash: e.txHash, logIndex: e.logIndex, amount: a.toString() });
  }
  refs.sort((a, b) => cmpStr(a.invoiceKey, b.invoiceKey) || cmpStr(a.txHash, b.txHash) || a.logIndex - b.logIndex);

  const refEvHeld = new Map<string, bigint>();
  const refInvHeld = new Map<string, bigint>();
  for (const f of refs) {
    refEvHeld.set(keyOf(f), (refEvHeld.get(keyOf(f)) ?? 0n) + BigInt(f.amount));
    refInvHeld.set(f.invoiceKey, (refInvHeld.get(f.invoiceKey) ?? 0n) + BigInt(f.amount));
  }
  const soloEv = new Map<string, bigint>();
  const soloInv = new Map<string, bigint>();
  const applied = new Set<string>();
  const displaced = new Set<string>();
  const byRef = new Set<string>();
  const overCap = new Set<string>();
  const capIssues: string[] = [];
  const signed = [...r.allocations].sort((a, b) => cmpStr(a.invoiceKey, b.invoiceKey) || cmpStr(a.txHash, b.txHash) || a.logIndex - b.logIndex || cmpStr(a.digest, b.digest));
  for (const a of signed) {
    const amount = BigInt(a.amount);
    const ek = keyOf(a);
    if (!evCap.has(ek) || !invCap.has(a.invoiceKey)) continue; // unknown event or invoice: holds nothing in either run
    const soloEvLeft = (evCap.get(ek) as bigint) - (soloEv.get(ek) ?? 0n);
    const soloInvLeft = (invCap.get(a.invoiceKey) as bigint) - (soloInv.get(a.invoiceKey) ?? 0n);
    const fitsSolo = amount <= soloEvLeft && amount <= soloInvLeft;
    if (fitsSolo) {
      soloEv.set(ek, (soloEv.get(ek) ?? 0n) + amount);
      soloInv.set(a.invoiceKey, (soloInv.get(a.invoiceKey) ?? 0n) + amount);
    }
    const evShort = amount > (evRem.get(ek) ?? 0n);
    const invShort = amount > (invRem.get(a.invoiceKey) ?? 0n);
    if (!evShort && !invShort) {
      evRem.set(ek, (evRem.get(ek) ?? 0n) - amount);
      invRem.set(a.invoiceKey, (invRem.get(a.invoiceKey) ?? 0n) - amount);
      applied.add(a.digest);
      continue;
    }
    displaced.add(a.digest);
    if (fitsSolo || (evShort && (refEvHeld.get(ek) ?? 0n) > 0n) || (invShort && (refInvHeld.get(a.invoiceKey) ?? 0n) > 0n)) byRef.add(a.digest);
    if (!fitsSolo) {
      overCap.add(a.digest);
      if (amount > soloEvLeft) capIssues.push(`event_overallocated|${a.invoiceKey}|${ek}`);
      if (amount > soloInvLeft) capIssues.push(`invoice_overallocated|${a.invoiceKey}|${ek}`);
    }
  }
  const capFailureCodes: string[] = [];
  const evTot = new Map<string, bigint>();
  const invTot = new Map<string, bigint>();
  for (const x of [...refs, ...r.allocations]) {
    if (evCap.has(keyOf(x))) evTot.set(keyOf(x), (evTot.get(keyOf(x)) ?? 0n) + BigInt(x.amount));
    if (invCap.has(x.invoiceKey)) invTot.set(x.invoiceKey, (invTot.get(x.invoiceKey) ?? 0n) + BigInt(x.amount));
  }
  for (const [k, t] of evTot) if (t > (evCap.get(k) as bigint)) capFailureCodes.push("event_overallocated");
  for (const [k, t] of invTot) if (t > (invCap.get(k) as bigint)) capFailureCodes.push("invoice_overallocated");
  const evUsed = new Map<string, bigint>(r.events.map((e) => [keyOf(e), BigInt(e.value) - (evRem.get(keyOf(e)) ?? 0n)]));
  const invUsed = new Map<string, bigint>(instr.map((i) => [i.invoiceKey, BigInt(i.amount) - (invRem.get(i.invoiceKey) ?? 0n)]));
  return { refs, applied, displaced, byRef, overCap, capIssues, capFailureCodes, evUsed, invUsed };
}

const stats: Record<string, number> = {};
const bump = (k: string) => void (stats[k] = (stats[k] ?? 0) + 1);
const CAP_CODES = new Set(["reference_displaced", "event_overallocated", "invoice_overallocated"]);
const isCap = (c: string) => c === "event_overallocated" || c === "invoice_overallocated";

/**
 * What the view, its issues and the rule check say about displaced allocations must match the independent oracle:
 * `reference_displaced` (conflict, issue, failure) exactly for the ones a chain reference claims, `over_cap` plus the
 * cap codes for a pure overflow (no word about references in its message), both when both are true.
 */
function assertClassification(view: LedgerView, res: { ok: boolean; failures: { code: string; message: string }[] } | null, o: Oracle, where: string) {
  const conflicts = new Map<string, string>(
    view.invoices.flatMap((i) => i.allocations.filter((a) => a.conflict !== undefined).map((a) => [a.digest as string, a.conflict as string] as const)),
  );
  expect(new Set(conflicts.keys()), `${where}: displaced in the view vs oracle`).toEqual(o.displaced);
  for (const [d, c] of conflicts) expect(c, `${where}: conflict of ${d}`).toBe(o.byRef.has(d) ? "reference_displaced" : "over_cap");
  expect(view.issues.filter((x) => x.code === "reference_displaced").length, `${where}: one reference_displaced issue per reference-claimed allocation`).toBe(o.byRef.size);
  const capIssues = view.issues.filter((x) => isCap(x.code));
  expect(capIssues.map((x) => `${x.code}|${x.invoiceKey}|${x.eventKey}`).sort(), `${where}: cap issues vs oracle`).toEqual([...o.capIssues].sort());
  for (const c of capIssues) expect(c.message, `${where}: a cap issue never mentions references`).not.toMatch(/reference/i);
  if (o.byRef.size > 0) bump("displaced-by-reference");
  if (o.overCap.size > 0) bump("displaced-over-cap");
  if ([...o.byRef].some((d) => o.overCap.has(d))) bump("displaced-both");
  if ([...o.byRef].some((d) => !o.overCap.has(d))) bump("displaced-reference-only");
  if ([...o.overCap].some((d) => !o.byRef.has(d))) bump("displaced-over-cap-only");
  if (!res) return;
  expect(res.failures.filter((f) => f.code === "reference_displaced").length, `${where}: reference_displaced failures`).toBe(o.byRef.size);
  expect(res.failures.map((f) => f.code).filter(isCap).sort(), `${where}: cap failures vs oracle`).toEqual([...o.capFailureCodes].sort());
  for (const f of res.failures) expect(CAP_CODES.has(f.code), `${where}: unexpected failure ${f.code}: ${f.message}`).toBe(true);
}

async function assertInvariants(state: LedgerState, rng: Rng, where: string) {
  const rep = toReport(state, TEST_META);
  const view = summarize(state);
  const o = oracle(rep);

  // 1. THE VIEW NEVER EXCEEDS A CAP, in any state (displaced allocations are shown but counted nowhere)
  for (const e of view.events) expect(BigInt(e.allocated), `${where}: view event cap ${e.eventKey}`).toBeLessThanOrEqual(BigInt(e.value));
  for (const i of view.invoices) expect(BigInt(i.allocated), `${where}: view invoice cap ${i.endToEndId}`).toBeLessThanOrEqual(BigInt(i.amount));
  const t = view.totals;
  expect(BigInt(t.allocated)).toBeLessThanOrEqual(BigInt(t.due));
  expect(BigInt(t.allocated)).toBeLessThanOrEqual(BigInt(t.transferred));

  // 2. allocations only ever point at things the report contains; at most one signed allocation per pair
  const eventKeys = new Set(rep.events.map(keyOf));
  const invoiceKeys = new Set(rep.batches.flatMap((b) => b.instructions.map((i) => i.invoiceKey)));
  for (const a of [...rep.references, ...rep.allocations]) {
    expect(eventKeys.has(keyOf(a)), `${where}: allocation to unknown event`).toBe(true);
    expect(invoiceKeys.has(a.invoiceKey), `${where}: allocation to unknown invoice`).toBe(true);
  }
  const pairs = rep.allocations.map((a) => `${a.invoiceKey}|${keyOf(a)}`);
  expect(new Set(pairs).size, `${where}: pair uniqueness`).toBe(pairs.length);

  // 3. the engine agrees with the independent oracle: references, what counts, what is displaced, every total
  expect(rep.references, `${where}: references vs oracle`).toEqual(o.refs);
  if (rep.references.length > 0) bump("sequences-with-references");
  const shownApplied = new Set(view.invoices.flatMap((i) => i.allocations.filter((a) => a.kind === "treasury-decision" && a.conflict === undefined).map((a) => a.digest as string)));
  expect(shownApplied, `${where}: counted signed allocations vs oracle`).toEqual(o.applied);
  for (const e of view.events) expect(BigInt(e.allocated), `${where}: event allocated vs oracle`).toBe(o.evUsed.get(e.eventKey) ?? 0n);
  for (const i of view.invoices) expect(BigInt(i.allocated), `${where}: invoice allocated vs oracle`).toBe(o.invUsed.get(i.invoiceKey) ?? 0n);
  if (o.displaced.size > 0) bump("displaced-seen");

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
    // the counted allocations add up to `allocated`; displaced ones are listed but not counted
    expect(i.allocations.filter((a) => a.conflict === undefined).reduce((n, a) => n + BigInt(a.amount), 0n)).toBe(BigInt(i.allocated));
    for (const a of i.allocations) expect(a.label).toBe(a.kind === "chain-reference" ? "CHAIN" : "SIGNER");
    if (settled) expect(i.candidateEvents).toEqual([]);
    for (const e of view.events) {
      expect(i.candidateEvents.includes(e.eventKey), `${where}: candidate symmetry ${i.endToEndId}/${e.eventKey}`).toBe(e.candidateInvoices.includes(i.invoiceKey));
    }
  }
  expect(BigInt(t.due) - BigInt(t.allocated)).toBe(BigInt(t.outstanding));
  expect(BigInt(t.transferred) - BigInt(t.allocated)).toBe(BigInt(t.unallocatedOnChain));
  // the only issues an engine-built state can carry: a surplus on a referenced event, and the displaced allocations' codes
  for (const issue of view.issues) {
    expect(["overpaid_surplus", "reference_displaced", "event_overallocated", "invoice_overallocated"], `${where}: unexpected issue ${issue.message}`).toContain(issue.code);
    if (issue.code === "overpaid_surplus") bump("overpaid_surplus-seen");
    if (issue.code !== "overpaid_surplus") {
      expect(issue.invoiceKey && issue.eventKey).toBeTruthy();
      expect(invoiceKeys.has(issue.invoiceKey as Hex32)).toBe(true);
    }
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

  // 6. checkReportRules: ok <=> nothing displaced (and no other failure); a displaced allocation is the ONLY thing wrong
  const res = await checkReportRules(rep);
  assertClassification(view, res, o, where);
  if (o.displaced.size === 0) {
    expect(res.failures, `${where}: checkReportRules`).toEqual([]);
    expect(res.ok).toBe(true);
  } else {
    expect(res.ok, `${where}: a displaced allocation makes the report invalid`).toBe(false);
    bump("invalid-report-seen");
    // withdrawing exactly the displaced allocations makes it valid again and leaves everything that counted untouched
    let healed = state;
    for (const d of o.displaced) healed = removeSignedAllocation(healed, d as Hex32).state;
    const hr = toReport(healed, TEST_META);
    expect((await checkReportRules(hr)).failures, `${where}: healed`).toEqual([]);
    expect(hr.references).toEqual(rep.references);
    expect(summarize(healed).invoices.map((i) => i.allocated)).toEqual(view.invoices.map((i) => i.allocated));
    bump("healed");
  }
  // the pinned registry is the engine's input, never something it knows: only a different one is `wrong_verifier`
  expect((await checkReportRules(rep, { expectedVerifier: rep.verifier })).failures).toEqual(res.failures);
  if (rng() < 0.1) expect((await checkReportRules(rep, { expectedVerifier: OTHER_VERIFIER })).failures.map((f) => f.code)).toContain("wrong_verifier");
  void TEST_VERIFIER;
}

/**
 * A hand-built report (only fromReport / checkReportRules can reach one: entry refuses an overflow) = an engine-built
 * state plus extra signatures that may overflow an event or an invoice on their own. Same oracle, same classification.
 */
async function assertHandBuilt(state: LedgerState, rng: Rng, where: string) {
  // only the version of an instruction that the ledger actually holds (INV-1 exists in two versions)
  const knownInstr = INSTR.filter((n) => state.instructions.get(n.invoiceKey)?.instructionHash === n.instructionHash);
  const knownEvents = EVENTS.filter((n) => state.events.has(keyOf(n)));
  if (knownInstr.length === 0 || knownEvents.length === 0) return;
  const rep = toReport(state, TEST_META);
  const taken = new Set(rep.allocations.map((a) => `${a.invoiceKey}|${keyOf(a)}`));
  const extras: SignedAllocation[] = [];
  for (let n = 1 + Math.floor(rng() * 3); n > 0; n--) {
    const i = pick(rng, knownInstr);
    const matching = knownEvents.filter((e) => e.to === i.creditorWallet && e.from === i.debtorWallet);
    if (matching.length === 0) continue;
    const e = pick(rng, matching);
    const pair = `${i.invoiceKey}|${keyOf(e)}`;
    if (taken.has(pair)) continue;
    taken.add(pair);
    extras.push(await sign(state, i, e, pick(rng, [...AMOUNTS.slice(1), usdc(100), usdc(150)]), "treasury"));
  }
  if (extras.length === 0) return;
  bump("hand-built");
  const rep2: Report = { ...rep, allocations: [...rep.allocations, ...extras] };
  const o = oracle(rep2);
  expect(rep2.references, `${where}: references ignore signatures`).toEqual(o.refs);
  const view = summarize(fromReport(rep2));
  for (const e of view.events) expect(BigInt(e.allocated), `${where}: hand-built event cap`).toBeLessThanOrEqual(BigInt(e.value));
  for (const i of view.invoices) expect(BigInt(i.allocated), `${where}: hand-built invoice cap`).toBeLessThanOrEqual(BigInt(i.amount));
  const res = await checkReportRules(rep2);
  assertClassification(view, res, o, `${where} (hand-built)`);
  expect(res.ok, `${where}: hand-built validity`).toBe(o.displaced.size === 0);
}

async function runSequence(seq: number) {
  const rng = mulberry32(0xc0ffee + seq);
  let state = freshLedger();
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
    let removal = false;
    if (roll < 0.2) {
      const batch = pick(rng, BATCHES);
      const r = importBatch(state, batch);
      state = r.state;
      bump("import");
      if (r.added.length) bump("import-added");
      for (const c of r.conflicts) bump(c.code);
      if (r.ignored.length) bump("import-ignored");
      if (r.added.length === 0) expect(r.state, `${where}: no-op import returns the same state`).toBe(before);
      // a conflicting instruction is never applied, whatever it conflicts on
      for (const c of r.conflicts) expect(r.added.includes(c.invoiceKey), `${where}: conflict ${c.code} is not applied`).toBe(false);
      // a UETR never belongs to two invoices of one ledger
      const uetrs = [...state.instructions.values()].map((i) => i.uetr);
      expect(new Set(uetrs).size, `${where}: unique UETR per ledger`).toBe(uetrs.length);
      // idempotence: importing again never changes anything
      const again = importBatch(state, batch);
      expect(again.added, where).toEqual([]);
      expect(again.state, where).toBe(state);
    } else if (roll < 0.45) {
      const picked = shuffle(rng, EVENTS).slice(0, 1 + Math.floor(rng() * 3));
      state = addEvents(state, picked);
      expect(addEvents(state, picked), `${where}: addEvents idempotent`).toBe(state);
      bump("events");
    } else if (roll < 0.86) {
      // mostly aim at things the ledger knows, and at events that really paid that invoice's creditor; sometimes aim anywhere
      const knownInstr = INSTR.filter((n) => state.instructions.has(n.invoiceKey));
      const knownEvents = EVENTS.filter((n) => state.events.has(keyOf(n)));
      const i = knownInstr.length > 0 && rng() < 0.92 ? pick(rng, knownInstr) : pick(rng, INSTR);
      const matching = knownEvents.filter((n) => n.to === i.creditorWallet && n.from === i.debtorWallet);
      const e = matching.length > 0 && rng() < 0.75 ? pick(rng, matching) : knownEvents.length > 0 && rng() < 0.9 ? pick(rng, knownEvents) : pick(rng, EVENTS);
      const amount = rng() < 0.04 ? 0n : pick(rng, AMOUNTS.slice(1));
      const who = rng() < 0.93 ? "treasury" : "outsider";
      const a = await sign(state, i, e, amount, who);
      const pre = oracle(toReport(state, TEST_META));
      const evLeft = BigInt(e.value) - (pre.evUsed.get(keyOf(e)) ?? 0n);
      const invLeft = BigInt(i.amount) - (pre.invUsed.get(i.invoiceKey) ?? 0n);
      const r = await addSignedAllocation(state, a);
      if (r.ok) {
        bump(r.duplicate ? "duplicate" : "accepted");
        if (r.duplicate) expect(r.state, `${where}: duplicate keeps the same state`).toBe(before);
        else {
          // accepted at entry <=> it fits beside the references and the allocations that count, and it never displaces anything else
          expect(amount <= evLeft && amount <= invLeft, `${where}: accepted allocation fits`).toBe(true);
          expect(oracle(toReport(r.state, TEST_META)).displaced, `${where}: accepting changes nobody else's standing`).toEqual(pre.displaced);
        }
        state = r.state;
      } else {
        bump(r.code);
        if (r.code === "event_overallocated") expect(amount > evLeft, `${where}: event cap refusal is justified`).toBe(true);
        if (r.code === "invoice_overallocated") expect(amount <= evLeft && amount > invLeft, `${where}: invoice cap refusal is justified`).toBe(true);
        expect(state, `${where}: a rejection leaves the state untouched`).toBe(before);
      }
    } else if (roll < 0.92) {
      // withdraw an allocation (or try to withdraw one that is not there), sometimes with the digest in upper case
      const present = getSignedAllocations(state);
      const target = present.length > 0 && rng() < 0.85 ? (pick(rng, present).digest as string) : "0x" + "ab".repeat(32);
      const spelled = (rng() < 0.3 ? target.toUpperCase().replace("0X", "0x") : target) as Hex32;
      const r = removeSignedAllocation(state, spelled);
      if (r.removed) {
        bump("remove");
        removal = true;
        expect(getSignedAllocations(r.state), `${where}: removal`).toEqual(present.filter((p) => p.digest !== target));
      } else {
        bump("remove-unknown");
        expect(r.state, `${where}: removing nothing returns the same state`).toBe(state);
      }
      state = r.state;
    } else {
      const present = getSignedAllocations(state);
      if (present.length > 0) {
        const a = pick(rng, present); // displaced ones included: a replay of anything in the state is a no-op
        const r = await addSignedAllocation(state, { ...a });
        bump("replay");
        expect(r, `${where}: replay`).toMatchObject({ ok: true, duplicate: true });
        expect((r as { state: LedgerState }).state).toBe(state);
      }
    }
    // evidence only ever accumulates; only an explicit withdrawal removes a signed allocation
    const grow = (st: LedgerState) => [st.instructions.size, st.events.size, removal ? 0 : st.signed.length];
    grow(state).forEach((n, k) => expect(n, `${where}: monotonic`).toBeGreaterThanOrEqual(grow(before)[k] as number));
    await assertInvariants(state, rng, where);
    if (rng() < 0.5) await assertHandBuilt(state, rng, where);
  }
}

describe("randomized engine invariants (seeded, replayable by sequence number)", () => {
  const SEQUENCES = 600;

  it(`holds the accounting invariants over ${SEQUENCES} random op sequences`, async () => {
    for (let seq = 0; seq < SEQUENCES; seq++) await runSequence(seq);

    if (process.env.RW_STATS) console.log("random-walk coverage", JSON.stringify(stats));
    // the walk must actually have exercised every path, otherwise passing proves little
    for (const k of [
      "import-added", "import-ignored", "instruction_conflict", "duplicate_uetr", "events", "accepted", "duplicate", "replay", "duplicate_pair_conflict", "event_overallocated",
      "invoice_overallocated", "unauthorized_signer", "counterparty_mismatch", "unknown_event", "unknown_invoice", "zero_amount", "sequences-with-references", "overpaid_surplus-seen",
      "displaced-seen", "invalid-report-seen", "healed", "remove", "remove-unknown",
      "hand-built", "displaced-by-reference", "displaced-over-cap", "displaced-both", "displaced-reference-only", "displaced-over-cap-only",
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
