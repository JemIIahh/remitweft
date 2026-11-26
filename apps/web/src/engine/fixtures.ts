/**
 * Local-fixture scenarios (SPEC §9), built with the engine's own testkit builders.
 *
 * Everything here is PUBLIC test material: the testkit keys are derived from fixed labels and are not secret.
 * The ledger is `mode: "local-fixture"`, the "ReportAnchor" is a made-up address, and no transaction exists on QIE.
 * The UI shows a LOCAL FIXTURE banner for every session built from this file.
 */
import {
  addEvents,
  importBatch,
  uuidToHex16,
  type Address,
  type Hex16,
  type Hex32,
  type Instruction,
  type LedgerState,
  type TransferEvent,
} from "@remitweft/core";
import {
  OUTSIDER,
  PAYER,
  SUPPLIER,
  SUPPLIER2,
  TEST_META,
  TEST_VERIFIER,
  TREASURY,
  accounts,
  freshLedger,
  makeBatch,
  makeEvent,
  makeReferencedEvent,
  mustSign,
  signFor,
  usdc,
} from "@remitweft/core/testkit";
import type { ScenarioId } from "./api";

export { PAYER, TREASURY, TEST_VERIFIER };
export const KESTREL: Address = SUPPLIER;
export const HALDEN: Address = SUPPLIER2;
/** a signer that is NOT authorized on any fixture ledger */
export const OTHER_SIGNER: Address = OUTSIDER;
export const DEBTOR_NAME = "Northgate Treasury";
/** the testkit treasury key: owner and authorized signer of every fixture ledger. Public. Never fund it. */
export const DEMO_ACCOUNT = accounts.treasury;

/** report metadata for every fixture session: fixed, so the report hash is stable between runs */
export const FIXTURE_META = { ...TEST_META, createdAt: "2026-11-26T09:30:00.000Z" } as const;

export const UETR = {
  A: "d9a4f1c2-6b83-4e57-a0d2-31c7e5b98f64",
  B: "3e7b92a0-c4d1-4f68-8a35-b6e0d17c9a42",
  P: "a2c8e5f1-0b47-4d93-b6a8-7f1d3e9c5042",
  Q: "71f3b0d8-92ce-4a15-8e6b-c04d2a9f7e31",
  C: "58b0e7a4-3d19-4c62-9f85-e1a7c03b6d20",
} as const;

export interface InvoiceSeed {
  msgId: string;
  pmtInfId: string;
  endToEndId: string;
  uetr: string;
  creditorName: string;
  creditorWallet: Address;
  /** base units */
  amount: bigint;
}

const KESTREL_NAME = "Kestrel Textiles Ltd";
export const SEEDS = {
  A: { msgId: "RW-2026-11-001", pmtInfId: "PMT-1-KESTREL", endToEndId: "INV-A", uetr: UETR.A, creditorName: KESTREL_NAME, creditorWallet: KESTREL, amount: usdc(50) },
  B: { msgId: "RW-2026-11-001", pmtInfId: "PMT-1-KESTREL", endToEndId: "INV-B", uetr: UETR.B, creditorName: KESTREL_NAME, creditorWallet: KESTREL, amount: usdc(50) },
  P: { msgId: "RW-2026-11-002", pmtInfId: "PMT-1-KESTREL", endToEndId: "INV-P", uetr: UETR.P, creditorName: KESTREL_NAME, creditorWallet: KESTREL, amount: usdc(50) },
  Q: { msgId: "RW-2026-11-002", pmtInfId: "PMT-2-HALDEN", endToEndId: "INV-Q", uetr: UETR.Q, creditorName: "Halden Dye Works", creditorWallet: HALDEN, amount: usdc(120) },
  /** only in the sample file: not on the S1 ledger until imported */
  C: { msgId: "RW-2026-11-001", pmtInfId: "PMT-2-HALDEN", endToEndId: "INV-C", uetr: UETR.C, creditorName: "Halden Dye Works", creditorWallet: HALDEN, amount: usdc(120) },
} satisfies Record<string, InvoiceSeed>;

const specOf = (s: InvoiceSeed) => ({
  endToEndId: s.endToEndId,
  amount: s.amount,
  pmtInfId: s.pmtInfId,
  instrId: `${s.endToEndId}-I`,
  uetr: uuidToHex16(s.uetr) as Hex16,
  creditor: s.creditorWallet,
  creditorName: s.creditorName,
  debtor: PAYER,
});

function importSeeds(state: LedgerState, seeds: InvoiceSeed[]): { state: LedgerState; instructions: Instruction[] } {
  const msgId = seeds[0]!.msgId;
  const batch = makeBatch(state.cfg.ledger.id, msgId, seeds.map(specOf), "sample");
  return { state: importBatch(state, batch).state, instructions: batch.instructions };
}

function plain(label: string, block: number, value: bigint, to: Address = KESTREL): TransferEvent {
  return makeEvent({ id: label, value, blockNumber: block, to });
}
function referenced(label: string, block: number, value: bigint, seed: InvoiceSeed): TransferEvent {
  return makeReferencedEvent({ id: label, value, blockNumber: block, instruction: { uetr: uuidToHex16(seed.uetr) as Hex16, creditorWallet: seed.creditorWallet } });
}

export interface ScenarioStart {
  state: LedgerState;
  /** what the fixture chain holds. The UI never changes this. */
  truth: TransferEvent[];
}

/** S1, S2, S3: two equal invoices to one supplier and one plain transfer equal to one of them. */
export function s1(): ScenarioStart {
  const empty = freshLedger({ verifier: TEST_VERIFIER });
  const { state } = importSeeds(empty, [SEEDS.A, SEEDS.B]);
  const E = plain("plain-50", 4_218_907, usdc(50));
  return { state: addEvents(state, [E]), truth: [E] };
}

/** S4: INV-P is paid by two partial transfers that each carry its reference. INV-Q is owed to someone else and untouched. */
export function s4(): ScenarioStart {
  const empty = freshLedger({ verifier: TEST_VERIFIER });
  const { state } = importSeeds(empty, [SEEDS.P, SEEDS.Q]);
  const R1 = referenced("ref-25-a", 4_219_330, usdc(25), SEEDS.P);
  const R2 = referenced("ref-25-b", 4_219_341, usdc(25), SEEDS.P);
  return { state: addEvents(state, [R1, R2]), truth: [R1, R2] };
}

/** S5, S6: S1 with INV-A already signed by the demo signer (the treasury key). */
export async function s1Signed(): Promise<ScenarioStart> {
  const start = s1();
  const a = [...start.state.instructions.values()].find((i) => i.endToEndId === "INV-A") as Instruction;
  const e = start.truth[0] as TransferEvent;
  const signed = await mustSign(start.state, await signFor(start.state, a.invoiceKey as Hex32, e, usdc(50)));
  return { state: signed, truth: start.truth };
}

export async function scenarioStart(id: ScenarioId): Promise<ScenarioStart> {
  switch (id) {
    case "S4":
      return s4();
    case "S5":
    case "S6":
      return s1Signed();
    default:
      return s1();
  }
}
