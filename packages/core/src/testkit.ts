/**
 * Deterministic fixtures for RemitWeft tests (import from "@remitweft/core/testkit").
 *
 * EVERYTHING here is public test material. The private keys are derived from fixed labels and are NOT secret:
 * never fund these accounts and never use them outside tests and local fixtures (`mode: "local-fixture"`).
 */
import { keccak256, toBytes, type LocalAccount } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { allocationDigest, allocationMessage, signAllocation } from "./eip712.js";
import { eventKey as eventKeyOf, instructionHashOf, invoiceKeyOf, ledgerIdOf } from "./hash.js";
import { parseDecimalAmount, batchIdOf } from "./pain001.js";
import {
  addEvents, addSignedAllocation, createLedger, getInstruction, importBatch, type LedgerConfig, type LedgerState,
} from "./reconcile.js";
import { encodeRefSuffix } from "./reference.js";
import { BASIS_TREASURY_DECISION, CHAIN_ID, PAIN001_VERSION, QUSDC } from "./constants.js";
import type {
  Address, Batch, Hex, Hex16, Hex32, Instruction, InstructionSource, ReferenceAllocation, Report, SignedAllocation, TransferEvent,
} from "./types.js";

const keyFor = (label: string) => keccak256(toBytes(`remitweft-testkit/key/${label}`));

/** Fixed viem accounts. `treasury` is both the ledger owner and its authorised signer. */
export const accounts = {
  treasury: privateKeyToAccount(keyFor("treasury")),
  payer: privateKeyToAccount(keyFor("payer")),
  supplier: privateKeyToAccount(keyFor("supplier")),
  supplier2: privateKeyToAccount(keyFor("supplier2")),
  /** a second signer that is NOT authorised on the test ledger */
  outsider: privateKeyToAccount(keyFor("outsider")),
} as const;

const addr = (a: { address: string }) => a.address.toLowerCase() as Address;
export const TREASURY = addr(accounts.treasury);
export const PAYER = addr(accounts.payer);
export const SUPPLIER = addr(accounts.supplier);
export const SUPPLIER2 = addr(accounts.supplier2);
export const OUTSIDER = addr(accounts.outsider);

/** Fixed fake ReportAnchor address: the EIP-712 verifyingContract in every test. */
export const TEST_VERIFIER = "0x00000000000000000000000000000000000000aa" as Address;
/** A different fake verifier, for wrong-verifier tests. */
export const OTHER_VERIFIER = "0x00000000000000000000000000000000000000bb" as Address;
export const TEST_SALT = keccak256(toBytes("remitweft-testkit/salt")) as Hex32;
export const OTHER_SALT = keccak256(toBytes("remitweft-testkit/other-salt")) as Hex32;

/** "50" or "50.5" -> 50_000_000n / 50_500_000n (QUSDC base units, string math). */
export const usdc = (x: number | string): bigint => parseDecimalAmount(String(x));

export interface LedgerOverrides {
  owner?: Address;
  salt?: Hex32;
  payers?: Address[];
  signers?: Address[];
  verifier?: Address;
  mode?: LedgerConfig["mode"];
}

export function testLedgerConfig(o: LedgerOverrides = {}): LedgerConfig {
  const owner = o.owner ?? TREASURY;
  const salt = o.salt ?? TEST_SALT;
  return {
    ledger: { id: ledgerIdOf(owner, salt), owner, salt, payers: o.payers ?? [PAYER], signers: o.signers ?? [TREASURY] },
    verifier: o.verifier ?? TEST_VERIFIER,
    mode: o.mode ?? "local-fixture",
  };
}

/** An empty ledger: payer = PAYER, authorised signer = TREASURY, verifier = TEST_VERIFIER. */
export const freshLedger = (o: LedgerOverrides = {}): LedgerState => createLedger(testLedgerConfig(o));

// ---------------------------------------------------------------------------------------------------------
// builders

export interface InstructionSpec {
  endToEndId: string;
  /** base units */
  amount: bigint;
  pmtInfId?: string;
  instrId?: string;
  creditor?: Address;
  creditorName?: string;
  debtor?: Address;
  uetr?: Hex16;
}

const h16 = (label: string): Hex16 => ("0x" + keccak256(toBytes(label)).slice(2, 34)) as Hex16;

