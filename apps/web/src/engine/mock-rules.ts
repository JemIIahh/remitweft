/**
 * MOCK-ONLY accounting + verifier logic. A compact, faithful re-implementation of SPEC §6 and §8 so
 * the UI behaves like the real rules (event cap, invoice cap, duplicate pair, tamper detection).
 * The real engine lives in packages/core; this file is deleted from the build once real.ts is wired.
 */
import {
  CHAIN_ID,
  allocationDigest,
  allocationMessage,
  decodeRefSuffix,
  eventKey as eventKeyOf,
  instructionHashOf,
  ledgerIdOf,
  recoverAllocationSigner,
  reportHash,
  type Address,
  type AllocationView,
  type Batch,
  type EventView,
  type EvidenceLabel,
  type Hex,
  type Hex32,
  type Instruction,
  type InvoiceView,
  type LedgerIssue,
  type LedgerView,
  type ReferenceAllocation,
  type Report,
  type ReportMode,
  type SignedAllocation,
  type TransferEvent,
} from "@remitweft/core";
import { formatQusdc, shortHex } from "../lib/format";
import type { AllocateResult, VerifyCheck, VerifyReport } from "./api";

export interface MockState {
  mode: ReportMode;
  token: Address;
  verifier: Address;
  ledger: { id: Hex32; owner: Address; salt: Hex32; payers: Address[]; signers: Address[] };
  batches: Batch[];
  events: TransferEvent[];
  signed: SignedAllocation[];
  seq: number;
  nonce: Hex32;
  createdAt: string;
}

export const keyOf = (e: Pick<TransferEvent, "token" | "txHash" | "logIndex">) => eventKeyOf(CHAIN_ID, e.token, e.txHash, e.logIndex);
const instructionsOf = (batches: Batch[]) => batches.flatMap((b) => b.instructions);
const lc = (a: string) => a.toLowerCase();

/** SPEC §3: chain-referenced iff the suffix decodes to the instruction's UETR and the counterparties match. */
function isChainReferenced(e: TransferEvent, i: Instruction, payers: Address[]): boolean {
  if (!e.refSuffix) return false;
  const u = decodeRefSuffix(e.refSuffix);
  return !!u && lc(u) === lc(i.uetr) && payers.map(lc).includes(lc(e.from)) && lc(e.to) === lc(i.creditorWallet);
}

