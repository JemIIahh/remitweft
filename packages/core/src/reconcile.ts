import { recoverAddress } from "viem";
import { BASIS_TREASURY_DECISION, CHAIN_ID, QUSDC, REPORT_SCHEMA } from "./constants.js";
import { allocationDigest, allocationMessage } from "./eip712.js";
import { eventKey as eventKeyOf, instructionHashOf, invoiceKeyOf, ledgerIdOf } from "./hash.js";
import { batchIdOf } from "./pain001.js";
import { decodeRefSuffix } from "./reference.js";
import { displayText } from "./report.js";
import type {
  Address, Batch, Hex, Hex16, Hex32, Instruction, InstructionSource, RejectCode, ReferenceAllocation, Report, ReportMode,
  SignedAllocation, TransferEvent,
} from "./types.js";
import type { AllocationView, EventView, InvoiceView, LedgerIssue, LedgerView } from "./view.js";

/**
 * The reconciliation engine (docs/SPEC.md §6). Pure and immutable: every function returns a new state,
 * nothing here touches the network, the DOM or the filesystem.
 *
 * SPEC §6.2: CHAIN REFERENCES WIN. They are derived first, from (instructions, events) alone, in canonical event
 * order, and signed allocations never influence them. Signed allocations are then applied in canonical order
 * (invoiceKey, txHash, logIndex) into whatever capacity the references left. A signed allocation that no longer
 * fits (an event or an invoice has too little left) is DISPLACED: it stays in the state, counts towards no total
 * and no status, is flagged, and makes a report INVALID until it is withdrawn with `removeSignedAllocation`.
 * `reference_displaced` is raised only when a chain reference is a claimant (the allocation would have fit if the
 * references were not there); a pure signed-versus-signed or signed-over-invoice overflow gets only the cap codes
 * (`event_overallocated` / `invoice_overallocated`). The outcome never depends on the order things were imported.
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
  readonly code:
    | "ledger_invalid" | "batch_invalid" | "instruction_invalid" | "event_invalid" | "event_conflict" | "allocation_invalid" | "report_invalid";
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

/** canonical unsigned decimal: "0" or digits with no leading zero, at most uint256 max. Anything else is null. */
const parseUint = (s: unknown): bigint | null => {
  if (typeof s !== "string" || s.length > 78 || !/^(0|[1-9]\d*)$/.test(s)) return null;
  const n = BigInt(s);
  return n <= MAX_UINT256 ? n : null;
};
/** strict: an unparseable number is an error, never zero */
const bn = (s: unknown, what: string): bigint => {
  const n = parseUint(s);
  if (n === null) throw new LedgerInputError("ledger_invalid", `${what} is not a canonical unsigned integer string (got ${displayText(s, 60)})`);
  return n;
};
const validLogIndex = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 0xffffffff;
const minB = (a: bigint, b: bigint) => (a < b ? a : b);
const maxB = (a: bigint, b: bigint) => (a > b ? a : b);
const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const unknownKey = (raw: Record<string, unknown>, allowed: readonly string[]): string | undefined => Object.keys(raw).find((k) => !allowed.includes(k));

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
    for (const x of xs) if (!ADDR.test(x)) throw new LedgerInputError("ledger_invalid", `not an address: ${displayText(x)}`);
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

const INSTRUCTION_KEYS = [
  "invoiceKey", "instructionHash", "msgId", "pmtInfId", "endToEndId", "instrId", "uetr", "uetrOrigin", "debtorWallet", "creditorWallet",
  "creditorName", "currency", "amount",
] as const;
const BATCH_KEYS = ["batchId", "msgId", "version", "source", "gatewayRecordId", "instructions"] as const;
const EVENT_KEYS = ["chainId", "token", "txHash", "logIndex", "blockNumber", "blockHash", "from", "to", "value", "refSuffix"] as const;
const SIGNED_KEYS = ["invoiceKey", "instructionHash", "txHash", "logIndex", "amount", "basis", "signer", "signature", "digest"] as const;
const REFERENCE_KEYS = ["invoiceKey", "txHash", "logIndex", "amount"] as const;

/**
 * Every rule about one instruction that does not need the ledger id: types, ranges, hex, currency, msgId. No
 * coercion: a wrong type is an error. Shared by importBatch, fromReport and checkReportRules.
 */
function shapeInstruction(raw: Instruction, msgId: string): Instruction {
  const bad = (m: string): never => {
    throw new LedgerInputError("instruction_invalid", `${m} (invoiceKey ${isObj(raw) ? displayText(raw.invoiceKey) : typeof raw})`);
  };
  if (!isObj(raw)) return bad("instruction is not an object");
  const extra = unknownKey(raw, INSTRUCTION_KEYS);
  if (extra !== undefined) bad(`unexpected field "${displayText(extra)}"`);
  for (const k of ["msgId", "pmtInfId", "endToEndId", "creditorName"] as const) {
    if (typeof raw[k] !== "string" || raw[k].length === 0) bad(`${k} must be a non-empty string`);
  }
  if (raw.instrId !== undefined && typeof raw.instrId !== "string") bad("instrId must be a string");
  if (raw.msgId !== msgId) bad("instruction.msgId differs from batch.msgId");
  if (raw.currency !== "QUSDC") bad("currency must be QUSDC");
  if (raw.uetrOrigin !== "file" && raw.uetrOrigin !== "derived") bad("uetrOrigin must be file|derived");
  if (typeof raw.invoiceKey !== "string" || !HEX32.test(raw.invoiceKey)) bad("invoiceKey must be 32 bytes of hex");
  if (typeof raw.instructionHash !== "string" || !HEX32.test(raw.instructionHash)) bad("instructionHash must be 32 bytes of hex");
  if (typeof raw.uetr !== "string" || !/^0x[0-9a-fA-F]{32}$/.test(raw.uetr)) bad("uetr must be 16 bytes of hex");
  if (typeof raw.debtorWallet !== "string" || !ADDR.test(raw.debtorWallet) || typeof raw.creditorWallet !== "string" || !ADDR.test(raw.creditorWallet)) {
    bad("wallets must be 20-byte addresses");
  }
  const amount = parseUint(raw.amount);
  if (amount === null || amount === 0n) bad("amount must be a positive canonical integer string no larger than uint256 max");
  return {
    ...raw,
    invoiceKey: lc(raw.invoiceKey),
    instructionHash: lc(raw.instructionHash),
    uetr: lc(raw.uetr) as Hex16,
    debtorWallet: lc(raw.debtorWallet),
    creditorWallet: lc(raw.creditorWallet),
  };
}

