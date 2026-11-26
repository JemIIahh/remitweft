import { recoverAddress } from "viem";
import { BASIS_TREASURY_DECISION, CHAIN_ID, QUSDC, REPORT_SCHEMA } from "./constants.js";
import { allocationDigest, allocationMessage } from "./eip712.js";
import { eventKey as eventKeyOf, instructionHashOf, invoiceKeyOf, ledgerIdOf } from "./hash.js";
import { batchIdOf } from "./pain001.js";
import { decodeRefSuffix } from "./reference.js";
import type {
  Address, Batch, Hex, Hex16, Hex32, Instruction, InstructionSource, RejectCode, ReferenceAllocation, Report, ReportMode,
  SignedAllocation, TransferEvent,
} from "./types.js";
import type { AllocationView, EventView, InvoiceView, LedgerIssue, LedgerView } from "./view.js";

/**
 * The reconciliation engine (docs/SPEC.md §6). Pure and immutable: every function returns a new state,
 * nothing here touches the network, the DOM or the filesystem.
 *
 * Interpretation note (SPEC §6.2). Chain-reference allocations are DERIVED, never stored. They fill the
 * capacity that is left after signed allocations, in canonical event order. That makes them a pure function of
 * (events, instructions, signed allocations), so a verifier can recompute them from the disclosed report, and it
 * guarantees that no later evidence (a new event arriving) can push an event or invoice over its cap.
 */

export interface LedgerConfig {
  ledger: Report["ledger"];
  verifier: Address;
  mode: ReportMode;
}

export interface BatchRecord {
  readonly batchId: Hex32;
  readonly msgId: string;
  readonly version: Batch["version"];
  readonly source: InstructionSource;
  readonly gatewayRecordId?: string;
  /** invoice keys of the instructions that were applied from this batch */
  readonly invoiceKeys: readonly Hex32[];
}

/** Treat as opaque: build it with createLedger / fromReport and change it only through the functions below. */
export interface LedgerState {
  readonly cfg: LedgerConfig;
  readonly batches: ReadonlyMap<Hex32, BatchRecord>;
  readonly instructions: ReadonlyMap<Hex32, Instruction>;
  readonly events: ReadonlyMap<string, TransferEvent>;
  readonly signed: readonly SignedAllocation[];
}

/** Thrown for malformed input (programmer error / corrupt data), as opposed to a business rejection. */
export class LedgerInputError extends Error {
  readonly code: "ledger_invalid" | "batch_invalid" | "instruction_invalid" | "event_invalid" | "event_conflict";
  constructor(code: LedgerInputError["code"], message: string) {
    super(message);
    this.name = "LedgerInputError";
    this.code = code;
  }
}

// ---------------------------------------------------------------------------------------------------------
// small helpers

const lc = <T extends string>(s: T): T => s.toLowerCase() as T;
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const HEX32 = /^0x[0-9a-fA-F]{64}$/;
const ADDR = /^0x[0-9a-fA-F]{40}$/;
const MAX_UINT256 = (1n << 256n) - 1n;
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

const parseUint = (s: unknown): bigint | null => {
  if (typeof s !== "string" || !/^\d+$/.test(s)) return null;
  const n = BigInt(s);
  return n <= MAX_UINT256 ? n : null;
};
/** lenient: garbage counts as 0 (summaries of an untrusted report must not throw; checkReportRules flags it) */
const big = (s: unknown): bigint => parseUint(s) ?? 0n;
const validLogIndex = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 0xffffffff;
const minB = (a: bigint, b: bigint) => (a < b ? a : b);
const maxB = (a: bigint, b: bigint) => (a > b ? a : b);

const evKeyOf = (e: { chainId?: number; token: Address; txHash: Hex32; logIndex: number }) =>
  eventKeyOf(e.chainId ?? CHAIN_ID, e.token, e.txHash, e.logIndex);
/** event key of an allocation-like record (allocations never carry a token: it is always QUSDC) */
const allocEventKey = (a: { txHash: Hex32; logIndex: number }) => eventKeyOf(CHAIN_ID, QUSDC, a.txHash, a.logIndex);

/** canonical event order (SPEC §6.2) */
const cmpEvent = (a: TransferEvent, b: TransferEvent) =>
  a.blockNumber - b.blockNumber || a.logIndex - b.logIndex || cmp(lc(a.txHash), lc(b.txHash));
const cmpAlloc = (a: { invoiceKey: Hex32; txHash: Hex32; logIndex: number }, b: { invoiceKey: Hex32; txHash: Hex32; logIndex: number }) =>
  cmp(lc(a.invoiceKey), lc(b.invoiceKey)) || cmp(lc(a.txHash), lc(b.txHash)) || a.logIndex - b.logIndex;

const pairKey = (invoiceKey: string, eventKey: string) => `${lc(invoiceKey)}|${eventKey}`;

// ---------------------------------------------------------------------------------------------------------
// construction

export function createLedger(cfg: { ledger: Report["ledger"]; verifier: Address; mode: ReportMode }): LedgerState {
  const l = cfg.ledger;
  let expected: string;
  try {
    expected = ledgerIdOf(l.owner, l.salt).toLowerCase();
  } catch {
    throw new LedgerInputError("ledger_invalid", "ledger.owner / ledger.salt are not a valid address / bytes32");
  }
  if (expected !== l.id.toLowerCase()) throw new LedgerInputError("ledger_invalid", "ledger.id is not keccak256(abi.encode(owner, salt))");
  if (!ADDR.test(cfg.verifier)) throw new LedgerInputError("ledger_invalid", "verifier is not an address");
  const addrs = (xs: readonly Address[]) => {
    for (const x of xs) if (!ADDR.test(x)) throw new LedgerInputError("ledger_invalid", `not an address: ${String(x)}`);
    return [...new Set(xs.map(lc))].sort();
  };
  return {
    cfg: {
      ledger: { id: lc(l.id), owner: lc(l.owner), salt: lc(l.salt), payers: addrs(l.payers), signers: addrs(l.signers) },
      verifier: lc(cfg.verifier),
      mode: cfg.mode,
    },
    batches: new Map(),
    instructions: new Map(),
    events: new Map(),
    signed: [],
  };
}

