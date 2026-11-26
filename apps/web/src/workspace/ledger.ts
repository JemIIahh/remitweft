/**
 * "Your ledger": one live ledger on QIE mainnet, held in this browser.
 *
 * Framework-free on purpose (the React hook is a thin shell around it), so the whole flow can be driven in tests with a
 * fake EIP-1193 wallet and a fixture chain. Everything here is an act of the person at the keyboard:
 *   - nothing is sent unless the caller asks for `pay` or `anchor`, and the wallet shows each transaction before it goes;
 *   - this module never holds a key;
 *   - the chain is only ever read through the `ChainPort` it is given.
 *
 * What is persisted (localStorage, if it works): the ledger as a report plus the anchors this browser has sent. It is a
 * draft cache, not a source of truth. A different browser sees nothing of it; the chain and the downloaded report.json do.
 */
import {
  CHAIN_ID,
  LedgerInputError,
  type LedgerState,
  QUSDC,
  buildTransferCalldata,
  checkReportRules,
  createLedger,
  eventKey,
  hashReport,
  ledgerIdOf,
  parseReport,
  type Address,
  type Hex32,
  type Report,
  type SignedAllocation,
  type TransferEvent,
} from "@remitweft/core";
import { ChainError, type NormReceipt } from "@remitweft/chain";
import type { RpcStatus } from "../engine/rpc";
import type { ChainPort } from "../engine/chain";
import { resolveTrustedAnchor, type TrustedAnchorInfo } from "../engine/anchor";
import { chainPlain, ruleFailurePlain } from "../engine/messages";
import { stateFromReport } from "../engine/report-state";
import { NO_VERIFIER, createLedgerSession, type LedgerSession, type ReportMeta } from "../engine/session";
import type { VerifyReport } from "../engine/api";
import { formatQusdc, shortHex } from "../lib/format";
import { anchorCalldata, bindPayerCalldata, qusdcTransferLogs, sendTransaction, waitForConfirmed, type WaitOptions } from "../wallet/chain";
import { WalletError, ensureQieChain, plainWalletError, probeWallet, readWalletNow, type Eip1193Provider } from "../wallet/signer";
import type { AnchorTrust, PayerBinding, UnverifiedTransfer } from "./api";

export type Result<T extends object = object> =
  | ({ ok: true } & T)
  | { ok: false; code: string; plain: string; retryable?: boolean; /** a transaction that may still land */ txHash?: Hex32 };

const no = (code: string, plain: string, extra: { retryable?: boolean; txHash?: Hex32 } = {}) => ({ ok: false as const, code, plain, ...extra });
const NO_LEDGER = () => no("no_ledger", "Create a ledger first.");

export interface AnchorRecord {
  seq: number;
  reportHash: Hex32;
  txHash: Hex32;
  blockNumber: number;
  at: string;
}

export interface WalletInfo {
  status: "none" | "disconnected" | "wrong_network" | "connected";
  account: Address | null;
  chainId: number | null;
  message: string | null;
}

export interface LedgerSetup {
  payers: string[];
  signers: string[];
  /** a ReportAnchor address, or empty when there isn't one yet. Refused when it differs from the trusted one. */
  verifier?: string;
}

export interface StorageLike {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
}

export interface WorkspaceDeps {
  provider(): Eip1193Provider | null;
  chain: { port(): Promise<ChainPort>; rpc(): RpcStatus | undefined; retry?(): void };
  storage?: StorageLike | null;
  /** the ReportAnchor this build trusts (pinned, else `VITE_ANCHOR_ADDRESS`, else none). Default: `resolveTrustedAnchor()`. */
  trustedAnchor?: TrustedAnchorInfo;
  random?(bytes: number): Uint8Array;
  now?(): Date;
  sleep?(ms: number): Promise<void>;
  /** tests: quicker polling */
  wait?: Pick<WaitOptions, "timeoutMs" | "intervalMs" | "sleep" | "now">;
}

export interface Snapshot {
  /** changes on every update (for useSyncExternalStore) */
  version: number;
  wallet: WalletInfo;
  session: LedgerSession | null;
  anchors: AnchorRecord[];
  /** a report built for anchoring: nothing on the ledger changed since */
  built: { report: Report; hash: Hex32 } | null;
  /** a saved draft was put back when the page opened */
  restored: boolean;
  /** a saved draft existed but could not be used */
  restoreProblem: string | null;
  /** a stable code for the problem: report_invalid, rules, version, mode, unreadable, other_anchor */
  restoreProblemCode: string | null;
  /** where this ledger's ReportAnchor address came from */
  anchorTrust: AnchorTrust;
  /**
   * false while the ledger's ReportAnchor address is one a saved draft carried, nothing is pinned or configured, and the person has
   * not confirmed it yet: no transaction targets it and no report is verified against it until they do
   */
  anchorConfirmed: boolean;
  /** transfers a saved draft carried that QIE has not confirmed (yet, or at all): they are NOT on the ledger and count for nothing */
  unverified: UnverifiedTransfer[];
  /** things the restore did that the person should know (a transfer discarded, an anchor record dropped) */
  restoreNotes: string[];
  payerBindings: Record<string, PayerBinding>;
  bindingsRead: { at: string; atBlock: number | null } | null;
  /** bumps whenever the ledger itself changes (not for wallet, binding or anchor updates): a verification is only good for one revision */
  revision: number;
}

/** What a transaction is doing: shown as "confirm in wallet, sent, waiting for 2 confirmations, reading the chain". */
export type TxStage =
  | { stage: "wallet" }
  | { stage: "broadcast"; txHash: Hex32 }
  | { stage: "confirming"; txHash: Hex32; confirmations: number | null }
  | { stage: "reading"; txHash: Hex32 }
  | { stage: "verifying" };
export type PayStage = TxStage;

export const DRAFT_KEY = "remitweft.live.draft.v1";
export const ANCHOR_OFF_HEADLINE = "ReportAnchor is not deployed yet: anchoring is off.";
export const ANCHOR_OFF = `${ANCHOR_OFF_HEADLINE} You can still import invoices, pay, add transfers and download a report. Signing needs the contract's address, so paste it below if you have one.`;

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const HASH32 = /^0x[0-9a-fA-F]{64}$/;
const lc = <T extends string>(s: T): T => s.toLowerCase() as T;
const hexOf = (b: Uint8Array) => "0x" + [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

/** Splits a pasted list of addresses (commas, spaces, new lines) and validates each. */
export function parseAddressList(text: string, what: string): { ok: true; list: Address[] } | { ok: false; code: string; plain: string } {
  const parts = text.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0) return { ok: false, code: "no_address", plain: `Add at least one ${what} address.` };
  const bad = parts.find((p) => !ADDRESS.test(p));
  if (bad) return { ok: false, code: "bad_address", plain: `"${shortHex(bad, 8, 6)}" isn't an address. Use 0x followed by 40 hex characters.` };
  return { ok: true, list: [...new Set(parts.map((p) => lc(p) as Address))] };
}

export function parseVerifierInput(text: string | undefined): { ok: true; address: Address | null } | { ok: false; code: string; plain: string } {
  const t = (text ?? "").trim();
  if (!t) return { ok: true, address: null };
  if (!ADDRESS.test(t)) return { ok: false, code: "bad_anchor_address", plain: "The ReportAnchor address must be 0x followed by 40 hex characters." };
  if (lc(t) === NO_VERIFIER) return { ok: true, address: null };
  return { ok: true, address: lc(t) as Address };
}