/** shapeInstruction plus the two derivations: the invoiceKey belongs to this ledger and the hash matches the content. */
function normInstruction(raw: Instruction, ledgerId: Hex32, msgId: string): Instruction {
  const norm = shapeInstruction(raw, msgId);
  const bad = (m: string): never => {
    throw new LedgerInputError("instruction_invalid", `${m} (invoiceKey ${norm.invoiceKey})`);
  };
  if (invoiceKeyOf(ledgerId, norm.msgId, norm.pmtInfId, norm.endToEndId) !== norm.invoiceKey) {
    bad("invoiceKey does not match this ledger and the instruction identifiers");
  }
  if (instructionHashOf(norm) !== norm.instructionHash) bad("instructionHash does not match the instruction content");
  return norm;
}

/** Batch header rules (everything but the instructions). Shared by importBatch, fromReport and checkReportRules. */
function shapeBatchHeader(batch: Batch): void {
  const bad = (m: string): never => {
    throw new LedgerInputError("batch_invalid", m);
  };
  if (!isObj(batch)) return bad("batch is not an object");
  const extra = unknownKey(batch, BATCH_KEYS);
  if (extra !== undefined) bad(`unexpected field "${displayText(extra)}"`);
  if (batch.version !== "pain.001.001.09") bad("unsupported batch version");
  if (batch.source !== "sample" && batch.source !== "uploaded" && batch.source !== "gateway") bad("unknown batch source");
  if (batch.source === "gateway") {
    if (typeof batch.gatewayRecordId !== "string" || batch.gatewayRecordId.length === 0) bad('gatewayRecordId is required for, and only allowed with, source "gateway"');
  } else if (batch.gatewayRecordId !== undefined) bad('gatewayRecordId is required for, and only allowed with, source "gateway"');
  if (typeof batch.msgId !== "string" || batch.msgId.length === 0) bad("msgId missing");
  if (typeof batch.batchId !== "string" || !HEX32.test(batch.batchId)) bad("batchId must be 32 bytes of hex");
  if (!Array.isArray(batch.instructions)) bad("instructions must be an array");
}

/**
 * SPEC §6.1 and §6.2 (unique UETR). Idempotent by invoiceKey: the same key and hash is ignored, the same key with a
 * different hash is `instruction_conflict`, and an instruction whose UETR already belongs to a DIFFERENT invoiceKey
 * (in the ledger, or earlier in this very batch) is `duplicate_uetr`. Conflicts are NOT applied. Throws
 * LedgerInputError if the batch itself is malformed. `added` / `ignored` / `conflicts` hold invoice keys.
 */