// read accessors (the state itself is opaque; these exist for the testkit and the UI)
export const getConfig = (s: LedgerState): LedgerConfig => s.cfg;
export const getInstructions = (s: LedgerState): Instruction[] => [...s.instructions.values()];
export const getInstruction = (s: LedgerState, invoiceKey: Hex32): Instruction | undefined => s.instructions.get(lc(invoiceKey));
export const getEvents = (s: LedgerState): TransferEvent[] => [...s.events.values()].sort(cmpEvent);
export const getEvent = (s: LedgerState, txHash: Hex32, logIndex: number): TransferEvent | undefined =>
  s.events.get(eventKeyOf(CHAIN_ID, QUSDC, txHash, logIndex));
export const getSignedAllocations = (s: LedgerState): SignedAllocation[] => [...s.signed];
export const eventKeyFor = (e: { txHash: Hex32; logIndex: number }): string => allocEventKey(e);

// ---------------------------------------------------------------------------------------------------------
// import

function normInstruction(raw: Instruction, ledgerId: Hex32, msgId: string): Instruction {
  const bad = (m: string): never => {
    throw new LedgerInputError("instruction_invalid", `${m} (invoiceKey ${String(raw?.invoiceKey)})`);
  };
  if (!raw || typeof raw !== "object") return bad("instruction is not an object");
  for (const k of ["msgId", "pmtInfId", "endToEndId", "creditorName"] as const) {
    if (typeof raw[k] !== "string" || raw[k].length === 0) bad(`${k} must be a non-empty string`);
  }
  if (raw.instrId !== undefined && typeof raw.instrId !== "string") bad("instrId must be a string");
  if (raw.msgId !== msgId) bad("instruction.msgId differs from batch.msgId");
  if (raw.currency !== "QUSDC") bad("currency must be QUSDC");
  if (raw.uetrOrigin !== "file" && raw.uetrOrigin !== "derived") bad("uetrOrigin must be file|derived");
  if (!/^0x[0-9a-fA-F]{32}$/.test(raw.uetr)) bad("uetr must be 16 bytes");
  if (!ADDR.test(raw.debtorWallet) || !ADDR.test(raw.creditorWallet)) bad("wallets must be 20-byte addresses");
  if (!/^[1-9]\d*$/.test(raw.amount) || BigInt(raw.amount) > MAX_UINT256) bad("amount must be a positive canonical integer string");
  const norm: Instruction = {
    ...raw,
    invoiceKey: lc(raw.invoiceKey),
    instructionHash: lc(raw.instructionHash),
    uetr: lc(raw.uetr) as Hex16,
    debtorWallet: lc(raw.debtorWallet),
    creditorWallet: lc(raw.creditorWallet),
  };
  if (invoiceKeyOf(ledgerId, norm.msgId, norm.pmtInfId, norm.endToEndId) !== norm.invoiceKey) {
    bad("invoiceKey does not match this ledger and the instruction identifiers");
  }
  if (instructionHashOf(norm) !== norm.instructionHash) bad("instructionHash does not match the instruction content");
  return norm;
}

/**
 * SPEC §6.1. Idempotent by invoiceKey: the same key and hash is ignored, the same key with a different hash
 * is a conflict and is NOT applied. Throws LedgerInputError if the batch itself is malformed.
 * `added` / `ignored` / `conflicts` hold invoice keys.
 */
export function importBatch(
  state: LedgerState,
  batch: Batch,
): { state: LedgerState; added: Hex32[]; ignored: Hex32[]; conflicts: { invoiceKey: Hex32; code: "instruction_conflict" }[] } {
  if (batch.version !== "pain.001.001.09") throw new LedgerInputError("batch_invalid", "unsupported batch version");
  if (batch.source !== "sample" && batch.source !== "uploaded" && batch.source !== "gateway") {
    throw new LedgerInputError("batch_invalid", "unknown batch source");
  }
  if (batch.source === "gateway" ? !batch.gatewayRecordId : batch.gatewayRecordId !== undefined) {
    throw new LedgerInputError("batch_invalid", 'gatewayRecordId is required for, and only allowed with, source "gateway"');
  }
  if (typeof batch.msgId !== "string" || batch.msgId.length === 0) throw new LedgerInputError("batch_invalid", "msgId missing");

  const ledgerId = state.cfg.ledger.id;
  const incoming = batch.instructions.map((i) => normInstruction(i, ledgerId, batch.msgId));
  if (batchIdOf(batch.msgId, incoming.map((i) => i.instructionHash)) !== lc(batch.batchId)) {
    throw new LedgerInputError("batch_invalid", "batchId does not match the batch's msgId and instructions");
  }

  const instructions = new Map(state.instructions);
  const added: Hex32[] = [];
  const ignored: Hex32[] = [];
  const conflicts: { invoiceKey: Hex32; code: "instruction_conflict" }[] = [];
  const applied: Instruction[] = [];
  for (const ins of incoming) {
    const existing = instructions.get(ins.invoiceKey);
    if (!existing) {
      instructions.set(ins.invoiceKey, ins);
      added.push(ins.invoiceKey);
      applied.push(ins);
    } else if (existing.instructionHash === ins.instructionHash) {
      ignored.push(ins.invoiceKey);
    } else {
      conflicts.push({ invoiceKey: ins.invoiceKey, code: "instruction_conflict" });
    }
  }
  if (added.length === 0) return { state, added, ignored, conflicts };

  // If only part of the batch applied, record the applied subset under its own (recomputed) batchId so every
  // recorded batch stays self-consistent: batchId always equals batchIdOf(msgId, its instructions).
  const batchId = applied.length === incoming.length ? lc(batch.batchId) : batchIdOf(batch.msgId, applied.map((i) => i.instructionHash));
  const record: BatchRecord = {
    batchId,
    msgId: batch.msgId,
    version: batch.version,
    source: batch.source,
    ...(batch.gatewayRecordId !== undefined ? { gatewayRecordId: batch.gatewayRecordId } : {}),
    invoiceKeys: applied.map((i) => i.invoiceKey),
  };
  const batches = new Map(state.batches);
  batches.set(batchId, record);
  return { state: { ...state, batches, instructions }, added, ignored, conflicts };
}

