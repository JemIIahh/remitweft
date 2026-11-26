/**
 * THE ADAPTER BOUNDARY between the web app and the reconciliation engine.
 *
 * `mock.ts` implements this in memory. The lead adds `real.ts` (packages/core reconcile + pain.001
 * parser + chain reader + verifier) and switches the one line in `engine/index.ts`.
 * Nothing under src/components or src/state imports anything engine-specific except this file.
 *
 * Conventions: amounts are integer base-unit decimal strings (1 QUSDC = "1000000"); addresses and
 * hashes are lowercase 0x hex; event identity is `eventKey` ("1990:<token>:<txHash>:<logIndex>").
 */
import type {
  Address,
  AllocationMessage,
  EvidenceLabel,
  Hex,
  Hex32,
  InstructionSource,
  LedgerView,
  RejectCode,
  ReportMode,
} from "@remitweft/core";
import type { AllocationSigner } from "../wallet/signer";

export type { LedgerView, EvidenceLabel, ReportMode, AllocationMessage };

/** S1-S6 are the SPEC §9 scenarios. See `ScenarioMeta.start` for what each one opens with. */
export type ScenarioId = "S1" | "S2" | "S3" | "S4" | "S5" | "S6";

export interface ScenarioMeta {
  id: ScenarioId;
  /** short name, e.g. "Two invoices, one payment" */
  title: string;
  /** what the ledger looks like when this scenario opens (one sentence, for tooltips and docs) */
  start: string;
}

/** Everything the UI needs to know about a ledger that is not in LedgerView. */
export interface SessionInfo {
  mode: ReportMode;
  chainId: 1990;
  token: Address;
  /** ReportAnchor contract = EIP-712 verifyingContract */
  verifier: Address;
  ledgerId: Hex32;
  owner: Address;
  payers: Address[];
  /** only these addresses can sign an allocation that the verifier will accept */
  authorizedSigners: Address[];
  /** where the instructions came from. "gateway" is only legal with a real gateway record. */
  sources: InstructionSource[];
  /** report seq / anchor state, informational */
  seq: number;
  reportHash: Hex32;
}

/** A pre-check or a commit that the engine refused. `plain` is a human sentence for the UI. */
export interface Rejection {
  ok: false;
  code: RejectCode | "wallet_error" | "unknown";
  plain: string;
}

export type AllocateResult =
  | {
      ok: true;
      view: LedgerView;
      /** "duplicate_ignored" = an identical replay; the ledger did not change. */
      note?: "duplicate_ignored";
      /** plain sentence for a note, e.g. "Already recorded. Signing it again changes nothing." */
      plain?: string;
    }
  | Rejection;

export interface VerifyCheck {
  /** stable id, e.g. "events-on-chain" */
  id: string;
  title: string;
  status: "pass" | "fail" | "skip";
  /** which kind of fact this check is about, when it is about one */
  label?: EvidenceLabel;
  /** plain sentence. On failure: the exact reason. */
  plain: string;
  /** stable machine code on failure, e.g. "event_overallocated", "report_hash_mismatch" */
  code?: string;
}

export interface VerifyReport {
  ok: boolean;
  mode: ReportMode;
  /** one sentence WITHOUT the verdict word (the UI prints Verified / Rejected itself): "7 checks passed, 2 not applicable." / "2 of 9 checks failed." */
  summary: string;
  checks: VerifyCheck[];
  /** invoice statuses as the verifier recomputed them, each flagged by label */
  statuses: Array<{ invoice: string; status: string; label: EvidenceLabel }>;
  /** verbatim SPEC §8 text, printed at the end of every run */
  limits: { proves: string; cannotProve: string };
  reportHash: Hex32;
  /** set when this run was on a deliberately modified copy */
  tampered?: { kind: TamperKind; what: string };
}

export type TamperKind = "amount" | "txHash" | "signer" | "extra-allocation" | "invoice-amount";

export type ImportResult =
  | {
      ok: true;
      view: LedgerView;
      /** optional: how the import landed (idempotency is a feature worth showing) */
      summary?: { added: number; unchanged: number; conflicts: string[] };
    }
  | { ok: false; error: string };

export interface Session {
  mode: ReportMode;
  info(): SessionInfo;
  view(): LedgerView;

  /**
   * DRY RUN. Applies the accounting rules (SPEC §6) to a hypothetical allocation and reports what
   * would happen, WITHOUT committing and without a signature. `ok: true` carries the hypothetical view.
   * The Allocate dialog calls this on every keystroke, so it must be cheap and side-effect free.
   */
  tryAllocate(invoiceKey: Hex32, eventKey: string, amount: string): Promise<AllocateResult>;

  /**
   * COMMIT. Re-runs the pre-check, builds the EIP-712 `Allocation` message, asks `signer` to sign it,
   * checks the recovered signer is in `info().authorizedSigners`, then records it.
   * `unauthorized_signer`, `bad_signature` and wallet failures come back as `{ok:false}`.
   */
  allocateWith(signer: AllocationSigner, invoiceKey: Hex32, eventKey: string, amount: string): Promise<AllocateResult>;

  /** Verifies the report as disclosed (re-reads chain, recomputes references, recovers signatures, checks anchor). */
  verify(): Promise<VerifyReport>;
  /** Verifies a deliberately modified COPY of the report and returns the failures. Never changes the ledger. */
  tamper(kind: TamperKind): Promise<VerifyReport>;

  importXml(xml: string): Promise<ImportResult>;
  /** The disclosed report JSON (`remitweft.report/v1`) for download / `npx remitweft-verify`. */
  report(): unknown;
}

export interface EngineApi {
  scenarios(): ScenarioMeta[];
  /**
   * Opens a fresh ledger.
   * S1: two 50.00 invoices (INV-A, INV-B) to one supplier + one plain 50.00 transfer.
   * S2, S3: the same starting position as S1 (the UI drives the double-assign / the signature).
   * S4: INV-P settled by two 25.00 transfers that each carry its reference (zero signatures), plus INV-Q outstanding.
   * S5, S6: S1 with INV-A already allocated by a signature from the demo signer (duplicate replay / tamper starting point).
   */
  open(id: ScenarioId): Promise<Session>;
}

export type { AllocationSigner, Hex };