export function importBatch(
  state: LedgerState,
  batch: Batch,
): { state: LedgerState; added: Hex32[]; ignored: Hex32[]; conflicts: { invoiceKey: Hex32; code: "instruction_conflict" | "duplicate_uetr" }[] } {
  shapeBatchHeader(batch);

  const ledgerId = state.cfg.ledger.id;
  const incoming = batch.instructions.map((i) => normInstruction(i, ledgerId, batch.msgId));
  if (batchIdOf(batch.msgId, incoming.map((i) => i.instructionHash)) !== lc(batch.batchId)) {
    throw new LedgerInputError("batch_invalid", "batchId does not match the batch's msgId and instructions");
  }

  const instructions = new Map(state.instructions);
  const uetrOwner = new Map<string, Hex32>();
  for (const i of instructions.values()) if (!uetrOwner.has(lc(i.uetr))) uetrOwner.set(lc(i.uetr), lc(i.invoiceKey));
  const added: Hex32[] = [];
  const ignored: Hex32[] = [];
  const conflicts: { invoiceKey: Hex32; code: "instruction_conflict" | "duplicate_uetr" }[] = [];
  const applied: Instruction[] = [];
  for (const ins of incoming) {
    const existing = instructions.get(ins.invoiceKey);
    if (existing) {
      if (existing.instructionHash === ins.instructionHash) ignored.push(ins.invoiceKey);
      else conflicts.push({ invoiceKey: ins.invoiceKey, code: "instruction_conflict" });
    } else if (uetrOwner.has(ins.uetr)) {
      conflicts.push({ invoiceKey: ins.invoiceKey, code: "duplicate_uetr" });
    } else {
      instructions.set(ins.invoiceKey, ins);
      uetrOwner.set(ins.uetr, ins.invoiceKey);
      added.push(ins.invoiceKey);
      applied.push(ins);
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

/** Strict event rules, shared by addEvents, fromReport and checkReportRules. No coercion; logIndex is a uint32 NUMBER. */
function normEvent(raw: TransferEvent): TransferEvent {
  const bad = (m: string): never => {
    throw new LedgerInputError("event_invalid", `${m} (tx ${isObj(raw) ? displayText(raw.txHash) : typeof raw}#${isObj(raw) ? displayText(raw.logIndex) : ""})`);
  };
  if (!isObj(raw)) return bad("event is not an object");
  const extra = unknownKey(raw, EVENT_KEYS);
  if (extra !== undefined) bad(`unexpected field "${displayText(extra)}"`);
  if (raw.chainId !== CHAIN_ID) bad(`chainId must be ${CHAIN_ID}`);
  if (typeof raw.token !== "string" || lc(raw.token) !== QUSDC) bad("token must be QUSDC");
  if (typeof raw.txHash !== "string" || !HEX32.test(raw.txHash) || typeof raw.blockHash !== "string" || !HEX32.test(raw.blockHash)) bad("txHash / blockHash must be 32 bytes of hex");
  if (!validLogIndex(raw.logIndex)) bad("logIndex must be a uint32 number");
  if (!Number.isSafeInteger(raw.blockNumber) || raw.blockNumber < 0) bad("blockNumber must be a non-negative integer");
  if (typeof raw.from !== "string" || !ADDR.test(raw.from) || typeof raw.to !== "string" || !ADDR.test(raw.to)) bad("from / to must be addresses");
  if (parseUint(raw.value) === null) bad("value must be a canonical integer decimal string no larger than uint256 max");
  if (raw.refSuffix !== undefined && (typeof raw.refSuffix !== "string" || !/^0x([0-9a-fA-F]{2})*$/.test(raw.refSuffix))) bad("refSuffix must be hex bytes");
  const e: TransferEvent = {
    chainId: CHAIN_ID,
    token: QUSDC,
    txHash: lc(raw.txHash),
    logIndex: raw.logIndex,
    blockNumber: raw.blockNumber,
    blockHash: lc(raw.blockHash),
    from: lc(raw.from),
    to: lc(raw.to),
    value: raw.value,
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
// derived references (SPEC §3, §6.2) and the resolution of signed allocations

type DeriveInput = Pick<LedgerState, "instructions" | "events"> & { cfg: { ledger: { payers: readonly Address[] } } };
type ResolveInput = DeriveInput & Pick<LedgerState, "signed">;

const tally = (m: Map<string, bigint>, key: string, n: bigint) => m.set(key, (m.get(key) ?? 0n) + n);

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
 * and exactly one instruction with that UETR whose creditor is event.to. importBatch never lets two instructions
 * share a UETR, so "exactly one" is only a safety net for a state built by hand (fromReport of a report that
 * checkReportRules rejects with duplicate_uetr).
 */
function referenceTarget(e: TransferEvent, idx: Map<string, Instruction[]>, payers: Set<string>): Instruction | null {
  if (!e.refSuffix) return null;
  const uetr = decodeRefSuffix(e.refSuffix);
  if (!uetr || !payers.has(lc(e.from))) return null;
  const hits = (idx.get(lc(uetr)) ?? []).filter((i) => lc(i.creditorWallet) === lc(e.to));
  return hits.length === 1 ? (hits[0] as Instruction) : null;
}

/**
 * SPEC §6.2: chain references first. A pure function of (instructions, events, payers): signed allocations are
 * ignored entirely. In canonical event order each referenced event allocates min(event remaining, invoice
 * remaining), counting only earlier references.
 */
function deriveRefs(s: DeriveInput): ReferenceAllocation[] {
  const payers = new Set(s.cfg.ledger.payers.map(lc));
  const idx = uetrIndex(s.instructions.values());
  const invRem = new Map<string, bigint>();
  for (const i of s.instructions.values()) invRem.set(lc(i.invoiceKey), bn(i.amount, `instruction ${displayText(i.endToEndId)} amount`));
  const out: ReferenceAllocation[] = [];
  for (const e of [...s.events.values()].sort(cmpEvent)) {
    const target = referenceTarget(e, idx, payers);
    if (!target) continue;
    const ik = lc(target.invoiceKey);
    const amount = minB(bn(e.value, "event value"), invRem.get(ik) ?? 0n);
    if (amount <= 0n) continue;
    invRem.set(ik, (invRem.get(ik) ?? 0n) - amount);
    out.push({ invoiceKey: ik, txHash: lc(e.txHash), logIndex: e.logIndex, amount: amount.toString() });
  }
  return out;
}

/** Chain-reference allocations, in canonical event order (blockNumber, logIndex, txHash). */
export function deriveReferences(state: LedgerState): ReferenceAllocation[] {
  return deriveRefs(state);
}

/** A signed allocation that does not fit beside the references (SPEC §6.2). It is kept, counted nowhere, and flagged. */
export interface Displacement {
  allocation: SignedAllocation;
  /** the invoice that holds the capacity this allocation needed (the referenced invoice, or its own invoice if that one is full) */
  claimant: Hex32;
  claimantKind: "chain-reference" | "treasury-decision" | "self";
  eventKey: string;
  /** set when the event had less left than the allocation asked for */
  eventLeft: bigint | null;
  /** set when the invoice had less left than the allocation asked for */
  invoiceLeft: bigint | null;
  /**
   * A chain reference is a claimant: the allocation would have fit if the references were removed, OR a reference
   * holds capacity in a dimension where it is short. Only then is it `reference_displaced`.
   */
  byReference: boolean;
  /**
   * Set when the allocation would NOT fit even with the references removed (signed allocations against each other,
   * or against the invoice), in canonical order: the cap codes apply. Holds what was left then, per short dimension.
   */
  overCap: { eventValue: bigint; eventLeft: bigint | null; invoiceAmount: bigint; invoiceLeft: bigint | null } | null;
}

interface Resolution {
  refs: ReferenceAllocation[];
  /** signed allocations that fit, in canonical order */
  applied: SignedAllocation[];
  displaced: Displacement[];
  /** signed allocations naming an invoice or an event the state does not know (only a hand-built state has them) */
  orphans: SignedAllocation[];
  /** allocated per event key and per invoice key: references + applied signed allocations only */
  evUsed: Map<string, bigint>;
  invUsed: Map<string, bigint>;
}

const cmpSigned = (a: SignedAllocation, b: SignedAllocation) => cmpAlloc(a, b) || cmp(lc(a.digest), lc(b.digest)) || cmp(a.amount, b.amount);

/**
 * References first, then signed allocations in canonical order (invoiceKey, txHash, logIndex). One that does not
 * fit what is left of its event AND of its invoice is displaced; it consumes nothing, so a later one can still fit.
 * To tell a reference claim from a plain overflow, the signed allocations are also run once more WITHOUT the
 * references (same canonical order, each fitting one holds capacity there): a displaced allocation that fits in
 * that reference-free run was displaced by the references; one that does not is over a cap on its own.
 * Pure in (instructions, events, payers, signed): the import order can never change the outcome.
 */
function resolve(s: ResolveInput): Resolution {
  const refs = deriveRefs(s);
  const evUsed = new Map<string, bigint>();
  const invUsed = new Map<string, bigint>();
  const holders = new Map<string, { invoiceKey: string; kind: "chain-reference" | "treasury-decision" }[]>();
  const hold = (ek: string, ik: string, kind: "chain-reference" | "treasury-decision", n: bigint) => {
    tally(evUsed, ek, n);
    tally(invUsed, ik, n);
    const l = holders.get(ek);
    if (l) l.push({ invoiceKey: ik, kind });
    else holders.set(ek, [{ invoiceKey: ik, kind }]);
  };
  for (const r of refs) hold(allocEventKey(r), lc(r.invoiceKey), "chain-reference", bn(r.amount, "reference amount"));
  const refEv = new Map(evUsed);
  const refInv = new Map(invUsed);
  // the reference-free run: what the signed allocations alone would hold
  const soloEv = new Map<string, bigint>();
  const soloInv = new Map<string, bigint>();

  const applied: SignedAllocation[] = [];
  const displaced: Displacement[] = [];
  const orphans: SignedAllocation[] = [];
  for (const a of [...s.signed].sort(cmpSigned)) {
    const ik = lc(a.invoiceKey);
    const ek = allocEventKey(a);
    const ins = s.instructions.get(ik);
    const ev = s.events.get(ek);
    if (!ins || !ev) {
      orphans.push(a);
      continue;
    }
    const amount = bn(a.amount, "signed allocation amount");
    const eventLeft = bn(ev.value, "event value") - (evUsed.get(ek) ?? 0n);
    const invoiceLeft = bn(ins.amount, "instruction amount") - (invUsed.get(ik) ?? 0n);
    const eventValue = bn(ev.value, "event value");
    const invoiceAmount = bn(ins.amount, "instruction amount");
    const soloEventLeft = eventValue - (soloEv.get(ek) ?? 0n);
    const soloInvoiceLeft = invoiceAmount - (soloInv.get(ik) ?? 0n);
    const fitsSolo = amount <= soloEventLeft && amount <= soloInvoiceLeft;
    if (fitsSolo) {
      tally(soloEv, ek, amount);
      tally(soloInv, ik, amount);
    }
    if (amount <= eventLeft && amount <= invoiceLeft) {
      applied.push(a);
      hold(ek, ik, "treasury-decision", amount);
      continue;
    }
    const refClaims = (amount > eventLeft && (refEv.get(ek) ?? 0n) > 0n) || (amount > invoiceLeft && (refInv.get(ik) ?? 0n) > 0n);
    const other = amount > eventLeft ? (holders.get(ek) ?? []).find((h) => h.invoiceKey !== ik) : undefined;
    displaced.push({
      allocation: a,
      claimant: (other ? other.invoiceKey : ik) as Hex32,
      claimantKind: other ? other.kind : "self",
      eventKey: ek,
      eventLeft: amount > eventLeft ? eventLeft : null,
      invoiceLeft: amount > invoiceLeft ? invoiceLeft : null,
      byReference: fitsSolo || refClaims,
      overCap: fitsSolo
        ? null
        : {
            eventValue,
            eventLeft: amount > soloEventLeft ? soloEventLeft : null,
            invoiceAmount,
            invoiceLeft: amount > soloInvoiceLeft ? soloInvoiceLeft : null,
          },
    });
  }
  return { refs, applied, displaced, orphans, evUsed, invUsed };
}

/** Plain-language account of one displacement, naming both invoices. */
function displacementMessage(d: Displacement, instructions: ReadonlyMap<Hex32, Instruction>): string {
  const name = (k: string) => {
    const i = instructions.get(lc(k) as Hex32);
    return i ? `${displayText(i.endToEndId)} (${displayText(k.slice(0, 10))})` : displayText(k);
  };
  const own = lc(d.allocation.invoiceKey);
  const why: string[] = [];
  if (d.eventLeft !== null) {
    why.push(
      d.claimantKind === "self"
        ? `event ${d.eventKey} has only ${d.eventLeft} left`
        : `event ${d.eventKey} has only ${d.eventLeft} left, because ${d.claimantKind === "chain-reference" ? "its chain reference" : "an earlier signed allocation"} gives it to invoice ${name(d.claimant)}`,
    );
  }
  if (d.invoiceLeft !== null) why.push(`invoice ${name(own)} has only ${d.invoiceLeft} left`);
  return `signed allocation of ${d.allocation.amount} to invoice ${name(own)} from event ${d.eventKey} does not fit and is displaced: ${why.join("; ")}. Withdraw it (removeSignedAllocation) to make the ledger valid again`;
}

/** The message of a pure overflow: amounts only, no chain reference is involved. `which` picks the cap that is exceeded. */
function overCapMessage(d: Displacement, instructions: ReadonlyMap<Hex32, Instruction>, which: "event" | "invoice"): string {
  const oc = d.overCap as NonNullable<Displacement["overCap"]>;
  const i = instructions.get(lc(d.allocation.invoiceKey) as Hex32);
  const inv = i ? `${displayText(i.endToEndId)} (${displayText(d.allocation.invoiceKey.slice(0, 10))})` : displayText(d.allocation.invoiceKey);
  const head = `signed allocation of ${d.allocation.amount} to invoice ${inv} from event ${d.eventKey} exceeds the `;
  const tail = `Withdraw it (removeSignedAllocation) to make the ledger valid again`;
  if (which === "event") {
    const taken = oc.eventValue - (oc.eventLeft as bigint);
    return `${head}event: the transfer is ${oc.eventValue} and earlier signed allocations already take ${taken} of it, leaving ${oc.eventLeft}. ${tail}`;
  }
  const taken = oc.invoiceAmount - (oc.invoiceLeft as bigint);
  return `${head}invoice: it is for ${oc.invoiceAmount} and earlier signed allocations already take ${taken} of it, leaving ${oc.invoiceLeft}. ${tail}`;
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
  if (!ins) out.push({ code: "unknown_invoice", detail: `no imported instruction with invoiceKey ${displayText(a.invoiceKey)}` });
  const ev = validLogIndex(a.logIndex) && HEX32.test(a.txHash) ? ctx.events.get(allocEventKey(a)) : undefined;
  if (!ev) out.push({ code: "unknown_event", detail: `no known QUSDC Transfer at ${displayText(a.txHash)}#${displayText(a.logIndex)}` });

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
      if (!ctx.signers.has(declared)) out.push({ code: "unauthorized_signer", detail: `declared signer ${displayText(declared)} is not an authorized signer of this ledger` });
    } else if (!ctx.signers.has(recovered)) {
      out.push({ code: "unauthorized_signer", detail: `${recovered} is not an authorized signer of this ledger` });
    }
    if (lc(a.digest) !== digest) out.push({ code: "digest_mismatch", detail: `digest ${displayText(a.digest)} is not the EIP-712 hash of this allocation (expected ${digest})` });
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
    const same = digest !== undefined ? lc(existing.digest) === lc(digest) : bn(existing.amount, "signed allocation amount") === amount;
    if (same) return "duplicate";
    return { code: "duplicate_pair_conflict", detail: `a different allocation (${existing.amount}) is already signed for this invoice and event` };
  }
  const ev = state.events.get(evKey) as TransferEvent;
  const ins = state.instructions.get(invoiceKey) as Instruction;
  // beside the chain references and the signed allocations that currently count (a displaced one counts nowhere)
  const { evUsed, invUsed } = resolve(state);
  const eventTotal = evUsed.get(evKey) ?? 0n;
  const invoiceTotal = invUsed.get(invoiceKey) ?? 0n;
  if (eventTotal + amount > bn(ev.value, "event value")) {
    return { code: "event_overallocated", detail: `event has ${eventTotal} of ${ev.value} allocated already; ${amount} more would exceed it` };
  }
  if (invoiceTotal + amount > bn(ins.amount, "instruction amount")) {
    return { code: "invoice_overallocated", detail: `invoice has ${invoiceTotal} of ${ins.amount} allocated already; ${amount} more would exceed it` };
  }
  return null;
}

/**
 * Withdraw a signed allocation by its EIP-712 digest (case-insensitive). This is how the treasury resolves a
 * `reference_displaced` issue. Idempotent: an unknown digest returns the same state with `removed: false`.
 */
export function removeSignedAllocation(state: LedgerState, digest: Hex32): { state: LedgerState; removed: boolean } {
  const d = typeof digest === "string" ? lc(digest) : "";
  const keep = state.signed.filter((a) => lc(a.digest) !== d);
  if (keep.length === state.signed.length) return { state, removed: false };
  return { state: { ...state, signed: keep }, removed: true };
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
  if (!ins) return rejected("unknown_invoice", `no imported instruction with invoiceKey ${displayText(p.invoiceKey)}`);
  const ok = validLogIndex(p.logIndex) && HEX32.test(txHash);
  const evKey = ok ? allocEventKey({ txHash, logIndex: p.logIndex }) : "";
  const ev = ok ? state.events.get(evKey) : undefined;
  if (!ev) return rejected("unknown_event", `no known QUSDC Transfer at ${displayText(p.txHash)}#${displayText(p.logIndex)}`);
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

/**
 * SPEC §6.7 / §6.8. Statuses come from allocations only, never from raw chain amounts. Totals, statuses and
 * `allocated` / `remaining` count chain references and the signed allocations that fit; a displaced signed
 * allocation is listed on its invoice with a `conflict` (`reference_displaced` when a chain reference is a claimant,
 * `over_cap` for a pure overflow) and counted nowhere, so no total can exceed a cap in any state.
 */
export function summarize(state: LedgerState): LedgerView {
  const payers = new Set(state.cfg.ledger.payers.map(lc));
  const res = resolve(state);
  const events = [...state.events.values()].sort(cmpEvent);
  const order = new Map(events.map((e, i) => [evKeyOf(e), i] as const));
  const orderOf = (k: string) => order.get(k) ?? Number.MAX_SAFE_INTEGER;
  const invoices = [...state.instructions.values()].sort(cmpInvoice);
  const sourceOf = new Map<string, InstructionSource>();
  for (const b of state.batches.values()) for (const k of b.invoiceKeys) sourceOf.set(lc(k), b.source);
  const idx = uetrIndex(state.instructions.values());

  interface A { kind: AllocationView["kind"]; invoiceKey: Hex32; eventKey: string; amount: bigint; signer?: Address; digest?: Hex32; displaced: boolean; conflict?: NonNullable<AllocationView["conflict"]> }
  const signedView = (s: SignedAllocation, d?: Displacement): A => ({
    kind: "treasury-decision", invoiceKey: lc(s.invoiceKey), eventKey: allocEventKey(s), amount: bn(s.amount, "signed allocation amount"),
    signer: lc(s.signer), digest: lc(s.digest), displaced: d !== undefined,
    ...(d ? { conflict: d.byReference ? ("reference_displaced" as const) : ("over_cap" as const) } : {}),
  });
  const shown: A[] = [
    ...res.refs.map((r): A => ({ kind: "chain-reference", invoiceKey: lc(r.invoiceKey), eventKey: allocEventKey(r), amount: bn(r.amount, "reference amount"), displaced: false })),
    ...res.applied.map((s) => signedView(s)),
    ...res.displaced.map((d) => signedView(d.allocation, d)),
  ];
  shown.sort(
    (x, y) =>
      orderOf(x.eventKey) - orderOf(y.eventKey) || cmp(x.eventKey, y.eventKey) || Number(x.displaced) - Number(y.displaced) || cmp(x.kind, y.kind) ||
      (x.amount < y.amount ? -1 : x.amount > y.amount ? 1 : 0) || cmp(x.digest ?? "", y.digest ?? ""),
  );
  const byInvoice = new Map<string, A[]>();
  for (const a of shown) {
    const l = byInvoice.get(a.invoiceKey);
    if (l) l.push(a);
    else byInvoice.set(a.invoiceKey, [a]);
  }
  const evAlloc = res.evUsed;
  const invAlloc = res.invUsed;

  const evRemaining = (e: TransferEvent) => maxB(0n, bn(e.value, "event value") - (evAlloc.get(evKeyOf(e)) ?? 0n));
  const invRemaining = (i: Instruction) => maxB(0n, bn(i.amount, "instruction amount") - (invAlloc.get(lc(i.invoiceKey)) ?? 0n));
  const isCandidatePair = (e: TransferEvent, i: Instruction) => payers.has(lc(e.from)) && lc(e.to) === lc(i.creditorWallet);

  const invoiceViews: InvoiceView[] = invoices.map((i) => {
    const allocated = invAlloc.get(lc(i.invoiceKey)) ?? 0n;
    const amount = bn(i.amount, "instruction amount");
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
        ...(a.conflict ? { conflict: a.conflict } : {}),
      })),
      candidateEvents,
    };
  });

  const eventViews: EventView[] = events.map((e) => {
    const key = evKeyOf(e);
    const value = bn(e.value, "event value");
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
  for (const v of eventViews) {
    if (v.referencedInvoice && BigInt(v.remaining) > 0n) {
      issues.push({
        code: "overpaid_surplus", invoiceKey: v.referencedInvoice, eventKey: v.eventKey,
        message: `event ${v.eventKey} carries an invoice reference but ${v.remaining} of its ${v.value} is unallocated (invoice already covered): needs treasury action`,
      });
    }
  }
  for (const d of res.displaced) {
    if (d.byReference) {
      issues.push({ code: "reference_displaced", invoiceKey: d.claimant, eventKey: d.eventKey, message: displacementMessage(d, state.instructions) });
    }
    if (d.overCap) {
      const own = lc(d.allocation.invoiceKey) as Hex32;
      if (d.overCap.eventLeft !== null) {
        issues.push({ code: "event_overallocated", invoiceKey: own, eventKey: d.eventKey, message: overCapMessage(d, state.instructions, "event") });
      }
      if (d.overCap.invoiceLeft !== null) {
        issues.push({ code: "invoice_overallocated", invoiceKey: own, eventKey: d.eventKey, message: overCapMessage(d, state.instructions, "invoice") });
      }
    }
  }
  for (const a of res.orphans) {
    const ik = lc(a.invoiceKey);
    const ek = allocEventKey(a);
    if (!state.instructions.has(ik)) issues.push({ code: "unknown_invoice", message: `allocation refers to unknown invoice ${ik}`, invoiceKey: ik, eventKey: ek });
    if (!state.events.has(ek)) issues.push({ code: "unknown_event", message: `allocation refers to unknown event ${ek}`, invoiceKey: ik, eventKey: ek });
  }
  const seenPairs = new Set<string>();
  for (const s of [...state.signed].sort(cmpSigned)) {
    const p = pairKey(s.invoiceKey, allocEventKey(s));
    if (seenPairs.has(p)) issues.push({ code: "duplicate_pair_conflict", message: `more than one signed allocation for invoice ${lc(s.invoiceKey)} and event ${allocEventKey(s)}`, invoiceKey: lc(s.invoiceKey), eventKey: allocEventKey(s) });
    seenPairs.add(p);
  }
  // importBatch never lets two invoices share a UETR; only a state built from a report can
  for (const i of invoices) {
    const first = (idx.get(lc(i.uetr)) ?? [])[0];
    if (first && lc(first.invoiceKey) !== lc(i.invoiceKey)) {
      issues.push({ code: "duplicate_uetr", message: `invoice ${displayText(i.endToEndId)} shares its UETR with invoice ${displayText(first.endToEndId)}: references to it are ignored`, invoiceKey: lc(i.invoiceKey) });
    }
  }

  const sum = (xs: Iterable<string>) => [...xs].reduce((t, x) => t + BigInt(x), 0n);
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
    // a displaced allocation is still in the state, so it is in the report: such a report is INVALID until it is withdrawn
    allocations: [...state.signed].sort(cmpAlloc),
  } satisfies Report);
}