function normEvent(raw: TransferEvent): TransferEvent {
  const bad = (m: string): never => {
    throw new LedgerInputError("event_invalid", `${m} (tx ${String(raw?.txHash)}#${String(raw?.logIndex)})`);
  };
  if (!raw || typeof raw !== "object") return bad("event is not an object");
  if (raw.chainId !== CHAIN_ID) bad(`chainId must be ${CHAIN_ID}`);
  if (typeof raw.token !== "string" || lc(raw.token) !== QUSDC) bad("token must be QUSDC");
  if (!HEX32.test(raw.txHash) || !HEX32.test(raw.blockHash)) bad("txHash / blockHash must be 32 bytes");
  if (!validLogIndex(raw.logIndex)) bad("logIndex must be a uint32");
  if (!Number.isSafeInteger(raw.blockNumber) || raw.blockNumber < 0) bad("blockNumber must be a non-negative integer");
  if (!ADDR.test(raw.from) || !ADDR.test(raw.to)) bad("from / to must be addresses");
  if (parseUint(raw.value) === null) bad("value must be an integer decimal string");
  if (raw.refSuffix !== undefined && !/^0x([0-9a-fA-F]{2})*$/.test(raw.refSuffix)) bad("refSuffix must be hex");
  const e: TransferEvent = {
    chainId: CHAIN_ID,
    token: QUSDC,
    txHash: lc(raw.txHash),
    logIndex: raw.logIndex,
    blockNumber: raw.blockNumber,
    blockHash: lc(raw.blockHash),
    from: lc(raw.from),
    to: lc(raw.to),
    value: BigInt(raw.value).toString(),
  };
  if (raw.refSuffix !== undefined) e.refSuffix = lc(raw.refSuffix);
  return e;
}

const sameEvent = (a: TransferEvent, b: TransferEvent) =>
  a.blockNumber === b.blockNumber && a.blockHash === b.blockHash && a.from === b.from && a.to === b.to && a.value === b.value &&
  (a.refSuffix ?? null) === (b.refSuffix ?? null);

/** Idempotent by eventKey. The same key with different data throws LedgerInputError("event_conflict"). */
export function addEvents(state: LedgerState, events: TransferEvent[]): LedgerState {
  let next: Map<string, TransferEvent> | null = null;
  for (const raw of events) {
    const e = normEvent(raw);
    const key = evKeyOf(e);
    const existing = (next ?? state.events).get(key);
    if (existing) {
      if (!sameEvent(existing, e)) throw new LedgerInputError("event_conflict", `event ${key} was already recorded with different data`);
      continue;
    }
    next ??= new Map(state.events);
    next.set(key, e);
  }
  return next ? { ...state, events: next } : state;
}

// ---------------------------------------------------------------------------------------------------------
// derived references (SPEC §3, §6.2)

type DeriveInput = Pick<LedgerState, "instructions" | "events" | "signed"> & { cfg: { ledger: { payers: readonly Address[] } } };

const tally = (m: Map<string, bigint>, key: string, n: bigint) => m.set(key, (m.get(key) ?? 0n) + n);

function signedTallies(signed: readonly SignedAllocation[]) {
  const byEvent = new Map<string, bigint>();
  const byInvoice = new Map<string, bigint>();
  for (const a of signed) {
    const n = big(a.amount);
    tally(byEvent, allocEventKey(a), n);
    tally(byInvoice, lc(a.invoiceKey), n);
  }
  return { byEvent, byInvoice };
}

function uetrIndex(instructions: Iterable<Instruction>) {
  const idx = new Map<string, Instruction[]>();
  for (const i of instructions) {
    const k = lc(i.uetr);
    const l = idx.get(k);
    if (l) l.push(i);
    else idx.set(k, [i]);
  }
  return idx;
}

/**
 * The invoice an event is chain-referenced to, or null. Needs: a decodable RWFT suffix, event.from in payers,
 * and exactly one instruction with that UETR whose creditor is event.to (an ambiguous UETR references nothing).
 */
function referenceTarget(e: TransferEvent, idx: Map<string, Instruction[]>, payers: Set<string>): Instruction | null {
  if (!e.refSuffix) return null;
  const uetr = decodeRefSuffix(e.refSuffix);
  if (!uetr || !payers.has(lc(e.from))) return null;
  const hits = (idx.get(lc(uetr)) ?? []).filter((i) => lc(i.creditorWallet) === lc(e.to));
  return hits.length === 1 ? (hits[0] as Instruction) : null;
}

function deriveRefs(s: DeriveInput): ReferenceAllocation[] {
  const payers = new Set(s.cfg.ledger.payers.map(lc));
  const idx = uetrIndex(s.instructions.values());
  const { byEvent, byInvoice } = signedTallies(s.signed);
  const invRem = new Map<string, bigint>();
  for (const i of s.instructions.values()) invRem.set(lc(i.invoiceKey), maxB(0n, big(i.amount) - (byInvoice.get(lc(i.invoiceKey)) ?? 0n)));
  const out: ReferenceAllocation[] = [];
  for (const e of [...s.events.values()].sort(cmpEvent)) {
    const target = referenceTarget(e, idx, payers);
    if (!target) continue;
    const key = evKeyOf(e);
    const ik = lc(target.invoiceKey);
    const evRem = maxB(0n, big(e.value) - (byEvent.get(key) ?? 0n));
    const amount = minB(evRem, invRem.get(ik) ?? 0n);
    if (amount <= 0n) continue;
    invRem.set(ik, (invRem.get(ik) ?? 0n) - amount);
    byEvent.set(key, (byEvent.get(key) ?? 0n) + amount);
    out.push({ invoiceKey: ik, txHash: lc(e.txHash), logIndex: e.logIndex, amount: amount.toString() });
  }
  return out;
}

/** Chain-reference allocations, in canonical event order (blockNumber, logIndex, txHash). */
export function deriveReferences(state: LedgerState): ReferenceAllocation[] {
  return deriveRefs(state);
}

