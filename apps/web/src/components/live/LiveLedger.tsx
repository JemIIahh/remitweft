import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import type { ImportResult, VerifyReport } from "../../engine";
import { TRUST_MEANING } from "../../lib/anchor";
import { checksum, explorerTx, plural } from "../../lib/format";
import { prefersReducedMotion } from "../WeaveCanvas";
import type { AllocatePreset, DrawerTarget } from "../../state/useLedger";
import type { Gate, Outcome, PayerBinding, Workspace, WorkspaceState } from "../../workspace/api";
import { AllocateDialog, type AllocateOutcome, type LiveAllocate } from "../AllocateDialog";
import { BoardLegend, LedgerBoard } from "../board/LedgerBoard";
import { EvidenceDrawer } from "../EvidenceDrawer";
import { ImportCard, InvoiceCard, StatBlocks, TransferList } from "../ledger/cards";
import { useImportHandler, useShell, useShellAnchor, useShellMode } from "../shell/ShellContext";
import { StillWeave } from "../StillWeave";
import { TrustChip } from "../TrustChip";
import { CARD, CodePill, DotChip, EmptyState, FIELD, Hash, Icon, MICRO, Micro, Notice, PRIMARY, PRIMARY_SM, PageHead, SECONDARY_SM, SectionRule, Skeleton, type IconName } from "../ui";
import { CliCard, VerifyChecks, type VerifyState } from "../VerifyChecks";
import { AnchorDialog, BindDialog, PayDialog } from "./dialogs";
import { sheetWallet } from "./useSheet";
import { BINDING_WORD, nextStep, type NextAction } from "./nextStep";
import { OperationDock } from "./OperationDock";
import { CONFIRM_REGISTRY_ID, ConfirmRegistry, DraftNotes, SavedTransfers, registryUnconfirmed, stillOpen } from "./SavedState";

// ---- Small parts -------------------------------------------------------------------------------

const BINDING_DOT: Record<PayerBinding, string> = { unknown: "bg-current opacity-35", unbound: "bg-hint", "bound-here": "bg-chain", "bound-elsewhere": "bg-bad" };
const BINDING_INK: Record<PayerBinding, string> = { unknown: "text-muted", unbound: "text-hint", "bound-here": "text-bone", "bound-elsewhere": "text-bad" };

/** A button that says why it is closed: the gate's own sentence sits under it. */
/** A control with, when it is closed, the reason under it. `reason` replaces the gate's sentence where the page already says it in full. */
function Gated({ gate, children, reason, className = "" }: { gate: Gate; children: ReactNode; reason?: ReactNode; className?: string }) {
  return (
    <div className={`grid grid-cols-1 justify-items-start gap-2 ${className}`}>
      {children}
      {gate.ok ? null : (
        <p data-testid="gate-reason" data-code={gate.code} className="flex max-w-md items-start gap-2 text-[13px] leading-relaxed text-muted">
          <Icon name="alert" size={13} className="mt-[3px] text-hint" />
          <span>{reason ?? gate.plain}</span>
        </p>
      )}
    </div>
  );
}

const DISPLACED_NOTICE_ID = "displaced-notice";

/** Brings the notice that lists the signatures to withdraw into view, and puts the keyboard there. */
function showDisplaced() {
  const el = document.getElementById(DISPLACED_NOTICE_ID);
  if (!el) return;
  el.scrollIntoView({ block: "center", behavior: prefersReducedMotion() ? "auto" : "smooth" });
  el.focus({ preventScroll: true });
}

/** The strip that says, wherever the live ledger is shown, that what is sent from here is real. */
function MainnetBanner() {
  return (
    <p role="note" data-testid="mainnet-banner" className="flex items-start gap-3 rounded-xl border border-line bg-raised/60 px-4 py-3 text-[13.5px] leading-relaxed text-bone/90">
      <span className="mt-[1px] inline-flex shrink-0 items-center gap-1.5 font-mono text-[10.5px] tracking-[0.14em] whitespace-nowrap text-chain uppercase">
        <span aria-hidden="true" className="size-1.5 rounded-full bg-chain" />
        QIE mainnet
      </span>
      <span>Chain 1990. Payments, bindings and anchors you send from here are real transactions, and payments move real QUSDC. Invoices are imported instructions, never gateway records.</span>
    </p>
  );
}

// ---- Before there is a ledger ------------------------------------------------------------------

function WalletGate({ state, onConnect, compact }: { state: WorkspaceState; onConnect(): void; compact: boolean }) {
  const w = state.wallet;
  const art = compact ? undefined : <StillWeave name="empty" className="pointer-events-none absolute inset-y-0 right-0 -z-10 hidden w-80 opacity-60 md:block" />;
  if (w.status === "connecting") {
    return (
      <div data-testid="ledger-connecting" className={`${CARD} flex items-center gap-4 p-6`} role="status">
        <Skeleton className="size-10 rounded-full" />
        <p className="text-[15px] text-bone">Waiting for {w.providerName ?? "the wallet"}…</p>
      </div>
    );
  }
  if (w.status === "none" && !w.providerAvailable) {
    return (
      <EmptyState
        testId="ledger-no-wallet"
        title="No wallet in this browser."
        art={art}
        action={
          <Link to="/app/demo" className={PRIMARY_SM}>
            Open the demo
          </Link>
        }
      >
        {w.plain ?? "Your ledger is signed for with your own wallet, on QIE Mainnet (chain 1990). Install one that supports QIE and reload."} The demo needs no wallet.
      </EmptyState>
    );
  }
  if (w.status === "none") {
    return (
      <EmptyState
        testId="ledger-disconnected"
        title={compact ? "The wallet is not connected." : "Connect a wallet to open your ledger."}
        art={art}
        action={
          <button type="button" className={PRIMARY_SM} onClick={onConnect} data-testid="connect">
            <Icon name="wallet" size={13} />
            Connect {w.providerName ?? "wallet"}
          </button>
        }
      >
        {compact ? "The ledger below is the draft kept in this browser. Connect to act on it." : "A ledger belongs to the address that anchors it. Connecting shares your address with this page and nothing else."}
      </EmptyState>
    );
  }
  if (w.status === "error") {
    return (
      <div role="alert" data-testid="ledger-wallet-error" className="grid grid-cols-1 gap-4 rounded-2xl border border-bad/45 bg-bad/[0.06] p-5 sm:flex sm:items-center sm:justify-between sm:gap-6">
        <p className="flex min-w-0 gap-3 text-[14.5px] leading-relaxed text-bone wrap-anywhere">
          <Icon name="alert" size={16} className="mt-[3px] text-bad" />
          <span>
            {w.plain} <CodePill>{w.code}</CodePill>
          </span>
        </p>
        <button type="button" className={`${PRIMARY_SM} shrink-0`} onClick={onConnect}>
          Try again
        </button>
      </div>
    );
  }
  if (!w.chainOk) {
    return (
      <div data-testid="ledger-wrong-network" className="grid grid-cols-1 gap-4 rounded-2xl border border-hint/45 bg-hint/[0.06] p-6 sm:flex sm:items-center sm:justify-between sm:gap-8">
        <div className="grid grid-cols-1 gap-1.5">
          <p className="flex items-center gap-2.5 text-lg leading-snug font-medium tracking-[-0.02em] text-bone">
            <Icon name="alert" size={17} className="text-hint" />
            Wrong network.
          </p>
          <p className="max-w-xl text-[14.5px] leading-relaxed text-muted">{w.plain ?? `Your wallet is on chain ${w.chainId ?? "another"}. A RemitWeft ledger lives on QIE Mainnet, chain 1990.`}</p>
        </div>
        <button type="button" className={`${PRIMARY_SM} shrink-0`} onClick={onConnect} data-testid="switch-network">
          Switch to QIE Mainnet
        </button>
      </div>
    );
  }
  return null;
}

