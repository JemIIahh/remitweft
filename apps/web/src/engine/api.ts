/**
 * THE ADAPTER BOUNDARY between the web app and the reconciliation engine.
 *
 * `real.ts` implements this on top of packages/core (reconcile, pain.001 parser, EIP-712) and the chain reader.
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
  /** ReportAnchor contract = EIP-712 verifyingContract. The zero address means "not configured". */
  verifier: Address;
  ledgerId: Hex32;
  owner: Address;
  payers: Address[];
  /** only these addresses can sign an allocation that the verifier will accept */
  authorizedSigners: Address[];
  /** where the instructions came from. "gateway" is only legal with a real gateway record. */
  sources: InstructionSource[];
  /** seq the report carries (anchored position), informational */
  seq: number;
  reportHash: Hex32;
  /** a published report: nothing can be imported, paid or signed */
  readOnly?: boolean;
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

/** "unknown" = the check could not be carried out (RPC down, ...): neither a pass nor a fail. */
export type VerifyCheckStatus = "pass" | "fail" | "skip" | "unknown";
export type Verdict = "valid" | "invalid" | "undetermined";

export interface VerifyCheck {
  /** stable id, e.g. "events" */
  id: string;
  title: string;
  status: VerifyCheckStatus;
  /** which kind of fact this check is about, when it is about one */
  label?: EvidenceLabel;
  /** plain sentence. On failure: the exact reason. */
  plain: string;
  /** first stable machine code on failure, e.g. "event_overallocated", "report_hash_mismatch" */
  code?: string;
  /** every code the check found */
  codes?: string[];
  /**
   * Sentences that do NOT change the status: something a reader should know about a check that still passes (today: a bound
   * paying wallet that is a contract, whose binding is only as strong as that contract's own call policy). Show them beside the
   * check's sentence. Built by the verifier from constants and validated addresses only.
   */
  notes?: string[];
}

export interface VerifyReport {
  terminalVerdict: string;
  verdict: Verdict;
  /** verdict === "valid". Kept for callers that only need a boolean. */
  ok: boolean;
  mode: ReportMode;
  /** one sentence WITHOUT the verdict word (the UI prints Verified / Rejected itself): "7 checks passed, 2 not applicable." / "2 of 9 checks failed." */
  summary: string;
  checks: VerifyCheck[];
  /** invoice statuses as the verifier recomputed them, each flagged by label. Present only when the verdict is "valid". */
  statuses: Array<{ invoice: string; status: string; label: EvidenceLabel }>;
  /** verbatim SPEC §8 text, printed at the end of every run */
  limits: { proves: string[]; cannotProve: string[] };
  reportHash: Hex32 | null;
  /** how many independent RPC endpoints backed the chain reads (fewest..most); null when no chain read succeeded */
  sources: { min: number; max: number } | null;
  /** how many RPCs were asked / could be reached from this browser, when known */
  rpc?: { configured: number; reachable: number; blocked: string[]; localChain?: boolean };
  /** set when this run was on a deliberately modified copy */
  tampered?: { kind: TamperKind; what: string };
  /**
   * The bound paying wallets that are contracts (lower case), as the verifier read them. Informational, never changes the verdict:
   * a binding is written by whoever calls `bindPayer`, so for a contract it is only as strong as the contract's own call policy.
   * The payers check carries the sentence in its `notes`. Empty when the payers were not read.
   */
  contractPayers?: Address[];
  /**
   * Which ReportAnchor registry this run believed, and why (never the address the report names on its own say-so).
   * `plain` is a sentence to print under the verdict. Absent only for results that predate it.
   * basis: "pinned" = compiled into this app; "supplied" = set in this site's configuration (`VITE_ANCHOR_ADDRESS`);
   * "user-supplied" = TYPED IN BY THE PERSON (only possible while nothing is pinned or configured), vouched for by nobody else;
   * "fixture-declared" = the simulated registry a recorded chain file names; "none" = no registry was trusted.
   * source: the same fact as the verifier states it, and what `basis` is derived from: "pinned" | "configured" | "user-supplied",
   * or null when a recorded chain file named the registry or none was trusted. Draw the trust chip from `source` when present, so
   * the chip and the check sentence cannot disagree. ("pinned" is only ever the address compiled into this app.)
   */
  trust?: {
    anchor: Address | null;
    source?: "pinned" | "configured" | "user-supplied" | null;
    basis: "pinned" | "supplied" | "user-supplied" | "fixture-declared" | "none";
    /**
     * The verifier's own flag: true ONLY when the run rests on the registry pinned in this app AND the live chain. "pinned" is never
     * said of a run where this is false. A pass that is not `pinned` is a weaker statement than the bare word VALID.
     */
    pinned?: boolean;
    /** The verifier's own flag: true when the run read a recorded chain file (a local-fixture report), so it says nothing about QIE mainnet. Say so beside any pass. */
    simulated?: boolean;
    /** The caller's statement, carried by the verifier: every chain read of this run went to a node on this machine (a rehearsal on a local chain), so it says nothing about QIE mainnet either. `pinned` is false whenever this is true. */
    localChain?: boolean;
    plain: string;
  };
}