// ---------------------------------------------------------------------------------------------------------
// signed allocations (SPEC §6.3 - §6.6)

interface AllocCtx {
  verifier: Address;
  ledgerId: Hex32;
  payers: Set<string>;
  signers: Set<string>;
  instructions: ReadonlyMap<Hex32, Instruction>;
  events: ReadonlyMap<string, TransferEvent>;
}

type AllocFailCode = RejectCode | "digest_mismatch";
interface AllocFail {
  code: AllocFailCode;
  detail: string;
  /** bad_signature only: the signature is a genuine signature by the declared signer, over a DIFFERENT payload */
  genuineElsewhere?: boolean;
}

const recoverCache = new Map<string, string | null>();
/** Recover the signer of an EIP-712 digest. Pure, so memoised (secp256k1 recovery dominates test time). */
async function recoverDigest(digest: string, signature: string): Promise<string | null> {
  const k = `${digest.toLowerCase()}|${signature.toLowerCase()}`;
  const hit = recoverCache.get(k);
  if (hit !== undefined) return hit;
  let out: string | null;
  try {
    out = (await recoverAddress({ hash: digest as Hex, signature: signature as Hex })).toLowerCase();
  } catch {
    out = null;
  }
  if (recoverCache.size > 50_000) recoverCache.clear();
  recoverCache.set(k, out);
  return out;
}

function normSigned(a: SignedAllocation): SignedAllocation {
  const s = (x: unknown) => (typeof x === "string" ? x.toLowerCase() : "");
  const amount = parseUint(a?.amount);
  return {
    invoiceKey: s(a?.invoiceKey) as Hex32,
    instructionHash: s(a?.instructionHash) as Hex32,
    txHash: s(a?.txHash) as Hex32,
    logIndex: a?.logIndex,
    amount: amount === null ? String(a?.amount) : amount.toString(),
    basis: "treasury-decision",
    signer: s(a?.signer) as Address,
    signature: s(a?.signature) as Hex,
    digest: s(a?.digest) as Hex32,
  };
}

/**
 * Every per-allocation rule that does not depend on other allocations, in a fixed order, ALL failures
 * (SPEC §6.3). The caller takes the first (add) or all (report check).
 */
async function allocationFailures(ctx: AllocCtx, a: SignedAllocation): Promise<AllocFail[]> {
  const out: AllocFail[] = [];
  const amount = parseUint(a.amount);
  if (amount === null || amount === 0n) out.push({ code: "zero_amount", detail: "amount must be a positive integer" });

  const ins = HEX32.test(a.invoiceKey) ? ctx.instructions.get(lc(a.invoiceKey)) : undefined;
  if (!ins) out.push({ code: "unknown_invoice", detail: `no imported instruction with invoiceKey ${a.invoiceKey}` });
  const ev = validLogIndex(a.logIndex) && HEX32.test(a.txHash) ? ctx.events.get(allocEventKey(a)) : undefined;
  if (!ev) out.push({ code: "unknown_event", detail: `no known QUSDC Transfer at ${a.txHash}#${String(a.logIndex)}` });

  // signature: recover the signer from OUR reconstruction of the typed data, never from fields the signer claims
  let digest: string | null = null;
  if (amount !== null && validLogIndex(a.logIndex) && HEX32.test(a.txHash) && HEX32.test(a.invoiceKey) && HEX32.test(a.instructionHash)) {
    digest = allocationDigest(
      ctx.verifier,
      allocationMessage({
        ledgerId: ctx.ledgerId, invoiceKey: a.invoiceKey, instructionHash: a.instructionHash, token: QUSDC, txHash: a.txHash,
        logIndex: a.logIndex, amount, basis: BASIS_TREASURY_DECISION,
      }),
    );
    const declared = lc(a.signer);
    const recovered = await recoverDigest(digest, a.signature);
    if (recovered === null || recovered !== declared) {
      const claimed = HEX32.test(a.digest) && lc(a.digest) !== digest ? await recoverDigest(a.digest, a.signature) : null;
      out.push({
        code: "bad_signature",
        detail: recovered === null ? "signature is malformed" : "signature does not recover to the declared signer for this allocation",
        genuineElsewhere: claimed !== null && claimed === declared,
      });
      if (!ctx.signers.has(declared)) out.push({ code: "unauthorized_signer", detail: `declared signer ${declared} is not an authorized signer of this ledger` });
    } else if (!ctx.signers.has(recovered)) {
      out.push({ code: "unauthorized_signer", detail: `${recovered} is not an authorized signer of this ledger` });
    }
    if (lc(a.digest) !== digest) out.push({ code: "digest_mismatch", detail: `digest ${a.digest} is not the EIP-712 hash of this allocation (expected ${digest})` });
  } else if (amount !== null || !HEX32.test(a.invoiceKey)) {
    out.push({ code: "bad_signature", detail: "allocation fields are malformed, the typed data cannot be reconstructed" });
  }

  if (ins && lc(a.instructionHash) !== lc(ins.instructionHash)) {
    out.push({ code: "instruction_hash_mismatch", detail: "allocation was made against a different version of the instruction" });
  }
  if (ins && ev) {
    if (!ctx.payers.has(lc(ev.from))) out.push({ code: "counterparty_mismatch", detail: `payer ${ev.from} is not one of the ledger's payers` });
    if (lc(ev.to) !== lc(ins.creditorWallet)) out.push({ code: "counterparty_mismatch", detail: `transfer went to ${ev.to}, the invoice's creditor is ${ins.creditorWallet}` });
  }
  return out;
}

const ctxOf = (s: { cfg: LedgerConfig; instructions: ReadonlyMap<Hex32, Instruction>; events: ReadonlyMap<string, TransferEvent> }): AllocCtx => ({
  verifier: s.cfg.verifier,
  ledgerId: lc(s.cfg.ledger.id),
  payers: new Set(s.cfg.ledger.payers.map(lc)),
  signers: new Set(s.cfg.ledger.signers.map(lc)),
  instructions: s.instructions,
  events: s.events,
});