// ---- strict report inspection: ONE set of validators for fromReport and checkReportRules

interface Problem {
  path: string;
  message: string;
}

const REPORT_KEYS = [
  "schema", "mode", "chainId", "token", "verifier", "ledger", "seq", "prevReportHash", "nonce", "createdAt", "batches", "events", "references", "allocations",
] as const;
const LEDGER_KEYS = ["id", "owner", "salt", "payers", "signers"] as const;
const HEX32_ANY = /^0x[0-9a-fA-F]{64}$/;
const errMsg = (e: unknown) => displayText(e instanceof Error ? e.message : String(e), 400);
/** the first field in which `raw` is not byte-for-byte its normalised form (uppercase hex, ...), or null */
const notCanonical = (raw: object, norm: object): string | null => {
  for (const k of Object.keys(norm)) if ((raw as Record<string, unknown>)[k] !== (norm as Record<string, unknown>)[k]) return k;
  return null;
};

/** Structural problem of a signed allocation (hex case ignored: that is judged by `notCanonical`), or null. */
function signedProblem(a: unknown): string | null {
  if (!isObj(a)) return "allocation is not an object";
  const extra = unknownKey(a, SIGNED_KEYS);
  if (extra !== undefined) return `unexpected field "${displayText(extra)}"`;
  for (const k of ["invoiceKey", "instructionHash", "txHash", "digest"] as const) {
    if (typeof a[k] !== "string" || !HEX32_ANY.test(a[k] as string)) return `${k} must be 32 bytes of hex`;
  }
  if (!validLogIndex(a.logIndex)) return "logIndex must be a uint32 number";
  if (parseUint(a.amount) === null) return "amount must be a canonical integer decimal string no larger than uint256 max";
  if (a.basis !== "treasury-decision") return 'basis must be "treasury-decision"';
  if (typeof a.signer !== "string" || !ADDR.test(a.signer)) return "signer must be a 20-byte address";
  if (typeof a.signature !== "string" || !/^0x([0-9a-fA-F]{2})*$/.test(a.signature)) return "signature must be hex bytes";
  return null;
}