export function makeInstruction(ledgerId: Hex32, msgId: string, s: InstructionSpec): Instruction {
  const pmtInfId = s.pmtInfId ?? "PMT-1";
  const base: Omit<Instruction, "invoiceKey" | "instructionHash"> = {
    msgId,
    pmtInfId,
    endToEndId: s.endToEndId,
    ...(s.instrId !== undefined ? { instrId: s.instrId } : {}),
    uetr: s.uetr ?? h16(`remitweft-testkit/uetr/${msgId}/${pmtInfId}/${s.endToEndId}`),
    uetrOrigin: "file",
    debtorWallet: s.debtor ?? PAYER,
    creditorWallet: s.creditor ?? SUPPLIER,
    creditorName: s.creditorName ?? "Acme Supplies Ltd",
    currency: "QUSDC",
    amount: s.amount.toString(),
  };
  return { invoiceKey: invoiceKeyOf(ledgerId, msgId, pmtInfId, s.endToEndId), instructionHash: instructionHashOf(base), ...base };
}

export function makeBatch(ledgerId: Hex32, msgId: string, specs: InstructionSpec[], source: InstructionSource = "sample"): Batch {
  const instructions = specs.map((s) => makeInstruction(ledgerId, msgId, s));
  return {
    batchId: batchIdOf(msgId, instructions.map((i) => i.instructionHash)),
    msgId,
    version: PAIN001_VERSION,
    source,
    instructions,
  };
}

export interface EventSpec {
  /** names the transaction: txHash = keccak256("remitweft-testkit/tx/<id>") */
  id: string;
  /** base units */
  value: bigint;
  from?: Address;
  to?: Address;
  logIndex?: number;
  blockNumber?: number;
  refSuffix?: Hex;
}

/** A plausible QUSDC Transfer event (chain 1990). Block hash is derived from the block number. */
export function makeEvent(s: EventSpec): TransferEvent {
  const blockNumber = s.blockNumber ?? 5_000_000;
  return {
    chainId: CHAIN_ID,
    token: QUSDC,
    txHash: keccak256(toBytes(`remitweft-testkit/tx/${s.id}`)),
    logIndex: s.logIndex ?? 0,
    blockNumber,
    blockHash: keccak256(toBytes(`remitweft-testkit/block/${blockNumber}`)),
    from: s.from ?? PAYER,
    to: s.to ?? SUPPLIER,
    value: s.value.toString(),
    ...(s.refSuffix !== undefined ? { refSuffix: s.refSuffix } : {}),
  };
}

/** An event whose payment tx carried the RWFT reference for `instruction` (SPEC §3). */
export function makeReferencedEvent(s: Omit<EventSpec, "refSuffix" | "to"> & { instruction: Instruction | { uetr: Hex16; creditorWallet: Address } }): TransferEvent {
  const { instruction, ...rest } = s;
  return makeEvent({ ...rest, to: instruction.creditorWallet, refSuffix: encodeRefSuffix(instruction.uetr) });
}

export interface SignOptions {
  /** default: accounts.treasury */
  signer?: LocalAccount;
  /** sign for a different verifier contract */
  verifier?: Address;
  /** sign for a different ledger */
  ledgerId?: Hex32;
  /** override the instructionHash that is bound */
  instructionHash?: Hex32;
}

/** A correctly formed SignedAllocation for `state`'s ledger (overridable, to build bad ones on purpose). */
export async function signFor(
  state: LedgerState,
  invoiceKey: Hex32,
  event: { txHash: Hex32; logIndex: number },
  amount: bigint,
  opts: SignOptions = {},
): Promise<SignedAllocation> {
  const ins = getInstruction(state, invoiceKey);
  const instructionHash = opts.instructionHash ?? ins?.instructionHash;
  if (!instructionHash) throw new Error(`signFor: unknown invoice ${invoiceKey}`);
  const signer = opts.signer ?? accounts.treasury;
  const verifier = opts.verifier ?? state.cfg.verifier;
  const msg = allocationMessage({
    ledgerId: opts.ledgerId ?? state.cfg.ledger.id, invoiceKey, instructionHash, token: QUSDC, txHash: event.txHash, logIndex: event.logIndex, amount,
    basis: BASIS_TREASURY_DECISION,
  });
  return {
    invoiceKey, instructionHash, txHash: event.txHash, logIndex: event.logIndex, amount: amount.toString(), basis: "treasury-decision",
    signer: signer.address.toLowerCase() as Address,
    signature: await signAllocation(signer, verifier, msg),
    digest: allocationDigest(verifier, msg),
  };
}