export type AddAllocationResult =
  | { ok: true; state: LedgerState; duplicate: boolean }
  | { ok: false; code: RejectCode; detail: string };

/**
 * Accept a signer's allocation of (part of) one transfer event to one invoice (SPEC §6.3 - §6.6).
 * wrong_ledger is a best-effort classification: the signature is genuine and by an authorised signer, but it
 * covers a different EIP-712 payload (another ledger or verifier contract, or fields altered after signing).
 */
export async function addSignedAllocation(state: LedgerState, input: SignedAllocation): Promise<AddAllocationResult> {
  const a = normSigned(input);
  const rejected = (code: RejectCode, detail: string): AddAllocationResult => ({ ok: false, code, detail });

  const fails = await allocationFailures(ctxOf(state), a);
  const first = fails[0];
  if (first) {
    if (first.code === "bad_signature" && first.genuineElsewhere) {
      return rejected("wrong_ledger", "valid signature by the declared signer over a different payload: signed for another ledger or verifier, or altered after signing");
    }
    if (first.code === "digest_mismatch") return rejected("bad_signature", first.detail);
    return rejected(first.code, first.detail);
  }

  const fit = pairAndCapFailure(state, a.invoiceKey, allocEventKey(a), BigInt(a.amount), a.digest);
  if (fit === "duplicate") return { ok: true, state, duplicate: true };
  if (fit) return rejected(fit.code, fit.detail);
  return { ok: true, state: { ...state, signed: [...state.signed, a] }, duplicate: false };
}

/**
 * SPEC §6.4 - §6.6 for one prospective allocation: pair uniqueness, then the event cap and the invoice cap over
 * reference + signed allocations. Shared by addSignedAllocation and precheckAllocation so they cannot drift.
 * `digest` omitted (pre-check): an existing allocation for the pair with the same amount counts as the duplicate.
 */
function pairAndCapFailure(
  state: LedgerState,
  invoiceKey: Hex32,
  evKey: string,
  amount: bigint,
  digest?: Hex32,
): null | "duplicate" | { code: RejectCode; detail: string } {
  const existing = state.signed.find((s) => lc(s.invoiceKey) === invoiceKey && allocEventKey(s) === evKey);
  if (existing) {
    const same = digest !== undefined ? lc(existing.digest) === lc(digest) : big(existing.amount) === amount;
    if (same) return "duplicate";
    return { code: "duplicate_pair_conflict", detail: `a different allocation (${existing.amount}) is already signed for this invoice and event` };
  }
  const ev = state.events.get(evKey) as TransferEvent;
  const ins = state.instructions.get(invoiceKey) as Instruction;
  let eventTotal = 0n;
  let invoiceTotal = 0n;
  for (const r of [...deriveRefs(state), ...state.signed]) {
    if (allocEventKey(r) === evKey) eventTotal += big(r.amount);
    if (lc(r.invoiceKey) === invoiceKey) invoiceTotal += big(r.amount);
  }
  if (eventTotal + amount > big(ev.value)) {
    return { code: "event_overallocated", detail: `event has ${eventTotal} of ${ev.value} allocated already; ${amount} more would exceed it` };
  }
  if (invoiceTotal + amount > big(ins.amount)) {
    return { code: "invoice_overallocated", detail: `invoice has ${invoiceTotal} of ${ins.amount} allocated already; ${amount} more would exceed it` };
  }
  return null;
}

export type PrecheckResult =
  | { ok: true; duplicate: boolean }
  | { ok: false; code: RejectCode; detail: string };

/**
 * Everything addSignedAllocation checks EXCEPT the signature, for an allocation nobody has signed yet. Lets a UI
 * or CLI explain a rejection in plain words before anyone is asked to sign. It never changes state, and passing it
 * is not acceptance: the signed allocation still goes through addSignedAllocation.
 */
export function precheckAllocation(
  state: LedgerState,
  p: { invoiceKey: Hex32; txHash: Hex32; logIndex: number; amount: string | bigint },
): PrecheckResult {
  const rejected = (code: RejectCode, detail: string): PrecheckResult => ({ ok: false, code, detail });
  const amount = typeof p.amount === "bigint" ? (p.amount >= 0n ? p.amount : null) : parseUint(p.amount);
  if (amount === null || amount === 0n) return rejected("zero_amount", "amount must be a positive integer");
  const invoiceKey = (typeof p.invoiceKey === "string" ? p.invoiceKey.toLowerCase() : "") as Hex32;
  const txHash = (typeof p.txHash === "string" ? p.txHash.toLowerCase() : "") as Hex32;
  const ins = HEX32.test(invoiceKey) ? state.instructions.get(invoiceKey) : undefined;
  if (!ins) return rejected("unknown_invoice", `no imported instruction with invoiceKey ${String(p.invoiceKey)}`);
  const ok = validLogIndex(p.logIndex) && HEX32.test(txHash);
  const evKey = ok ? allocEventKey({ txHash, logIndex: p.logIndex }) : "";
  const ev = ok ? state.events.get(evKey) : undefined;
  if (!ev) return rejected("unknown_event", `no known QUSDC Transfer at ${String(p.txHash)}#${String(p.logIndex)}`);
  const payers = new Set(state.cfg.ledger.payers.map(lc));
  if (!payers.has(lc(ev.from))) return rejected("counterparty_mismatch", `payer ${ev.from} is not one of the ledger's payers`);
  if (lc(ev.to) !== lc(ins.creditorWallet)) return rejected("counterparty_mismatch", `transfer went to ${ev.to}, the invoice's creditor is ${ins.creditorWallet}`);
  const fit = pairAndCapFailure(state, invoiceKey, evKey, amount);
  if (fit === "duplicate") return { ok: true, duplicate: true };
  if (fit) return rejected(fit.code, fit.detail);
  return { ok: true, duplicate: false };
}

// ---------------------------------------------------------------------------------------------------------
// read model

const cmpInvoice = (a: Instruction, b: Instruction) =>
  cmp(a.msgId, b.msgId) || cmp(a.pmtInfId, b.pmtInfId) || cmp(a.endToEndId, b.endToEndId) || cmp(lc(a.invoiceKey), lc(b.invoiceKey));

