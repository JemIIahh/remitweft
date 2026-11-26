/**
 * THE WORKSPACE CONTRACT: everything the "Your ledger" pages can read and do, and nothing about how it is drawn.
 *
 * The functional layer (this folder, src/engine, src/wallet) owns behaviour; the design lane owns every pixel. The seam is:
 *
 *     const { state, actions } = useWorkspace();
 *
 * `state` is a plain, serialisable snapshot that changes as work progresses; `actions` are the only way to change it.
 *
 * Rules the UI can rely on:
 *   1. Every failure is `{ ok: false, code, plain, retryable }`. `plain` is a finished sentence to print as it is. `code` is a
 *      stable machine code (for a pill or a test), never for display on its own.
 *   2. Nothing is sent from the wallet unless the person asked for it. Every action that sends a transaction (`payWithReference`,
 *      `payPlain`, `bindPayer`, `anchor`) needs `{ confirmed: true, quote }`: the quote the person was shown (`quotePay`,
 *      `quoteBindPayer`, `quoteAnchor`), passed back. The workspace re-reads the wallet's account and chain right before it asks
 *      the wallet, and refuses with `quote_stale` (nothing sent) if anything the sheet showed is no longer true. `quote_required`
 *      means no quote was passed. On `quote_stale` show the sheet again with a new quote.
 *   3. Amounts are integer base-unit decimal strings ("25000000" is 25.00 QUSDC), like everywhere in the engine. Addresses and
 *      hashes are lowercase 0x hex. Use `formatQusdc` from src/lib to print them.
 *   4. Read `state.gates.*` to enable or disable a button and to explain why it is disabled: it is already a sentence.
 *   5. Long work reports itself in `state.operation` with explicit phases, so a spinner can say what it is waiting for.
 *      A finished operation stays in place (phase done | failed) until `actions.dismissOperation()`.
 *   6. IMPORTED data (the pain.001 file) is never shown as verified. A label (CHAIN | SIGNER | IMPORTED) travels with every fact in
 *      `state.view`, exactly as in the judge path.
 *   7. Nothing here claims the QIE ISO 20022 gateway processed anything.
 *
 * This file is types plus the one hook. It holds no logic.
 */
import type { Address, Hex, Hex32, InstructionSource, LedgerView, RejectCode } from "@remitweft/core";
import type { VerifyReport } from "../engine/api";

export type { Address, Hex32, InstructionSource, LedgerView, RejectCode, VerifyReport };

// ---------------------------------------------------------------------------------------------------------------------
// Results

export interface Failure {
  /** stable machine code, e.g. "wallet_rejected", "payer_not_bound", "rpc_unavailable", "tx_failed", "not_owner" */
  code: string;
  /** a finished sentence for the person */
  plain: string;
  /** trying the same thing again can help (a flaky RPC, a slow confirmation); false for a refusal that will repeat */
  retryable: boolean;
  /** a transaction that was sent and may still land (so the person can add it by hash later) */
  txHash?: Hex32;
}

export type Outcome<T extends object = object> = ({ ok: true } & T) | ({ ok: false } & Failure);

/** "may I do this now?" Either yes, or the reason in a sentence. */
export type Gate = { ok: true } | { ok: false; code: string; plain: string };

// ---------------------------------------------------------------------------------------------------------------------
// Wallet

export type WalletStatus =
  /** not connected. `providerAvailable: false` = no wallet in this browser (window.qie / window.ethereum) */
  | { status: "none"; providerAvailable: boolean; providerName: string | null; plain: string | null }
  | { status: "connecting"; providerName: string | null }
  /** `chainOk: false` = the wallet is on another network; `plain` says which. `connect()` switches it. */
  | { status: "connected"; account: Address; chainId: number | null; chainOk: boolean; providerName: string; plain: string | null }
  | { status: "error"; code: string; plain: string; providerName: string | null };

// ---------------------------------------------------------------------------------------------------------------------
// The ReportAnchor the ledger is anchored to

/**
 * Where the contract address came from. A report is never verified against an address written inside it.
 *   pinned         compiled in (`REPORT_ANCHOR` in @remitweft/core): the one real contract
 *   configured     set at build time (`VITE_ANCHOR_ADDRESS`)
 *   user-supplied  pasted by the person; allowed ONLY while nothing is pinned or configured, and always flagged
 *   none           no ReportAnchor yet: anchoring and signing are off
 */
export type AnchorTrust = "pinned" | "configured" | "user-supplied" | "none";