/** "0x…" or "0x…:3" or an explorer link containing a hash */
export function parseTxInput(text: string): { ok: true; txHash: Hex32; logIndex: number | null } | { ok: false; code: string; plain: string } {
  const t = text.trim();
  const m = t.match(/(0x[0-9a-fA-F]{64})(?:\s*[:#]\s*(\d{1,6}))?/);
  if (!m || (m.index ?? 0) > 0 && !/\/tx\/$/.test(t.slice(0, m.index))) {
    return { ok: false, code: "bad_tx_input", plain: "Paste a transaction hash: 0x followed by 64 hex characters. If the transaction moved QUSDC more than once, add a colon and the log position, like 0x…:2." };
  }
  return { ok: true, txHash: lc(m[1]!) as Hex32, logIndex: m[2] !== undefined ? Number(m[2]) : null };
}

const chainErr = (e: unknown): { code: string; plain: string; retryable: boolean } => {
  if (e instanceof ChainError) return { plain: chainPlain(e.code), code: e.code, retryable: e.code === "rpc_unavailable" || e.code === "not_enough_confirmations" };
  return { plain: "QIE couldn't be read just now. Try again in a moment.", code: "rpc_unavailable", retryable: true };
};

/** an address nobody has confirmed in this session is not trusted for anything */
const SAVED_PLAIN = {
  checking: "Saved in this browser. It is being read from QIE and counts only once QIE shows the same transfer.",
  unreachable: "Saved in this browser. QIE couldn't be read, so it doesn't count yet. It is tried again when you build a report.",
  not_found: "Saved in this browser, but QIE doesn't know this transaction, so it counts for nothing.",
  differs: "QIE shows a different transfer at that position than the one saved in this browser, so the saved one was discarded.",
} as const;

/** the saved transfer and the one QIE returned are the same facts */
const sameTransfer = (a: TransferEvent, b: TransferEvent) =>
  a.chainId === b.chainId && lc(a.token) === lc(b.token) && lc(a.txHash) === lc(b.txHash) && a.logIndex === b.logIndex && a.blockNumber === b.blockNumber &&
  lc(a.blockHash) === lc(b.blockHash) && lc(a.from) === lc(b.from) && lc(a.to) === lc(b.to) && a.value === b.value && (a.refSuffix ? lc(a.refSuffix) : null) === (b.refSuffix ? lc(b.refSuffix) : null);

const trustedFor = (verifier: Address | null, trust: AnchorTrust, confirmed = true): TrustedAnchorInfo =>
  verifier === null || trust === "none" || !confirmed ? { address: null, trust: "none" } : { address: verifier, trust: trust === "pinned" ? "pinned" : trust === "configured" ? "configured" : "user-supplied" };

const anchorUnconfirmedPlain = (verifier: Address) =>
  `This ledger was saved in this browser with the ReportAnchor at ${verifier}, and nothing pinned or configured vouches for that address. Confirm it (enter the address again) before anything is sent to it, signed for it or checked against it.`;

/** the wallet this action was shown for: the account and the chain, checked again right before the wallet is asked */
export interface SendExpect {
  account: Address;
  chainId: number;
}

/** what an anchor was shown for, on top of the wallet */
export interface AnchorExpect extends SendExpect {
  reportHash: Hex32;
  seq: number;
  salt: Hex32;
  verifier: Address;
}

/** the facts an anchor sends, for the confirm sheet and for the comparison before sending */
export interface AnchorFacts {
  account: Address;
  ledgerId: Hex32;
  salt: Hex32;
  verifier: Address;
  chainId: number;
  reportHash: Hex32;
  seq: number;
  prevReportHash: Hex32 | null;
  calldata: `0x${string}`;
}

const stale = (plain: string) => no("quote_stale", `${plain} Nothing was sent. Review the confirmation again.`);

/** is the wallet, asked just now, still the one the sheet was shown for? null = yes */
function walletDrift(live: { account: Address | null; chainId: number | null }, expect: SendExpect): Extract<Result, { ok: false }> | null {
  if (live.account === null || live.chainId === null) return no("wallet_error", "Your wallet didn't say which account and network it is on, so nothing was sent. Check that it is unlocked and try again.", { retryable: true });
  if (lc(live.account) !== lc(expect.account)) {
    return stale(`Your wallet is now on ${shortHex(live.account, 8, 6)}, but the confirmation was shown for ${shortHex(expect.account, 8, 6)}.`);
  }
  if (live.chainId !== expect.chainId) return stale(`Your wallet is now on chain ${live.chainId}, but the confirmation was shown for QIE mainnet (chain ${expect.chainId}).`);
  return null;
}

export class LedgerWorkspace {
  private listeners = new Set<() => void>();
  private snap: Snapshot;
  private sessionRef: LedgerSession | null = null;
  private anchors: AnchorRecord[] = [];
  private built: Snapshot["built"] = null;
  private restored = false;
  private restoreProblem: string | null = null;
  private restoreProblemCode: string | null = null;
  private wallet: WalletInfo = { status: "none", account: null, chainId: null, message: null };
  private anchorTrust: AnchorTrust = "none";
  private anchorConfirmed = true;
  /** saved transfers not (yet) confirmed by QIE, and the signed allocations that name them; kept out of the ledger until they are */
  private held = new Map<string, { event: TransferEvent; status: UnverifiedTransfer["status"]; plain: string }>();
  private heldSigned: SignedAllocation[] = [];
  /** saved transfers QIE contradicted: discarded from the draft, listed for this session only */
  private discarded: UnverifiedTransfer[] = [];
  private restoreNotes: string[] = [];
  private rechecking: Promise<{ confirmed: number; unreachable: number }> | null = null;
  private bindings: Record<string, PayerBinding> = {};
  private bindingsRead: Snapshot["bindingsRead"] = null;
  private version = 0;
  private revision = 0;
  private readonly rnd: (n: number) => Uint8Array;
  private readonly now: () => Date;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly deps: WorkspaceDeps) {
    this.rnd = deps.random ?? ((n) => crypto.getRandomValues(new Uint8Array(n)));
    this.now = deps.now ?? (() => new Date());
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.snap = this.makeSnap();
  }

  // ---- observable state ---------------------------------------------------------------------------------------

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getSnapshot = (): Snapshot => this.snap;

  private makeSnap(): Snapshot {
    return {
      version: this.version,
      wallet: this.wallet,
      session: this.sessionRef,
      anchors: [...this.anchors],
      built: this.built,
      restored: this.restored,
      restoreProblem: this.restoreProblem,
      restoreProblemCode: this.restoreProblemCode,
      anchorTrust: this.anchorTrust,
      anchorConfirmed: this.anchorConfirmed,
      unverified: this.unverifiedList(),
      restoreNotes: [...this.restoreNotes],
      payerBindings: { ...this.bindings },
      bindingsRead: this.bindingsRead,
      revision: this.revision,
    };
  }
  private emit() {
    this.version += 1;
    this.snap = this.makeSnap();
    for (const l of [...this.listeners]) l();
  }

  /** the ReportAnchor this build trusts: pinned, else configured, else none */
  trusted(): TrustedAnchorInfo {
    return this.deps.trustedAnchor ?? resolveTrustedAnchor();
  }
  rpc(): RpcStatus | undefined {
    return this.deps.chain.rpc();
  }
  get session(): LedgerSession | null {
    return this.sessionRef;
  }
  /** can this ledger be anchored and signed against? (needs a ReportAnchor address) */
  anchoringOn(): boolean {
    const s = this.sessionRef;
    return !!s && lc(s.info().verifier) !== NO_VERIFIER;
  }

  // ---- wallet -------------------------------------------------------------------------------------------------

  /**
   * Reads the wallet's account and network into `wallet`. Two events close together (accountsChanged, then chainChanged) start two
   * reads, and either could finish last; only the NEWEST read may write the state, so an older answer can never put an account the
   * wallet has already left back on screen. A read that is overtaken returns the newest one's result.
   */
  refreshWallet(): Promise<WalletInfo> {
    const seq = ++this.walletSeq;
    const run = this.readWallet(seq);
    this.walletLatest = run;
    return run;
  }

  private walletSeq = 0;
  private walletLatest: Promise<WalletInfo> | null = null;

  private async readWallet(seq: number): Promise<WalletInfo> {
    const p = this.deps.provider();
    const w = await probeWallet(p);
    if (seq !== this.walletSeq && this.walletLatest) return this.walletLatest;
    this.wallet =
      w.state === "ready"
        ? { status: "connected", account: w.address, chainId: CHAIN_ID, message: null }
        : w.state === "wrong-network"
          ? { status: "wrong_network", account: w.address, chainId: w.chainId, message: `Your wallet is on chain ${w.chainId}. QIE mainnet is chain ${CHAIN_ID}.` }
          : w.state === "disconnected"
            ? { status: "disconnected", account: null, chainId: null, message: null }
            : { status: "none", account: null, chainId: null, message: "No wallet was found in this browser. Install a wallet that supports QIE (chain 1990) to use your own ledger." };
    this.emit();
    return this.wallet;
  }

  /** Opens the wallet's connect prompt and makes sure it's on QIE mainnet. */
  async connect(): Promise<Result<{ account: Address }>> {
    const p = this.deps.provider();
    if (!p) {
      await this.refreshWallet();
      return no("no_wallet", this.wallet.message ?? "No wallet found.");
    }
    try {
      const accounts = (await p.request({ method: "eth_requestAccounts" })) as string[];
      if (!accounts[0]) throw new WalletError("unknown", "Your wallet didn't return an account.");
      await ensureQieChain(p);
    } catch (e) {
      const code = e instanceof WalletError ? e.code : "unknown";
      const x = e as { code?: number } | null;
      const rejected = x?.code === 4001 || code === "rejected";
      const plain = x?.code === 4001 ? "Connection request declined in your wallet." : plainWalletError(e);
      await this.refreshWallet();
      this.wallet = { ...this.wallet, message: plain };
      this.emit();
      return no(rejected ? "wallet_rejected" : code === "wrong-network" ? "wrong_network" : "wallet_error", plain);
    }
    const w = await this.refreshWallet();
    return w.account ? { ok: true, account: w.account } : no("wallet_error", "Your wallet didn't return an account.");
  }

  // ---- ledger lifecycle ---------------------------------------------------------------------------------------

  private freshMeta(): ReportMeta {
    const last = this.anchors[this.anchors.length - 1];
    return { seq: (last?.seq ?? 0) + 1, prevReportHash: last?.reportHash ?? null, nonce: hexOf(this.rnd(32)) as Hex32, createdAt: this.now().toISOString() };
  }

  private attach(initial: LedgerState, meta: ReportMeta, trust: AnchorTrust, confirmed = true) {
    const verifier = lc(initial.cfg.verifier) === NO_VERIFIER ? null : initial.cfg.verifier;
    this.anchorTrust = verifier ? trust : "none";
    this.anchorConfirmed = verifier ? confirmed : true;
    this.sessionRef = createLedgerSession({
      initial,
      meta,
      chain: { kind: "port", port: () => this.deps.chain.port(), rpc: () => this.deps.chain.rpc() },
      onChange: () => this.onLedgerChange(),
      trustedAnchor: trustedFor(verifier, this.anchorTrust, this.anchorConfirmed),
    });
    this.revision += 1;
    this.resetBindings();
  }

  private resetBindings() {
    this.bindings = Object.fromEntries((this.sessionRef?.info().payers ?? []).map((p) => [lc(p), "unknown" as PayerBinding]));
    this.bindingsRead = null;
  }

  private onLedgerChange() {
    this.revision += 1;
    // anything that changes the ledger changes the report: the built one is stale, and the next one needs a fresh nonce
    this.built = null;
    this.sessionRef?.setMeta(this.freshMeta());
    this.persist();
    this.emit();
  }

  /**
   * Creates the ledger. The connected account is the owner: only it can anchor, because ledgerId = keccak(owner, salt).
   * The ReportAnchor is the trusted one (pinned, else configured). A different address is refused; an address may be typed in
   * only while nothing is trusted, and is then flagged "user-supplied".
   */
  create(setup: LedgerSetup): Result {
    const owner = this.wallet.account;
    if (!owner) return no("no_wallet", "Connect your wallet first. Its address becomes the ledger's owner.");
    const payers = parseAddressList(setup.payers.join(" "), "payer");
    if (!payers.ok) return payers;
    const signers = parseAddressList(setup.signers.join(" "), "signer");
    if (!signers.ok) return signers;
    const typed = parseVerifierInput(setup.verifier);
    if (!typed.ok) return typed;
    const t = this.trusted();
    let verifier: Address | null;
    let trust: AnchorTrust;
    if (t.address) {
      if (typed.address && typed.address !== lc(t.address)) {
        return no("anchor_not_trusted", `This build only anchors to the ReportAnchor at ${t.address}. A different address can't be used, because a report's own address is never trusted.`);
      }
      verifier = t.address;
      trust = t.trust === "pinned" ? "pinned" : "configured";
    } else if (typed.address) {
      verifier = typed.address;
      trust = "user-supplied";
    } else {
      verifier = null;
      trust = "none";
    }
    const salt = hexOf(this.rnd(32)) as Hex32;
    try {
      const state = createLedger({
        ledger: { id: ledgerIdOf(owner, salt), owner, salt, payers: payers.list, signers: signers.list },
        verifier: verifier ?? NO_VERIFIER,
        mode: "mainnet",
      });
      this.anchors = [];
      this.built = null;
      this.restored = false;
      this.restoreProblem = null;
      this.restoreProblemCode = null;
      this.clearSaved();
      this.attach(state, this.freshMeta(), trust);
    } catch (e) {
      return no("ledger_invalid", e instanceof LedgerInputError ? "The ledger settings aren't valid. Check the addresses." : "The ledger couldn't be created.");
    }
    this.persist();
    this.emit();
    return { ok: true };
  }

  /** Forgets this ledger and its saved draft. The chain is untouched: anything already sent or anchored stays there. */
  reset() {
    this.sessionRef = null;
    this.anchors = [];
    this.built = null;
    this.restored = false;
    this.restoreProblem = null;
    this.restoreProblemCode = null;
    this.anchorTrust = "none";
    this.anchorConfirmed = true;
    this.clearSaved();
    this.bindings = {};
    this.bindingsRead = null;
    this.revision += 1;
    try {
      this.deps.storage?.removeItem(DRAFT_KEY);
    } catch {
      /* storage may be blocked */
    }
    this.emit();
  }

  /**
   * Sets the ReportAnchor address on a ledger that has none. Only while nothing is pinned or configured, and before anything is
   * signed. It is also how the person CONFIRMS the address a saved draft carried: the same address, typed again.
   */
  setVerifier(text: string): Result {
    const s = this.sessionRef;
    if (!s) return NO_LEDGER();
    if (this.trusted().address) return no("anchor_not_trusted", "This build has a fixed ReportAnchor address, so one can't be typed in.");
    const v = parseVerifierInput(text);
    if (!v.ok) return v;
    if (!v.address) return no("bad_anchor_address", "Paste the ReportAnchor address.");
    const current = s.info().verifier;
    if (lc(current) !== NO_VERIFIER && lc(current) === v.address) {
      if (this.anchorConfirmed) return { ok: true };
      this.anchorConfirmed = true;
      s.setTrustedAnchor(trustedFor(v.address, "user-supplied", true));
      this.resetBindings();
      this.emit();
      return { ok: true };
    }
    const r = s.setVerifier(v.address);
    if (!r.ok) return no("anchor_locked", r.plain);
    this.anchorTrust = "user-supplied";
    this.anchorConfirmed = true;
    s.setTrustedAnchor(trustedFor(v.address, "user-supplied", true));
    this.resetBindings();
    this.emit();
    return { ok: true };
  }

  // ---- persistence --------------------------------------------------------------------------------------------

  /** forgets everything about a saved draft's unconfirmed transfers (a new ledger, a reset) */
  private clearSaved() {
    this.held = new Map();
    this.heldSigned = [];
    this.discarded = [];
    this.restoreNotes = [];
  }

  private unverifiedList(): UnverifiedTransfer[] {
    const row = (e: TransferEvent, status: UnverifiedTransfer["status"], plain: string): UnverifiedTransfer => ({
      eventKey: eventKey(e.chainId, e.token, lc(e.txHash) as Hex32, e.logIndex),
      txHash: lc(e.txHash) as Hex32,
      logIndex: e.logIndex,
      amount: e.value,
      from: e.from,
      to: e.to,
      status,
      plain,
    });
    return [...[...this.held.values()].map((h) => row(h.event, h.status, h.plain)), ...this.discarded];
  }

  private persist() {
    const s = this.sessionRef;
    if (!s || !this.deps.storage) return;
    try {
      // The saved draft keeps what is not counted yet (saved transfers QIE hasn't confirmed, and the signatures naming them), so a
      // flaky connection at page load doesn't lose them; it never saves what QIE contradicted.
      const report = this.held.size > 0 || this.heldSigned.length > 0 ? s.draftWith({ events: [...this.held.values()].map((h) => h.event), signed: this.heldSigned }) : s.report();
      // Save only what this build can read back: canonical, strictly valid data. If the ledger ever produced a report the loader
      // would refuse, keep the last good draft rather than overwrite it with something that can't be restored.
      const text = JSON.stringify(report);
      if (!stateFromReport(parseReport(text)).ok) return;
      this.deps.storage.setItem(DRAFT_KEY, JSON.stringify({ v: 1, report: JSON.parse(text) as unknown, anchors: this.anchors }));
    } catch {
      /* private window, full storage or an unreadable report: the draft just isn't (re)saved */
    }
  }

  /**
   * A saved draft that can't be put back. It is LEFT in storage (nothing is destroyed without the person asking) and described in
   * `restoreProblem`; "Reset" (`reset()`) removes it, and starting a new ledger replaces it.
   */
  private cannotRestore(code: string, why: string) {
    this.restoreProblem = why;
    this.restoreProblemCode = code;
  }

  /**
   * Every field of a saved anchor record, or null. A record that isn't exactly what this build writes is not used: it could name a
   * position or a transaction this browser never sent, and a missing field would break whatever prints it.
   */
  private static anchorRecord(x: unknown): AnchorRecord | null {
    if (typeof x !== "object" || x === null || Array.isArray(x)) return null;
    const a = x as Record<string, unknown>;
    const hash = (v: unknown): v is Hex32 => typeof v === "string" && HASH32.test(v);
    if (typeof a.seq !== "number" || !Number.isSafeInteger(a.seq) || a.seq < 1) return null;
    if (!hash(a.reportHash) || !hash(a.txHash)) return null;
    if (typeof a.blockNumber !== "number" || !Number.isSafeInteger(a.blockNumber) || a.blockNumber < 0) return null;
    if (typeof a.at !== "string" || a.at.length > 40 || !Number.isFinite(Date.parse(a.at))) return null;
    return { seq: a.seq, reportHash: lc(a.reportHash) as Hex32, txHash: lc(a.txHash) as Hex32, blockNumber: a.blockNumber, at: a.at };
  }

  /**
   * Puts a saved draft back. Never throws: a draft that can't be used becomes `restoreProblem`.
   *
   * It runs ONCE per workspace, however often it is called: the page may mount, unmount and mount again while the saved transfers
   * are still being re-read from QIE (React StrictMode does exactly that, and so does leaving the ledger page and coming back).
   * A second restore would replace the ledger the first is still filling and lose what QIE had confirmed; later calls get the
   * first one's promise instead.
   */
  restore(): Promise<void> {
    this.restoring ??= this.restoreNow();
    return this.restoring;
  }

  private restoring: Promise<void> | null = null;

  private async restoreNow(): Promise<void> {
    let raw: string | null = null;
    try {
      raw = this.deps.storage?.getItem(DRAFT_KEY) ?? null;
    } catch {
      raw = null;
    }
    if (!raw) return;
    const reset = "Reset it to start a new ledger.";
    let recheck = false;
    let savedMeta: ReportMeta | null = null;
    try {
      let saved: { v?: number; report?: unknown; anchors?: unknown };
      try {
        saved = JSON.parse(raw) as typeof saved;
      } catch {
        this.cannotRestore("unreadable", `A draft was saved in this browser but it isn't readable (damaged or cut short). ${reset}`);
        return this.emit();
      }
      if (typeof saved !== "object" || saved === null || saved.v !== 1) {
        this.cannotRestore("version", `A draft was saved in this browser by a different version of this app, so it can't be opened. ${reset}`);
        return this.emit();
      }
      let report: Report;
      try {
        report = parseReport(JSON.stringify(saved.report));
      } catch {
        this.cannotRestore("report_invalid", `A draft was saved in this browser but it isn't a well-formed RemitWeft report, so it can't be opened. ${reset}`);
        return this.emit();
      }
      if (report.mode !== "mainnet") {
        this.cannotRestore("mode", `A draft was saved in this browser that isn't a mainnet ledger, so it can't be opened here. ${reset}`);
        return this.emit();
      }
      const loaded = stateFromReport(report);
      if (!loaded.ok) {
        this.cannotRestore("report_invalid", `A draft was saved in this browser but it isn't a well-formed RemitWeft report, so it can't be opened. ${reset}`);
        return this.emit();
      }
      const check = await checkReportRules(report);
      if (!check.ok) {
        this.cannotRestore("rules", `A draft was saved in this browser but it doesn't pass the ledger's own rules, so it can't be opened. ${reset}`);
        return this.emit();
      }
      const t = this.trusted();
      const verifier = lc(report.verifier) === NO_VERIFIER ? null : (lc(report.verifier) as Address);
      let trust: AnchorTrust = "none";
      let confirmed = true;
      if (verifier) {
        if (t.address && lc(t.address) !== verifier) {
          this.cannotRestore("other_anchor", `A ledger was saved in this browser for a different ReportAnchor than this build trusts, so it wasn't opened. ${reset}`);
          return this.emit();
        }
        if (t.address) trust = t.trust === "pinned" ? "pinned" : "configured";
        else {
          // Nothing pinned or configured vouches for this address, and the browser's storage can be written by anything running on
          // this origin: it comes back flagged, and must be confirmed by the person before a transaction targets it.
          trust = "user-supplied";
          confirmed = false;
        }
      }
      const kept: AnchorRecord[] = [];
      let dropped = 0;
      for (const x of Array.isArray(saved.anchors) ? saved.anchors : []) {
        const rec = LedgerWorkspace.anchorRecord(x);
        if (rec && (kept.length === 0 || rec.seq > kept[kept.length - 1]!.seq)) kept.push(rec);
        else dropped += 1;
      }
      this.anchors = kept;
      this.restoreNotes = [];
      if (dropped > 0) this.restoreNotes.push(`${dropped} saved anchor record${dropped === 1 ? " was" : "s were"} damaged and ${dropped === 1 ? "was" : "were"} left out. The chain still has what was anchored.`);
      if (!confirmed) this.restoreNotes.push(anchorUnconfirmedPlain(verifier!));

      // The transfers and signatures in the draft are NOT trusted: anything that can write this origin's storage can write a
      // self-consistent fake. The ledger opens with the invoices only; each saved transfer is re-read from QIE by its hash and
      // joins the ledger (with the signatures that name it) only when QIE shows the very same transfer.
      this.held = new Map(
        [...loaded.state.events.values()].map((e) => [eventKey(e.chainId, e.token, lc(e.txHash) as Hex32, e.logIndex), { event: e, status: "checking" as const, plain: SAVED_PLAIN.checking }]),
      );
      this.heldSigned = [...loaded.state.signed];
      this.discarded = [];
      savedMeta = { seq: report.seq, prevReportHash: report.prevReportHash, nonce: report.nonce, createdAt: report.createdAt };
      this.restored = true;
      this.restoreProblem = null;
      this.restoreProblemCode = null;
      this.attach({ ...loaded.state, events: new Map(), signed: [] }, savedMeta, trust, confirmed);
      recheck = this.held.size > 0;
    } catch {
      this.cannotRestore("unreadable", `A draft was saved in this browser but it couldn't be opened. ${reset}`);
    }
    this.emit();
    if (recheck) {
      const meta = savedMeta;
      await this.recheckSaved(meta);
    }
  }

  /**
   * Re-reads, by transaction hash, every saved transfer that QIE hasn't confirmed yet. One that QIE shows exactly as saved joins the
   * ledger (and the signatures naming it are checked and put back); one QIE contradicts is discarded; one it can't answer for stays
   * unconfirmed and counts for nothing. Safe to call again and again.
   */
  recheckSaved(restoreMeta?: ReportMeta | null): Promise<{ confirmed: number; unreachable: number }> {
    this.rechecking ??= this.recheckNow(restoreMeta ?? null).finally(() => {
      this.rechecking = null;
    });
    return this.rechecking;
  }

  private async recheckNow(restoreMeta: ReportMeta | null): Promise<{ confirmed: number; unreachable: number }> {
    const s = this.sessionRef;
    if (!s || this.held.size === 0) return { confirmed: 0, unreachable: 0 };
    let port: ChainPort | null = null;
    try {
      port = await this.deps.chain.port();
    } catch {
      port = null;
    }
    const confirmed: TransferEvent[] = [];
    const unreachable = (plain: string) => ({ status: "unreachable" as const, plain });
    if (!port) {
      for (const [k, h] of this.held) this.held.set(k, { ...h, ...unreachable(SAVED_PLAIN.unreachable) });
    } else {
      const entries = [...this.held.entries()];
      const p = port;
      const settle = async ([k, h]: (typeof entries)[number]) => {
        let r;
        try {
          r = await p.readTransferEvent(h.event.txHash, h.event.logIndex);
        } catch {
          this.held.set(k, { ...h, ...unreachable(SAVED_PLAIN.unreachable) });
          return;
        }
        if (r.ok) {
          if (sameTransfer(r.event, h.event)) confirmed.push(r.event);
          else this.discard(k, h.event, "differs", SAVED_PLAIN.differs);
          return;
        }
        if (r.code === "rpc_unavailable" || r.code === "not_enough_confirmations") this.held.set(k, { ...h, ...unreachable(SAVED_PLAIN.unreachable) });
        else if (r.code === "tx_not_found") this.held.set(k, { ...h, status: "not_found", plain: SAVED_PLAIN.not_found });
        else this.discard(k, h.event, "rejected", `${chainPlain(r.code)} The saved transfer was discarded.`);
      };
      // a few at a time: each read asks several RPCs
      for (let i = 0; i < entries.length; i += 4) await Promise.all(entries.slice(i, i + 4).map(settle));
    }
    // the ledger was reset or replaced while QIE was being asked: what was learned belongs to a ledger that is gone
    if (this.sessionRef !== s) return { confirmed: 0, unreachable: 0 };
    if (confirmed.length > 0) {
      const rec = s.recordEvents(confirmed);
      if (rec.ok) for (const e of confirmed) this.held.delete(eventKey(e.chainId, e.token, lc(e.txHash) as Hex32, e.logIndex));
    }
    // signatures: those naming a confirmed transfer go back through the full checks; those naming a discarded one go with it
    const onLedger = new Set([...s.state().events.keys()]);
    const stillHeld = new Set(this.held.keys());
    const ready = this.heldSigned.filter((a) => onLedger.has(eventKey(CHAIN_ID, QUSDC, lc(a.txHash) as Hex32, a.logIndex)));
    const waiting = this.heldSigned.filter((a) => stillHeld.has(eventKey(CHAIN_ID, QUSDC, lc(a.txHash) as Hex32, a.logIndex)));
    const gone = this.heldSigned.length - ready.length - waiting.length;
    this.heldSigned = waiting;
    if (ready.length > 0) {
      const r = await s.restoreSigned(ready);
      if (this.sessionRef !== s) return { confirmed: confirmed.length, unreachable: 0 };
      for (const x of r.refused) this.restoreNotes.push(`A saved signature wasn't put back: ${x.plain}`);
    }
    if (gone > 0) this.restoreNotes.push(`${gone} saved signature${gone === 1 ? "" : "s"} named a transfer QIE contradicted and ${gone === 1 ? "was" : "were"} discarded with it.`);
    const bad = this.discarded.length;
    if (bad > 0 && !this.restoreNotes.some((n) => n.startsWith("QIE contradicted"))) {
      this.restoreNotes.push(`QIE contradicted ${bad} transfer${bad === 1 ? "" : "s"} saved in this browser, so ${bad === 1 ? "it was" : "they were"} discarded. They are listed under the unverified transfers.`);
    }
    // a faithful restore (everything confirmed, nothing discarded) is the very report that was saved: same position, nonce and time
    if (restoreMeta && this.held.size === 0 && this.discarded.length === 0 && this.heldSigned.length === 0) s.setMeta(restoreMeta);
    this.persist();
    this.emit();
    return { confirmed: confirmed.length, unreachable: [...this.held.values()].filter((h) => h.status === "unreachable").length };
  }

  private discard(key: string, event: TransferEvent, status: "differs" | "rejected", plain: string) {
    this.held.delete(key);
    this.discarded.push({ eventKey: key, txHash: lc(event.txHash) as Hex32, logIndex: event.logIndex, amount: event.value, from: event.from, to: event.to, status, plain });
  }

  // ---- chain helpers ------------------------------------------------------------------------------------------

  private async readTransfer(port: ChainPort, txHash: Hex32, logIndex: number): Promise<Result<{ event: TransferEvent }>> {
    // a just-confirmed transaction can still look one block short through a cached head: ask a few times
    for (let attempt = 0; attempt < 4; attempt++) {
      let r;
      try {
        r = await port.readTransferEvent(txHash, logIndex);
      } catch (e) {
        return { ok: false, ...chainErr(e) };
      }
      if (r.ok) return { ok: true, event: r.event };
      const retry = r.code === "not_enough_confirmations" || r.code === "rpc_unavailable";
      if (!retry || attempt === 3) return no(r.code, chainPlain(r.code), { retryable: retry });
      await this.sleep(2500);
    }
    return no("rpc_unavailable", "QIE couldn't be read just now.", { retryable: true });
  }

  private record(event: TransferEvent): Result<{ added: boolean }> {
    const r = this.sessionRef?.recordEvents([event]);
    if (!r) return NO_LEDGER();
    return r.ok ? { ok: true, added: r.added > 0 } : no("not_recorded", r.plain);
  }

  /**
   * Asks the wallet to send, then waits for 2 confirmations. Wallet failures carry no txHash (nothing was sent); a failure after
   * the transaction went out carries it, so the person can add it by hash later.
   *
   * The wallet is asked, RIGHT BEFORE the request, which account and network it is on, and the request goes out only if that is
   * what the confirmation was shown for (`expect`): a person can switch either between the sheet and the click. A mismatch is
   * `quote_stale` and nothing is sent. It never switches the network by itself: the sheet was shown for QIE mainnet.
   */
  private async sendAndConfirm(
    tx: { from: Address; to: Address; data: `0x${string}` },
    expect: SendExpect,
    onStage?: (s: TxStage) => void,
  ): Promise<Result<{ txHash: Hex32; receipt: NormReceipt; port: ChainPort }> & { waited?: "reverted" | "pending" }> {
    const provider = this.deps.provider();
    if (!provider) return no("no_wallet", "No wallet found in this browser.");
    if (lc(tx.from) !== lc(expect.account)) return stale(`This was prepared for ${shortHex(expect.account, 8, 6)}, not ${shortHex(tx.from, 8, 6)}.`);
    const drift = walletDrift(await readWalletNow(provider), expect);
    if (drift) return this.afterDrift(drift);
    let txHash: Hex32;
    try {
      onStage?.({ stage: "wallet" });
      txHash = await sendTransaction(provider, tx);
    } catch (e) {
      if (e instanceof WalletError && (e.code === "account-changed" || e.code === "wrong-network")) return this.afterDrift(stale(e.plain.replace(/ Nothing was sent\.$/, "")));
      const code = e instanceof WalletError ? e.code : "unknown";
      return no(code === "rejected" ? "wallet_rejected" : code === "no-wallet" ? "no_wallet" : "wallet_error", plainWalletError(e));
    }
    onStage?.({ stage: "broadcast", txHash });
    let port: ChainPort;
    try {
      port = await this.deps.chain.port();
    } catch (e) {
      return { ...no(chainErr(e).code, `${chainErr(e).plain} The transaction was sent as ${shortHex(txHash, 10, 8)}.`, { retryable: true, txHash }), waited: "pending" };
    }
    const waited = await waitForConfirmed(port, txHash, { ...this.deps.wait, onTick: (t) => onStage?.({ stage: "confirming", txHash, confirmations: t.confirmations }) });
    if (!waited.ok) {
      return waited.code === "tx_failed"
        ? { ...no("tx_failed", waited.plain, { txHash }), waited: "reverted" }
        : { ...no(waited.code, `${waited.plain} It was sent as ${shortHex(txHash, 10, 8)}.`, { retryable: true, txHash }), waited: "pending" };
    }
    return { ok: true, txHash, receipt: waited.receipt, port };
  }

  /**
   * A send found the wallet somewhere other than where the sheet was shown, and nobody had announced it (no accountsChanged /
   * chainChanged reached us). Read the wallet again BEFORE the refusal goes back, so `state.wallet` shows the account and network
   * the wallet really has and the next sheet is quoted for them: otherwise the page would quote the old account again and the
   * person could never get past `quote_stale`. A plain read (`eth_accounts` / `eth_chainId`): no prompt, no network switch.
   */
  private async afterDrift(refusal: Extract<Result, { ok: false }>): Promise<Extract<Result, { ok: false }>> {
    await this.refreshWallet();
    return refusal;
  }

  /** what a call that was not given a confirmation expects: the wallet as the workspace last saw it */
  private snapshotExpect(): SendExpect | null {
    return this.wallet.account ? { account: this.wallet.account, chainId: CHAIN_ID } : null;
  }

  // ---- paying -------------------------------------------------------------------------------------------------

  /** What a payment would send, for the confirm sheet. Sends nothing. */
  quotePayment(invoiceKey: string, amount: bigint, withReference: boolean): Result<{ from: Address; to: Address; token: Address; amount: bigint; data: `0x${string}`; invoice: string; reference: string | null }> {
    const s = this.sessionRef;
    if (!s) return NO_LEDGER();
    const ins = s.state().instructions.get(lc(invoiceKey) as Hex32);
    if (!ins) return no("unknown_invoice", "That invoice isn't on this ledger.");
    if (amount <= 0n) return no("zero_amount", "Enter an amount above zero.");
    const from = this.wallet.account;
    if (!from) return no("no_wallet", "Connect your wallet first.");
    return {
      ok: true,
      from,
      to: ins.creditorWallet,
      token: QUSDC,
      amount,
      data: buildTransferCalldata(ins.creditorWallet, amount, withReference ? ins.uetr : undefined),
      invoice: ins.endToEndId,
      reference: withReference ? ins.uetr : null,
    };
  }

  /**
   * Sends QUSDC from the connected wallet to the invoice's supplier: REAL money. The caller must have shown the confirm
   * sheet. Waits for 2 confirmations, re-reads the transfer from the chain, and records it on the ledger.
   */
  async pay(
    args: { invoiceKey: string; amount: bigint; withReference: boolean },
    onStage?: (s: TxStage) => void,
    expect?: SendExpect,
  ): Promise<Result<{ txHash: Hex32; settledByReference: boolean }>> {
    const q = this.quotePayment(args.invoiceKey, args.amount, args.withReference);
    if (!q.ok) return q;
    const want = expect ?? this.snapshotExpect();
    if (!want) return no("no_wallet", "Connect your wallet first.");
    if (lc(q.from) !== lc(want.account)) return stale(`The payment was shown for ${shortHex(want.account, 8, 6)}, but the connected wallet is ${shortHex(q.from, 8, 6)}.`);
    const sent = await this.sendAndConfirm({ from: want.account, to: QUSDC, data: q.data }, want, onStage);
    if (!sent.ok) {
      const { waited, ...rest } = sent as typeof sent & { waited?: string };
      return waited === "pending" && rest.txHash ? { ...rest, plain: `${rest.plain} Add it by that hash once it's confirmed.` } : rest;
    }
    const { txHash, receipt, port } = sent;
    onStage?.({ stage: "reading", txHash });
    const logs = qusdcTransferLogs(receipt);
    if (logs.length === 0) return no("not_qusdc_transfer", `The transaction ${shortHex(txHash, 10, 8)} confirmed but moved no QUSDC.`, { txHash });
    // the transfer we sent is the one to the supplier for this amount; read each log until it is found
    let found: TransferEvent | null = null;
    let lastFail: Result | null = null;
    for (const logIndex of logs) {
      const r = await this.readTransfer(port, txHash, logIndex);
      if (!r.ok) {
        lastFail = r;
        continue;
      }
      if (lc(r.event.to) === lc(q.to) && BigInt(r.event.value) === q.amount) {
        found = r.event;
        break;
      }
    }
    if (!found) {
      const fail = lastFail && !lastFail.ok ? lastFail : no("transfer_mismatch", `The transaction ${shortHex(txHash, 10, 8)} confirmed, but none of its transfers matches ${formatQusdc(q.amount)} QUSDC to this invoice's supplier.`);
      return { ...fail, txHash };
    }
    const rec = this.record(found);
    if (!rec.ok) return { ...rec, txHash };
    const view = this.sessionRef!.view();
    const inv = view.invoices.find((i) => i.invoiceKey === lc(args.invoiceKey));
    return { ok: true, txHash, settledByReference: !!inv && inv.allocations.some((a) => a.label === "CHAIN" && lc(a.eventKey).includes(lc(txHash))) };
  }

  /** Adds a transfer somebody else (or an earlier session) sent, by transaction hash. Read from the chain, never typed in. */
  async addTransfer(input: string): Promise<Result<{ event: TransferEvent; added: boolean }>> {
    if (!this.sessionRef) return NO_LEDGER();
    const p = parseTxInput(input);
    if (!p.ok) return p;
    let port: ChainPort;
    try {
      port = await this.deps.chain.port();
    } catch (e) {
      return { ok: false, ...chainErr(e) };
    }
    let logIndex = p.logIndex;
    if (logIndex === null) {
      if (!port.fetchRaw) return no("log_position_needed", "This chain connection can't look up a transaction's transfers. Add the log position, like 0x…:2.");
      let raw;
      try {
        raw = await port.fetchRaw(p.txHash);
      } catch (e) {
        return { ok: false, ...chainErr(e) };
      }
      if (!raw.ok) return no(raw.code, chainPlain(raw.code), { retryable: raw.code === "rpc_unavailable" });
      const logs = qusdcTransferLogs(raw.receipt);
      if (logs.length === 0) return no("not_qusdc_transfer", chainPlain("not_qusdc_transfer"));
      if (logs.length > 1) {
        return no("ambiguous_log", `That transaction moved QUSDC ${logs.length} times (log positions ${logs.join(", ")}). Add the one you mean, like ${shortHex(p.txHash, 6, 4)}:${logs[0]}.`);
      }
      logIndex = logs[0]!;
    }
    const r = await this.readTransfer(port, p.txHash, logIndex);
    if (!r.ok) return r;
    const rec = this.record(r.event);
    if (!rec.ok) return rec;
    return { ok: true, event: r.event, added: rec.added };
  }

  // ---- payer binding ------------------------------------------------------------------------------------------

  /** Reads, for every payer, which ledger it has bound itself to on the ReportAnchor, and updates `payerBindings`. */
  async refreshBindings(): Promise<Result<{ bindings: Record<string, PayerBinding> }>> {
    const s = this.sessionRef;
    if (!s) return NO_LEDGER();
    if (!this.anchoringOn()) return no("anchor_off", ANCHOR_OFF);
    if (!this.anchorConfirmed) return no("anchor_unconfirmed", anchorUnconfirmedPlain(s.info().verifier));
    const { verifier, ledgerId, payers } = s.info();
    let reads;
    try {
      const port = await this.deps.chain.port();
      reads = await Promise.all(payers.map(async (p) => [lc(p), await port.readPayerLedger(verifier, p)] as const));
    } catch (e) {
      return { ok: false, ...chainErr(e) };
    }
    if (reads.some(([, r]) => !r.hasCode)) return no("no_contract", "There is no contract at the ReportAnchor address, so no wallet can be bound there. Check the address.");
    this.bindings = Object.fromEntries(
      reads.map(([p, r]) => [p, (r.ledgerId === null ? "unbound" : lc(r.ledgerId) === lc(ledgerId) ? "bound-here" : "bound-elsewhere") as PayerBinding]),
    );
    this.bindingsRead = { at: this.now().toISOString(), atBlock: reads.length > 0 ? Math.min(...reads.map(([, r]) => r.atBlock)) : null };
    this.emit();
    return { ok: true, bindings: { ...this.bindings } };
  }

  /** Every payer must be bound to this ledger before a report can be built or anchored. Reads the chain; names what is missing. */
  private async requireBoundPayers(): Promise<Result> {
    if (!this.anchoringOn()) return { ok: true };
    const r = await this.refreshBindings();
    if (!r.ok) return r;
    const missing = Object.entries(r.bindings).filter(([, b]) => b !== "bound-here");
    if (missing.length === 0) return { ok: true };
    const what = missing.map(([p, b]) => `${shortHex(p, 8, 6)} (${b === "bound-elsewhere" ? "bound to another ledger" : "not bound yet"})`).join(", ");
    return no(
      "payer_not_bound",
      `Every paying wallet has to bind itself to this ledger on QIE before a report can be built, so that no other ledger can count its transfers. Not bound here: ${what}. Each wallet binds itself, once and permanently.`,
    );
  }

  /**
   * PERMANENT. The connected paying wallet calls `bindPayer(ledgerId)` on the ReportAnchor. Waits for 2 confirmations, then
   * re-reads the bindings. The caller must have shown the confirm text.
   */
  async bindPayer(onStage?: (s: TxStage) => void, expect?: SendExpect): Promise<Result<{ txHash: Hex32 }>> {
    const s = this.sessionRef;
    if (!s) return NO_LEDGER();
    if (!this.anchoringOn()) return no("anchor_off", ANCHOR_OFF);
    if (!this.anchorConfirmed) return no("anchor_unconfirmed", anchorUnconfirmedPlain(s.info().verifier));
    const account = this.wallet.account;
    if (!account) return no("no_wallet", "Connect your wallet first.");
    const want = expect ?? this.snapshotExpect()!;
    if (lc(want.account) !== lc(account)) return stale(`Binding was shown for ${shortHex(want.account, 8, 6)}, but the connected wallet is ${shortHex(account, 8, 6)}.`);
    const info = s.info();
    if (!info.payers.map(lc).includes(lc(account))) {
      return no("not_a_payer", `The connected wallet (${shortHex(account, 8, 6)}) isn't one of this ledger's payers. Switch to a paying wallet, or add this one when you create a ledger.`);
    }
    const before = await this.refreshBindings();
    if (!before.ok) return before;
    const mine = before.bindings[lc(account)];
    if (mine === "bound-here") return no("already_bound", "This wallet is already bound to this ledger.");
    if (mine === "bound-elsewhere") return no("payer_bound_elsewhere", "This wallet is permanently bound to a different ledger, so it can't serve this one. Use another wallet as the payer.");
    const sent = await this.sendAndConfirm({ from: want.account, to: info.verifier, data: bindPayerCalldata(info.ledgerId) }, want, onStage);
    if (!sent.ok) {
      const { waited, ...rest } = sent as typeof sent & { waited?: string };
      if (waited === "reverted") {
        await this.refreshBindings();
        return no("tx_failed", "The binding transaction failed on chain. The most likely reason is that this wallet was bound to a ledger in the meantime. Its current binding has been re-read.", { txHash: rest.txHash });
      }
      return rest;
    }
    onStage?.({ stage: "reading", txHash: sent.txHash });
    for (let attempt = 0; attempt < 4; attempt++) {
      const after = await this.refreshBindings();
      if (after.ok && after.bindings[lc(account)] === "bound-here") return { ok: true, txHash: sent.txHash };
      if (after.ok && after.bindings[lc(account)] === "bound-elsewhere") {
        return no("payer_bound_elsewhere", "The transaction confirmed, but this wallet is now bound to a different ledger.", { txHash: sent.txHash });
      }
      if (attempt < 3) await this.sleep(2500);
    }
    return no("bind_not_visible", `The binding transaction ${shortHex(sent.txHash, 10, 8)} confirmed, but the chain doesn't show it yet. Refresh the bindings in a moment.`, { retryable: true, txHash: sent.txHash });
  }

  // ---- report and anchor --------------------------------------------------------------------------------------

  /** Freezes the report for anchoring: every payer must be bound here, then reads the chain for the next position, then hashes. */
  async build(): Promise<Result<{ report: Report; hash: Hex32 }>> {
    const s = this.sessionRef;
    if (!s) return NO_LEDGER();
    if (s.state().instructions.size === 0) return no("no_invoices", "Import some invoices before building a report.");
    if (this.anchoringOn() && !this.anchorConfirmed) return no("anchor_unconfirmed", anchorUnconfirmedPlain(s.info().verifier));
    // Transfers a saved draft carried are re-read from QIE before a report is built: a report never rests on a transfer nobody has
    // checked. One QIE can't be asked about right now makes the result uncertain, so the build waits; one QIE doesn't know is left out.
    if (this.held.size > 0) {
      const r = await this.recheckSaved();
      if (r.unreachable > 0) {
        return no("transfers_unverified", `${r.unreachable} transfer${r.unreachable === 1 ? "" : "s"} saved in this browser couldn't be re-read from QIE just now, so a report can't be built yet. Try again in a moment.`, { retryable: true });
      }
    }
    const bound = await this.requireBoundPayers();
    if (!bound.ok) return bound;
    if (this.built) return { ok: true, ...this.built };

    let seq = this.freshMeta().seq;
    let prev: Hex32 | null = this.freshMeta().prevReportHash;
    if (this.anchoringOn()) {
      const v = s.info().verifier;
      const id = s.info().ledgerId;
      try {
        const port = await this.deps.chain.port();
        const first = await port.readAnchor(v, id, 1);
        if (!first.hasCode) return no("no_contract", "There is no contract at the ReportAnchor address, so there is nothing to anchor to. Check the address.");
        const latest = first.latestSeq;
        const lastLocal = this.anchors[this.anchors.length - 1];
        if (lastLocal && lastLocal.seq > latest) {
          return no("not_enough_confirmations", `QIE hasn't caught up with your last anchor (position ${lastLocal.seq}) yet. Try again in a moment.`, { retryable: true });
        }
        seq = latest + 1;
        prev = latest === 0 ? null : latest === 1 ? first.hash : (await port.readAnchor(v, id, latest)).hash;
        if (latest > 0 && !prev) return no("bad_anchor_response", "The anchor contract says this ledger has anchors but returned no hash for the latest one.");
      } catch (e) {
        return { ok: false, ...chainErr(e) };
      }
    }
    s.setMeta({ seq, prevReportHash: prev, nonce: hexOf(this.rnd(32)) as Hex32, createdAt: this.now().toISOString() });
    const report = s.report() as Report;
    const rules = await checkReportRules(report);
    if (!rules.ok) {
      const code = rules.failures[0]?.code ?? "rules_failed";
      return no(code, ruleFailurePlain(code));
    }
    this.built = { report, hash: hashReport(report) };
    this.persist();
    this.emit();
    return { ok: true, ...this.built };
  }

  /**
   * What anchoring the BUILT report would send: the owner's account, the registry, the report's hash and position, the exact
   * calldata. It needs a built report (`build()`); anchoring never builds one by itself, so the hash that is written on chain is one
   * the person has seen.
   */
  anchorFacts(): Result<AnchorFacts> {
    const s = this.sessionRef;
    if (!s) return NO_LEDGER();
    if (!this.anchoringOn()) return no("no_anchor_address", ANCHOR_OFF);
    if (!this.anchorConfirmed) return no("anchor_unconfirmed", anchorUnconfirmedPlain(s.info().verifier));
    const account = this.wallet.account;
    if (!account) return no("no_wallet", "Connect your wallet first.");
    const owner = s.info().owner;
    if (lc(account) !== lc(owner)) {
      return no("not_owner", `Only the ledger's owner (${shortHex(owner, 8, 6)}) can anchor it: the contract derives the ledger from whoever sends the transaction. Switch your wallet to that account.`);
    }
    const built = this.built;
    if (!built) return no("not_built", "Build the report first. Anchoring sends the hash of the report you built, and never builds one on its own.");
    const salt = s.state().cfg.ledger.salt;
    return {
      ok: true,
      account,
      ledgerId: s.info().ledgerId,
      salt,
      verifier: s.info().verifier,
      chainId: CHAIN_ID,
      reportHash: built.hash,
      seq: built.report.seq,
      prevReportHash: built.report.prevReportHash,
      calldata: anchorCalldata(salt, built.hash, built.report.seq),
    };
  }

  /**
   * Sends `anchor(salt, hash, seq)` from the owner's wallet, waits for 2 confirmations, then verifies live. Needs a built report, and
   * (when `expect` is given) refuses unless that report, registry, account and chain are exactly what the confirmation showed.
   */
  async anchor(
    onStage?: (s: TxStage) => void,
    verifyProgress?: (p: { done: number; total: number }) => void,
    expect?: AnchorExpect,
  ): Promise<Result<{ record: AnchorRecord; verify: VerifyReport }>> {
    const s = this.sessionRef;
    if (!s) return NO_LEDGER();
    const facts = this.anchorFacts();
    if (!facts.ok) return facts;
    const built = this.built!;
    const want: AnchorExpect = expect ?? { account: facts.account, chainId: facts.chainId, reportHash: facts.reportHash, seq: facts.seq, salt: facts.salt, verifier: facts.verifier };
    if (
      lc(want.reportHash) !== lc(facts.reportHash) ||
      want.seq !== facts.seq ||
      lc(want.salt) !== lc(facts.salt) ||
      lc(want.verifier) !== lc(facts.verifier) ||
      lc(want.account) !== lc(facts.account)
    ) {
      return stale("The report, the registry or the account is not the one the confirmation was shown for.");
    }

    const sent = await this.sendAndConfirm({ from: want.account, to: facts.verifier, data: facts.calldata }, want, onStage);
    if (!sent.ok) {
      const { waited } = sent as { waited?: string };
      if (waited === "reverted") {
        this.built = null;
        this.emit();
        return no("tx_failed", "The anchor transaction failed on chain. The most likely reason is that position was taken in the meantime, so the report was cleared: build it again and anchor once more.", { txHash: sent.txHash });
      }
      const { waited: _w, ...rest } = sent as typeof sent & { waited?: unknown };
      return rest;
    }
    const record: AnchorRecord = { seq: built.report.seq, reportHash: built.hash, txHash: sent.txHash, blockNumber: sent.receipt.blockNumber, at: this.now().toISOString() };
    this.anchors = [...this.anchors, record];
    this.persist();
    this.emit();
    onStage?.({ stage: "verifying" });
    const verify = await s.verify({ onProgress: verifyProgress });
    return { ok: true, record, verify };
  }
}