/** SPEC §6.7 / §6.8. Statuses come from allocations only, never from raw chain amounts. */
export function summarize(state: LedgerState): LedgerView {
  const payers = new Set(state.cfg.ledger.payers.map(lc));
  const refs = deriveRefs(state);
  const events = [...state.events.values()].sort(cmpEvent);
  const order = new Map(events.map((e, i) => [evKeyOf(e), i] as const));
  const orderOf = (k: string) => order.get(k) ?? Number.MAX_SAFE_INTEGER;
  const invoices = [...state.instructions.values()].sort(cmpInvoice);
  const sourceOf = new Map<string, InstructionSource>();
  for (const b of state.batches.values()) for (const k of b.invoiceKeys) sourceOf.set(lc(k), b.source);
  const idx = uetrIndex(state.instructions.values());

  interface A { kind: AllocationView["kind"]; invoiceKey: Hex32; eventKey: string; amount: bigint; signer?: Address; digest?: Hex32 }
  const all: A[] = [
    ...refs.map((r): A => ({ kind: "chain-reference", invoiceKey: lc(r.invoiceKey), eventKey: allocEventKey(r), amount: big(r.amount) })),
    ...state.signed.map((s): A => ({ kind: "treasury-decision", invoiceKey: lc(s.invoiceKey), eventKey: allocEventKey(s), amount: big(s.amount), signer: lc(s.signer), digest: lc(s.digest) })),
  ];
  all.sort((x, y) => orderOf(x.eventKey) - orderOf(y.eventKey) || cmp(x.eventKey, y.eventKey) || cmp(x.kind, y.kind) || (x.amount < y.amount ? -1 : x.amount > y.amount ? 1 : 0));
  const byInvoice = new Map<string, A[]>();
  const evAlloc = new Map<string, bigint>();
  const invAlloc = new Map<string, bigint>();
  for (const a of all) {
    const l = byInvoice.get(a.invoiceKey);
    if (l) l.push(a);
    else byInvoice.set(a.invoiceKey, [a]);
    tally(evAlloc, a.eventKey, a.amount);
    tally(invAlloc, a.invoiceKey, a.amount);
  }

  const evRemaining = (e: TransferEvent) => maxB(0n, big(e.value) - (evAlloc.get(evKeyOf(e)) ?? 0n));
  const invRemaining = (i: Instruction) => maxB(0n, big(i.amount) - (invAlloc.get(lc(i.invoiceKey)) ?? 0n));
  const isCandidatePair = (e: TransferEvent, i: Instruction) => payers.has(lc(e.from)) && lc(e.to) === lc(i.creditorWallet);

  const invoiceViews: InvoiceView[] = invoices.map((i) => {
    const allocated = invAlloc.get(lc(i.invoiceKey)) ?? 0n;
    const amount = big(i.amount);
    const remaining = invRemaining(i);
    const candidateEvents =
      remaining > 0n ? events.filter((e) => evRemaining(e) > 0n && isCandidatePair(e, i)).map(evKeyOf) : [];
    const status: InvoiceView["status"] =
      allocated >= amount && amount > 0n ? "settled" : allocated > 0n ? "partial" : candidateEvents.length > 0 ? "unresolved" : "outstanding";
    return {
      invoiceKey: lc(i.invoiceKey), msgId: i.msgId, endToEndId: i.endToEndId, creditorName: i.creditorName, creditorWallet: lc(i.creditorWallet),
      uetr: lc(i.uetr), source: sourceOf.get(lc(i.invoiceKey)) ?? "uploaded", amount: amount.toString(), allocated: allocated.toString(),
      remaining: remaining.toString(), status,
      allocations: (byInvoice.get(lc(i.invoiceKey)) ?? []).map((a): AllocationView => ({
        kind: a.kind, label: a.kind === "chain-reference" ? "CHAIN" : "SIGNER", invoiceKey: a.invoiceKey, eventKey: a.eventKey, amount: a.amount.toString(),
        ...(a.signer !== undefined ? { signer: a.signer } : {}), ...(a.digest !== undefined ? { digest: a.digest } : {}),
      })),
      candidateEvents,
    };
  });

  const eventViews: EventView[] = events.map((e) => {
    const key = evKeyOf(e);
    const value = big(e.value);
    const allocated = evAlloc.get(key) ?? 0n;
    const remaining = evRemaining(e);
    const candidateInvoices =
      remaining > 0n ? invoices.filter((i) => invRemaining(i) > 0n && isCandidatePair(e, i)).map((i) => lc(i.invoiceKey)) : [];
    const refUetr = e.refSuffix ? decodeRefSuffix(e.refSuffix) : null;
    const target = referenceTarget(e, idx, payers);
    return {
      eventKey: key, txHash: lc(e.txHash), logIndex: e.logIndex, blockNumber: e.blockNumber, from: lc(e.from), to: lc(e.to), value: value.toString(),
      allocated: allocated.toString(), remaining: remaining.toString(),
      status: allocated >= value ? "fully_allocated" : allocated > 0n ? "partially_allocated" : "unallocated",
      ...(refUetr ? { refUetr: lc(refUetr) as Hex16 } : {}),
      ...(target ? { referencedInvoice: lc(target.invoiceKey) } : {}),
      candidateInvoices,
      ambiguous: allocated === 0n && candidateInvoices.length >= 2,
    };
  });

  const issues: LedgerIssue[] = [];
  for (const [e, v] of events.map((e, n) => [e, eventViews[n] as EventView] as const)) {
    const key = v.eventKey;
    if ((evAlloc.get(key) ?? 0n) > big(e.value)) issues.push({ code: "event_overallocated", message: `event ${key} has more allocated than it transferred`, eventKey: key });
    if (v.referencedInvoice && big(v.remaining) > 0n) {
      issues.push({
        code: "overpaid_surplus", invoiceKey: v.referencedInvoice, eventKey: key,
        message: `event ${key} carries an invoice reference but ${v.remaining} of its ${v.value} is unallocated (invoice already covered): needs treasury action`,
      });
    }
  }
  for (const i of invoices) {
    if ((invAlloc.get(lc(i.invoiceKey)) ?? 0n) > big(i.amount)) issues.push({ code: "invoice_overallocated", message: `invoice ${i.endToEndId} has more allocated than it is worth`, invoiceKey: lc(i.invoiceKey) });
  }
  for (const a of all) {
    if (!state.instructions.has(a.invoiceKey)) issues.push({ code: "unknown_invoice", message: `allocation refers to unknown invoice ${a.invoiceKey}`, invoiceKey: a.invoiceKey, eventKey: a.eventKey });
    if (!state.events.has(a.eventKey)) issues.push({ code: "unknown_event", message: `allocation refers to unknown event ${a.eventKey}`, invoiceKey: a.invoiceKey, eventKey: a.eventKey });
  }
  const seenPairs = new Set<string>();
  for (const s of state.signed) {
    const p = pairKey(s.invoiceKey, allocEventKey(s));
    if (seenPairs.has(p)) issues.push({ code: "duplicate_pair_conflict", message: `more than one signed allocation for invoice ${lc(s.invoiceKey)} and event ${allocEventKey(s)}`, invoiceKey: lc(s.invoiceKey), eventKey: allocEventKey(s) });
    seenPairs.add(p);
  }

  const sum = (xs: Iterable<string>) => [...xs].reduce((t, x) => t + big(x), 0n);
  return {
    invoices: invoiceViews,
    events: eventViews,
    totals: {
      due: sum(invoiceViews.map((i) => i.amount)).toString(),
      allocated: sum(invoiceViews.map((i) => i.allocated)).toString(),
      outstanding: sum(invoiceViews.map((i) => i.remaining)).toString(),
      transferred: sum(eventViews.map((e) => e.value)).toString(),
      unallocatedOnChain: sum(eventViews.map((e) => e.remaining)).toString(),
    },
    issues,
  };
}