function referenceProblem(a: unknown): string | null {
  if (!isObj(a)) return "reference is not an object";
  const extra = unknownKey(a, REFERENCE_KEYS);
  if (extra !== undefined) return `unexpected field "${displayText(extra)}"`;
  for (const k of ["invoiceKey", "txHash"] as const) if (typeof a[k] !== "string" || !HEX32_ANY.test(a[k] as string)) return `${k} must be 32 bytes of hex`;
  if (!validLogIndex(a.logIndex)) return "logIndex must be a uint32 number";
  if (parseUint(a.amount) === null) return "amount must be a canonical integer decimal string no larger than uint256 max";
  return null;
}

interface Inspected {
  problems: Problem[];
  /** null when the ledger header is structurally broken */
  ledger: Report["ledger"] | null;
  /** headers as given, with their instructions normalised (structurally broken instructions are left out) */
  batches: { header: Batch; instructions: Instruction[] }[];
  /** normalised, structurally valid pieces; whatever is broken is in `problems` instead */
  events: TransferEvent[];
  references: ReferenceAllocation[];
  allocations: SignedAllocation[];
}

/**
 * Validate a whole report with the SAME validators the engine applies on import (shapeBatchHeader, shapeInstruction,
 * normEvent) plus the report-only rule that everything is already in canonical form (lowercase hex, canonical
 * integers, sorted ledger lists, no unknown fields). Never throws, never coerces: a broken piece is reported with
 * its path and left out of the normalised lists.
 */
