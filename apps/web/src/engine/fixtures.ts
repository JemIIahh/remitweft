/** Fixture data for the mock engine. Every hash and address here is made up; nothing exists on QIE. */
import {
  CHAIN_ID,
  QUSDC,
  encodeRefSuffix,
  instructionHashOf,
  invoiceKeyOf,
  keccakUtf8,
  ledgerIdOf,
  uuidToHex16,
  type Address,
  type Batch,
  type Hex16,
  type Hex32,
  type Instruction,
  type TransferEvent,
} from "@remitweft/core";
import { DEMO_SIGNER_ADDRESS } from "../wallet/signer";
import type { MockState } from "./mock-rules";

export const PAYER: Address = "0x7a1c5e0b2d94f3a86b05c1e7d2f4a9b3c8e61d05";
export const KESTREL: Address = "0x4be2f9a1c7d3058e6a1b9c4d72f0e3a5b8d61c9e";
export const HALDEN: Address = "0x2f90c4d7a1e8b36f5d02c9a47be1038d6f5a2c71";
export const OWNER: Address = "0x91d0b3a47e5c2f68a1d9e03b7c45f2a86d1e0c37";
export const VERIFIER: Address = "0x5e1f0a9c3b7d2468e0f1a2b3c4d5e6f708192a3b";
export const OTHER_SIGNER: Address = "0xc3e5a7f19b2d4608e3a5c7f19b2d4608e3a5c7f1";
export const DEBTOR_NAME = "Northgate Treasury";

export const SALT: Hex32 = keccakUtf8("remitweft/fixture/salt/1");
export const LEDGER_ID: Hex32 = ledgerIdOf(OWNER, SALT);

export const UETR = {
  A: "d9a4f1c2-6b83-4e57-a0d2-31c7e5b98f64",
  B: "3e7b92a0-c4d1-4f68-8a35-b6e0d17c9a42",
  P: "a2c8e5f1-0b47-4d93-b6a8-7f1d3e9c5042",
  Q: "71f3b0d8-92ce-4a15-8e6b-c04d2a9f7e31",
} as const;

export interface InvoiceSeed {
  msgId: string;
  pmtInfId: string;
  endToEndId: string;
  uetr: string;
  creditorName: string;
  creditorWallet: Address;
  /** base units */
  amount: string;
}

export function mkInstruction(s: InvoiceSeed): Instruction {
  const rest = {
    msgId: s.msgId,
    pmtInfId: s.pmtInfId,
    endToEndId: s.endToEndId,
    instrId: `${s.endToEndId}-I`,
    uetr: uuidToHex16(s.uetr) as Hex16,
    uetrOrigin: "file" as const,
    debtorWallet: PAYER,
    creditorWallet: s.creditorWallet,
    creditorName: s.creditorName,
    currency: "QUSDC" as const,
    amount: s.amount,
  };
  return { invoiceKey: invoiceKeyOf(LEDGER_ID, s.msgId, s.pmtInfId, s.endToEndId), instructionHash: instructionHashOf(rest), ...rest };
}

export const SEEDS = {
  A: { msgId: "RW-2026-11-001", pmtInfId: "PMT-KESTREL-01", endToEndId: "INV-A", uetr: UETR.A, creditorName: "Kestrel Textiles Ltd", creditorWallet: KESTREL, amount: "50000000" },
  B: { msgId: "RW-2026-11-001", pmtInfId: "PMT-KESTREL-01", endToEndId: "INV-B", uetr: UETR.B, creditorName: "Kestrel Textiles Ltd", creditorWallet: KESTREL, amount: "50000000" },
  P: { msgId: "RW-2026-11-002", pmtInfId: "PMT-KESTREL-02", endToEndId: "INV-P", uetr: UETR.P, creditorName: "Kestrel Textiles Ltd", creditorWallet: KESTREL, amount: "50000000" },
  Q: { msgId: "RW-2026-11-002", pmtInfId: "PMT-HALDEN-01", endToEndId: "INV-Q", uetr: UETR.Q, creditorName: "Halden Dye Works", creditorWallet: HALDEN, amount: "120000000" },
  /** only in the sample file: not on the ledger until imported */
  C: { msgId: "RW-2026-11-001", pmtInfId: "PMT-HALDEN-01", endToEndId: "INV-C", uetr: "58b0e7a4-3d19-4c62-9f85-e1a7c03b6d20", creditorName: "Halden Dye Works", creditorWallet: HALDEN, amount: "120000000" },
} satisfies Record<string, InvoiceSeed>;

export function mkBatch(source: Batch["source"], instructions: Instruction[]): Batch {
  const msgId = instructions[0]?.msgId ?? "RW-0";
  return { batchId: keccakUtf8(`batch/${msgId}/${instructions.map((i) => i.endToEndId).join(",")}`), msgId, version: "pain.001.001.09", source, instructions };
}

export function mkEvent(label: string, blockNumber: number, value: string, uetr?: string, to: Address = KESTREL): TransferEvent {
  const ref = uetr ? { refSuffix: encodeRefSuffix(uuidToHex16(uetr) as Hex16) } : {};
  return {
    chainId: CHAIN_ID,
    token: QUSDC,
    txHash: keccakUtf8(`fixture/tx/${label}`),
    logIndex: 0,
    blockNumber,
    blockHash: keccakUtf8(`fixture/block/${blockNumber}`),
    from: PAYER,
    to,
    value,
    ...ref,
  };
}

export function baseState(batches: Batch[], events: TransferEvent[]): MockState {
  return {
    mode: "local-fixture",
    token: QUSDC,
    verifier: VERIFIER,
    ledger: { id: LEDGER_ID, owner: OWNER, salt: SALT, payers: [PAYER], signers: [DEMO_SIGNER_ADDRESS, OTHER_SIGNER] },
    batches,
    events,
    signed: [],
    seq: 1,
    nonce: keccakUtf8("remitweft/fixture/nonce/1"),
    createdAt: "2026-11-26T09:30:00.000Z",
  };
}

/** S1: two equal invoices to one supplier, one plain transfer equal to one of them. */
export const s1State = () =>
  baseState([mkBatch("sample", [mkInstruction(SEEDS.A), mkInstruction(SEEDS.B)])], [mkEvent("plain-50", 4218907, "50000000")]);

/** S4: INV-P is paid by two partial transfers that each carry its reference. INV-Q is owed to someone else and untouched. */
export const s4State = () =>
  baseState(
    [mkBatch("sample", [mkInstruction(SEEDS.P), mkInstruction(SEEDS.Q)])],
    [mkEvent("ref-25-a", 4219330, "25000000", UETR.P), mkEvent("ref-25-b", 4219341, "25000000", UETR.P)],
  );