// ---------------------------------------------------------------------------------------------------------
// report <-> state

/** Deterministic: the same state always yields the same report whatever order things were imported in. */
export function toReport(state: LedgerState, meta: { seq: number; prevReportHash: Hex32 | null; nonce: Hex32; createdAt: string }): Report {
  const l = state.cfg.ledger;
  const batches = [...state.batches.values()]
    .sort((a, b) => cmp(lc(a.batchId), lc(b.batchId)))
    .map((b): Batch => ({
      batchId: b.batchId,
      msgId: b.msgId,
      version: b.version,
      source: b.source,
      ...(b.gatewayRecordId !== undefined ? { gatewayRecordId: b.gatewayRecordId } : {}),
      instructions: b.invoiceKeys
        .map((k) => state.instructions.get(lc(k)))
        .filter((i): i is Instruction => i !== undefined)
        .sort((x, y) => cmp(lc(x.invoiceKey), lc(y.invoiceKey))),
    }));
  return clone({
    schema: REPORT_SCHEMA,
    mode: state.cfg.mode,
    chainId: CHAIN_ID,
    token: QUSDC,
    verifier: state.cfg.verifier,
    ledger: { id: l.id, owner: l.owner, salt: l.salt, payers: [...l.payers].sort(), signers: [...l.signers].sort() },
    seq: meta.seq,
    prevReportHash: meta.prevReportHash,
    nonce: meta.nonce,
    createdAt: meta.createdAt,
    batches,
    events: [...state.events.values()].sort(cmpEvent),
    references: deriveRefs(state).sort(cmpAlloc),
    allocations: [...state.signed].sort(cmpAlloc),
  } satisfies Report);
}

/**
 * Rebuild a state from a report WITHOUT trusting or validating it (use checkReportRules for that). The
 * report's `references` are ignored: they are always re-derived. Duplicate keys keep the first occurrence.
 */
export function fromReport(report: Report): LedgerState {
  const r = clone(report);
  const instructions = new Map<Hex32, Instruction>();
  const batches = new Map<Hex32, BatchRecord>();
  for (const b of r.batches ?? []) {
    const keys: Hex32[] = [];
    for (const i of b.instructions ?? []) {
      const k = lc(i.invoiceKey);
      if (!instructions.has(k)) instructions.set(k, i);
      keys.push(k);
    }
    batches.set(b.batchId, {
      batchId: b.batchId, msgId: b.msgId, version: b.version, source: b.source,
      ...(b.gatewayRecordId !== undefined ? { gatewayRecordId: b.gatewayRecordId } : {}), invoiceKeys: keys,
    });
  }
  const events = new Map<string, TransferEvent>();
  for (const e of r.events ?? []) {
    const k = evKeyOf(e);
    if (!events.has(k)) events.set(k, e);
  }
  return { cfg: { ledger: r.ledger, verifier: r.verifier, mode: r.mode }, batches, instructions, events, signed: r.allocations ?? [] };
}

// ---------------------------------------------------------------------------------------------------------
// report check (pure, no chain)

export type ReportFailureCode =
  | RejectCode
  | "ledger_id_mismatch"
  | "references_mismatch"
  | "digest_mismatch"
  | "invoice_key_mismatch"
  | "duplicate_event"
  | "malformed_report";

export interface ReportFailure {
  code: string;
  message: string;
  invoiceKey?: Hex32;
  eventKey?: string;
}

/**
 * Everything in SPEC §8 checks 2, 5, 6 and 7 that needs no chain access. Collects ALL failures.
 * Never throws on a malformed report: garbage becomes a `malformed_report` failure.
 */