function inspectReport(report: unknown): Inspected {
  const out: Inspected = { problems: [], ledger: null, batches: [], events: [], references: [], allocations: [] };
  const add = (path: string, message: string) => out.problems.push({ path, message });
  if (!isObj(report)) {
    add("report", "is not an object");
    return out;
  }
  const extra = unknownKey(report, REPORT_KEYS);
  if (extra !== undefined) add(displayText(extra), "unexpected field");
  if (report.schema !== REPORT_SCHEMA) add("schema", `must be ${REPORT_SCHEMA}`);
  if (report.chainId !== CHAIN_ID) add("chainId", `must be ${CHAIN_ID}`);
  if (report.token !== QUSDC) add("token", "must be the lowercase QUSDC address");
  if (report.mode !== "mainnet" && report.mode !== "local-fixture") add("mode", 'must be "mainnet" or "local-fixture"');
  if (typeof report.verifier !== "string" || !/^0x[0-9a-f]{40}$/.test(report.verifier)) add("verifier", "must be a lowercase 20-byte address");

  // ledger
  const l = report.ledger;
  if (!isObj(l)) add("ledger", "is not an object");
  else {
    const before = out.problems.length;
    const lx = unknownKey(l, LEDGER_KEYS);
    if (lx !== undefined) add("ledger", `unexpected field "${displayText(lx)}"`);
    if (typeof l.id !== "string" || !/^0x[0-9a-f]{64}$/.test(l.id)) add("ledger.id", "must be 32 bytes of lowercase hex");
    if (typeof l.salt !== "string" || !/^0x[0-9a-f]{64}$/.test(l.salt)) add("ledger.salt", "must be 32 bytes of lowercase hex");
    if (typeof l.owner !== "string" || !/^0x[0-9a-f]{40}$/.test(l.owner)) add("ledger.owner", "must be a lowercase 20-byte address");
    for (const k of ["payers", "signers"] as const) {
      const xs = l[k];
      if (!Array.isArray(xs) || xs.some((x) => typeof x !== "string" || !/^0x[0-9a-f]{40}$/.test(x))) add(`ledger.${k}`, "must be an array of lowercase 20-byte addresses");
      else if (xs.some((x, i) => i > 0 && (xs[i - 1] as string) >= (x as string))) add(`ledger.${k}`, "must be sorted and free of duplicates");
    }
    if (out.problems.length === before) out.ledger = l as unknown as Report["ledger"];
  }

  // batches and instructions
  if (!Array.isArray(report.batches)) add("batches", "must be an array");
  else {
    report.batches.forEach((b: unknown, bi: number) => {
      const bp = `batches[${bi}]`;
      let clean = true;
      try {
        shapeBatchHeader(b as Batch);
      } catch (e) {
        clean = false;
        add(bp, errMsg(e));
      }
      if (!isObj(b) || !Array.isArray(b.instructions)) return;
      if (typeof b.batchId === "string" && HEX32_ANY.test(b.batchId) && b.batchId !== b.batchId.toLowerCase()) {
        clean = false;
        add(`${bp}.batchId`, "must be lowercase");
      }
      const norms: Instruction[] = [];
      b.instructions.forEach((raw: unknown, ii: number) => {
        try {
          // the batch/instruction msgId consistency is reported here but does not drop the instruction from the rule checks
          const ownMsgId = isObj(raw) && typeof raw.msgId === "string" ? raw.msgId : (b.msgId as string);
          if (ownMsgId !== b.msgId) add(`${bp}.instructions[${ii}]`, "instruction.msgId differs from batch.msgId");
          const norm = shapeInstruction(raw as Instruction, ownMsgId);
          const nc = notCanonical(raw as object, norm);
          if (nc !== null) {
            clean = false;
            add(`${bp}.instructions[${ii}]`, `${nc} is not in canonical (lowercase) form`);
          }
          norms.push(norm);
        } catch (e) {
          clean = false;
          add(`${bp}.instructions[${ii}]`, errMsg(e));
        }
      });
      if (clean && batchIdOf(b.msgId as string, norms.map((i) => i.instructionHash)) !== b.batchId) add(bp, "batchId does not match the batch's msgId and instructions");
      out.batches.push({ header: b as unknown as Batch, instructions: norms });
    });
  }

  // events
  if (!Array.isArray(report.events)) add("events", "must be an array");
  else {
    report.events.forEach((raw: unknown, i: number) => {
      try {
        const norm = normEvent(raw as TransferEvent);
        const nc = notCanonical(raw as object, norm);
        if (nc !== null) add(`events[${i}]`, `${nc} is not in canonical (lowercase) form`);
        out.events.push(norm);
      } catch (e) {
        add(`events[${i}]`, errMsg(e));
      }
    });
  }

  // references
  if (!Array.isArray(report.references)) add("references", "must be an array");
  else {
    report.references.forEach((raw: unknown, i: number) => {
      const p = referenceProblem(raw);
      if (p !== null) return add(`references[${i}]`, p);
      const r = raw as ReferenceAllocation;
      const norm: ReferenceAllocation = { invoiceKey: lc(r.invoiceKey), txHash: lc(r.txHash), logIndex: r.logIndex, amount: r.amount };
      const nc = notCanonical(r, norm);
      if (nc !== null) add(`references[${i}]`, `${nc} is not in canonical (lowercase) form`);
      out.references.push(norm);
    });
  }

  // signed allocations
  if (!Array.isArray(report.allocations)) add("allocations", "must be an array");
  else {
    report.allocations.forEach((raw: unknown, i: number) => {
      const p = signedProblem(raw);
      if (p !== null) return add(`allocations[${i}]`, p);
      const norm = normSigned(raw as SignedAllocation);
      const nc = notCanonical(raw as object, norm);
      if (nc !== null) add(`allocations[${i}]`, `${nc} is not in canonical (lowercase) form`);
      out.allocations.push(norm);
    });
  }
  return out;
}

