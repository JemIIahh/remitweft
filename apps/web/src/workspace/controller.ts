/**
 * The headless workspace: implements `api.ts` (state + actions) on top of `LedgerWorkspace`. No React, no DOM except the
 * optional download. The hook in useWorkspace.ts is a thin shell around `createWorkspace`.
 *
 * What lives here, and not in `LedgerWorkspace`: the one in-flight `operation` with its phases, the `gates` (can I do this now,
 * and if not, why in a sentence), the confirm-sheet quotes, the last import and the last verification, and the mapping of every
 * failure to `{ ok: false, code, plain, retryable }`.
 */
import { MIN_CONFIRMATIONS, type Address, type Hex32 } from "@remitweft/core";
import type { LedgerView } from "@remitweft/core";
import { describeRpc } from "../engine/rpc";
import { displacedPlain } from "../engine/messages";
import { NO_VERIFIER } from "../engine/session";
import type { VerifyReport } from "../engine/api";
import { formatQusdc, shortHex } from "../lib/format";
import { injectedSigner, providerNameOf, type Eip1193Provider } from "../wallet/signer";
import { LedgerWorkspace, ANCHOR_OFF, type AnchorRecord, type Result, type TxStage, type WorkspaceDeps } from "./ledger";
import { buildLiveSample, randomUuid } from "./sample";
import type {
  BindQuote,
  DisplacedAllocation,
  Failure,
  Gate,
  ImportSummary,
  LedgerConfig,
  LedgerSetup,
  Operation,
  OperationKind,
  OperationPhase,
  Outcome,
  PayQuote,
  PayerBinding,
  ReportDraft,
  SampleSpec,
  TrustedAnchor,
  Workspace,
  WalletStatus,
  WorkspaceActions,
  WorkspaceState,
} from "./api";

export interface ControllerDeps extends WorkspaceDeps {
  /** saves a text file through the browser. Default: a Blob link click. */
  download?(filename: string, text: string): void;
  /** a name for the wallet, for the page to show */
  providerName?(): string | null;
}

export interface WorkspaceController {
  subscribe(fn: () => void): () => void;
  getSnapshot(): Workspace;
  /** restores the saved draft, reads the wallet, follows its account and network. Idempotent; returns the cleanup. */
  init(): () => void;
  /** the engine underneath (tests, and the debug page) */
  readonly ledger: LedgerWorkspace;
}

const lc = <T extends string>(s: T): T => s.toLowerCase() as T;
const ZERO = NO_VERIFIER;
const BUSY: Failure = { code: "busy", plain: "Another action is still running. Wait for it to finish.", retryable: true };

const fail = (code: string, plain: string, retryable = false, txHash?: Hex32): { ok: false } & Failure => ({ ok: false, code, plain, retryable, ...(txHash ? { txHash } : {}) });
const asFailure = (r: Extract<Result, { ok: false }>): { ok: false } & Failure => fail(r.code, r.plain, r.retryable ?? false, r.txHash);
const gateFail = (g: Extract<Gate, { ok: false }>) => fail(g.code, g.plain, g.code === "busy");
const open: Gate = { ok: true };
const closed = (code: string, plain: string): Gate => ({ ok: false, code, plain });

function stageToPhase(s: TxStage): OperationPhase {
  switch (s.stage) {
    case "wallet":
      return { phase: "confirming-in-wallet" };
    case "broadcast":
      return { phase: "broadcast", txHash: s.txHash };
    case "confirming":
      return { phase: "waiting-confirmations", txHash: s.txHash, confirmations: Math.max(0, s.confirmations ?? 0), needed: MIN_CONFIRMATIONS };
    case "reading":
      return { phase: "reading-chain", txHash: s.txHash };
    case "verifying":
      return { phase: "verifying", done: 0, total: 0 };
  }
}

const isRunning = (op: Operation | null) => !!op && op.phase.phase !== "done" && op.phase.phase !== "failed";