export async function checkReportRules(report: Report): Promise<{ ok: boolean; failures: ReportFailure[] }> {
  const failures: ReportFailure[] = [];
  const fail = (code: ReportFailureCode, message: string, extra: { invoiceKey?: Hex32; eventKey?: string } = {}) => {
    failures.push({ code, message, ...extra });
  };
  if (typeof report !== "object" || report === null) {
    fail("malformed_report", "report is not an object");
    return { ok: false, failures };
  }
  const safe = async (what: string, f: () => void | Promise<void>) => {
    try {
      await f();
    } catch (e) {
      fail("malformed_report", `${what}: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  await safe("report header", () => {
    if (report.schema !== REPORT_SCHEMA) fail("malformed_report", `schema must be ${REPORT_SCHEMA}`);
    if (report.chainId !== CHAIN_ID) fail("malformed_report", `chainId must be ${CHAIN_ID}`);
    if (typeof report.token !== "string" || lc(report.token) !== QUSDC) fail("malformed_report", "token must be QUSDC");
  });

  await safe("ledger", () => {
    if (ledgerIdOf(report.ledger.owner, report.ledger.salt).toLowerCase() !== report.ledger.id.toLowerCase()) {
      fail("ledger_id_mismatch", "ledger.id is not keccak256(abi.encode(owner, salt))");
    }
  });
  const ledgerId = lc(String(report.ledger?.id)) as Hex32;

  // instructions
  const instructions = new Map<Hex32, Instruction>();
  await safe("batches", () => {
    for (const b of report.batches) {
      for (const i of b.instructions) {
        const key = lc(i.invoiceKey);
        if (instructions.has(key)) fail("instruction_conflict", `invoiceKey ${key} appears more than once in the report`, { invoiceKey: key });
        else instructions.set(key, i);
        if (invoiceKeyOf(ledgerId, i.msgId, i.pmtInfId, i.endToEndId) !== key) {
          fail("invoice_key_mismatch", `invoiceKey of ${i.endToEndId} does not match its identifiers and this ledger`, { invoiceKey: key });
        }
        if (instructionHashOf(i) !== lc(i.instructionHash)) {
          fail("instruction_hash_mismatch", `instructionHash of ${i.endToEndId} does not match its content`, { invoiceKey: key });
        }
        if (!/^[1-9]\d*$/.test(i.amount)) fail("malformed_report", `instruction ${i.endToEndId} amount is not a positive integer string`, { invoiceKey: key });
      }
    }
  });

  // events
  const events = new Map<string, TransferEvent>();
  await safe("events", () => {
    for (const e of report.events) {
      const key = evKeyOf(e);
      if (e.chainId !== CHAIN_ID || lc(e.token) !== QUSDC) fail("malformed_report", `event ${key} is not a QUSDC transfer on chain ${CHAIN_ID}`, { eventKey: key });
      if (parseUint(e.value) === null) fail("malformed_report", `event ${key} value is not an integer string`, { eventKey: key });
      if (events.has(key)) fail("duplicate_event", `event ${key} appears more than once`, { eventKey: key });
      else events.set(key, e);
    }
  });

  const cfg: LedgerConfig = { ledger: report.ledger, verifier: report.verifier, mode: report.mode };
  let ctx: AllocCtx;
  try {
    ctx = ctxOf({ cfg, instructions, events });
  } catch (e) {
    // without a usable ledger (id, payers, signers) no allocation can be judged at all
    fail("malformed_report", `ledger is unusable: ${e instanceof Error ? e.message : String(e)}`);
    return { ok: false, failures };
  }
  const signed = Array.isArray(report.allocations) ? report.allocations : [];

  // signed allocations: signature, binding, counterparty, uniqueness
  const pairs = new Map<string, number>();
  for (const a of signed) {
    await safe("allocation", async () => {
      const na = normSigned(a);
      const ek = allocEventKey(na);
      for (const f of await allocationFailures(ctx, na)) fail(f.code, `${f.detail} [allocation ${na.invoiceKey} / ${ek}]`, { invoiceKey: na.invoiceKey, eventKey: ek });
      const pk = pairKey(na.invoiceKey, ek);
      pairs.set(pk, (pairs.get(pk) ?? 0) + 1);
      if (pairs.get(pk) === 2) fail("duplicate_pair_conflict", `more than one signed allocation for the same invoice and event`, { invoiceKey: na.invoiceKey, eventKey: ek });
    });
  }

  // references must equal the recomputation
  const claimedRefs = Array.isArray(report.references) ? report.references : [];
  await safe("references", () => {
    const sigOf = (r: ReferenceAllocation) => `${lc(r.invoiceKey)}|${lc(r.txHash)}|${r.logIndex}|${String(r.amount)}`;
    const derived = deriveRefs({ cfg, instructions, events, signed });
    const want = new Map<string, ReferenceAllocation>(derived.map((r) => [sigOf(r), r]));
    const have = new Map<string, ReferenceAllocation>(claimedRefs.map((r) => [sigOf(r), r]));
    for (const [k, r] of want) if (!have.has(k)) fail("references_mismatch", `missing chain-reference allocation of ${r.amount} to ${r.invoiceKey} from ${allocEventKey(r)}`, { invoiceKey: lc(r.invoiceKey), eventKey: allocEventKey(r) });
    for (const [k, r] of have) if (!want.has(k)) fail("references_mismatch", `unsupported chain-reference allocation of ${String(r.amount)} to ${r.invoiceKey} from ${allocEventKey(r)}`, { invoiceKey: lc(r.invoiceKey), eventKey: allocEventKey(r) });
    if (claimedRefs.length !== have.size) fail("references_mismatch", "references contains duplicate entries");
  });

  // caps over everything the report claims (references + signed)
  await safe("caps", () => {
    const evTotals = new Map<string, bigint>();
    const invTotals = new Map<string, bigint>();
    for (const r of [...claimedRefs, ...signed]) {
      const n = big(r.amount);
      const ek = allocEventKey(r);
      if (events.has(ek)) tally(evTotals, ek, n);
      if (instructions.has(lc(r.invoiceKey))) tally(invTotals, lc(r.invoiceKey), n);
    }
    for (const [ek, total] of evTotals) {
      const value = big((events.get(ek) as TransferEvent).value);
      if (total > value) fail("event_overallocated", `event ${ek} has ${total} allocated but transferred only ${value}`, { eventKey: ek });
    }
    for (const [ik, total] of invTotals) {
      const amount = big((instructions.get(ik as Hex32) as Instruction).amount);
      if (total > amount) fail("invoice_overallocated", `invoice ${ik} has ${total} allocated but is worth only ${amount}`, { invoiceKey: ik as Hex32 });
    }
  });

  return { ok: failures.length === 0, failures };
}