export interface TrustedAnchor {
  address: Address | null;
  trust: Exclude<AnchorTrust, "user-supplied">;
  /** a manual address may be entered when creating a ledger (only when `trust` is "none") */
  canSupplyManually: boolean;
  /** one sentence about it for the create form, e.g. "ReportAnchor is not deployed yet: anchoring is off." */
  plain: string;
}

// ---------------------------------------------------------------------------------------------------------------------
// Ledger

export interface LedgerConfig {
  ledgerId: Hex32;
  /** the connected account at creation: only it can anchor, because ledgerId = keccak256(owner, salt) */
  owner: Address;
  salt: Hex32;
  payers: Address[];
  signers: Address[];
  /** null = anchoring off */
  verifier: Address | null;
  anchorTrust: AnchorTrust;
  /**
   * false (only ever with `anchorTrust: "user-supplied"`) = this ledger came back from a saved draft that names a ReportAnchor, and
   * nothing pinned or configured vouches for it: the person has not confirmed it in this session. While false, no transaction
   * targets that address, no signature is made for it, and nothing is verified against it (gates `bindPayer`, `allocate`,
   * `anchor` say `anchor_unconfirmed`). `actions.setAnchorAddress(address)` with the same address confirms it.
   * Absent = confirmed (older code that builds a LedgerConfig keeps compiling).
   */
  anchorConfirmed?: boolean;
  /** where the invoices came from, per source ("uploaded" | "sample") */
  sources: InstructionSource[];
}

/** Does the chain say this payer wallet serves THIS ledger? (`bindPayer`, permanent and exclusive) */
export type PayerBinding = "unknown" | "unbound" | "bound-here" | "bound-elsewhere";

export interface DisplacedAllocation {
  digest: Hex32;
  invoiceKey: Hex32;
  eventKey: string;
  amount: string;
  /** why it no longer counts, in a sentence, with what to do (withdraw it) */
  plain: string;
  /**
   * "reference_displaced": a payment carrying another invoice's reference has priority for that money.
   * "over_cap": it doesn't fit the amount left on the transfer or the invoice; no reference is involved.
   * (Optional only so older code that builds one keeps compiling: the workspace always sets it.)
   */
  reason?: "reference_displaced" | "over_cap";
}

/** a transfer a saved draft carried, not counted until QIE confirms it */
export interface UnverifiedTransfer {
  eventKey: string;
  txHash: Hex32;
  logIndex: number;
  /** base units */
  amount: string;
  from: Address;
  to: Address;
  /**
   * checking     being re-read from QIE now
   * unreachable  QIE couldn't be read; it is tried again (build report, or `recheckSavedTransfers`)
   * not_found    QIE doesn't know the transaction; kept in the draft, counted for nothing
   * differs       QIE has another transfer at that position: DISCARDED from the draft
   * rejected     reverted, no such log, or not a QUSDC transfer: DISCARDED from the draft
   */
  status: "checking" | "unreachable" | "not_found" | "differs" | "rejected";
  plain: string;
}

export interface ImportSummary {
  source: "uploaded" | "sample";
  added: number;
  unchanged: number;
  /** e.g. { code: "duplicate_uetr", plain: "INV-2042 reuses the reference of INV-2041 ..." } */
  conflicts: Array<{ code: string; plain: string }>;
}

export interface ReportDraft {
  /** keccak of the canonical report */
  hash: Hex32;
  /** the position this report will take on chain (latest anchored + 1) */
  seq: number;
  /** the hash it follows; null for the first */
  prevReportHash: Hex32 | null;
  createdAt: string;
  invoices: number;
  transfers: number;
}

export interface AnchorRecord {
  seq: number;
  reportHash: Hex32;
  txHash: Hex32;
  blockNumber: number;
  at: string;
}

export interface RpcSources {
  /** false until the first chain read: nothing to say yet */
  probed: boolean;
  /** how many QIE RPCs this browser can use */
  used: number;
  /** how many are configured */
  total: number;
  /** hosts the browser could not use (e.g. no CORS header) */
  blocked: string[];
  /** "1 of 2 QIE RPCs reachable from this browser. Not usable here: evm-rpc.qie.digital." */
  plain: string;
}

// ---------------------------------------------------------------------------------------------------------------------
// Operations in flight

export type OperationKind = "pay" | "bind-payer" | "read-bindings" | "add-transfer" | "allocate" | "build-report" | "anchor" | "verify" | "import";