export type TamperKind = "amount" | "txHash" | "signer" | "extra-allocation" | "invoice-amount";

export type ImportResult =
  | {
      ok: true;
      view: LedgerView;
      /** optional: how the import landed (idempotency is a feature worth showing) */
      summary?: { added: number; unchanged: number; conflicts: string[]; /** the same conflicts, one sentence each with a stable code */ conflictDetails?: Array<{ code: string; plain: string }> };
    }
  | { ok: false; error: string; /** a stable code when the engine has one, e.g. a pain.001 error code */ code?: string };

export interface VerifyProgress {
  /** transfers re-read so far */
  done: number;
  total: number;
}

export interface VerifyOptions {
  onProgress?(p: VerifyProgress): void;
}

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
  verify(opts?: VerifyOptions): Promise<VerifyReport>;
  /** Verifies a deliberately modified COPY of the report and returns the failures. Never changes the ledger. */
  tamper(kind: TamperKind, opts?: VerifyOptions): Promise<VerifyReport>;

  /** `source` says where the file came from: "sample" for files the app generated, "uploaded" (default) for anything the person supplied. */
  importXml(xml: string, opts?: { source?: "sample" | "uploaded" }): Promise<ImportResult>;
  /** The disclosed report JSON (`remitweft.report/v1`) for download / `npx remitweft-verify`. */
  report(): unknown;
  /**
   * The recorded / simulated chain this session verifies against, as the exact JSON text the verifier accepts
   * (`remitweft-verify --fixture`, `verifyReportText(..., { chainFixtureText })`): the transfers, the SIMULATED anchor of the CURRENT
   * report, the simulated payer bindings and the registry it trusts (`trustedAnchor`). Download it next to `report()`: without it a
   * local-fixture report can't be verified by anyone. `null` for a mainnet session: a live chain has no file.
   */
  chainFixtureText(): string | null;
}

/** One bundled LOCAL fixture for a "pick a fixture" list. Nothing here came from QIE mainnet. */
export interface FixtureEntry {
  id: string;
  title: string;
  /** what the verifier is expected to say */
  expect: "valid" | "invalid";
  /** one sentence about what it shows */
  shows: string;
  report: unknown;
  chainFixture: unknown;
  /** the files as bundled, for `verifyReportText` (which rejects duplicate keys) */
  reportText: string;
  chainFixtureText: string;
}

export interface EngineApi {
  scenarios(): ScenarioMeta[];
  /**
   * Verifies ANY report object, not only a session's own. Untrusted input: never throws; a malformed shape comes back as an
   * invalid report with the format check failed. mode "mainnet" is checked live against QIE and only ever against the
   * trusted ReportAnchor (pinned / configured), never the address written in the report; with none, the verdict is
   * "undetermined". mode "local-fixture" needs `opts.chainFixture` (the recorded chain); without it the verdict is
   * "undetermined" and the plain text says the chain file is needed.
   */
  verifyReport(report: unknown, opts?: { chainFixture?: unknown }): Promise<VerifyReport>;
  /**
   * The same, on the RAW TEXT the person dropped: a key that appears twice in one object is a format failure (JSON.parse would
   * silently keep the last). Text that is not JSON is an invalid report, not an exception.
   */
  verifyReportText(text: string, opts?: { chainFixtureText?: string }): Promise<VerifyReport>;
  /** The bundled local fixtures (fixtures/local), in a fixed order; empty if the folder is empty. */
  fixtures(): Promise<FixtureEntry[]>;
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