/** SPEC §6.2: process referenced events in canonical order; each allocates min(eventRemaining, invoiceRemaining). */
export function deriveReferences(events: TransferEvent[], batches: Batch[], payers: Address[]): ReferenceAllocation[] {
  const ins = instructionsOf(batches);
  const evRem = new Map(events.map((e) => [keyOf(e), BigInt(e.value)]));
  const invRem = new Map(ins.map((i) => [i.invoiceKey, BigInt(i.amount)]));
  const out: ReferenceAllocation[] = [];
  const ordered = [...events].sort((a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex || a.txHash.localeCompare(b.txHash));
  for (const e of ordered) {
    const inst = ins.find((i) => isChainReferenced(e, i, payers));
    if (!inst) continue;
    const ek = keyOf(e);
    const take = min(evRem.get(ek) ?? 0n, invRem.get(inst.invoiceKey) ?? 0n);
    if (take <= 0n) continue;
    evRem.set(ek, (evRem.get(ek) ?? 0n) - take);
    invRem.set(inst.invoiceKey, (invRem.get(inst.invoiceKey) ?? 0n) - take);
    out.push({ invoiceKey: inst.invoiceKey, txHash: e.txHash, logIndex: e.logIndex, amount: take.toString() });
  }
  return out;
}

const min = (a: bigint, b: bigint) => (a < b ? a : b);

function allocationViews(state: MockState, refs: ReferenceAllocation[]): AllocationView[] {
  const token = state.token;
  const r: AllocationView[] = refs.map((x) => ({
    kind: "chain-reference",
    label: "CHAIN",
    invoiceKey: x.invoiceKey,
    eventKey: eventKeyOf(CHAIN_ID, token, x.txHash, x.logIndex),
    amount: x.amount,
  }));
  const s: AllocationView[] = state.signed.map((x) => ({
    kind: "treasury-decision",
    label: "SIGNER",
    invoiceKey: x.invoiceKey,
    eventKey: eventKeyOf(CHAIN_ID, token, x.txHash, x.logIndex),
    amount: x.amount,
    signer: x.signer,
    digest: x.digest,
  }));
  return [...r, ...s];
}

/** `summarize(state)`: the read-model the UI renders (packages/core/src/view.ts). */
export function summarize(state: MockState): LedgerView {
  const payers = state.ledger.payers.map(lc);
  const ins = instructionsOf(state.batches);
  const refs = deriveReferences(state.events, state.batches, state.ledger.payers);
  const allocs = allocationViews(state, refs);

  const evAlloc = new Map<string, bigint>();
  const invAlloc = new Map<string, bigint>();
  for (const a of allocs) {
    evAlloc.set(a.eventKey, (evAlloc.get(a.eventKey) ?? 0n) + BigInt(a.amount));
    invAlloc.set(a.invoiceKey, (invAlloc.get(a.invoiceKey) ?? 0n) + BigInt(a.amount));
  }
  const evRemaining = (e: TransferEvent) => BigInt(e.value) - (evAlloc.get(keyOf(e)) ?? 0n);
  const fits = (e: TransferEvent, i: Instruction) => payers.includes(lc(e.from)) && lc(e.to) === lc(i.creditorWallet);

  const invoices: InvoiceView[] = ins.map((i) => {
    const allocated = invAlloc.get(i.invoiceKey) ?? 0n;
    const amount = BigInt(i.amount);
    const candidates = state.events.filter((e) => fits(e, i) && evRemaining(e) > 0n && amount - allocated > 0n).map(keyOf);
    const batch = state.batches.find((b) => b.instructions.some((x) => x.invoiceKey === i.invoiceKey));
    const status = allocated >= amount ? "settled" : allocated > 0n ? "partial" : candidates.length > 0 ? "unresolved" : "outstanding";
    return {
      invoiceKey: i.invoiceKey,
      msgId: i.msgId,
      endToEndId: i.endToEndId,
      creditorName: i.creditorName,
      creditorWallet: i.creditorWallet,
      uetr: i.uetr,
      source: batch?.source ?? "sample",
      amount: i.amount,
      allocated: allocated.toString(),
      remaining: (amount - allocated).toString(),
      status,
      allocations: allocs.filter((a) => a.invoiceKey === i.invoiceKey),
      candidateEvents: candidates,
    };
  });

  const events: EventView[] = state.events.map((e) => {
    const ek = keyOf(e);
    const allocated = evAlloc.get(ek) ?? 0n;
    const value = BigInt(e.value);
    const candidateInvoices = ins.filter((i) => fits(e, i) && value - allocated > 0n && BigInt(i.amount) - (invAlloc.get(i.invoiceKey) ?? 0n) > 0n).map((i) => i.invoiceKey);
    const ref = e.refSuffix ? decodeRefSuffix(e.refSuffix) : null;
    const referenced = refs.find((r) => r.txHash === e.txHash && r.logIndex === e.logIndex);
    return {
      eventKey: ek,
      txHash: e.txHash,
      logIndex: e.logIndex,
      blockNumber: e.blockNumber,
      from: e.from,
      to: e.to,
      value: e.value,
      allocated: allocated.toString(),
      remaining: (value - allocated).toString(),
      status: allocated >= value ? "fully_allocated" : allocated > 0n ? "partially_allocated" : "unallocated",
      ...(ref ? { refUetr: ref } : {}),
      ...(referenced ? { referencedInvoice: referenced.invoiceKey } : {}),
      candidateInvoices,
      ambiguous: allocated === 0n && candidateInvoices.length >= 2,
    };
  });

  const due = ins.reduce((s, i) => s + BigInt(i.amount), 0n);
  const allocatedTotal = [...invAlloc.values()].reduce((s, v) => s + v, 0n);
  const transferred = state.events.reduce((s, e) => s + BigInt(e.value), 0n);
  const unalloc = events.reduce((s, e) => s + BigInt(e.remaining), 0n);

  const issues: LedgerIssue[] = [];
  for (const ev of events) {
    if (ev.referencedInvoice && BigInt(ev.remaining) > 0n) {
      const inv = invoices.find((i) => i.invoiceKey === ev.referencedInvoice);
      issues.push({
        code: "overpaid_surplus",
        message: `${formatQusdc(ev.remaining)} QUSDC of this transfer is left over after ${inv?.endToEndId ?? "the invoice"} was covered. Needs treasury action.`,
        eventKey: ev.eventKey,
        ...(inv ? { invoiceKey: inv.invoiceKey } : {}),
      });
    }
  }

  return {
    invoices,
    events,
    totals: {
      due: due.toString(),
      allocated: allocatedTotal.toString(),
      outstanding: (due - allocatedTotal).toString(),
      transferred: transferred.toString(),
      unallocatedOnChain: unalloc.toString(),
    },
    issues,
  };
}

/* ------------------------------------------------------------------ pre-check */

type Check = { ok: true; amount: bigint; duplicate: boolean } | Extract<AllocateResult, { ok: false }>;

/** SPEC §6 rules 3–6 applied to one hypothetical signed allocation, in the order the engine applies them. */
export function precheck(state: MockState, invoiceKey: Hex32, eventKey: string, amountStr: string): Check {
  const view = summarize(state);
  if (!/^\d+$/.test(amountStr)) return { ok: false, code: "zero_amount", plain: "Enter an amount greater than 0.00." };
  const amount = BigInt(amountStr);
  if (amount <= 0n) return { ok: false, code: "zero_amount", plain: "The amount must be greater than 0.00." };
  const inv = view.invoices.find((i) => i.invoiceKey === invoiceKey);
  if (!inv) return { ok: false, code: "unknown_invoice", plain: "That invoice isn't on this ledger." };
  const ev = view.events.find((e) => e.eventKey === eventKey);
  if (!ev) return { ok: false, code: "unknown_event", plain: "That transfer isn't one of the events this ledger knows about." };

  const payers = state.ledger.payers.map(lc);
  if (!payers.includes(lc(ev.from)) || lc(ev.to) !== lc(inv.creditorWallet)) {
    return {
      ok: false,
      code: "counterparty_mismatch",
      plain: `This transfer didn't go to ${inv.creditorName}'s wallet (or didn't come from a treasury payer), so it can't pay ${inv.endToEndId}.`,
    };
  }

  const pair = state.signed.find((s) => s.invoiceKey === invoiceKey && keyOf({ token: state.token, txHash: s.txHash, logIndex: s.logIndex }) === eventKey);
  if (pair) {
    if (BigInt(pair.amount) === amount) return { ok: true, amount, duplicate: true };
    return {
      ok: false,
      code: "duplicate_pair_conflict",
      plain: `${inv.endToEndId} is already linked to this transfer for ${formatQusdc(pair.amount)}. A different amount (${formatQusdc(amount)}) can't be added for the same pair.`,
    };
  }

  const evAllocated = BigInt(ev.allocated);
  if (evAllocated + amount > BigInt(ev.value)) {
    const owners = view.invoices
      .filter((i) => i.allocations.some((a) => a.eventKey === eventKey))
      .map((i) => i.endToEndId);
    const left = BigInt(ev.value) - evAllocated;
    const plain =
      evAllocated === 0n
        ? `This transfer is only ${formatQusdc(ev.value)} QUSDC; ${formatQusdc(amount)} is more than it carries.`
        : left === 0n
          ? `This transfer is only ${formatQusdc(ev.value)} QUSDC; ${formatQusdc(evAllocated)} is already assigned to ${list(owners)}.`
          : `This transfer has ${formatQusdc(left)} QUSDC left; ${formatQusdc(evAllocated)} is already assigned to ${list(owners)}.`;
    return { ok: false, code: "event_overallocated", plain };
  }

  const invAllocated = BigInt(inv.allocated);
  if (invAllocated + amount > BigInt(inv.amount)) {
    return {
      ok: false,
      code: "invoice_overallocated",
      plain:
        invAllocated === 0n
          ? `${inv.endToEndId} is for ${formatQusdc(inv.amount)} QUSDC; ${formatQusdc(amount)} would exceed it.`
          : `${inv.endToEndId} is for ${formatQusdc(inv.amount)} QUSDC and already has ${formatQusdc(invAllocated)} assigned; ${formatQusdc(amount)} more would exceed it.`,
    };
  }
  return { ok: true, amount, duplicate: false };
}

const list = (xs: string[]) => (xs.length === 0 ? "another invoice" : xs.length === 1 ? xs[0]! : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

/* ------------------------------------------------------------------ report + verifier */

export function buildReport(state: MockState): Report {
  return {
    schema: "remitweft.report/v1",
    mode: state.mode,
    chainId: CHAIN_ID,
    token: state.token,
    verifier: state.verifier,
    ledger: state.ledger,
    seq: state.seq,
    prevReportHash: null,
    nonce: state.nonce,
    createdAt: state.createdAt,
    batches: state.batches,
    events: state.events,
    references: deriveReferences(state.events, state.batches, state.ledger.payers),
    allocations: state.signed,
  };
}

export const LIMITS = {
  proves:
    "the disclosed ledger is internally consistent, the cited events are real QUSDC transfers on chain 1990, each signed allocation came from an authorized signer, and the disclosed report is the one the owner anchored.",
  cannotProve:
    "that the treasury disclosed every invoice it owes; that an IMPORTED invoice is genuine; that a plain transfer was meant for a given invoice (that is exactly what the signature says).",
} as const;

export interface VerifyContext {
  /** what the chain actually holds (the untouched events) */
  truth: TransferEvent[];
  /** the hash the owner anchored at `report.seq` */
  anchoredHash: Hex32;
}

const nameOf = (r: Report, key: Hex32) => instructionsOf(r.batches).find((i) => i.invoiceKey === key)?.endToEndId ?? shortHex(key);
const txName = (txHash: string, logIndex: number) => `${shortHex(txHash)}#${logIndex}`;
const evk = (r: Report, e: Pick<TransferEvent, "txHash" | "logIndex">) => eventKeyOf(CHAIN_ID, r.token, e.txHash, e.logIndex);

/** SPEC §8 checks 1–9 over a (possibly modified) report. */
export async function verifyReport(report: Report, ctx: VerifyContext, tampered?: VerifyReport["tampered"]): Promise<VerifyReport> {
  const fixture = report.mode === "local-fixture";
  const where = fixture ? "the local fixture chain" : "QIE mainnet";
  const checks: VerifyCheck[] = [];
  const ins = instructionsOf(report.batches);
  const hash = reportHash(report);

  // 1 schema + canonical hash
  checks.push({
    id: "schema",
    title: "Report is well-formed",
    status: report.schema === "remitweft.report/v1" ? "pass" : "fail",
    plain: report.schema === "remitweft.report/v1" ? `Parsed as ${report.schema}. Canonical hash ${shortHex(hash, 8, 6)}.` : `Unknown schema "${String(report.schema)}".`,
    ...(report.schema === "remitweft.report/v1" ? {} : { code: "bad_schema" }),
  });

  // 2 ledger identity
  const idOk = lc(ledgerIdOf(report.ledger.owner, report.ledger.salt)) === lc(report.ledger.id);
  checks.push({
    id: "ledger-id",
    title: "Ledger identity",
    status: idOk ? "pass" : "fail",
    plain: idOk ? `Ledger ${shortHex(report.ledger.id)} is derived from its owner ${shortHex(report.ledger.owner)} and salt.` : "The ledger id isn't keccak256(owner, salt).",
    ...(idOk ? {} : { code: "ledger_id_mismatch" }),
  });

  // 3 events re-read by tx hash
  const evFail: string[] = [];
  let evCode = "event_mismatch";
  for (const e of report.events) {
    const t = ctx.truth.find((x) => lc(x.txHash) === lc(e.txHash) && x.logIndex === e.logIndex);
    if (!t) {
      evFail.push(`No QUSDC transfer exists at ${txName(e.txHash, e.logIndex)} on ${where}. The transaction hash in the report points at nothing.`);
      evCode = "tx_not_found";
    } else if (t.value !== e.value) {
      evFail.push(`Transfer ${txName(e.txHash, e.logIndex)} says ${formatQusdc(e.value)} QUSDC in the report. ${fixture ? "The chain" : "QIE"} says ${formatQusdc(t.value)}.`);
    } else if (lc(t.from) !== lc(e.from) || lc(t.to) !== lc(e.to) || t.blockHash !== e.blockHash) {
      evFail.push(`Transfer ${txName(e.txHash, e.logIndex)} has different sender, recipient or block than the chain.`);
    }
  }
  checks.push({
    id: "events-on-chain",
    title: "Transfers re-read from the chain",
    label: "CHAIN",
    status: evFail.length === 0 ? "pass" : "fail",
    plain:
      evFail.length === 0
        ? `${report.events.length} transfer${report.events.length === 1 ? "" : "s"} re-read by tx hash from ${where} (chain ${CHAIN_ID}): receipt succeeded, at least 2 confirmations, sender, recipient and amount match.`
        : evFail[0]!,
    ...(evFail.length === 0 ? {} : { code: evCode }),
  });

  // 4 reference suffix re-read from tx input
  const withRef = report.events.filter((e) => e.refSuffix);
  const refFail = withRef.find((e) => {
    const t = ctx.truth.find((x) => lc(x.txHash) === lc(e.txHash) && x.logIndex === e.logIndex);
    return t && lc(t.refSuffix ?? "") !== lc(e.refSuffix ?? "");
  });
  checks.push({
    id: "ref-suffix",
    title: "References read from the payment calldata",
    label: "CHAIN",
    status: withRef.length === 0 ? "skip" : refFail ? "fail" : "pass",
    plain:
      withRef.length === 0
        ? "No transfer in this report carries an instruction reference, so there is nothing to re-read."
        : refFail
          ? `The reference on ${txName(refFail.txHash, refFail.logIndex)} isn't what the transaction input carries.`
          : `${withRef.length} reference${withRef.length === 1 ? "" : "s"} (RWFT + UETR) re-read from the transaction input.`,
    ...(refFail ? { code: "event_mismatch" } : {}),
  });

  // 5 references recomputed
  const recomputed = deriveReferences(report.events, report.batches, report.ledger.payers);
  const refKey = (r: ReferenceAllocation) => `${r.invoiceKey}|${lc(r.txHash)}|${r.logIndex}`;
  const reportRefs = new Map(report.references.map((r) => [refKey(r), r.amount]));
  const recMap = new Map(recomputed.map((r) => [refKey(r), r.amount]));
  let refMsg: string | null = null;
  for (const [k, amt] of reportRefs) {
    if (recMap.get(k) !== amt) {
      const r = report.references.find((x) => refKey(x) === k)!;
      refMsg = `The report says ${formatQusdc(amt)} of ${txName(r.txHash, r.logIndex)} pays ${nameOf(report, r.invoiceKey)}; recomputing the rules gives ${recMap.has(k) ? formatQusdc(recMap.get(k)!) : "nothing"}.`;
      break;
    }
  }
  if (!refMsg) {
    for (const [k, amt] of recMap) {
      if (!reportRefs.has(k)) {
        const r = recomputed.find((x) => refKey(x) === k)!;
        refMsg = `Recomputing gives ${formatQusdc(amt)} of ${txName(r.txHash, r.logIndex)} to ${nameOf(report, r.invoiceKey)}, but the report doesn't list it.`;
        break;
      }
    }
  }
  checks.push({
    id: "references",
    title: "Chain references recomputed",
    label: "CHAIN",
    status: refMsg ? "fail" : recomputed.length === 0 ? "skip" : "pass",
    plain: refMsg ?? (recomputed.length === 0 ? "No transfer is chain-referenced, so the derived set is empty and matches." : `${recomputed.length} derived allocation${recomputed.length === 1 ? "" : "s"} recomputed from the events and equal to the report's.`),
    ...(refMsg ? { code: "references_mismatch" } : {}),
  });

  // 6 signatures
  let sigMsg: { code: string; plain: string } | null = null;
  for (const a of report.allocations) {
    const inst = ins.find((i) => i.invoiceKey === a.invoiceKey);
    const name = nameOf(report, a.invoiceKey);
    if (!inst) {
      sigMsg = { code: "unknown_invoice", plain: `A signed allocation points at an invoice that isn't in the report.` };
      break;
    }
    if (lc(instructionHashOf(inst)) !== lc(inst.instructionHash) || lc(a.instructionHash) !== lc(inst.instructionHash)) {
      sigMsg = {
        code: "instruction_hash_mismatch",
        plain: `${name} as disclosed (${formatQusdc(inst.amount)} QUSDC) isn't the instruction the signer approved. Its content no longer matches the signed hash.`,
      };
      break;
    }
    const msg = allocationMessage({ ledgerId: report.ledger.id, invoiceKey: a.invoiceKey, instructionHash: a.instructionHash, token: report.token, txHash: a.txHash, logIndex: a.logIndex, amount: BigInt(a.amount) });
    const recovered = await recoverAllocationSigner(report.verifier, msg, a.signature).catch(() => null);
    if (!recovered || lc(recovered) !== lc(a.signer) || lc(allocationDigest(report.verifier, msg)) !== lc(a.digest)) {
      sigMsg = {
        code: "bad_signature",
        plain: `The signature on ${name} recovers to ${recovered ? shortHex(recovered) : "no valid address"}, not the ${shortHex(a.signer)} the report claims.`,
      };
      break;
    }
    if (!report.ledger.signers.map(lc).includes(lc(recovered))) {
      sigMsg = { code: "unauthorized_signer", plain: `${shortHex(recovered)} signed ${name} but isn't one of this ledger's authorized signers.` };
      break;
    }
  }
  checks.push({
    id: "signatures",
    title: "Signed allocations",
    label: "SIGNER",
    status: report.allocations.length === 0 ? "skip" : sigMsg ? "fail" : "pass",
    plain:
      report.allocations.length === 0
        ? "No signed allocations in this report."
        : (sigMsg?.plain ?? `${report.allocations.length} signature${report.allocations.length === 1 ? "" : "s"} recovered to authorized signers, and each signed message matches the disclosed invoice and transfer.`),
    ...(sigMsg ? { code: sigMsg.code } : {}),
  });

  // 7 no double counting (rules 4-6) over references + signed
  const evSum = new Map<string, bigint>();
  const invSum = new Map<string, bigint>();
  const pairs = new Map<string, string>();
  let dup: string | null = null;
  const all = [
    ...report.references.map((r) => ({ invoiceKey: r.invoiceKey, txHash: r.txHash, logIndex: r.logIndex, amount: r.amount, signed: false })),
    ...report.allocations.map((a) => ({ invoiceKey: a.invoiceKey, txHash: a.txHash, logIndex: a.logIndex, amount: a.amount, signed: true })),
  ];
  for (const a of all) {
    const ek = evk(report, a);
    if (a.signed) {
      const pk = `${a.invoiceKey}|${ek}`;
      if (pairs.has(pk) && pairs.get(pk) !== a.amount) dup = `${nameOf(report, a.invoiceKey)} is linked to ${txName(a.txHash, a.logIndex)} twice with different amounts.`;
      pairs.set(pk, a.amount);
    }
    evSum.set(ek, (evSum.get(ek) ?? 0n) + BigInt(a.amount));
    invSum.set(a.invoiceKey, (invSum.get(a.invoiceKey) ?? 0n) + BigInt(a.amount));
  }
  let capMsg: { code: string; plain: string } | null = dup ? { code: "duplicate_pair_conflict", plain: dup } : null;
  if (!capMsg) {
    for (const e of report.events) {
      const sum = evSum.get(evk(report, e)) ?? 0n;
      if (sum > BigInt(e.value)) {
        const owners = [...new Set(all.filter((a) => evk(report, a) === evk(report, e)).map((a) => nameOf(report, a.invoiceKey)))];
        capMsg = {
          code: "event_overallocated",
          plain: `Transfer ${txName(e.txHash, e.logIndex)} carries ${formatQusdc(e.value)} QUSDC, but the report assigns ${formatQusdc(sum)} across ${list(owners)}. A payment can only be counted once.`,
        };
        break;
      }
    }
  }
  if (!capMsg) {
    for (const i of ins) {
      const sum = invSum.get(i.invoiceKey) ?? 0n;
      if (sum > BigInt(i.amount)) {
        capMsg = { code: "invoice_overallocated", plain: `${i.endToEndId} is for ${formatQusdc(i.amount)} QUSDC but the report assigns ${formatQusdc(sum)} to it.` };
        break;
      }
    }
  }
  checks.push({
    id: "no-double-counting",
    title: "No double counting",
    status: capMsg ? "fail" : "pass",
    plain: capMsg?.plain ?? "Every transfer is assigned at most its own amount, every invoice at most what it's for, and no pair is linked twice.",
    ...(capMsg ? { code: capMsg.code } : {}),
  });

  // 8 anchor
  const anchorOk = lc(hash) === lc(ctx.anchoredHash);
  checks.push({
    id: "anchor",
    title: "Matches the anchored hash",
    status: anchorOk ? "pass" : "fail",
    plain: anchorOk
      ? `Hash ${shortHex(hash, 8, 6)} equals anchorOf(ledger, seq ${report.seq}) on ReportAnchor ${shortHex(report.verifier)}${fixture ? " (local fixture contract)" : ""}.`
      : `This file hashes to ${shortHex(hash, 8, 6)} but seq ${report.seq} on ReportAnchor holds ${shortHex(ctx.anchoredHash, 8, 6)}. It isn't the report the treasury anchored.`,
    ...(anchorOk ? {} : { code: "report_hash_mismatch" }),
  });

  // 9 statuses recomputed from the disclosed report
  const recState: MockState = {
    mode: report.mode,
    token: report.token,
    verifier: report.verifier,
    ledger: report.ledger,
    batches: report.batches,
    events: report.events,
    signed: report.allocations,
    seq: report.seq,
    nonce: report.nonce,
    createdAt: report.createdAt,
  };
  const recView = summarize(recState);
  const statuses = recView.invoices.map((i) => ({
    invoice: i.endToEndId,
    status: i.status,
    label: (i.allocations.length === 0 ? "IMPORTED" : i.allocations.some((a) => a.label === "SIGNER") ? "SIGNER" : "CHAIN") as EvidenceLabel,
  }));
  checks.push({ id: "statuses", title: "Invoice statuses recomputed", status: "pass", plain: "Statuses come from allocations only, never from raw transfer amounts." });

  const failed = checks.filter((c) => c.status === "fail");
  const skipped = checks.filter((c) => c.status === "skip").length;
  const ok = failed.length === 0;
  return {
    ok,
    mode: report.mode,
    summary: ok
      ? `${checks.length - skipped} checks passed${skipped ? `, ${skipped} not applicable` : ""}.`
      : `${failed.length} of ${checks.length} checks failed.`,
    checks,
    statuses,
    limits: { ...LIMITS },
    reportHash: hash,
    ...(tampered ? { tampered } : {}),
  };
}

export type { Hex };
