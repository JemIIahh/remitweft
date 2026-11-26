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
  hashReport,
  ledgerIdOf,
  parseReport,
  type Address,
  type Hex32,
  type Report,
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
import { WalletError, ensureQieChain, plainWalletError, probeWallet, type Eip1193Provider } from "../wallet/signer";
import type { AnchorTrust, PayerBinding } from "./api";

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

const trustedFor = (verifier: Address | null, trust: AnchorTrust): TrustedAnchorInfo =>
  verifier === null || trust === "none" ? { address: null, trust: "none" } : { address: verifier, trust: trust === "pinned" ? "pinned" : trust === "configured" ? "configured" : "user-supplied" };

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

  async refreshWallet(): Promise<WalletInfo> {
    const p = this.deps.provider();
    const w = await probeWallet(p);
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

  private attach(initial: LedgerState, meta: ReportMeta, trust: AnchorTrust) {
    const verifier = lc(initial.cfg.verifier) === NO_VERIFIER ? null : initial.cfg.verifier;
    this.anchorTrust = verifier ? trust : "none";
    this.sessionRef = createLedgerSession({
      initial,
      meta,
      chain: { kind: "port", port: () => this.deps.chain.port(), rpc: () => this.deps.chain.rpc() },
      onChange: () => this.onLedgerChange(),
      trustedAnchor: trustedFor(verifier, this.anchorTrust),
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

  /** Sets the ReportAnchor address on a ledger that has none. Only while nothing is pinned or configured, and before anything is signed. */
  setVerifier(text: string): Result {
    const s = this.sessionRef;
    if (!s) return NO_LEDGER();
    if (this.trusted().address) return no("anchor_not_trusted", "This build has a fixed ReportAnchor address, so one can't be typed in.");
    const v = parseVerifierInput(text);
    if (!v.ok) return v;
    if (!v.address) return no("bad_anchor_address", "Paste the ReportAnchor address.");
    const r = s.setVerifier(v.address);
    if (!r.ok) return no("anchor_locked", r.plain);
    this.anchorTrust = "user-supplied";
    s.setTrustedAnchor(trustedFor(v.address, "user-supplied"));
    this.resetBindings();
    this.emit();
    return { ok: true };
  }

  // ---- persistence --------------------------------------------------------------------------------------------

  private persist() {
    const s = this.sessionRef;
    if (!s || !this.deps.storage) return;
    try {
      const report = s.report();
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

  /** Puts a saved draft back. Call once when the page opens. Never throws: a draft that can't be used becomes `restoreProblem`. */
  async restore(): Promise<void> {
    let raw: string | null = null;
    try {
      raw = this.deps.storage?.getItem(DRAFT_KEY) ?? null;
    } catch {
      raw = null;
    }
    if (!raw) return;
    const reset = "Reset it to start a new ledger.";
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
      if (verifier) {
        if (t.address && lc(t.address) !== verifier) {
          this.cannotRestore("other_anchor", `A ledger was saved in this browser for a different ReportAnchor than this build trusts, so it wasn't opened. ${reset}`);
          return this.emit();
        }
        trust = t.address ? (t.trust === "pinned" ? "pinned" : "configured") : "user-supplied";
      }
      const anchors = Array.isArray(saved.anchors) ? (saved.anchors as AnchorRecord[]).filter((a) => a && Number.isInteger(a.seq) && HASH32.test(a.reportHash) && HASH32.test(a.txHash)) : [];
      this.anchors = anchors;
      this.restored = true;
      this.restoreProblem = null;
      this.restoreProblemCode = null;
      this.attach(loaded.state, { seq: report.seq, prevReportHash: report.prevReportHash, nonce: report.nonce, createdAt: report.createdAt }, trust);
    } catch {
      this.cannotRestore("unreadable", `A draft was saved in this browser but it couldn't be opened. ${reset}`);
    }
    this.emit();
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
   */
  private async sendAndConfirm(
    tx: { from: Address; to: Address; data: `0x${string}` },
    onStage?: (s: TxStage) => void,
  ): Promise<Result<{ txHash: Hex32; receipt: NormReceipt; port: ChainPort }> & { waited?: "reverted" | "pending" }> {
    const provider = this.deps.provider();
    if (!provider) return no("no_wallet", "No wallet found in this browser.");
    let txHash: Hex32;
    try {
      onStage?.({ stage: "wallet" });
      await ensureQieChain(provider);
      txHash = await sendTransaction(provider, tx);
    } catch (e) {
      const code = e instanceof WalletError ? e.code : "unknown";
      return no(code === "rejected" ? "wallet_rejected" : code === "wrong-network" ? "wrong_network" : code === "no-wallet" ? "no_wallet" : "wallet_error", plainWalletError(e));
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
  ): Promise<Result<{ txHash: Hex32; settledByReference: boolean }>> {
    const q = this.quotePayment(args.invoiceKey, args.amount, args.withReference);
    if (!q.ok) return q;
    const sent = await this.sendAndConfirm({ from: q.from, to: QUSDC, data: q.data }, onStage);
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
  async bindPayer(onStage?: (s: TxStage) => void): Promise<Result<{ txHash: Hex32 }>> {
    const s = this.sessionRef;
    if (!s) return NO_LEDGER();
    if (!this.anchoringOn()) return no("anchor_off", ANCHOR_OFF);
    const account = this.wallet.account;
    if (!account) return no("no_wallet", "Connect your wallet first.");
    const info = s.info();
    if (!info.payers.map(lc).includes(lc(account))) {
      return no("not_a_payer", `The connected wallet (${shortHex(account, 8, 6)}) isn't one of this ledger's payers. Switch to a paying wallet, or add this one when you create a ledger.`);
    }
    const before = await this.refreshBindings();
    if (!before.ok) return before;
    const mine = before.bindings[lc(account)];
    if (mine === "bound-here") return no("already_bound", "This wallet is already bound to this ledger.");
    if (mine === "bound-elsewhere") return no("payer_bound_elsewhere", "This wallet is permanently bound to a different ledger, so it can't serve this one. Use another wallet as the payer.");
    const sent = await this.sendAndConfirm({ from: account, to: info.verifier, data: bindPayerCalldata(info.ledgerId) }, onStage);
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

  /** Sends `anchor(salt, hash, seq)` from the owner's wallet, waits for 2 confirmations, then verifies live. */
  async anchor(
    onStage?: (s: TxStage) => void,
    verifyProgress?: (p: { done: number; total: number }) => void,
  ): Promise<Result<{ record: AnchorRecord; verify: VerifyReport }>> {
    const s = this.sessionRef;
    if (!s) return NO_LEDGER();
    if (!this.anchoringOn()) return no("no_anchor_address", ANCHOR_OFF);
    const account = this.wallet.account;
    if (!account) return no("no_wallet", "Connect your wallet first.");
    const owner = s.info().owner;
    if (lc(account) !== lc(owner)) {
      return no("not_owner", `Only the ledger's owner (${shortHex(owner, 8, 6)}) can anchor it: the contract derives the ledger from whoever sends the transaction. Switch your wallet to that account.`);
    }
    const bound = await this.build();
    if (!bound.ok) return bound;
    const built = this.built;
    if (!built) return no("not_built", "Build the report first.");

    const sent = await this.sendAndConfirm({ from: account, to: s.info().verifier, data: anchorCalldata(s.state().cfg.ledger.salt, built.hash, built.report.seq) }, onStage);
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
