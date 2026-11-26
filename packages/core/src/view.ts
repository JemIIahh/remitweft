import type { Address, EventStatus, EvidenceLabel, Hex16, Hex32, InstructionSource, InvoiceStatus, RejectCode } from "./types.js";

/**
 * Read-model the engine produces (`summarize(state)`) and the web app renders.
 * Contract shared by the engine lane and the UI lane. Amounts are integer base-unit decimal strings.
 */
export interface AllocationView {
  kind: "chain-reference" | "treasury-decision";
  /** chain-reference → CHAIN (carried in tx calldata); treasury-decision → SIGNER */
  label: Extract<EvidenceLabel, "CHAIN" | "SIGNER">;
  invoiceKey: Hex32;
  eventKey: string;
  amount: string;
  signer?: Address;
  digest?: Hex32;
  /**
   * Set on a signed allocation that does not fit (SPEC §6.2). It is shown, excluded from every total, and makes a
   * report INVALID until the treasury withdraws it. `reference_displaced`: a chain reference is a claimant (the
   * allocation would have fit without the references, or a reference holds capacity where it is short; when it
   * ALSO overflows without them, the issue list carries the cap code as well). `over_cap`: a pure overflow
   * (signed against signed, or against the invoice), no reference involved; the issue carries the cap code.
   */
  conflict?: "reference_displaced" | "over_cap";
}

export interface InvoiceView {
  invoiceKey: Hex32;
  msgId: string;
  endToEndId: string;
  creditorName: string;
  creditorWallet: Address;
  uetr: Hex16;
  /** IMPORTED: from the pain.001 file / sample, never verified on chain */
  source: InstructionSource;
  amount: string;
  allocated: string;
  remaining: string;
  status: InvoiceStatus;
  allocations: AllocationView[];
  /** events that could still be allocated to this invoice (from ∈ payers, to == creditor, remainder > 0) */
  candidateEvents: string[];
}

export interface EventView {
  eventKey: string;
  txHash: Hex32;
  logIndex: number;
  blockNumber: number;
  from: Address;
  to: Address;
  value: string;
  allocated: string;
  remaining: string;
  status: EventStatus;
  /** CHAIN: UETR found in the payment tx calldata, if any */
  refUetr?: Hex16;
  referencedInvoice?: Hex32;
  candidateInvoices: Hex32[];
  /** ≥ 2 candidate invoices and nothing allocated yet: the "evidence is insufficient" case */
  ambiguous: boolean;
}

export interface LedgerIssue {
  code: RejectCode | "overpaid_surplus" | "reference_displaced" | "duplicate_uetr";
  message: string;
  invoiceKey?: Hex32;
  eventKey?: string;
}

export interface LedgerView {
  invoices: InvoiceView[];
  events: EventView[];
  totals: { due: string; allocated: string; outstanding: string; transferred: string; unallocatedOnChain: string };
  issues: LedgerIssue[];
}