/** Add a signed allocation and insist it is accepted (fixture building). */
export async function mustSign(state: LedgerState, a: SignedAllocation): Promise<LedgerState> {
  const r = await addSignedAllocation(state, a);
  if (!r.ok) throw new Error(`testkit: allocation unexpectedly rejected: ${r.code} (${r.detail})`);
  return r.state;
}

// ---------------------------------------------------------------------------------------------------------
// scenarios (SPEC §9). Each returns a ready state plus handles on what it built.

export interface Scenario {
  state: LedgerState;
  /** first / second imported invoice (S6 also has `C`) */
  A: Instruction;
  B: Instruction;
  C?: Instruction;
  events: Record<string, TransferEvent>;
  /** accepted ones are already in `state`; the ones named in the scenario doc are NOT */
  allocations: Record<string, SignedAllocation>;
}

const TWO_INVOICES: InstructionSpec[] = [
  { endToEndId: "INV-A", amount: usdc(50) },
  { endToEndId: "INV-B", amount: usdc(50) },
];

async function twoInvoices(): Promise<{ state: LedgerState; A: Instruction; B: Instruction }> {
  const empty = freshLedger();
  const batch = makeBatch(empty.cfg.ledger.id, "MSG-S", TWO_INVOICES);
  const { state } = importBatch(empty, batch);
  return { state, A: batch.instructions[0] as Instruction, B: batch.instructions[1] as Instruction };
}

export const scenario = {
  /** S1: two equal invoices (A, B) to one supplier + one plain 50 transfer. Both unresolved, the event ambiguous. */
  async S1(): Promise<Scenario> {
    const { state, A, B } = await twoInvoices();
    const E1 = makeEvent({ id: "S1-plain-50", value: usdc(50) });
    return { state: addEvents(state, [E1]), A, B, events: { E1 }, allocations: {} };
  },

  /** S2: the 50 is signed to A (accepted, in state). `allocations.toB` is the same event to B: the engine must reject it. */
  async S2(): Promise<Scenario> {
    const s1 = await scenario.S1();
    const E1 = s1.events.E1 as TransferEvent;
    const toA = await signFor(s1.state, s1.A.invoiceKey, E1, usdc(50));
    const toB = await signFor(s1.state, s1.B.invoiceKey, E1, usdc(50));
    return { ...s1, state: await mustSign(s1.state, toA), allocations: { toA, toB } };
  },

  /** S3: sign A only. A settled (SIGNER), B outstanding... or unresolved if a candidate remains; here the event is used up. */
  async S3(): Promise<Scenario> {
    const s1 = await scenario.S1();
    const E1 = s1.events.E1 as TransferEvent;
    const toA = await signFor(s1.state, s1.A.invoiceKey, E1, usdc(50));
    return { ...s1, state: await mustSign(s1.state, toA), allocations: { toA } };
  },

  /** S4: two 25 transfers carrying A's reference. A settled with zero signatures (CHAIN). */
  async S4(): Promise<Scenario> {
    const { state, A, B } = await twoInvoices();
    const R1 = makeReferencedEvent({ id: "S4-ref-1", value: usdc(25), instruction: A, blockNumber: 5_000_001 });
    const R2 = makeReferencedEvent({ id: "S4-ref-2", value: usdc(25), instruction: A, blockNumber: 5_000_002 });
    return { state: addEvents(state, [R1, R2]), A, B, events: { R1, R2 }, allocations: {} };
  },

  /** S5: S3's state plus `replay` (identical to toA: duplicate) and `conflict` (same pair, 40 instead of 50). */
  async S5(): Promise<Scenario> {
    const s3 = await scenario.S3();
    const E1 = s3.events.E1 as TransferEvent;
    const toA = s3.allocations.toA as SignedAllocation;
    const replay = { ...toA };
    const conflict = await signFor(s3.state, s3.A.invoiceKey, E1, usdc(40));
    return { ...s3, allocations: { toA, replay, conflict } };
  },

  /**
   * S6 base (tamper target): three invoices of 50. A signed 50 from plain E1, B signed 30 from plain E2,
   * C chain-referenced by E3 (50). Two signatures, one derived reference.
   */
  async S6(): Promise<Scenario> {
    const empty = freshLedger();
    const batch = makeBatch(empty.cfg.ledger.id, "MSG-S6", [
      { endToEndId: "INV-A", amount: usdc(50) },
      { endToEndId: "INV-B", amount: usdc(50) },
      { endToEndId: "INV-C", amount: usdc(50) },
    ]);
    const [A, B, C] = batch.instructions as [Instruction, Instruction, Instruction];
    const E1 = makeEvent({ id: "S6-E1", value: usdc(50), blockNumber: 5_000_001 });
    const E2 = makeEvent({ id: "S6-E2", value: usdc(50), blockNumber: 5_000_002 });
    const E3 = makeReferencedEvent({ id: "S6-E3", value: usdc(50), instruction: C, blockNumber: 5_000_003 });
    let state = addEvents(importBatch(empty, batch).state, [E1, E2, E3]);
    const toA = await signFor(state, A.invoiceKey, E1, usdc(50));
    state = await mustSign(state, toA);
    const toB = await signFor(state, B.invoiceKey, E2, usdc(30));
    state = await mustSign(state, toB);
    return { state, A, B, C, events: { E1, E2, E3 }, allocations: { toA, toB } };
  },
};