const lines = (text: string) =>
  text
    .split(/[\s,]+/)
    .map((x) => x.trim())
    .filter(Boolean);

function CreateLedger({ state, onCreate }: { state: WorkspaceState; onCreate(setup: { payers?: string[]; signers?: string[]; verifier?: string }): void }) {
  const account = state.wallet.status === "connected" ? state.wallet.account : "";
  const [payers, setPayers] = useState("");
  const [signers, setSigners] = useState("");
  const [verifier, setVerifier] = useState("");
  const [more, setMore] = useState(false);
  const trusted = state.trustedAnchor;
  const gate = state.gates.createLedger;
  return (
    <section aria-labelledby="create-title" data-testid="create-ledger" className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_23rem]">
      <div className={`${CARD} grid grid-cols-1 gap-6 p-6 sm:p-7`}>
        <div className="grid grid-cols-1 gap-2">
          <Micro marker>New ledger</Micro>
          <h2 id="create-title" className="text-[1.6rem] leading-[1.08] font-semibold tracking-[-0.03em] text-bone">
            Create your ledger
          </h2>
          <p className="max-w-xl text-[14.5px] leading-relaxed text-muted">It is kept in this browser. Creating it sends nothing: its id is worked out from your address and a random salt.</p>
        </div>
        <dl className="grid grid-cols-1 gap-x-8 gap-y-4 sm:grid-cols-2">
          <div className="grid grid-cols-1 gap-1.5">
            <dt className={MICRO}>Owner, the only one who can anchor</dt>
            <dd>{account ? <Hash value={checksum(account)} label="your address" /> : <span className="text-muted">Connect a wallet</span>}</dd>
          </div>
          <div className="grid grid-cols-1 gap-1.5">
            <dt className={MICRO}>Paying wallet and signer</dt>
            <dd className="text-[14px] text-bone">{more ? "As listed below" : "The same wallet, unless you say otherwise"}</dd>
          </div>
        </dl>
        <div>
          <button type="button" aria-expanded={more} onClick={() => setMore(!more)} className="inline-flex min-h-9 items-center gap-2 font-mono text-[10.5px] tracking-[0.12em] text-muted uppercase transition-colors hover:text-bone motion-reduce:transition-none">
            <Icon name={more ? "dash" : "plus"} size={12} />
            Other paying wallets or signers
          </button>
          {more ? (
            <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <label className="grid grid-cols-1 gap-2">
                <span className={MICRO}>Paying wallets, one a line</span>
                <textarea value={payers} onChange={(e) => setPayers(e.target.value)} rows={3} spellCheck={false} placeholder={account || "0x…"} className={`${FIELD} py-2.5 font-mono text-[12.5px]`} />
              </label>
              <label className="grid grid-cols-1 gap-2">
                <span className={MICRO}>Signers, one a line</span>
                <textarea value={signers} onChange={(e) => setSigners(e.target.value)} rows={3} spellCheck={false} placeholder={account || "0x…"} className={`${FIELD} py-2.5 font-mono text-[12.5px]`} />
              </label>
            </div>
          ) : null}
        </div>
        <Gated gate={gate}>
          <button
            type="button"
            className={PRIMARY}
            disabled={!gate.ok}
            data-testid="create"
            onClick={() => onCreate({ ...(lines(payers).length > 0 ? { payers: lines(payers) } : {}), ...(lines(signers).length > 0 ? { signers: lines(signers) } : {}), ...(verifier.trim() ? { verifier: verifier.trim() } : {}) })}
          >
            Create ledger
          </button>
        </Gated>
      </div>

      <div className={`${CARD} grid grid-cols-1 content-start gap-4 p-6`} data-testid="trusted-registry">
        <Micro marker>Trusted registry</Micro>
        <TrustChip trust={trusted.trust} />
        {trusted.address ? <Hash value={checksum(trusted.address)} label="the ReportAnchor contract" /> : null}
        <p className="text-[14px] leading-relaxed text-bone/90 wrap-anywhere">{trusted.plain}</p>
        <p className="text-[13px] leading-relaxed text-muted">{TRUST_MEANING[trusted.trust]}</p>
        {trusted.canSupplyManually ? (
          <label className="grid grid-cols-1 gap-2 border-t border-line pt-4">
            <span className={MICRO}>A ReportAnchor address, if you have one</span>
            <input value={verifier} onChange={(e) => setVerifier(e.target.value)} spellCheck={false} placeholder="0x…" data-testid="manual-anchor" className={`${FIELD} font-mono text-[12.5px]`} />
            <span className="text-[12.5px] leading-relaxed text-muted">The ledger is then flagged "supplied by you". It can be left empty and set later.</span>
          </label>
        ) : null}
      </div>
    </section>
  );
}

// ---- The one light card ------------------------------------------------------------------------

const ACTION_ICON: Record<NextAction, IconName> = {
  "confirm-registry": "question",
  recheck: "replay",
  import: "upload",
  "read-bindings": "replay",
  bind: "chain",
  pay: "wallet",
  allocate: "pen",
  withdraw: "cross",
  build: "doc",
  anchor: "chain",
  verify: "play",
  download: "download",
};