function defaultDownload(filename: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Signed allocations that no longer count (a chain reference now wins, or a cap overflows), each with the sentence to show. */
export function displacedAllocations(view: LedgerView | null): DisplacedAllocation[] {
  if (!view) return [];
  const out: DisplacedAllocation[] = [];
  for (const inv of view.invoices) {
    for (const a of inv.allocations) {
      if ((a.conflict !== "reference_displaced" && a.conflict !== "over_cap") || !a.digest) continue;
      const tx = a.eventKey.split(":")[2];
      out.push({
        digest: a.digest,
        invoiceKey: a.invoiceKey,
        eventKey: a.eventKey,
        amount: a.amount,
        reason: a.conflict,
        plain: displacedPlain(a.conflict, { amount: formatQusdc(a.amount), transfer: tx ? shortHex(tx, 6, 4) : "a transfer", invoice: inv.endToEndId }),
      });
    }
  }
  return out;
}

export function createWorkspace(deps: ControllerDeps): WorkspaceController {
  const ledger = new LedgerWorkspace(deps);
  const listeners = new Set<() => void>();

  // facade-owned state
  let operation: Operation | null = null;
  let opId = 0;
  let connecting = false;
  let walletError: { code: string; plain: string } | null = null;
  let lastImport: ImportSummary | null = null;
  let verification: { status: "never" | "running" | "done"; result: VerifyReport | null; ranAt: string | null; revision: number } = { status: "never", result: null, ranAt: null, revision: -1 };
  let started = 0;
  let cleanup: (() => void) | null = null;

  let version = 0;
  let cached: { version: number; value: Workspace } | null = null;
  const now = () => (deps.now ?? (() => new Date()))();

  const notify = () => {
    version += 1;
    for (const l of [...listeners]) l();
  };
  ledger.subscribe(notify);

  // ---- state ---------------------------------------------------------------------------------------------------

  const providerName = () => deps.providerName?.() ?? providerNameOf(deps.provider());

  function walletState(): WalletStatus {
    const w = ledger.getSnapshot().wallet;
    const name = providerName();
    if (connecting) return { status: "connecting", providerName: name };
    if (walletError && w.status !== "connected" && w.status !== "wrong_network") return { status: "error", code: walletError.code, plain: walletError.plain, providerName: name };
    switch (w.status) {
      case "none":
        return { status: "none", providerAvailable: false, providerName: null, plain: w.message };
      case "disconnected":
        return { status: "none", providerAvailable: true, providerName: name, plain: null };
      case "wrong_network":
        return { status: "connected", account: w.account as Address, chainId: w.chainId, chainOk: false, providerName: name ?? "Browser wallet", plain: w.message };
      case "connected":
        return { status: "connected", account: w.account as Address, chainId: w.chainId, chainOk: true, providerName: name ?? "Browser wallet", plain: null };
    }
  }

  function trustedState(): TrustedAnchor {
    const t = ledger.trusted();
    if (!t.address || t.trust === "none") {
      return { address: null, trust: "none", canSupplyManually: true, plain: "ReportAnchor is not deployed yet: anchoring is off. You can still import invoices, pay, add transfers and download a report." };
    }
    return { address: t.address, trust: t.trust === "pinned" ? "pinned" : "configured", canSupplyManually: false, plain: `Ledgers are anchored to the ReportAnchor at ${t.address}.` };
  }

  function configOf(): LedgerConfig | null {
    const s = ledger.session;
    if (!s) return null;
    const i = s.info();
    return {
      ledgerId: i.ledgerId,
      owner: i.owner,
      salt: s.state().cfg.ledger.salt,
      payers: i.payers,
      signers: i.authorizedSigners,
      verifier: lc(i.verifier) === ZERO ? null : i.verifier,
      anchorTrust: ledger.getSnapshot().anchorTrust,
      sources: i.sources,
    };
  }

  function gatesOf(w: WalletStatus, cfg: LedgerConfig | null, view: LedgerView | null, bindings: Record<string, PayerBinding>): WorkspaceState["gates"] {
    const busy = isRunning(operation);
    const noLedger = closed("no_ledger", "Create a ledger first.");
    const account = w.status === "connected" ? w.account : null;
    const walletGate: Gate = w.status === "connected" ? (w.chainOk ? open : closed("wrong_network", w.plain ?? "Switch your wallet to QIE mainnet (chain 1990).")) : closed("no_wallet", "Connect your wallet first.");
    const guard = (g: Gate): Gate => (busy ? closed("busy", BUSY.plain) : g);
    const anchorOn = !!cfg?.verifier;
    const isPayer = !!cfg && !!account && cfg.payers.map(lc).includes(lc(account));
    const isSigner = !!cfg && !!account && cfg.signers.map(lc).includes(lc(account));
    const mine = account ? bindings[lc(account)] : undefined;
    const known = Object.values(bindings);
    const unbound = known.filter((b) => b === "unbound" || b === "bound-elsewhere");
    const boundGate: Gate = anchorOn && unbound.length > 0 ? closed("payer_not_bound", "Every paying wallet has to bind itself to this ledger before a report can be built.") : open;
    const hasInvoices = !!view && view.invoices.length > 0;

    const displaced = displacedAllocations(view);
    const displacedGate: Gate =
      displaced.length > 0
        ? closed("allocation_displaced", `${displaced.length === 1 ? "A signed allocation no longer counts" : `${displaced.length} signed allocations no longer count`}, so a report can't be built until ${displaced.length === 1 ? "it is" : "they are"} withdrawn. ${displaced[0]!.plain}`)
        : open;
    const build: Gate = !cfg ? noLedger : !hasInvoices ? closed("no_invoices", "Import some invoices before building a report.") : !displacedGate.ok ? displacedGate : boundGate;
    return {
      createLedger: guard(cfg ? closed("ledger_exists", "A ledger already exists here. Reset it to start another.") : walletGate),
      import: guard(cfg ? open : noLedger),
      pay: guard(!cfg ? noLedger : walletGate.ok ? (isPayer ? open : closed("not_a_payer", "The connected wallet isn't one of this ledger's payers, so a transfer from it wouldn't count.")) : walletGate),
      bindPayer: guard(
        !cfg
          ? noLedger
          : !anchorOn
            ? closed("anchor_off", ANCHOR_OFF)
            : !walletGate.ok
              ? walletGate
              : !isPayer
                ? closed("not_a_payer", "The connected wallet isn't one of this ledger's payers.")
                : mine === "bound-here"
                  ? closed("already_bound", "This wallet is already bound to this ledger.")
                  : mine === "bound-elsewhere"
                    ? closed("payer_bound_elsewhere", "This wallet is permanently bound to a different ledger, so it can't serve this one.")
                    : open,
      ),
      addTransfer: guard(cfg ? open : noLedger),
      allocate: guard(
        !cfg ? noLedger : !anchorOn ? closed("anchor_off", ANCHOR_OFF) : !walletGate.ok ? walletGate : !isSigner ? closed("not_a_signer", "The connected wallet isn't an authorized signer of this ledger.") : open,
      ),
      buildReport: guard(build),
      anchor: guard(!cfg ? noLedger : !anchorOn ? closed("anchor_off", ANCHOR_OFF) : !walletGate.ok ? walletGate : account && lc(account) !== lc(cfg.owner) ? closed("not_owner", `Only the ledger's owner (${shortHex(cfg.owner, 8, 6)}) can anchor it. Switch to that account.`) : build),
      verify: guard(cfg ? open : noLedger),
    };
  }

  function build(): Workspace {
    const snap = ledger.getSnapshot();
    const s = ledger.session;
    const view = s ? s.view() : null;
    const cfg = configOf();
    const wallet = walletState();
    const bindings = snap.payerBindings as Record<Address, PayerBinding>;
    const built = snap.built;
    const draft: ReportDraft | null = built
      ? {
          hash: built.hash,
          seq: built.report.seq,
          prevReportHash: built.report.prevReportHash,
          createdAt: built.report.createdAt,
          invoices: built.report.batches.reduce((n, b) => n + b.instructions.length, 0),
          transfers: built.report.events.length,
        }
      : null;
    const anchorOn = !!cfg?.verifier;
    const fresh = verification.revision === snap.revision;
    const state: WorkspaceState = {
      wallet,
      trustedAnchor: trustedState(),
      ledger: cfg,
      view,
      draft: { restored: snap.restored, problem: snap.restoreProblem, problemCode: snap.restoreProblemCode, canReset: snap.restoreProblem !== null },
      payerBindings: bindings,
      bindingsRead: snap.bindingsRead,
      displaced: displacedAllocations(view),
      lastImport: cfg ? lastImport : null,
      reportDraft: draft,
      anchoring: { status: !cfg || !anchorOn ? "off" : snap.anchors.length > 0 ? "anchored" : "idle", off: !cfg || !anchorOn ? ANCHOR_OFF : null, records: snap.anchors },
      verification: fresh ? { status: verification.status, result: verification.result, ranAt: verification.ranAt } : { status: verification.status === "running" ? "running" : "never", result: null, ranAt: null },
      rpcSources: (() => {
        const r = ledger.rpc();
        return { probed: !!r, used: r?.reachable ?? 0, total: r?.configured ?? 2, blocked: r?.blocked ?? [], plain: describeRpc(r) };
      })(),
      operation,
      gates: gatesOf(wallet, cfg, view, bindings),
    };
    return { state, actions };
  }

  // ---- operations -----------------------------------------------------------------------------------------------

  async function run<T extends object>(kind: OperationKind, subject: string | null, gate: Gate | null, fn: (set: (p: OperationPhase) => void) => Promise<Result<T>>, done: (r: { ok: true } & T) => string): Promise<Outcome<T>> {
    if (isRunning(operation)) return fail(BUSY.code, BUSY.plain, true);
    if (gate && !gate.ok) return gateFail(gate);
    const id = ++opId;
    const set = (phase: OperationPhase) => {
      if (operation?.id !== id) return;
      operation = { ...operation, phase };
      notify();
    };
    operation = { id, kind, subject, phase: { phase: "working" } };
    notify();
    let r: Result<T>;
    try {
      r = await fn(set);
    } catch {
      r = { ok: false, code: "unexpected_error", plain: "Something unexpected went wrong. Nothing was lost; try again.", retryable: true };
    }
    if (r.ok) {
      const txHash = (r as { txHash?: Hex32 }).txHash;
      operation = { id, kind, subject, phase: { phase: "done", ...(txHash ? { txHash } : {}), plain: done(r as { ok: true } & T) } };
      notify();
      return r as Outcome<T>;
    }
    const f = asFailure(r);
    operation = { id, kind, subject, phase: { phase: "failed", code: f.code, plain: f.plain, retryable: f.retryable, ...(f.txHash ? { txHash: f.txHash } : {}) } };
    notify();
    return f;
  }

  const stage = (set: (p: OperationPhase) => void) => (s: TxStage) => set(stageToPhase(s));

  function currentGates() {
    return build().state.gates;
  }

  const invoiceName = (invoiceKey: string) => ledger.session?.view().invoices.find((i) => i.invoiceKey === lc(invoiceKey))?.endToEndId ?? shortHex(invoiceKey);

  // ---- quotes ---------------------------------------------------------------------------------------------------

  function quotePayImpl(invoiceKey: string, o: { withReference: boolean; amount?: string }): Outcome<{ quote: PayQuote }> {
    const g = currentGates().pay;
    if (!g.ok) return gateFail(g);
    const view = ledger.session!.view();
    const inv = view.invoices.find((i) => i.invoiceKey === lc(invoiceKey));
    if (!inv) return fail("unknown_invoice", "That invoice isn't on this ledger.");
    const amountText = o.amount ?? inv.remaining;
    if (!/^\d+$/.test(amountText)) return fail("bad_amount", "Enter an amount as whole base units, like 25000000 for 25.00 QUSDC.");
    const amount = BigInt(amountText);
    if (amount <= 0n) return fail("zero_amount", inv.remaining === "0" ? `${inv.endToEndId} has nothing left to pay.` : "Enter an amount above zero.");
    const q = ledger.quotePayment(invoiceKey, amount, o.withReference);
    if (!q.ok) return asFailure(q);
    const mine = ledger.getSnapshot().payerBindings[lc(q.from)];
    const anchorOn = !!configOf()?.verifier;
    const lines = [
      `This sends ${formatQusdc(amount)} real QUSDC from ${shortHex(q.from, 8, 6)} to ${shortHex(q.to, 8, 6)} on QIE mainnet. It moves real money and can't be undone.`,
      o.withReference
        ? `The transaction carries the reference for ${q.invoice}, so the ledger can settle it from the chain alone (CHAIN).`
        : `It carries no invoice reference. It will show as a hint only, and it settles nothing until an authorized signer assigns it to an invoice.`,
      `You also pay a small QIE gas fee. Your wallet shows the exact transaction before anything is sent.`,
      ...(anchorOn && mine !== "bound-here" ? [`This wallet isn't bound to this ledger yet. A report can't be built until every paying wallet is.`] : []),
    ];
    return { ok: true, quote: { from: q.from, to: q.to, token: q.token, amount: amount.toString(), amountText: formatQusdc(amount), invoice: q.invoice, withReference: o.withReference, reference: q.reference, lines, realFunds: true } };
  }

  function quoteBindImpl(): Outcome<{ quote: BindQuote }> {
    const g = currentGates().bindPayer;
    if (!g.ok) return gateFail(g);
    const cfg = configOf()!;
    const account = (walletState() as Extract<WalletStatus, { status: "connected" }>).account;
    return {
      ok: true,
      quote: {
        account,
        ledgerId: cfg.ledgerId,
        contract: cfg.verifier!,
        permanent: true,
        lines: [
          `This binds your wallet ${shortHex(account, 8, 6)} to ledger ${shortHex(cfg.ledgerId, 10, 8)} on the ReportAnchor at ${shortHex(cfg.verifier!, 8, 6)}.`,
          `It is PERMANENT. It can't be undone, and from now on this wallet serves only this ledger: no other ledger can ever count its transfers.`,
          `Bind only a wallet you will keep using for this ledger's payments.`,
          `You pay a small QIE gas fee. Your wallet shows the transaction before it is sent.`,
        ],
      },
    };
  }

  // ---- actions --------------------------------------------------------------------------------------------------

  const summaryOf = (source: "uploaded" | "sample", s: { added: number; unchanged: number; conflicts: string[]; conflictDetails?: Array<{ code: string; plain: string }> } | undefined): ImportSummary => ({
    source,
    added: s?.added ?? 0,
    unchanged: s?.unchanged ?? 0,
    conflicts: s?.conflictDetails ?? (s?.conflicts ?? []).map((name) => ({ code: "instruction_conflict", plain: `${name} conflicts with an invoice that is already on the ledger.` })),
  });

  async function importImpl(xml: string, source: "uploaded" | "sample"): Promise<Outcome<{ summary: ImportSummary }>> {
    return run<{ summary: ImportSummary }>(
      "import",
      source === "sample" ? "sample file" : "your file",
      currentGates().import,
      async (): Promise<Result<{ summary: ImportSummary }>> => {
        const r = await ledger.session!.importXml(xml, { source });
        if (!r.ok) return { ok: false, code: r.code ?? "import_failed", plain: r.error };
        const summary = summaryOf(source, r.summary);
        lastImport = summary;
        return { ok: true, summary };
      },
      (r) => (r.summary.added > 0 ? `Imported ${r.summary.added} invoice${r.summary.added === 1 ? "" : "s"}${r.summary.unchanged ? `, ${r.summary.unchanged} already there` : ""}.` : "Nothing new: every invoice in that file was already on the ledger."),
    );
  }

  async function payImpl(invoiceKey: string, amount: bigint, withReference: boolean): Promise<Outcome<{ txHash: Hex32; settledByReference: boolean }>> {
    return run(
      "pay",
      invoiceName(invoiceKey),
      currentGates().pay,
      (set) => ledger.pay({ invoiceKey, amount, withReference }, stage(set)),
      (r) => (r.settledByReference ? "Paid with the invoice reference. The ledger settled it from the chain." : "Paid. The transfer is on the ledger as a hint; assign it to an invoice with a signature to settle anything."),
    );
  }

  function ensureConfirmed(o: { confirmed?: unknown } | undefined) {
    return o?.confirmed === true ? null : fail("not_confirmed", "Show the confirmation first, then pass { confirmed: true }.");
  }

  const actions: WorkspaceActions = {
    async connect() {
      if (connecting) return fail("busy", "The wallet prompt is already open.", true);
      connecting = true;
      walletError = null;
      notify();
      const r = await ledger.connect();
      connecting = false;
      if (!r.ok) walletError = r.code === "no_wallet" ? null : { code: r.code, plain: r.plain };
      notify();
      return r.ok ? { ok: true, account: r.account } : asFailure(r);
    },

    createLedger(setup?: LedgerSetup) {
      const g = currentGates().createLedger;
      if (!g.ok) return gateFail(g);
      const account = (walletState() as Extract<WalletStatus, { status: "connected" }>).account;
      const r = ledger.create({ payers: setup?.payers ?? [account], signers: setup?.signers ?? [account], ...(setup?.verifier !== undefined ? { verifier: setup.verifier } : {}) });
      if (!r.ok) return asFailure(r);
      lastImport = null;
      verification = { status: "never", result: null, ranAt: null, revision: -1 };
      operation = null;
      if (ledger.anchoringOn()) void ledger.refreshBindings();
      return { ok: true };
    },

    setAnchorAddress(address: string) {
      const r = ledger.setVerifier(address);
      if (!r.ok) return asFailure(r);
      void ledger.refreshBindings();
      return { ok: true };
    },

    importXml: (xml, opts) => importImpl(xml, opts?.source ?? "uploaded"),

    async useSample(spec: SampleSpec) {
      const cfg = configOf();
      const w = walletState();
      if (!cfg) return fail("no_ledger", "Create a ledger first.");
      const account = w.status === "connected" ? w.account : null;
      const debtor = (account && cfg.payers.map(lc).includes(lc(account)) ? account : cfg.payers[0]) as Address;
      const built = buildLiveSample({ supplierName: spec.supplierName, supplierWallet: spec.supplierWallet, debtorWallet: debtor, lines: spec.lines, now: now(), uuid: () => randomUuid(deps.random) });
      if (!built.ok) return fail("bad_sample", built.plain);
      return importImpl(built.xml, "sample");
    },

    quotePay: quotePayImpl,

    async payWithReference(invoiceKey, opts) {
      const bad = ensureConfirmed(opts);
      if (bad) return bad;
      const q = quotePayImpl(invoiceKey, { withReference: true, ...(opts.amount !== undefined ? { amount: opts.amount } : {}) });
      if (!q.ok) return q;
      return payImpl(invoiceKey, BigInt(q.quote.amount), true);
    },

    async payPlain(invoiceKey, amount, opts) {
      const bad = ensureConfirmed(opts);
      if (bad) return bad;
      const q = quotePayImpl(invoiceKey, { withReference: false, amount });
      if (!q.ok) return q;
      const r = await payImpl(invoiceKey, BigInt(q.quote.amount), false);
      return r.ok ? { ok: true, txHash: r.txHash } : r;
    },

    addTransfer: (input) =>
      run<{ added: boolean; event: { value: string } }>(
        "add-transfer",
        input.trim().slice(0, 80),
        currentGates().addTransfer,
        async (): Promise<Result<{ added: boolean; event: { value: string } }>> => {
          const r = await ledger.addTransfer(input);
          return r.ok ? { ok: true, added: r.added, event: r.event } : r;
        },
        (r) => (r.added ? `Added a transfer of ${formatQusdc(r.event.value)} QUSDC, read from QIE.` : "That transfer was already on the ledger."),
      ).then((r) => (r.ok ? { ok: true as const, added: r.added } : r)),

    quoteBindPayer: quoteBindImpl,

    async bindPayer(opts) {
      const bad = ensureConfirmed(opts);
      if (bad) return bad;
      return run("bind-payer", null, currentGates().bindPayer, (set) => ledger.bindPayer(stage(set)), () => "This wallet is now bound to this ledger.");
    },

    refreshPayerBindings: () =>
      run<object>("read-bindings", null, ledger.session ? null : closed("no_ledger", "Create a ledger first."), async (): Promise<Result> => {
        const r = await ledger.refreshBindings();
        return r.ok ? { ok: true } : r;
      }, () => "Read the paying wallets' bindings from QIE.").then((r) => (r.ok ? { ok: true as const } : r)),

    async precheck(invoiceKey, eventKey, amount) {
      const s = ledger.session;
      if (!s) return fail("no_ledger", "Create a ledger first.");
      const r = await s.tryAllocate(lc(invoiceKey) as Hex32, eventKey, amount);
      return r.ok ? { ok: true, view: r.view } : fail(r.code, r.plain);
    },

    allocate: (invoiceKey, eventKey, amount) =>
      run<{ view: LedgerView; note?: "duplicate_ignored" }>(
        "allocate",
        invoiceName(invoiceKey),
        currentGates().allocate,
        async (set): Promise<Result<{ view: LedgerView; note?: "duplicate_ignored" }>> => {
          set({ phase: "confirming-in-wallet" });
          const r = await ledger.session!.allocateWith(injectedSigner(deps.provider()), lc(invoiceKey) as Hex32, eventKey, amount);
          if (!r.ok) return { ok: false, code: r.code, plain: r.plain };
          return { ok: true, view: r.view, ...(r.note ? { note: r.note } : {}) };
        },
        (r) => (r.note === "duplicate_ignored" ? "Already recorded. Signing it again changes nothing." : "Signed and recorded."),
      ),

    withdrawAllocation(digest) {
      const s = ledger.session;
      if (!s) return fail("no_ledger", "Create a ledger first.");
      const r = s.withdraw(digest);
      return r.ok ? { ok: true, view: s.view() } : fail("unknown_allocation", r.plain);
    },

    buildReport: () =>
      run<{ draft: ReportDraft }>(
        "build-report",
        null,
        currentGates().buildReport,
        async (): Promise<Result<{ draft: ReportDraft }>> => {
          const r = await ledger.build();
          if (!r.ok) return r;
          const b = ledger.getSnapshot().built!;
          return {
            ok: true,
            draft: {
              hash: b.hash,
              seq: b.report.seq,
              prevReportHash: b.report.prevReportHash,
              createdAt: b.report.createdAt,
              invoices: b.report.batches.reduce((n, x) => n + x.instructions.length, 0),
              transfers: b.report.events.length,
            } satisfies ReportDraft,
          };
        },
        (r) => `Report built for position ${r.draft.seq}.`,
      ),

    anchor: () =>
      run<{ record: AnchorRecord; txHash: Hex32 }>(
        "anchor",
        null,
        currentGates().anchor,
        async (set): Promise<Result<{ record: AnchorRecord; txHash: Hex32 }>> => {
          verification = { status: "running", result: null, ranAt: null, revision: ledger.getSnapshot().revision };
          const r = await ledger.anchor(stage(set), (p) => set({ phase: "verifying", done: p.done, total: p.total }));
          if (!r.ok) {
            verification = { status: "never", result: null, ranAt: null, revision: -1 };
            return r;
          }
          verification = { status: "done", result: r.verify, ranAt: now().toISOString(), revision: ledger.getSnapshot().revision };
          return { ok: true, record: r.record, txHash: r.record.txHash };
        },
        (r) => `Anchored at position ${r.record.seq}.`,
      ).then((r) => (r.ok ? { ok: true as const, record: r.record } : r)),

    verify: () =>
      run<{ result: VerifyReport }>(
        "verify",
        null,
        currentGates().verify,
        async (set): Promise<Result<{ result: VerifyReport }>> => {
          const s = ledger.session!;
          verification = { status: "running", result: null, ranAt: null, revision: ledger.getSnapshot().revision };
          notify();
          const result = await s.verify({ onProgress: (p) => set({ phase: "verifying", done: p.done, total: p.total }) });
          verification = { status: "done", result, ranAt: now().toISOString(), revision: ledger.getSnapshot().revision };
          return { ok: true, result };
        },
        (r) => (r.result.verdict === "valid" ? "Verified." : r.result.verdict === "invalid" ? "Rejected: see the failing checks." : "Could not be fully verified."),
      ),

    downloadReport() {
      const text = actions.reportText();
      const cfg = configOf();
      if (!text || !cfg) return fail("no_ledger", "Create a ledger first.");
      const seq = ledger.getSnapshot().built?.report.seq ?? ledger.session!.info().seq;
      const filename = `remitweft-report-${cfg.ledgerId.slice(2, 10)}-${seq}.json`;
      (deps.download ?? defaultDownload)(filename, text);
      return { ok: true, filename, bytes: new TextEncoder().encode(text).length };
    },

    reportText() {
      const s = ledger.session;
      if (!s) return null;
      const report = ledger.getSnapshot().built?.report ?? s.report();
      return `${JSON.stringify(report, null, 2)}\n`;
    },

    reset() {
      ledger.reset();
      operation = null;
      lastImport = null;
      verification = { status: "never", result: null, ranAt: null, revision: -1 };
      notify();
    },

    dismissOperation() {
      if (operation && !isRunning(operation)) {
        operation = null;
        notify();
      }
    },
  };

  // ---- controller -------------------------------------------------------------------------------------------------

  return {
    ledger,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    getSnapshot() {
      if (!cached || cached.version !== version) cached = { version, value: build() };
      return cached.value;
    },
    init() {
      started += 1;
      if (started === 1) {
        void ledger.restore();
        void ledger.refreshWallet();
        const p: Eip1193Provider | null = deps.provider();
        const refresh = () => void ledger.refreshWallet();
        p?.on?.("accountsChanged", refresh);
        p?.on?.("chainChanged", refresh);
        cleanup = () => {
          p?.removeListener?.("accountsChanged", refresh);
          p?.removeListener?.("chainChanged", refresh);
        };
      }
      return () => {
        started = Math.max(0, started - 1);
        if (started === 0) {
          cleanup?.();
          cleanup = null;
        }
      };
    },
  };
}

