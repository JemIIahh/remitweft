export type Hex = `0x${string}`;
export type Address = `0x${string}`;
export type Hex32 = Hex;
export type Hex16 = Hex;

export type InstructionSource = "sample" | "uploaded" | "gateway";
export type ReportMode = "mainnet" | "local-fixture";

export interface Instruction {
  invoiceKey: Hex32;
  instructionHash: Hex32;
  msgId: string;
  pmtInfId: string;
  endToEndId: string;
  instrId?: string;
  uetr: Hex16;
  uetrOrigin: "file" | "derived";
  debtorWallet: Address;
  creditorWallet: Address;
  creditorName: string;
  currency: "QUSDC";
  /** integer base units, decimal string */
  amount: string;
}

export interface Batch {
  batchId: Hex32;
  msgId: string;
  version: "pain.001.001.09";
  source: InstructionSource;
  /** only ever set for source === "gateway" */
  gatewayRecordId?: string;
  instructions: Instruction[];
}

export interface TransferEvent {
  chainId: 1990;
  token: Address;
  txHash: Hex32;
  logIndex: number;
  blockNumber: number;
  blockHash: Hex32;
  from: Address;
  to: Address;
  /** integer base units, decimal string */
  value: string;
  /** the 20 trailing calldata bytes (RWFT tag + UETR) when the payment tx carried a reference */
  refSuffix?: Hex;
}

export interface SignedAllocation {
  invoiceKey: Hex32;
  instructionHash: Hex32;
  txHash: Hex32;
  logIndex: number;
  /** integer base units, decimal string */
  amount: string;
  basis: "treasury-decision";
  signer: Address;
  signature: Hex;
  /** EIP-712 digest; the verifier recomputes it */
  digest: Hex32;
}

export interface ReferenceAllocation {
  invoiceKey: Hex32;
  txHash: Hex32;
  logIndex: number;
  amount: string;
}

export interface Report {
  schema: "remitweft.report/v1";
  mode: ReportMode;
  chainId: 1990;
  token: Address;
  /** ReportAnchor contract: also the EIP-712 verifyingContract */
  verifier: Address;
  ledger: { id: Hex32; owner: Address; salt: Hex32; payers: Address[]; signers: Address[] };
  seq: number;
  prevReportHash: Hex32 | null;
  nonce: Hex32;
  createdAt: string;
  batches: Batch[];
  events: TransferEvent[];
  references: ReferenceAllocation[];
  allocations: SignedAllocation[];
}

/** Stable machine-readable reasons. See docs/SPEC.md §6. */
export type RejectCode =
  | "instruction_conflict"
  | "unknown_invoice"
  | "unknown_event"
  | "counterparty_mismatch"
  | "unauthorized_signer"
  | "bad_signature"
  | "instruction_hash_mismatch"
  | "wrong_ledger"
  | "zero_amount"
  | "duplicate_pair_conflict"
  | "event_overallocated"
  | "invoice_overallocated";

export type InvoiceStatus = "settled" | "partial" | "unresolved" | "outstanding";
export type EventStatus = "fully_allocated" | "partially_allocated" | "unallocated";
export type EvidenceLabel = "CHAIN" | "SIGNER" | "IMPORTED";