/**
 * A transaction goes: confirming-in-wallet → broadcast → waiting-confirmations (n of needed) → reading-chain → done.
 * Anything else (import, allocate, build) uses only `working`, `done` and `failed`. Verify reports `verifying` with a count.
 */
export type OperationPhase =
  | { phase: "working" }
  | { phase: "confirming-in-wallet" }
  | { phase: "broadcast"; txHash: Hex32 }
  | { phase: "waiting-confirmations"; txHash: Hex32; confirmations: number; needed: number }
  | { phase: "reading-chain"; txHash?: Hex32 }
  | { phase: "verifying"; done: number; total: number }
  | { phase: "done"; txHash?: Hex32; plain: string }
  | { phase: "failed"; code: string; plain: string; retryable: boolean; txHash?: Hex32 };

export interface Operation {
  /** changes for every new operation */
  id: number;
  kind: OperationKind;
  /** what it is about, for the UI to name: an invoice id ("INV-2041"), a tx hash, a file name */
  subject: string | null;
  phase: OperationPhase;
}

// ---------------------------------------------------------------------------------------------------------------------
// State

export interface WorkspaceState {
  wallet: WalletStatus;
  /** what a NEW ledger would be anchored to */
  trustedAnchor: TrustedAnchor;

  /** null until a ledger exists */
  ledger: LedgerConfig | null;
  /** null until a ledger exists. The same read-model the judge path draws. */
  view: LedgerView | null;
  /** a saved draft was put back when the page opened / a saved draft existed but could not be used */
  draft: {
    restored: boolean;
    problem: string | null;
    /** a stable code for `problem` (unreadable | version | report_invalid | mode | rules | other_anchor ...), null when there is none */
    problemCode?: string | null;
    /** a draft that couldn't be opened is still saved in this browser: `actions.reset()` removes it (starting a new ledger replaces it) */
    canReset?: boolean;
    /** what restoring did that the person should be told, one sentence each (a transfer QIE contradicted was discarded, a damaged anchor record was dropped) */
    notes?: string[];
  };
  /**
   * Transfers a saved draft carried that QIE has not confirmed: being re-read, QIE unreachable, unknown to QIE, or contradicted
   * (discarded). They are NOT on the ledger: nothing is settled by them, they appear in no report, and `view` shows none of them.
   * Empty once every saved transfer has been re-read from QIE and matches.
   */
  unverifiedTransfers?: UnverifiedTransfer[];

  /** keyed by payer address (every payer on the ledger). Anchoring needs all of them "bound-here". */
  payerBindings: Record<Address, PayerBinding>;
  /** what the last chain read of the bindings found out, or null if never read */
  bindingsRead: { at: string; atBlock: number | null } | null;

  /** signed allocations that no longer count: a chain reference now wins (SPEC 6.2), or they overflow a cap. They block a valid report until withdrawn. */
  displaced: DisplacedAllocation[];
  /** the most recent import: what landed, what was unchanged, what conflicted */
  lastImport: ImportSummary | null;

  /** the report as it would be anchored now, or null (any change to the ledger clears it) */
  reportDraft: ReportDraft | null;
  anchoring: {
    status: "off" | "idle" | "anchored";
    /** when off: why, in a sentence */
    off: string | null;
    /** anchors sent from this browser, oldest first */
    records: AnchorRecord[];
  };

  /** the latest verification of the built/anchored report (live, from QIE) */
  verification: { status: "never" | "running" | "done"; result: VerifyReport | null; ranAt: string | null };

  rpcSources: RpcSources;

  /** the one thing in progress or just finished; null when idle */
  operation: Operation | null;