function NextCard({ state, busy, onAct }: { state: WorkspaceState; busy: boolean; onAct(kind: NextAction): void }) {
  const step = nextStep(state);
  const draft = state.reportDraft;
  const anchored = state.anchoring.records.at(-1);
  // Once there is a report, the card carries what identifies it: its position, its hash, where it was anchored.
  const facts: Array<[string, ReactNode]> = [];
  if (draft ?? anchored) {
    facts.push(["Position", <span key="p">{(anchored ?? draft)?.seq}</span>]);
    facts.push(["Report hash", <Hash key="h" value={(anchored?.reportHash ?? draft?.hash) as string} label="the report hash" head={8} tail={6} />]);
  }
  if (anchored) {
    facts.push([
      "Anchored",
      <a key="a" href={explorerTx(anchored.txHash)} target="_blank" rel="noreferrer" className="underline decoration-ink/30 underline-offset-4 hover:decoration-ink">
        block {anchored.blockNumber.toLocaleString("en-US")}
      </a>,
    ]);
  }
  return (
    <section
      data-testid="next-card"
      data-step={step.id}
      data-tone={step.tone}
      aria-labelledby="next-head"
      className="on-paper flex min-h-[22rem] flex-col rounded-2xl bg-paper p-6 pb-4 text-ink sm:p-7 sm:pb-5 xl:sticky xl:top-20 xl:self-start"
    >
      <Micro marker>Next</Micro>
      <div key={step.id + step.head} className="rise mt-7 grid grid-cols-1 gap-3">
        <h2 id="next-head" className="text-[1.95rem] leading-[1.04] font-semibold tracking-[-0.04em] text-balance">
          {step.head}
        </h2>
        <p className="text-[15px] leading-relaxed text-ink/75 wrap-anywhere">
          {step.body} {step.code ? <CodePill>{step.code}</CodePill> : null}
        </p>
      </div>
      {step.action ? (
        <div className="grid grid-cols-1 justify-items-start gap-2.5 pt-7">
          <button type="button" data-testid="next-cta" className={PRIMARY} disabled={busy || !step.gate.ok} onClick={() => step.action && onAct(step.action.kind)}>
            <Icon name={ACTION_ICON[step.action.kind]} size={13} />
            {step.action.label}
          </button>
          {step.gate.ok ? null : (
            <p data-testid="next-gate" className="flex items-start gap-2 text-[13px] leading-relaxed text-ink/70">
              <Icon name="alert" size={13} className="mt-[3px] text-hint" />
              {step.gate.plain}
            </p>
          )}
        </div>
      ) : null}
      {facts.length > 0 ? (
        <dl data-testid="next-facts" className="mt-7 grid grid-cols-1 border-t border-ink/15">
          {facts.map(([k, v]) => (
            <div key={k} className="grid min-h-11 grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-x-3 border-b border-ink/15 py-1.5 last:border-b-0">
              <dt className={MICRO}>{k}</dt>
              <dd className="min-w-0 text-[14px] text-ink">{v}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      <div aria-hidden="true" className="min-h-6 flex-1" />
      <p className="border-t border-ink/15 pt-4 font-mono text-[10.5px] leading-relaxed tracking-[0.12em] text-ink/55 uppercase">Kept in this browser · nothing is sent unless you ask</p>
    </section>
  );
}

// ---- Panels ------------------------------------------------------------------------------------

function PayerPanel({ state, busy, onRead, onBind }: { state: WorkspaceState; busy: boolean; onRead(): void; onBind(): void }) {
  const ledger = state.ledger;
  if (!ledger) return null;
  const account = state.wallet.status === "connected" ? state.wallet.account : null;
  const gate = state.gates.bindPayer;
  return (
    <div className={`${CARD} overflow-hidden`} data-testid="payer-panel">
      {ledger.verifier ? null : (
        <p className="border-b border-line px-5 py-4 text-[14px] leading-relaxed text-muted sm:px-7">Binding is written on the ReportAnchor contract. None is set for this ledger, so binding is off, and so is building a report that names it.</p>
      )}
      <ul>
        {ledger.payers.map((payer) => {
          const binding = state.payerBindings[payer] ?? "unknown";
          const mine = account === payer;
          return (
            <li key={payer} data-testid="payer" data-binding={binding} className="grid grid-cols-1 items-center gap-x-6 gap-y-3 border-t border-line p-5 first:border-t-0 sm:px-7 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_auto]">
              <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
                <Hash value={checksum(payer)} label="the paying wallet" />
                {mine ? <span className="font-mono text-[10px] tracking-[0.12em] text-muted uppercase">Connected</span> : null}
              </div>
              <div className="grid grid-cols-1 gap-1.5">
                <DotChip dot={BINDING_DOT[binding]} className={`w-fit ${BINDING_INK[binding]}`}>
                  {BINDING_WORD[binding]}
                </DotChip>
                <p className="text-[13px] leading-snug text-muted">
                  {binding === "bound-here"
                    ? "Its payments count here, and nowhere else."
                    : binding === "bound-elsewhere"
                      ? "Permanently. Its payments can never count here."
                      : binding === "unbound"
                        ? "Until it binds itself, its payments do not count."
                        : "The chain has not been asked yet."}
                </p>
              </div>
              <div className="flex flex-wrap gap-2 md:justify-end">
                {binding === "unbound" && mine && ledger.verifier ? (
                  <button type="button" className={PRIMARY_SM} disabled={busy || !gate.ok} onClick={onBind} data-testid="bind" title={gate.ok ? undefined : gate.plain}>
                    Bind this wallet
                  </button>
                ) : null}
                {binding === "unbound" && !mine ? <span className="max-w-[14rem] text-[12.5px] leading-snug text-muted md:text-right">Connect this wallet to bind it. No one else can.</span> : null}
              </div>
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-3.5 sm:px-7">
        <p className="text-[13px] text-muted">
          {state.bindingsRead ? (
            <>
              Read from QIE{state.bindingsRead.atBlock !== null ? <> at block {state.bindingsRead.atBlock.toLocaleString("en-US")}</> : null}.
            </>
          ) : (
            "Not read from the chain yet."
          )}{" "}
          A wallet binds itself, once, and for good.
        </p>
        {ledger.verifier ? (
          <button type="button" className={SECONDARY_SM} disabled={busy} onClick={onRead} data-testid="read-bindings">
            <Icon name="replay" size={13} />
            Read from QIE
          </button>
        ) : null}
      </div>
    </div>
  );
}

function AddTransfer({ gate, busy, onAdd, inputRef }: { gate: Gate; busy: boolean; onAdd(hash: string): Promise<Outcome<{ added: boolean }>>; inputRef: React.RefObject<HTMLInputElement> }) {
  const [text, setText] = useState("");
  const [error, setError] = useState<{ plain: string; code: string } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const add = async () => {
    setError(null);
    setNote(null);
    const r = await onAdd(text.trim());
    if (!r.ok) return setError({ plain: r.plain, code: r.code });
    setNote(r.added ? null : "That transfer is already on the ledger. Nothing changed.");
    setText("");
  };
  return (
    <form
      data-testid="add-transfer"
      className={`${CARD} grid grid-cols-1 gap-3 p-5 sm:p-6`}
      onSubmit={(e) => {
        e.preventDefault();
        if (gate.ok && text.trim() && !busy) void add();
      }}
    >
      <label htmlFor="add-tx" className={MICRO}>
        Add a payment someone already sent
      </label>
      <div className="flex flex-wrap gap-2">
        <input
          id="add-tx"
          ref={inputRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          spellCheck={false}
          autoComplete="off"
          placeholder="0x transaction hash, or a link to it in the explorer"
          aria-invalid={error !== null}
          className={`${FIELD} min-w-0 flex-1 basis-72 font-mono text-[12.5px]`}
        />
        <button type="submit" className={PRIMARY_SM + " min-h-11!"} disabled={!gate.ok || busy || text.trim() === ""} data-testid="add-transfer-go">
          Read it from QIE
        </button>
      </div>
      {gate.ok ? <p className="text-[13px] text-muted">It is read from the chain by its hash. Nothing about a transfer is ever typed in.</p> : null}
      {gate.ok ? null : (
        <p className="flex items-start gap-2 text-[13px] leading-relaxed text-muted">
          <Icon name="alert" size={13} className="mt-[3px] text-hint" />
          {gate.plain}
        </p>
      )}
      {error ? (
        <div role="alert">
          <Notice tone="bad" icon="alert">
            {error.plain} <CodePill>{error.code}</CodePill>
          </Notice>
        </div>
      ) : null}
      {note ? <p className="text-[13.5px] text-bone">{note}</p> : null}
    </form>
  );
}

function ReportPanel({ state, busy, onBuild, onAnchor, onDownload }: { state: WorkspaceState; busy: boolean; onBuild(): void; onAnchor(): void; onDownload(): void }) {
  const draft = state.reportDraft;
  const { anchoring, gates } = state;
  const uncounted = state.displaced.length;
  // The notice above the board already says which signature and why: here, only that it is in the way.
  const buildReason =
    !gates.buildReport.ok && gates.buildReport.code === "allocation_displaced" && uncounted > 0 ? (
      <>
        {uncounted === 1 ? "A signature no longer counts" : `${uncounted} signatures no longer count`}, so no report can be built.{" "}
        <button type="button" onClick={showDisplaced} data-testid="show-displaced" className="text-bone underline decoration-bone/40 underline-offset-4 transition-colors hover:decoration-bone motion-reduce:transition-none">
          Withdraw {uncounted === 1 ? "it" : "them"} first
        </button>
        .
      </>
    ) : undefined;
  // Anchoring waits on the same thing as building whenever nothing of its own is in the way: say it once.
  const sameReason = !gates.anchor.ok && !gates.buildReport.ok && gates.anchor.code === gates.buildReport.code && gates.anchor.plain === gates.buildReport.plain;
  // An anchor writes a built report's hash: the workspace keeps its gate closed (`not_built`) until there is one.
  const anchorGate = gates.anchor;
  return (
    <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_23rem]" data-testid="report-panel">
      <div className={`${CARD} grid grid-cols-1 gap-5 p-5 sm:p-7`}>
        {draft ? (
          <dl className="grid grid-cols-1" data-testid="report-draft">
            {(
              [
                ["Position", <span key="p" className="num">{draft.seq}</span>],
                ["Report hash", <Hash key="h" value={draft.hash} label="the report hash" head={12} tail={8} />],
                ["Follows", draft.prevReportHash ? <Hash key="f" value={draft.prevReportHash} label="the previous report's hash" head={12} tail={8} /> : <span key="f" className="text-muted">Nothing: this is the first</span>],
                ["Covers", <span key="c">{`${plural(draft.invoices, "invoice")}, ${plural(draft.transfers, "transfer")}`}</span>],
              ] as Array<[string, ReactNode]>
            ).map(([k, v]) => (
              <div key={k} className="grid min-h-12 grid-cols-[7.5rem_minmax(0,1fr)] items-center gap-x-4 border-t border-line py-2 first:border-t-0">
                <dt className={MICRO}>{k}</dt>
                <dd className="min-w-0 text-[14px] text-bone">{v}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="text-[14.5px] leading-relaxed text-muted">No report is built. Building freezes the ledger as it stands and reads its next position from the chain. Any change after that clears it.</p>
        )}
        {anchoring.records.length > 0 ? (
          <div className="grid grid-cols-1 gap-2.5 border-t border-line pt-5">
            <p className={MICRO}>Anchored from this browser</p>
            <ul className="grid grid-cols-1 gap-2">
              {anchoring.records.map((r) => (
                <li key={r.txHash} data-testid="anchor-record" className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-xl border border-chain/35 bg-chain/[0.05] px-3.5 py-2.5 text-[13.5px] text-bone">
                  <span className="font-mono text-[10.5px] tracking-[0.12em] text-chain uppercase">Position {r.seq}</span>
                  <Hash value={r.reportHash} label="the anchored hash" />
                  <a href={explorerTx(r.txHash)} target="_blank" rel="noreferrer" className="text-[13px] text-muted underline decoration-bone/30 underline-offset-4 hover:text-bone">
                    block {r.blockNumber.toLocaleString("en-US")}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
      <div className={`${CARD} grid grid-cols-1 content-start gap-4 p-5`}>
        <Gated gate={gates.buildReport} reason={buildReason}>
          <button type="button" className={draft ? SECONDARY_SM : PRIMARY_SM} disabled={busy || !gates.buildReport.ok} onClick={onBuild} data-testid="build-report">
            <Icon name="doc" size={13} />
            {draft ? "Build it again" : "Build the report"}
          </button>
        </Gated>
        {anchoring.status === "off" ? (
          <p data-testid="anchoring-off" className="flex items-start gap-2 border-t border-line pt-4 text-[13px] leading-relaxed text-muted">
            <Icon name="alert" size={13} className="mt-[3px] text-hint" />
            {anchoring.off ?? "Anchoring is off."}
          </p>
        ) : (
          <div className="border-t border-line pt-4">
            <Gated gate={anchorGate} reason={sameReason ? "For the same reason." : undefined}>
              <button type="button" className={draft ? PRIMARY_SM : SECONDARY_SM} disabled={busy || !anchorGate.ok} onClick={onAnchor} data-testid="anchor">
                <Icon name="chain" size={13} />
                Anchor on QIE
              </button>
            </Gated>
          </div>
        )}
        <div className="border-t border-line pt-4">
          <button type="button" className={SECONDARY_SM} onClick={onDownload} data-testid="download">
            <Icon name="download" size={13} />
            Download report.json
          </button>
        </div>
      </div>
    </div>
  );
}

function Details({ state, onSetAnchor, onReset }: { state: WorkspaceState; onSetAnchor(address: string): Outcome; onReset(): void }) {
  const ledger = state.ledger;
  const [address, setAddress] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sure, setSure] = useState(false);
  if (!ledger) return null;
  const rows: Array<[string, ReactNode]> = [
    ["Ledger id", <Hash key="l" value={ledger.ledgerId} label="the ledger id" head={12} tail={8} />],
    ["Owner", <Hash key="o" value={checksum(ledger.owner)} label="the owner" />],
    [
      "Signers",
      <span key="s" className="flex flex-wrap gap-x-4 gap-y-1">
        {ledger.signers.map((s) => (
          <Hash key={s} value={checksum(s)} label="a signer" />
        ))}
      </span>,
    ],
    [
      "Registry",
      <span key="r" className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {ledger.verifier ? <Hash value={checksum(ledger.verifier)} label="the ReportAnchor contract" /> : <span className="text-muted">Not set: anchoring is off</span>}
        <TrustChip trust={ledger.anchorTrust} />
        {registryUnconfirmed(ledger) ? (
          <span data-testid="registry-unconfirmed" className="inline-flex items-center gap-1.5 rounded-full border border-dashed border-hint/70 px-2.5 py-[5px] font-mono text-[10.5px] leading-none tracking-[0.12em] text-hint uppercase">
            <Icon name="question" size={11} />
            Not confirmed
          </span>
        ) : null}
      </span>,
    ],
    ["QIE RPCs", <span key="q" data-testid="rpc-sources" className="text-[13.5px] leading-relaxed text-bone/90">{state.rpcSources.probed ? state.rpcSources.plain : "Not asked yet: nothing has been read from the chain."}</span>],
  ];
  return (
    <div className={`${CARD} grid grid-cols-1 gap-5 p-5 sm:p-7`} data-testid="ledger-details">
      <dl>
        {rows.map(([k, v]) => (
          <div key={k} className="grid min-h-12 grid-cols-[7.5rem_minmax(0,1fr)] items-center gap-x-4 border-t border-line py-2 first:border-t-0 max-sm:grid-cols-1 max-sm:gap-y-1.5 max-sm:py-3">
            <dt className={MICRO}>{k}</dt>
            <dd className="min-w-0 text-[14px] text-bone">{v}</dd>
          </div>
        ))}
      </dl>
      {!ledger.verifier && state.trustedAnchor.canSupplyManually ? (
        <form
          className="grid grid-cols-1 gap-2.5 rounded-xl border border-hint/40 bg-hint/[0.05] p-4"
          onSubmit={(e) => {
            e.preventDefault();
            const r = onSetAnchor(address.trim());
            setError(r.ok ? null : r.plain);
            if (r.ok) setAddress("");
          }}
        >
          <label htmlFor="set-anchor" className={`${MICRO} text-hint`}>
            A ReportAnchor address, supplied by you
          </label>
          <div className="flex flex-wrap gap-2">
            <input id="set-anchor" value={address} onChange={(e) => setAddress(e.target.value)} spellCheck={false} placeholder="0x…" className={`${FIELD} min-w-0 flex-1 basis-64 font-mono text-[12.5px]`} />
            <button type="submit" className={`${SECONDARY_SM} min-h-11!`} disabled={address.trim() === ""}>
              Set address
            </button>
          </div>
          <p className="text-[12.5px] leading-relaxed text-muted">{TRUST_MEANING["user-supplied"]} It can be set only before anything is signed.</p>
          {error ? <p className="text-[13px] text-bad">{error}</p> : null}
        </form>
      ) : null}
      <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
        {sure ? (
          <>
            <p className="text-[13.5px] text-bone">Forget this ledger and its saved draft? Nothing on chain is affected.</p>
            <button
              type="button"
              className={SECONDARY_SM}
              data-testid="reset-confirm"
              onClick={() => {
                setSure(false);
                onReset();
              }}
            >
              Forget it
            </button>
            <button type="button" className={SECONDARY_SM} onClick={() => setSure(false)}>
              Keep it
            </button>
          </>
        ) : (
          <button type="button" data-testid="reset" onClick={() => setSure(true)} className="inline-flex min-h-9 items-center font-mono text-[10.5px] tracking-[0.12em] text-muted uppercase underline decoration-bone/30 underline-offset-4 transition-colors hover:text-bone motion-reduce:transition-none">
            Reset this ledger
          </button>
        )}
      </div>
    </div>
  );
}

/** "Make a sample file": the import window's extra form on a live ledger. What it builds is IMPORTED like any other file. */
/**
 * A draft saved in this browser that could not be opened. It is still there (nothing is destroyed
 * unasked), so the notice that tells the person to reset it also carries the way to do it.
 */
function DraftProblem({ draft, onReset }: { draft: WorkspaceState["draft"]; onReset(): void }) {
  const [sure, setSure] = useState(false);
  if (!draft.problem) return null;
  return (
    <Notice tone="hint" icon="alert">
      <div data-testid="draft-problem" data-code={draft.problemCode ?? ""} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <p className="max-w-3xl">{draft.problem}</p>
        {!draft.canReset ? null : sure ? (
          <div className="flex flex-wrap items-center gap-2.5">
            <p className="text-[13.5px] text-bone">Remove the saved draft from this browser? Nothing on chain is affected.</p>
            <button
              type="button"
              className={SECONDARY_SM}
              data-testid="draft-reset-confirm"
              onClick={() => {
                setSure(false);
                onReset();
              }}
            >
              Remove it
            </button>
            <button type="button" className={SECONDARY_SM} onClick={() => setSure(false)}>
              Keep it
            </button>
          </div>
        ) : (
          <button type="button" className={SECONDARY_SM} data-testid="draft-reset" onClick={() => setSure(true)}>
            Reset this ledger
          </button>
        )}
      </div>
    </Notice>
  );
}

function SampleForm({ onUse }: { onUse(spec: { supplierName: string; supplierWallet: string; lines: Array<{ id: string; amount: string }> }): Promise<Outcome<object>> }) {
  const [name, setName] = useState("");
  const [wallet, setWallet] = useState("");
  const [rows, setRows] = useState([
    { id: "INV-2041", amount: "25.00" },
    { id: "INV-2042", amount: "40.50" },
  ]);
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (i: number, patch: Partial<{ id: string; amount: string }>) => setRows((r) => r.map((row, at) => (at === i ? { ...row, ...patch } : row)));
  return (
    <form
      data-testid="sample-form"
      className="grid grid-cols-1 gap-3 rounded-xl border border-line bg-raised p-4"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        const r = await onUse({ supplierName: name, supplierWallet: wallet, lines: rows });
        setBusy(false);
        setSaid(r.ok ? { ok: true, text: "Sample file made and imported, labelled sample." } : { ok: false, text: r.plain });
      }}
    >
      <p className={MICRO}>Or describe a few invoices, and a sample file is made</p>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Supplier's name" aria-label="Supplier's name" data-testid="sample-name" className={`${FIELD} text-[14px]`} />
        <input value={wallet} onChange={(e) => setWallet(e.target.value)} placeholder="Supplier's wallet, 0x…" aria-label="Supplier's wallet" spellCheck={false} data-testid="sample-wallet" className={`${FIELD} font-mono text-[12.5px]`} />
      </div>
      <ul className="grid grid-cols-1 gap-2">
        {rows.map((row, i) => (
          <li key={i} className="grid grid-cols-[minmax(0,1fr)_7rem_auto] gap-2">
            <input value={row.id} onChange={(e) => set(i, { id: e.target.value })} aria-label={`Invoice ${i + 1}, its id`} placeholder="INV-2041" className={`${FIELD} font-mono text-[12.5px]`} />
            <input value={row.amount} onChange={(e) => set(i, { amount: e.target.value })} aria-label={`Invoice ${i + 1}, its amount in QUSDC`} inputMode="decimal" placeholder="25.00" className={`${FIELD} num text-[14px]`} />
            <button type="button" aria-label={`Remove invoice ${i + 1}`} disabled={rows.length === 1} onClick={() => setRows((r) => r.filter((_, at) => at !== i))} className="grid size-11 grid-cols-1 place-items-center rounded-xl border border-line text-muted transition-colors hover:text-bone disabled:opacity-40 motion-reduce:transition-none">
              <Icon name="cross" size={13} />
            </button>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" onClick={() => setRows((r) => [...r, { id: "", amount: "" }])} className="inline-flex min-h-9 items-center gap-2 font-mono text-[10.5px] tracking-[0.12em] text-muted uppercase transition-colors hover:text-bone motion-reduce:transition-none">
          <Icon name="plus" size={12} />
          Another invoice
        </button>
        <button type="submit" className={SECONDARY_SM} disabled={busy} data-testid="sample-go">
          Make and import the sample
        </button>
      </div>
      {said ? (
        <p role={said.ok ? "status" : "alert"} className={`text-[13.5px] leading-relaxed ${said.ok ? "text-bone" : "text-bad"}`}>
          {said.text}
        </p>
      ) : null}
    </form>
  );
}

// ---- The page ----------------------------------------------------------------------------------

interface Said {
  id: number;
  tone: "ok" | "bad";
  text: string;
}

/**
 * Your ledger, live on QIE mainnet, drawn from the headless workspace (`useWorkspace()`): connect,
 * create the ledger, import instructions, bind the paying wallet, pay or add a payment by its
 * hash, sign what the chain cannot say, withdraw what a reference displaced, build the report,
 * anchor it, verify it live, download it. Every button that is closed says why, in the gate's own
 * sentence; every piece of work in flight shows its phase at the foot of the screen.
 *
 * `banner` replaces the strip that says the page is live on mainnet (the development preview says
 * what it is there instead).
 */
export function LiveLedger({ workspace, banner }: { workspace: Workspace; banner?: ReactNode }) {
  const { state, actions } = workspace;
  const shell = useShell();
  const { ledger, view, gates } = state;
  useShellMode(ledger ? "mainnet" : "none");
  // The sidebar names the registry this ledger is anchored to (which its owner may have supplied).
  const unconfirmed = registryUnconfirmed(ledger);
  useShellAnchor(ledger ? ledger.verifier : state.trustedAnchor.address, ledger ? ledger.anchorTrust : state.trustedAnchor.trust, unconfirmed);
  const savedTransfers = state.unverifiedTransfers ?? [];

  const [drawer, setDrawer] = useState<DrawerTarget | null>(null);
  const [allocate, setAllocate] = useState<{ open: boolean; preset: AllocatePreset }>({ open: false, preset: {} });
  const [payFor, setPayFor] = useState<string | null>(null);
  const [bindOpen, setBindOpen] = useState(false);
  const [anchorOpen, setAnchorOpen] = useState(false);
  const [said, setSaid] = useState<Said[]>([]);
  const saidN = useRef(0);
  const addInput = useRef<HTMLInputElement>(null);
  const transfers = useRef<HTMLElement>(null);

  const say = useCallback((tone: Said["tone"], text: string) => {
    const id = ++saidN.current;
    setSaid((s) => [...s.slice(-1), { id, tone, text }]);
    setTimeout(() => setSaid((s) => s.filter((x) => x.id !== id)), 6000);
  }, []);
  /** A refusal that no operation reports (a form, a withdrawal) is said in a line at the foot of the screen. */
  const told = useCallback(
    (r: Outcome<object>, ok?: string) => {
      if (!r.ok) say("bad", r.plain);
      else if (ok) say("ok", ok);
    },
    [say],
  );

  const busy = state.operation !== null && state.operation.phase.phase !== "done" && state.operation.phase.phase !== "failed";
  const account = state.wallet.status === "connected" ? state.wallet.account : null;
  const walletReady = state.wallet.status === "connected" && state.wallet.chainOk;
  // the account and network the wallet reports at this moment: every confirm sheet shows it, and quotes again when it changes
  const signingWallet = useMemo(() => sheetWallet(state.wallet), [state.wallet]);
  // A sheet stays until the wallet has been asked: before that, a refusal (a quote gone stale) is the sheet's to say.
  const phase = state.operation?.phase.phase ?? null;
  const walletAsked = phase !== null && phase !== "working" && phase !== "failed";
  // What a sheet has said, the operation panel does not say again.
  const saidOnSheet = useCallback(() => actions.dismissOperation(), [actions]);
  // After a stale quote the page may not know where the wallet is: connecting again reads it (and is asked for, never automatic).
  const readWallet = useCallback(() => void actions.connect(), [actions]);

  // The top bar's "Import pain.001" imports into this ledger, and offers the sample form.
  const viewRef = useRef(view);
  viewRef.current = view;
  const importXml = useCallback(
    async (xml: string, opts?: { source?: "sample" | "uploaded" }): Promise<ImportResult> => {
      const r = await actions.importXml(xml, opts);
      if (!r.ok) return { ok: false, error: r.plain, code: r.code };
      const latest = viewRef.current;
      return { ok: true, view: latest ?? { invoices: [], events: [], totals: { due: "0", allocated: "0", outstanding: "0", transferred: "0", unallocatedOnChain: "0" }, issues: [] }, summary: { added: r.summary.added, unchanged: r.summary.unchanged, conflicts: r.summary.conflicts.map((c) => c.plain), conflictDetails: r.summary.conflicts } };
    },
    [actions],
  );
  const sample = useCallback(() => <SampleForm onUse={(spec) => actions.useSample(spec)} />, [actions]);
  useImportHandler(ledger ? importXml : null, undefined, ledger ? sample : undefined);

  const live = useMemo<LiveAllocate>(
    () => ({
      account,
      precheck: async (i, e, a): Promise<AllocateOutcome> => {
        const r = await actions.precheck(i, e, a);
        return r.ok ? { ok: true, view: r.view } : { ok: false, code: r.code, plain: r.plain };
      },
      commit: async (i, e, a): Promise<AllocateOutcome> => {
        const r = await actions.allocate(i, e, a);
        return r.ok ? { ok: true, view: r.view, ...(r.note ? { note: r.note } : {}) } : { ok: false, code: r.code, plain: r.plain };
      },
    }),
    [account, actions],
  );

  const withdraw = useCallback(
    (digest: string) => {
      told(actions.withdrawAllocation(digest as `0x${string}`), "Withdrawn. The ledger no longer holds that signature.");
      setDrawer(null);
    },
    [actions, told],
  );

  const act = (kind: NextAction) => {
    switch (kind) {
      case "confirm-registry": {
        // to the card that asks for the address, and into its field
        const card = document.getElementById(CONFIRM_REGISTRY_ID);
        card?.scrollIntoView({ block: "center", behavior: prefersReducedMotion() ? "auto" : "smooth" });
        return card?.querySelector("input")?.focus({ preventScroll: true });
      }
      case "recheck":
        return void actions.recheckSavedTransfers();
      case "import":
        return shell.openImport();
      case "read-bindings":
        return void actions.refreshPayerBindings();
      case "bind":
        return setBindOpen(true);
      case "pay": {
        const first = view?.invoices.find((i) => BigInt(i.remaining) > 0n);
        return setPayFor(first?.invoiceKey ?? null);
      }
      case "allocate": {
        const inv = view?.invoices.find((i) => i.status === "unresolved");
        const ev = inv ? view?.events.find((e) => inv.candidateEvents.includes(e.eventKey)) : undefined;
        return setAllocate({ open: true, preset: { ...(inv ? { invoiceKey: inv.invoiceKey } : {}), ...(ev ? { eventKey: ev.eventKey } : {}) } });
      }
      case "withdraw": {
        const first = state.displaced[0];
        return first ? withdraw(first.digest) : undefined;
      }
      case "build":
        return void actions.buildReport();
      case "anchor":
        return setAnchorOpen(true);
      case "verify":
        return void actions.verify();
      case "download":
        return told(actions.downloadReport());
    }
  };

  // A finished verification scrolls nowhere; a draft put back from the browser is said once.
  useEffect(() => {
    if (state.draft.restored) say("ok", "Your ledger was put back from this browser's saved draft.");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.draft.restored]);

  const verification: VerifyState =
    state.verification.status === "done" && state.verification.result
      ? { phase: "done", report: state.verification.result as VerifyReport }
      : state.verification.status === "running"
        ? { phase: "running", ...(state.operation?.phase.phase === "verifying" ? { progress: { done: state.operation.phase.done, total: state.operation.phase.total } } : {}) }
        : { phase: "idle" };

  const payInvoice = payFor ? (view?.invoices.find((i) => i.invoiceKey === payFor) ?? null) : null;
  const info = { mode: "mainnet" as const, authorizedSigners: ledger?.signers ?? [] };

  return (
    <div className="grid grid-cols-1 gap-5 pb-28" data-testid="ledger-page" data-wallet={state.wallet.status} data-ledger={ledger ? "open" : "none"}>
      {banner ?? <MainnetBanner />}

      <PageHead label="Ledger · QIE mainnet" title="Your ledger." muted="Mainnet, read by transaction hash." art={ledger ? undefined : <StillWeave name="ledger" className="size-full" />}>
        Import what you instructed, add the payments that settled it, and sign only what the chain cannot say. Nothing here is a fixture.
      </PageHead>

      <DraftProblem
        draft={state.draft}
        onReset={() => {
          actions.reset();
          say("ok", "The saved draft was removed from this browser.");
        }}
      />
      <DraftNotes notes={state.draft.notes} />

      {walletReady ? null : (
        <WalletGate
          state={state}
          onConnect={() =>
            void actions.connect().then((r) => {
              told(r);
              // The top bar's wallet reads the same wallet: it looks again.
              void shell.wallet.refresh();
            })
          }
          compact={ledger !== null}
        />
      )}

      {!ledger && walletReady ? <CreateLedger state={state} onCreate={(setup) => told(actions.createLedger(setup))} /> : null}

      {ledger && view ? (
        <>
          {unconfirmed && ledger.verifier ? <ConfirmRegistry address={ledger.verifier} onConfirm={(address) => actions.setAnchorAddress(address)} /> : null}
          {state.displaced.length > 0 ? (
            <div role="alert" id={DISPLACED_NOTICE_ID} tabIndex={-1} data-testid="displaced-notice" className="grid grid-cols-1 gap-3 rounded-2xl border border-bad/50 bg-bad/[0.06] p-5 outline-offset-4">
              <p className="flex items-center gap-2 font-mono text-[10.5px] tracking-[0.14em] text-bad uppercase">
                <Icon name="cross" size={13} />
                {plural(state.displaced.length, "signature")} no longer {state.displaced.length === 1 ? "counts" : "count"}
              </p>
              <ul className="grid grid-cols-1 gap-2.5">
                {state.displaced.map((d) => (
                  <li key={d.digest} data-reason={d.reason ?? "reference_displaced"} className="flex flex-wrap items-center justify-between gap-3">
                    <p className="max-w-3xl text-[14px] leading-relaxed text-bone">{d.plain}</p>
                    <button type="button" className={PRIMARY_SM} onClick={() => withdraw(d.digest)} data-testid="withdraw-displaced">
                      Withdraw it
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_23rem]">
            <section aria-labelledby="live-board-title" className={`${CARD} min-w-0 overflow-hidden`}>
              <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-b border-line px-4 py-3.5 sm:px-5">
                <Micro as="h2" id="live-board-title" marker>
                  Ledger board
                </Micro>
                <BoardLegend />
              </header>
              {view.invoices.length === 0 ? (
                <div className="relative isolate grid min-h-[20rem] grid-cols-1 content-center gap-3 overflow-hidden p-7" data-testid="board-empty">
                  <StillWeave name="fact-imported" className="pointer-events-none absolute inset-y-0 right-0 -z-10 w-[55%] opacity-70" />
                  <p className="text-xl leading-snug font-medium tracking-[-0.02em] text-bone">Nothing is on the loom yet.</p>
                  <p className="max-w-sm text-[14.5px] leading-relaxed text-muted">Each invoice you import hangs here as a thread. Each payment runs across them, and every crossing asks whether that payment paid that invoice.</p>
                </div>
              ) : (
                <LedgerBoard
                  key={ledger.ledgerId}
                  view={view}
                  flash={null}
                  rejection={null}
                  onInvoice={(k) => setDrawer({ kind: "invoice", invoiceKey: k })}
                  onEvent={(k) => setDrawer({ kind: "event", eventKey: k })}
                  onPair={(i, e) => setDrawer({ kind: "pair", invoiceKey: i, eventKey: e })}
                  onDismissRejection={() => undefined}
                />
              )}
            </section>
            <NextCard state={state} busy={busy} onAct={act} />
          </div>

          <StatBlocks view={view} />

          <section aria-labelledby="payers-title" className="grid grid-cols-1 gap-5 pt-6">
            <SectionRule n={1} id="payers-title" title="Paying wallets" aside={<span>each binds itself to one ledger, permanently</span>} />
            <PayerPanel state={state} busy={busy} onRead={() => void actions.refreshPayerBindings()} onBind={() => setBindOpen(true)} />
          </section>

          <section aria-labelledby="live-invoices-title" className="grid grid-cols-1 gap-5 pt-6">
            <SectionRule n={2} id="live-invoices-title" title="Invoices" aside={<span className="num">{plural(view.invoices.length, "instruction")}, imported</span>} />
            <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {view.invoices.map((inv) => (
                <InvoiceCard
                  key={inv.invoiceKey}
                  inv={inv}
                  onOpen={() => setDrawer({ kind: "invoice", invoiceKey: inv.invoiceKey })}
                  action={
                    BigInt(inv.remaining) > 0n ? (
                      <button type="button" className={SECONDARY_SM} disabled={busy || !gates.pay.ok} title={gates.pay.ok ? undefined : gates.pay.plain} onClick={() => setPayFor(inv.invoiceKey)} data-testid="pay">
                        <Icon name="wallet" size={13} />
                        Pay
                      </button>
                    ) : undefined
                  }
                />
              ))}
              <ImportCard onImport={shell.openImport} />
            </ul>
            {gates.pay.ok ? null : (
              <p data-testid="pay-gate" className="flex items-start gap-2 text-[13px] leading-relaxed text-muted">
                <Icon name="alert" size={13} className="mt-[3px] text-hint" />
                Paying is closed: {gates.pay.plain}
              </p>
            )}
          </section>

          <section ref={transfers} aria-labelledby="live-transfers-title" className="grid scroll-mt-24 grid-cols-1 gap-5 pt-6">
            <SectionRule
              n={3}
              id="live-transfers-title"
              title="Transfers"
              aside={
                <span className="num">
                  {view.events.length} read from QIE
                  {savedTransfers.some(stillOpen) ? `, ${savedTransfers.filter(stillOpen).length} saved and not confirmed` : ""}
                </span>
              }
            />
            <SavedTransfers transfers={savedTransfers} busy={busy} onRecheck={() => void actions.recheckSavedTransfers()} />
            {view.events.length > 0 ? <TransferList view={view} onOpen={(k) => setDrawer({ kind: "event", eventKey: k })} /> : null}
            <AddTransfer gate={gates.addTransfer} busy={busy} onAdd={(hash) => actions.addTransfer(hash)} inputRef={addInput} />
          </section>

          <section aria-labelledby="report-title" className="grid grid-cols-1 gap-5 pt-6">
            <SectionRule n={4} id="report-title" title="Report and anchor" aside={<span>only the hash goes on chain</span>} />
            <ReportPanel state={state} busy={busy} onBuild={() => void actions.buildReport()} onAnchor={() => setAnchorOpen(true)} onDownload={() => told(actions.downloadReport())} />
          </section>

          <section aria-labelledby="live-verify-title" className="grid grid-cols-1 gap-5 pt-6">
            <SectionRule
              n={5}
              id="live-verify-title"
              title="Verify, live"
              aside={
                <button type="button" className={PRIMARY_SM} disabled={busy || !gates.verify.ok} title={gates.verify.ok ? undefined : gates.verify.plain} onClick={() => void actions.verify()} data-testid="verify-live">
                  <Icon name="play" size={12} />
                  {state.verification.status === "done" ? "Verify again" : "Verify"}
                </button>
              }
            />
            <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_23rem]">
              <div className={`${CARD} min-w-0 p-4 sm:p-6`}>
                <VerifyChecks
                  state={verification}
                  fixture={false}
                  idleText={gates.verify.ok ? "Not verified yet. Every transfer is read again from QIE, and the anchor from the registry." : gates.verify.plain}
                  onRun={gates.verify.ok && !busy ? () => void actions.verify() : undefined}
                  runLabel="Verify"
                />
              </div>
              <div className="grid grid-cols-1 gap-4">
                <div className={`${CARD} grid grid-cols-1 gap-2.5 p-4 sm:p-5`}>
                  <Micro marker>Sources</Micro>
                  <p className="text-[13.5px] leading-relaxed text-bone/90">{state.rpcSources.probed ? state.rpcSources.plain : "Nothing has been read from the chain yet."}</p>
                  <p className="text-[12.5px] leading-relaxed text-muted">A browser can use only the RPCs that answer it. The command line can use them all.</p>
                </div>
                <CliCard onDownload={() => told(actions.downloadReport())} />
              </div>
            </div>
          </section>

          <section aria-labelledby="details-title" className="grid grid-cols-1 gap-5 pt-6">
            <SectionRule n={6} id="details-title" title="This ledger" aside={<span>kept in this browser</span>} />
            <Details state={state} onSetAnchor={(a) => actions.setAnchorAddress(a)} onReset={() => actions.reset()} />
          </section>

          <EvidenceDrawer
            view={view}
            info={info}
            target={drawer}
            onClose={() => setDrawer(null)}
            onOpen={setDrawer}
            onAllocate={(preset) => {
              setDrawer(null);
              setAllocate({ open: true, preset });
            }}
            onWithdraw={withdraw}
          />
          <AllocateDialog open={allocate.open} view={view} info={info} preset={allocate.preset} onClose={() => setAllocate({ open: false, preset: {} })} live={live} />
          <PayDialog open={payInvoice !== null} invoice={payInvoice} gate={gates.pay} actions={actions} wallet={signingWallet} walletAsked={walletAsked} onSaidHere={saidOnSheet} onReadWallet={readWallet} onClose={() => setPayFor(null)} />
          <BindDialog open={bindOpen} actions={actions} wallet={signingWallet} walletAsked={walletAsked} onSaidHere={saidOnSheet} onReadWallet={readWallet} onClose={() => setBindOpen(false)} />
          <AnchorDialog
            open={anchorOpen}
            reportHash={state.reportDraft?.hash ?? null}
            trust={ledger.anchorTrust}
            actions={actions}
            wallet={signingWallet}
            walletAsked={walletAsked}
            onSaidHere={saidOnSheet} onReadWallet={readWallet}
            onClose={() => setAnchorOpen(false)}
          />
        </>
      ) : null}

      {!ledger ? (
        <p className="flex flex-wrap items-center gap-3 pt-2 text-[14px] text-muted">
          Want to see it work first?
          <Link to="/app/demo" className={SECONDARY_SM}>
            Open the judge path
          </Link>
        </p>
      ) : null}

      <div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-0 top-20 z-40 grid grid-cols-1 justify-items-center gap-2 px-4">
        {said.map((t) => (
          <p key={t.id} data-testid="said" data-tone={t.tone} className={`rise pointer-events-auto flex max-w-xl items-start gap-2.5 rounded-2xl border bg-raised px-4 py-2.5 text-[13.5px] leading-relaxed text-bone shadow-lg shadow-black/50 ${t.tone === "bad" ? "border-bad/50" : "border-line"}`}>
            <Icon name={t.tone === "bad" ? "alert" : "check"} size={14} className={`mt-[3px] ${t.tone === "bad" ? "text-bad" : "text-chain"}`} />
            {t.text}
          </p>
        ))}
      </div>

      <OperationDock operation={state.operation} onDismiss={actions.dismissOperation} />
    </div>
  );
}