// ---------------------------------------------------------------------------------------------------------
// tampering: each returns a mutated DEEP COPY of the report; the input is never modified

const copy = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const edit = (report: Report, f: (r: Report) => void): Report => {
  const r = copy(report);
  f(r);
  return r;
};
const at = <T>(xs: T[], i: number, what: string): T => {
  const x = xs[i];
  if (x === undefined) throw new Error(`tamper: no ${what} at index ${i}`);
  return x;
};

export const tamper = {
  /** change the amount of signed allocation `index` (signature and digest left as they were) */
  allocationAmount: (report: Report, index: number, amount: bigint | string): Report =>
    edit(report, (r) => { at(r.allocations, index, "allocation").amount = amount.toString(); }),
  /** point signed allocation `index` at another transaction */
  allocationTxHash: (report: Report, index: number, txHash: Hex32): Report =>
    edit(report, (r) => { at(r.allocations, index, "allocation").txHash = txHash; }),
  /** claim a different signer for signed allocation `index` (default: the unauthorised OUTSIDER) */
  allocationSigner: (report: Report, index: number, signer: Address = OUTSIDER): Report =>
    edit(report, (r) => { at(r.allocations, index, "allocation").signer = signer; }),
  /** append an extra signed allocation */
  addAllocation: (report: Report, a: SignedAllocation): Report => edit(report, (r) => { r.allocations.push(copy(a)); }),
  /** change an instruction's amount (its instructionHash field is left as it was) */
  instructionAmount: (report: Report, invoiceKey: Hex32, amount: bigint | string): Report =>
    edit(report, (r) => {
      const ins = r.batches.flatMap((b) => b.instructions).find((i) => i.invoiceKey === invoiceKey);
      if (!ins) throw new Error(`tamper: no instruction ${invoiceKey}`);
      ins.amount = amount.toString();
    }),
  /** change an event's transferred value */
  eventValue: (report: Report, txHash: Hex32, value: bigint | string): Report =>
    edit(report, (r) => {
      const e = r.events.find((x) => x.txHash === txHash);
      if (!e) throw new Error(`tamper: no event ${txHash}`);
      e.value = value.toString();
    }),
  /** delete derived reference `index` */
  dropReference: (report: Report, index: number): Report => edit(report, (r) => { at(r.references, index, "reference"); r.references.splice(index, 1); }),
  /** append a made-up reference */
  addReference: (report: Report, ref: ReferenceAllocation): Report => edit(report, (r) => { r.references.push(copy(ref)); }),
};

/** eventKey of a testkit event (convenience for assertions) */
export const keyOf = (e: { txHash: Hex32; logIndex: number }): string => eventKeyOf(CHAIN_ID, QUSDC, e.txHash, e.logIndex);

/** Fixed report metadata so `toReport` output is reproducible in tests. */
export const TEST_META = {
  seq: 1,
  prevReportHash: null,
  nonce: keccak256(toBytes("remitweft-testkit/nonce")) as Hex32,
  createdAt: "2026-11-26T00:00:00.000Z",
} as const;