  /** can I do this right now? */
  gates: {
    createLedger: Gate;
    import: Gate;
    pay: Gate;
    bindPayer: Gate;
    addTransfer: Gate;
    allocate: Gate;
    buildReport: Gate;
    anchor: Gate;
    verify: Gate;
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Confirm sheets: what the person is about to do, in sentences. Nothing is sent by asking for one.

/**
 * Every quote carries an opaque `id` and EVERYTHING its sheet shows (account, ledger, contract, recipient, amount, reference,
 * the exact calldata, the chain). The money actions take the quote back with `{ confirmed: true, quote }` and, immediately before
 * the wallet is asked, compare it with the live state: the wallet's CURRENT account and chain, the ledger, the contract, the
 * recipient, the amount, the reference, and (for an anchor) the built report. ANY difference refuses with
 * `{ code: "quote_stale" }` and nothing is sent. A quote also expires when the wallet reports `accountsChanged` or
 * `chainChanged`, and works once: after the wallet has been asked, ask for a new quote. A call without a quote is refused with
 * `{ code: "quote_required" }`. The UI's answer to `quote_stale` is to show the sheet again with a fresh quote.
 */
export interface PayQuote {
  /** opaque; pass the whole quote back */
  id: string;
  /** the invoice this pays */
  invoiceKey: Hex32;
  /** the ledger it is for */
  ledgerId: Hex32;
  /** the ReportAnchor of the ledger (null while anchoring is off) */
  contract: Address | null;
  /** always 1990 */
  chainId: number;
  /** the exact data the wallet is asked to send to the token */
  calldata: Hex;
  from: Address;
  /** the invoice's supplier */
  to: Address;
  token: Address;
  amount: string;
  /** "25.00" */
  amountText: string;
  invoice: string;
  withReference: boolean;
  /** the invoice reference carried in the calldata, when there is one */
  reference: string | null;
  /** the sheet, one sentence each, e.g. "This sends 25.00 real QUSDC from 0xa11c…beef to 0x2f90…2c71." */
  lines: string[];
  /** always true: it moves real QUSDC on QIE mainnet */
  realFunds: true;
}

export interface BindQuote {
  /** opaque; pass the whole quote back */
  id: string;
  /** always 1990 */
  chainId: number;
  /** the exact data the wallet is asked to send to `contract` */
  calldata: Hex;
  account: Address;
  ledgerId: Hex32;
  contract: Address;
  /** the sheet. It says the binding is PERMANENT and that this wallet will serve only this ledger. */
  lines: string[];
  permanent: true;
}

/** What anchoring the built report would send, for the confirm sheet. Sends nothing. Needs a built report (`buildReport`). */
export interface AnchorQuote {
  /** opaque; pass the whole quote back */
  id: string;
  /** the owner's wallet: the only account that can anchor this ledger */
  account: Address;
  ledgerId: Hex32;
  salt: Hex32;
  /** the ReportAnchor */
  contract: Address;
  chainId: number;
  /** the hash of the built report: the one thing written on chain */
  reportHash: Hex32;
  /** the position it takes */
  seq: number;
  prevReportHash: Hex32 | null;
  /** the exact data the wallet is asked to send */
  calldata: Hex;
  lines: string[];
}

// ---------------------------------------------------------------------------------------------------------------------
// Actions

export interface LedgerSetup {
  /** wallets that pay your invoices; default: the connected account */
  payers?: string[];
  /** wallets allowed to assign a transfer to an invoice by signature; default: the connected account */
  signers?: string[];
  /** only honoured when `state.trustedAnchor.canSupplyManually`; otherwise a different address is refused ("anchor_not_trusted") */
  verifier?: string;
}

export interface SampleSpec {
  supplierName: string;
  supplierWallet: string;
  /** one row per invoice: an id like INV-2041 and an amount like "25.00" */
  lines: Array<{ id: string; amount: string }>;
}

export interface WorkspaceActions {
  /** Opens the wallet prompt and switches it to QIE mainnet (also the way to fix `chainOk: false`). */
  connect(): Promise<Outcome<{ account: Address }>>;

  /** The connected account becomes the owner. Needs a wallet. */
  createLedger(setup?: LedgerSetup): Outcome;
  /**
   * Sets the ReportAnchor address on a ledger that has none. Only when `state.trustedAnchor.canSupplyManually` and before anything is signed; the ledger is then flagged "user-supplied".
   * Also how the person CONFIRMS the address a saved draft carried (`ledger.anchorConfirmed === false`): pass the same address.
   */
  setAnchorAddress(address: string): Outcome;
  /** Imports a pain.001 file's text as IMPORTED invoices. Idempotent: re-importing the same file changes nothing. */
  importXml(xml: string, opts?: { source?: "uploaded" | "sample" }): Promise<Outcome<{ summary: ImportSummary }>>;
  /** Builds a pain.001 for the described invoices and imports it, labelled "sample". */
  useSample(spec: SampleSpec): Promise<Outcome<{ summary: ImportSummary }>>;

  /** What paying would send. `amount` defaults to what the invoice still owes. */
  quotePay(invoiceKey: string, opts: { withReference: boolean; amount?: string }): Outcome<{ quote: PayQuote }>;
  /**
   * REAL QUSDC. Sends the payment WITH the invoice reference in the calldata: the ledger settles it from the chain alone (CHAIN).
   * Waits for 2 confirmations, re-reads the transfer from QIE, records it.
   */
  payWithReference(invoiceKey: string, opts: { confirmed: true; amount?: string; quote?: PayQuote }): Promise<Outcome<{ txHash: Hex32; settledByReference: boolean }>>;
  /** REAL QUSDC. A plain transfer: it shows up as a hint and needs a signature to settle anything. */
  payPlain(invoiceKey: string, amount: string, opts: { confirmed: true; quote?: PayQuote }): Promise<Outcome<{ txHash: Hex32 }>>;
  /** Adds a transfer somebody sent, by `0x<tx hash>` or `0x<tx hash>:<logIndex>` (an explorer link works too). Read from QIE, never typed in. */
  addTransfer(txHashWithOptionalLogIndex: string): Promise<Outcome<{ added: boolean }>>;

  /** What binding the connected wallet would do. */
  quoteBindPayer(): Outcome<{ quote: BindQuote }>;
  /**
   * PERMANENT. The connected (paying) wallet calls `bindPayer(ledgerId)` on the ReportAnchor: from now on it serves only this
   * ledger, and no other ledger can ever count its transfers. Waits for 2 confirmations, then re-reads `payerBindings`.
   */
  bindPayer(opts: { confirmed: true; quote?: BindQuote }): Promise<Outcome<{ txHash: Hex32 }>>;
  /** Re-reads every payer's binding from the chain. */
  refreshPayerBindings(): Promise<Outcome>;

  /** Dry run: would this allocation be accepted? Nothing is signed or recorded. Cheap enough to call on every keystroke. */
  precheck(invoiceKey: string, eventKey: string, amount: string): Promise<Outcome<{ view: LedgerView }>>;
  /** Asks the connected signer wallet to sign (EIP-712), checks the signer is authorised, records it. `failure.code` is a RejectCode or a wallet code. */
  allocate(invoiceKey: string, eventKey: string, amount: string): Promise<Outcome<{ view: LedgerView; note?: "duplicate_ignored" }>>;
  /** Takes a signed allocation off the ledger (needed when a chain reference displaced it). */
  withdrawAllocation(digest: Hex32): Outcome<{ view: LedgerView }>;

  /** Freezes the ledger as a report (reads the next position from the chain). Refused until every payer is bound here. */
  buildReport(): Promise<Outcome<{ draft: ReportDraft }>>;
  /** What anchoring the built report would send. Refused (`not_built`) until `buildReport` has made a report. */
  quoteAnchor(): Outcome<{ quote: AnchorQuote }>;
  /**
   * Sends `anchor(salt, hash, seq)` from the owner's wallet, waits for 2 confirmations, then runs `verify()`. Refused until a report
   * is built (`not_built`: it never builds one on its own) and every payer is bound here. The quote must be the one shown for the
   * built report: any difference (hash, position, salt, registry, account, chain) is `quote_stale`.
   */
  anchor(opts?: { confirmed: true; quote?: AnchorQuote }): Promise<Outcome<{ record: AnchorRecord }>>;
  /**
   * Re-reads from QIE the transfers a saved draft carried (`state.unverifiedTransfers`). Confirmed ones join the ledger; ones QIE
   * contradicts are discarded. `buildReport` does this by itself first.
   */
  recheckSavedTransfers(): Promise<Outcome<{ confirmed: number; stillUnverified: number }>>;
  /** Verifies the report as it stands, live against QIE. */
  verify(): Promise<Outcome<{ result: VerifyReport }>>;
  /** Saves report.json through the browser. */
  downloadReport(): Outcome<{ filename: string; bytes: number }>;
  /** The report's JSON text (to show or copy), or null before there is a ledger. */
  reportText(): string | null;

  /** Forgets this ledger and its saved draft. Nothing on chain is affected. */
  reset(): void;
  /** Clears a finished (done or failed) operation from `state.operation`. */
  dismissOperation(): void;
}

export interface Workspace {
  state: WorkspaceState;
  actions: WorkspaceActions;
}

// ---------------------------------------------------------------------------------------------------------------------
// The hook

export { useWorkspace } from "./useWorkspace";

// ---------------------------------------------------------------------------------------------------------------------
// Mainnet evidence: a data function, not a page. The report shipped with the site as `mainnet/report.json` (absent until the
// real mainnet run exists). Verify what it returns with `engine.verifyReportText(loaded.text)`: that reads QIE live.

export { loadMainnetEvidence, EVIDENCE_URL, type EvidenceLoad } from "./evidence";