/**
 * Rebuild a state from a report. The report is validated with the same strict rules as checkReportRules'
 * `malformed_report` (types, ranges, canonical form) and a problem THROWS a LedgerInputError("report_invalid")
 * naming the path: an unparseable number is never read as zero. Semantic rules (signatures, caps, hashes) are NOT
 * checked here: use checkReportRules for that. The report's `references` are ignored (always re-derived);
 * duplicate keys keep the first occurrence.
 */
export function fromReport(report: Report): LedgerState {
  const ins = inspectReport(report);
  if (ins.problems.length > 0 || ins.ledger === null) {
    throw new LedgerInputError("report_invalid", `${ins.problems.length} problem(s): ${ins.problems.slice(0, 3).map((p) => `${p.path}: ${p.message}`).join("; ")}`);
  }
  const r = clone(report);
  const instructions = new Map<Hex32, Instruction>();
  const batches = new Map<Hex32, BatchRecord>();
  for (const b of ins.batches) {
    const keys: Hex32[] = [];
    for (const i of clone(b.instructions)) {
      const k = lc(i.invoiceKey);
      if (!instructions.has(k)) instructions.set(k, i);
      keys.push(k);
    }
    batches.set(b.header.batchId, {
      batchId: b.header.batchId, msgId: b.header.msgId, version: b.header.version, source: b.header.source,
      ...(b.header.gatewayRecordId !== undefined ? { gatewayRecordId: b.header.gatewayRecordId } : {}), invoiceKeys: keys,
    });
  }
  const events = new Map<string, TransferEvent>();
  for (const e of clone(ins.events)) {
    const k = evKeyOf(e);
    if (!events.has(k)) events.set(k, e);
  }
  return { cfg: { ledger: r.ledger, verifier: r.verifier, mode: r.mode }, batches, instructions, events, signed: clone(ins.allocations) };
}

// ---------------------------------------------------------------------------------------------------------
// report check (pure, no chain)

export type ReportFailureCode =
  | RejectCode
  | "ledger_id_mismatch"
  | "references_mismatch"
  | "reference_displaced"
  | "digest_mismatch"
  | "invoice_key_mismatch"
  | "duplicate_event"
  | "duplicate_uetr"
  | "wrong_verifier"
  | "malformed_report";

export interface ReportFailure {
  code: string;
  message: string;
  invoiceKey?: Hex32;
  eventKey?: string;
}

/**
 * Everything in SPEC §8 checks 2, 5, 6 and 7 that needs no chain access. Collects ALL failures. Never throws and
 * never coerces: a piece that the engine's own import validators would refuse is a `malformed_report` with its
 * path, and is then left out of the rule checks. Pass `expectedVerifier` (the pinned ReportAnchor, or the
 * registry the person running the check trusts) to get `wrong_verifier` for any other address; the engine
 * itself pins nothing.
 */
export async function checkReportRules(report: Report, opts: { expectedVerifier?: Address } = {}): Promise<{ ok: boolean; failures: ReportFailure[] }> {
  const failures: ReportFailure[] = [];
  const fail = (code: ReportFailureCode, message: string, extra: { invoiceKey?: Hex32; eventKey?: string } = {}) => {
    failures.push({ code, message, ...extra });
  };
  const ins = inspectReport(report);
  for (const p of ins.problems) fail("malformed_report", `${p.path}: ${p.message}`);
  if (!isObj(report)) return { ok: false, failures };

  if (opts.expectedVerifier !== undefined && (typeof report.verifier !== "string" || lc(report.verifier) !== lc(opts.expectedVerifier))) {
    fail("wrong_verifier", `report.verifier ${displayText(report.verifier)} is not the expected registry ${displayText(opts.expectedVerifier)}`);
  }

  const ledger = ins.ledger;
  if (ledger !== null && ledgerIdOf(ledger.owner, ledger.salt).toLowerCase() !== ledger.id) {
    fail("ledger_id_mismatch", "ledger.id is not keccak256(abi.encode(owner, salt))");
  }
  const ledgerId = (ledger?.id ?? "0x") as Hex32;

  // instructions: unique invoiceKey, derived key and hash, unique UETR
  const instructions = new Map<Hex32, Instruction>();
  const uetrOwner = new Map<string, Hex32>();
  for (const b of ins.batches) {
    for (const i of b.instructions) {
      const key = lc(i.invoiceKey);
      if (instructions.has(key)) {
        fail("instruction_conflict", `invoiceKey ${key} appears more than once in the report`, { invoiceKey: key });
        continue;
      }
      instructions.set(key, i);
      if (ledger !== null && invoiceKeyOf(ledgerId, i.msgId, i.pmtInfId, i.endToEndId) !== key) {
        fail("invoice_key_mismatch", `invoiceKey of ${displayText(i.endToEndId)} does not match its identifiers and this ledger`, { invoiceKey: key });
      }
      if (instructionHashOf(i) !== lc(i.instructionHash)) {
        fail("instruction_hash_mismatch", `instructionHash of ${displayText(i.endToEndId)} does not match its content`, { invoiceKey: key });
      }
      const owner = uetrOwner.get(lc(i.uetr));
      if (owner === undefined) uetrOwner.set(lc(i.uetr), key);
      else fail("duplicate_uetr", `invoice ${displayText(i.endToEndId)} has the same UETR as invoice ${owner}: a UETR belongs to one invoice per ledger`, { invoiceKey: key });
    }
  }

  // events: unique key
  const events = new Map<string, TransferEvent>();
  for (const e of ins.events) {
    const key = evKeyOf(e);
    if (events.has(key)) fail("duplicate_event", `event ${key} appears more than once`, { eventKey: key });
    else events.set(key, e);
  }

  if (ledger === null || typeof report.verifier !== "string" || !ADDR.test(report.verifier)) {
    // without a usable ledger header (id, payers, signers, verifier) no allocation can be judged at all
    fail("malformed_report", "ledger header is unusable, allocations were not judged");
    return { ok: false, failures };
  }
  const cfg: LedgerConfig = { ledger, verifier: report.verifier, mode: report.mode };
  const ctx = ctxOf({ cfg, instructions, events });
  const signed = ins.allocations;

  // signed allocations: signature, binding, counterparty, uniqueness
  const pairs = new Map<string, number>();
  for (const a of signed) {
    const ek = allocEventKey(a);
    for (const f of await allocationFailures(ctx, a)) fail(f.code, `${f.detail} [allocation ${a.invoiceKey} / ${ek}]`, { invoiceKey: a.invoiceKey, eventKey: ek });
    const pk = pairKey(a.invoiceKey, ek);
    pairs.set(pk, (pairs.get(pk) ?? 0) + 1);
    if (pairs.get(pk) === 2) fail("duplicate_pair_conflict", "more than one signed allocation for the same invoice and event", { invoiceKey: a.invoiceKey, eventKey: ek });
  }

  // references must equal the references-first recomputation, and no signed allocation may be displaced
  const resolution = resolve({ cfg, instructions, events, signed });
  const sigOf = (r: ReferenceAllocation) => `${lc(r.invoiceKey)}|${lc(r.txHash)}|${r.logIndex}|${r.amount}`;
  const want = new Map<string, ReferenceAllocation>(resolution.refs.map((r) => [sigOf(r), r]));
  const have = new Map<string, ReferenceAllocation>(ins.references.map((r) => [sigOf(r), r]));
  for (const [k, r] of want) if (!have.has(k)) fail("references_mismatch", `missing chain-reference allocation of ${r.amount} to ${r.invoiceKey} from ${allocEventKey(r)}`, { invoiceKey: lc(r.invoiceKey), eventKey: allocEventKey(r) });
  for (const [k, r] of have) if (!want.has(k)) fail("references_mismatch", `unsupported chain-reference allocation of ${r.amount} to ${r.invoiceKey} from ${allocEventKey(r)}`, { invoiceKey: lc(r.invoiceKey), eventKey: allocEventKey(r) });
  if (ins.references.length !== have.size) fail("references_mismatch", "references contains duplicate entries");
  // a pure overflow (no reference is a claimant) is reported by the cap codes below, not as a displacement
  for (const d of resolution.displaced) {
    if (d.byReference) fail("reference_displaced", displacementMessage(d, instructions), { invoiceKey: d.claimant, eventKey: d.eventKey });
  }

  // caps over everything the report claims (references + signed, displaced ones included)
  const evTotals = new Map<string, bigint>();
  const invTotals = new Map<string, bigint>();
  for (const r of [...ins.references, ...signed]) {
    const n = bn(r.amount, "allocation amount");
    const ek = allocEventKey(r);
    if (events.has(ek)) tally(evTotals, ek, n);
    if (instructions.has(lc(r.invoiceKey))) tally(invTotals, lc(r.invoiceKey), n);
  }
  for (const [ek, total] of evTotals) {
    const value = bn((events.get(ek) as TransferEvent).value, "event value");
    if (total > value) fail("event_overallocated", `event ${ek} has ${total} allocated but transferred only ${value}`, { eventKey: ek });
  }
  for (const [ik, total] of invTotals) {
    const amount = bn((instructions.get(ik as Hex32) as Instruction).amount, "instruction amount");
    if (total > amount) fail("invoice_overallocated", `invoice ${ik} has ${total} allocated but is worth only ${amount}`, { invoiceKey: ik as Hex32 });
  }

  return { ok: failures.length === 0, failures };
}
