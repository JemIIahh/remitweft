import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { LedgerView } from "@remitweft/core";
import type { AllocateResult, Session, SessionInfo } from "../engine";
import { formatQusdc, parseQusdc, ratio, shortHex } from "../lib/format";
import { eventStatusInfo, invoiceEvidenceLabel } from "../lib/status";
import type { AllocatePreset } from "../state/useLedger";
import { DEMO_SIGNER_LABEL, demoSigner, ensureQieChain, getInjectedProvider, injectedSigner, plainWalletError, probeWallet, type AllocationSigner, type WalletState } from "../wallet/signer";
import { CodePill, DialogHead, EvidenceChip, Icon, MICRO, PRIMARY, SECONDARY, SECONDARY_SM, StatusChip, useDialog } from "./ui";

/** What trying or signing an allocation came to: the ledger as it would be (or is), or the rule that refused it. */
export type AllocateOutcome = { ok: true; view: LedgerView; note?: "duplicate_ignored"; plain?: string } | { ok: false; code: string; plain: string };

/**
 * A live ledger signs with the connected wallet and nothing else: the page hands the dialog its
 * own dry run and its own "sign and record", and the dialog offers no demo signer.
 */
export interface LiveAllocate {
  /** the connected account, or null when no wallet is connected */
  account: string | null;
  precheck(invoiceKey: string, eventKey: string, amount: string): Promise<AllocateOutcome>;
  commit(invoiceKey: string, eventKey: string, amount: string): Promise<AllocateOutcome>;
}

interface Props {
  open: boolean;
  /** a fixture ledger's session: it runs the dry run, and `onCommit` signs with the chosen signer */
  session?: Session | null;
  view: LedgerView;
  info: Pick<SessionInfo, "mode">;
  preset: AllocatePreset;
  onClose(): void;
  onCommit?(signer: AllocationSigner, invoiceKey: string, eventKey: string, amount: string): Promise<AllocateResult>;
  live?: LiveAllocate | undefined;
}

type Pre = { phase: "idle" } | { phase: "ok"; plain: string } | { phase: "dup"; plain: string } | { phase: "bad"; plain: string; code?: string };

/** One of a few choices, as a card: the whole card is the radio. */
function Choice({ name, value, checked, onChange, children, testId }: { name: string; value: string; checked: boolean; onChange(): void; children: ReactNode; testId?: string }) {
  return (
    <label className="relative block min-w-0 cursor-pointer" data-testid={testId}>
      <input type="radio" name={name} value={value} checked={checked} onChange={onChange} className="peer sr-only" />
      <span className="grid grid-cols-1 h-full content-start gap-1.5 rounded-xl border border-line bg-ink p-3.5 transition-colors peer-checked:border-bone/70 peer-checked:bg-raised peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-bone hover:border-bone/35 motion-reduce:transition-none">
        {children}
      </span>
      <span aria-hidden="true" className="absolute top-3.5 right-3.5 grid grid-cols-1 size-4 place-items-center rounded-full border border-dim text-ink peer-checked:border-bone peer-checked:bg-bone [&>svg]:opacity-0 peer-checked:[&>svg]:opacity-100">
        <Icon name="check" size={10} />
      </span>
    </label>
  );
}

/** What the allocation would do to one total: where it stands, and where it would stand. */
function WhatIf({ label, before, add, whole }: { label: string; before: bigint; add: bigint; whole: bigint }) {
  const over = before + add > whole;
  const b = ratio(before, whole);
  const t = ratio(over ? whole : before + add, whole);
  return (
    <div className="grid grid-cols-[minmax(0,5.5rem)_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5 sm:grid-cols-[6.5rem_minmax(0,1fr)_auto]">
      <span className={`${MICRO} truncate`}>{label}</span>
      <span aria-hidden="true" className="relative block h-2 overflow-hidden rounded-full bg-line">
        <i className="absolute inset-y-0 left-0 bg-bone/45" style={{ width: `${b * 100}%` }} />
        <i className={`absolute inset-y-0 transition-[width] duration-200 motion-reduce:transition-none ${over ? "bg-bad" : "bg-signer"}`} style={{ left: `${b * 100}%`, width: `${Math.max(0, t - b) * 100}%` }} />
      </span>
      <span className="num text-[13px] whitespace-nowrap text-muted max-sm:col-start-2">
        {formatQusdc(before)} <span aria-hidden="true">→</span> <b className={`font-medium ${over ? "text-bad" : "text-bone"}`}>{formatQusdc(before + add)}</b> of {formatQusdc(whole)}
      </span>
    </div>
  );
}

/**
 * Sign which invoice a transfer paid. Pick the invoice, the transfer and an amount (a field, a
 * slider and two shortcuts); the rules are run on every change, before anything is signed, and the
 * window says in a sentence what would happen. Then sign with the fixture's demo signer or a wallet.
 */
export function AllocateDialog({ open, session = null, view, info, preset, onClose, onCommit, live }: Props) {
  const ref = useDialog(open, onClose);
  const fixture = info.mode === "local-fixture";
  const [invoiceKey, setInvoiceKey] = useState("");
  const [eventKey, setEventKey] = useState("");
  const [amountText, setAmountText] = useState("");
  const [signerKind, setSignerKind] = useState<"demo" | "injected">(fixture ? "demo" : "injected");
  const [pre, setPre] = useState<Pre>({ phase: "idle" });
  const [wallet, setWallet] = useState<WalletState>({ state: "none" });
  const [walletMsg, setWalletMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [signError, setSignError] = useState<{ plain: string; code?: string } | null>(null);
  const seq = useRef(0);
  const injected = useMemo(() => injectedSigner(), []);

  // Start from the preset each time the window opens.
  useEffect(() => {
    if (!open) return;
    const inv = view.invoices.find((i) => i.invoiceKey === preset.invoiceKey) ?? view.invoices.find((i) => i.status === "unresolved") ?? view.invoices[0];
    const ev = view.events.find((e) => e.eventKey === preset.eventKey) ?? view.events.find((e) => inv?.candidateEvents.includes(e.eventKey)) ?? view.events[0];
    setInvoiceKey(inv?.invoiceKey ?? "");
    setEventKey(ev?.eventKey ?? "");
    if (preset.amount) setAmountText(formatQusdc(preset.amount, { group: false }));
    else if (inv && ev) {
      const a = BigInt(inv.remaining);
      const b = BigInt(ev.remaining);
      setAmountText(formatQusdc(a < b ? a : b, { group: false }));
    } else setAmountText("");
    setSignerKind(fixture ? "demo" : "injected");
    setSignError(null);
    setBusy(false);
    setWalletMsg(null);
    void probeWallet().then(setWallet);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const inv = view.invoices.find((i) => i.invoiceKey === invoiceKey);
  const ev = view.events.find((e) => e.eventKey === eventKey);
  const parsed = parseQusdc(amountText);

  // The live pre-check, before anyone signs anything.
  useEffect(() => {
    if (!open || (!session && !live) || !inv || !ev) return setPre({ phase: "idle" });
    if (!parsed.ok) return setPre({ phase: "bad", plain: parsed.error });
    const my = ++seq.current;
    const dryRun: Promise<AllocateOutcome> = live ? live.precheck(inv.invoiceKey, ev.eventKey, parsed.units.toString()) : (session as Session).tryAllocate(inv.invoiceKey, ev.eventKey, parsed.units.toString());
    void dryRun.then((r) => {
      if (my !== seq.current) return;
      if (!r.ok) setPre({ phase: "bad", plain: r.plain, code: r.code });
      else if (r.note === "duplicate_ignored") setPre({ phase: "dup", plain: r.plain ?? "Already recorded. Signing it again changes nothing." });
      else {
        const after = r.view.invoices.find((i) => i.invoiceKey === inv.invoiceKey);
        setPre({
          phase: "ok",
          plain: after?.status === "settled" ? `${inv.endToEndId} would be settled by this signature.` : `${inv.endToEndId} would be partly paid: ${formatQusdc(after?.remaining ?? "0")} still owed.`,
        });
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, session, inv?.invoiceKey, ev?.eventKey, amountText]);

  const connect = async () => {
    setWalletMsg(null);
    try {
      await injected.connect();
    } catch (e) {
      setWalletMsg(plainWalletError(e));
    }
    setWallet(await probeWallet());
  };
  const switchNet = async () => {
    setWalletMsg(null);
    const p = getInjectedProvider();
    try {
      if (p) await ensureQieChain(p);
    } catch (e) {
      setWalletMsg(plainWalletError(e));
    }
    setWallet(await probeWallet());
  };

  const sign = async () => {
    if (!inv || !ev || !parsed.ok) return;
    setBusy(true);
    setSignError(null);
    const amount = parsed.units.toString();
    const r: AllocateOutcome = live
      ? await live.commit(inv.invoiceKey, ev.eventKey, amount)
      : onCommit
        ? await onCommit(signerKind === "demo" ? demoSigner() : injected, inv.invoiceKey, ev.eventKey, amount)
        : { ok: false, code: "unknown", plain: "No ledger is open." };
    setBusy(false);
    if (r.ok) onClose();
    else setSignError({ plain: r.plain, code: r.code });
  };

  const maxUnits = inv && ev ? (BigInt(inv.amount) > BigInt(ev.value) ? BigInt(inv.amount) : BigInt(ev.value)) : 0n;
  const sliderValue = parsed.ok ? (parsed.units > maxUnits ? maxUnits : parsed.units) : 0n;
  const canSign = pre.phase === "ok" && !busy && (live ? live.account !== null : signerKind === "demo" || wallet.state === "ready");
  const signLabel = pre.phase === "dup" ? "Nothing to sign" : busy ? "Waiting for the signature…" : "Sign and allocate";
  const setUnits = (units: bigint | string) => setAmountText(formatQusdc(units, { group: false }));

  return (
    <dialog ref={ref} className="window" aria-labelledby="alloc-title" style={{ "--window-w": "47rem" } as CSSProperties}>
      {open ? (
        <div data-testid="allocate-dialog" className="flex max-h-[calc(100dvh-1.5rem)] flex-col overflow-hidden rounded-2xl border border-line bg-panel">
          <DialogHead kicker="Signed allocation" title="Allocate a payment" titleId="alloc-title" onClose={onClose}>
            Your signature says which invoice this transfer paid. That is the signer's word,{" "}
            <span className="whitespace-nowrap">
              not chain fact. <EvidenceChip kind="SIGNER" quiet className="ml-1.5 align-middle" />
            </span>
          </DialogHead>

          <div className="grid grid-cols-1 gap-6 overflow-y-auto px-5 py-6 sm:px-7">
            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
              <fieldset className="grid grid-cols-1 min-w-0 content-start gap-2.5">
                <legend className={`${MICRO} mb-2.5`}>Invoice</legend>
                {view.invoices.map((i) => (
                  <Choice key={i.invoiceKey} name="alloc-inv" value={i.invoiceKey} checked={i.invoiceKey === invoiceKey} onChange={() => setInvoiceKey(i.invoiceKey)} testId={`pick-${i.endToEndId}`}>
                    <span className="pr-6 text-[16px] leading-tight font-semibold tracking-[-0.02em] text-bone">{i.endToEndId}</span>
                    <span className="truncate text-[12.5px] text-muted">{i.creditorName}</span>
                    <span className="mt-1 flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[13px] text-muted">
                        <span className="num text-bone">{formatQusdc(i.remaining)}</span> still owed
                      </span>
                      <StatusChip status={i.status} evidence={invoiceEvidenceLabel(i)} compact />
                    </span>
                  </Choice>
                ))}
              </fieldset>

              <fieldset className="grid grid-cols-1 min-w-0 content-start gap-2.5">
                <legend className={`${MICRO} mb-2.5`}>Transfer</legend>
                {view.events.length === 0 ? <p className="rounded-xl border border-dashed border-line p-3.5 text-[13.5px] text-muted">No transfers on this ledger yet.</p> : null}
                {view.events.map((e) => (
                  <Choice key={e.eventKey} name="alloc-ev" value={e.eventKey} checked={e.eventKey === eventKey} onChange={() => setEventKey(e.eventKey)}>
                    <code translate="no" className="pr-6 font-mono text-[14px] leading-tight text-bone">
                      {shortHex(e.txHash, 6, 4)}
                    </code>
                    <span className="num text-[12.5px] text-muted">block {e.blockNumber.toLocaleString("en-US")}</span>
                    <span className="mt-1 flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[13px] text-muted">
                        <span className="num text-bone">{formatQusdc(e.remaining)}</span> unassigned of <span className="num">{formatQusdc(e.value)}</span>
                      </span>
                      <span className="font-mono text-[9.5px] tracking-[0.1em] text-bone/80 uppercase">{eventStatusInfo(e).label}</span>
                    </span>
                  </Choice>
                ))}
              </fieldset>
            </div>

            <div className="grid grid-cols-1 gap-4 rounded-xl border border-line bg-ink p-4 sm:p-5">
              <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
                <div className="grid grid-cols-1 gap-2">
                  <label htmlFor="alloc-amount" className={MICRO}>
                    Amount · what if
                  </label>
                  <div className="flex items-baseline gap-2">
                    <input
                      id="alloc-amount"
                      name="amount"
                      inputMode="decimal"
                      autoComplete="off"
                      spellCheck={false}
                      value={amountText}
                      onChange={(e) => setAmountText(e.target.value)}
                      aria-describedby="precheck"
                      aria-invalid={pre.phase === "bad"}
                      className="num w-[9.5rem] rounded-lg border border-dim bg-transparent px-2.5 py-1 text-[2rem] leading-tight font-medium tracking-[-0.03em] text-bone transition-colors hover:border-bone/60 aria-invalid:border-bad motion-reduce:transition-none"
                    />
                    <span className="font-mono text-[11px] tracking-[0.1em] text-muted">QUSDC</span>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {inv ? (
                    <button type="button" className={`${SECONDARY_SM} normal-case! tracking-[0.02em]!`} onClick={() => setUnits(inv.remaining)}>
                      Invoice remaining <span className="num">{formatQusdc(inv.remaining)}</span>
                    </button>
                  ) : null}
                  {ev ? (
                    <button type="button" className={`${SECONDARY_SM} normal-case! tracking-[0.02em]!`} onClick={() => setUnits(ev.remaining)}>
                      Transfer remaining <span className="num">{formatQusdc(ev.remaining)}</span>
                    </button>
                  ) : null}
                </div>
              </div>
              <input
                type="range"
                className="slider"
                aria-label="Amount, as a slider"
                min={0}
                max={Number(maxUnits)}
                step={10000}
                value={Number(sliderValue)}
                onChange={(e) => setUnits(BigInt(e.target.value))}
                style={{ "--fill": `${ratio(sliderValue, maxUnits) * 100}%`, "--slider-ink": pre.phase === "bad" ? "var(--ev-bad)" : "var(--ev-signer)" } as CSSProperties}
              />
              {inv && ev ? (
                <div className="grid grid-cols-1 gap-2.5">
                  <WhatIf label={inv.endToEndId} before={BigInt(inv.allocated)} add={parsed.ok ? parsed.units : 0n} whole={BigInt(inv.amount)} />
                  <WhatIf label="Transfer" before={BigInt(ev.allocated)} add={parsed.ok ? parsed.units : 0n} whole={BigInt(ev.value)} />
                </div>
              ) : null}

              {/* What the rules say about this amount, before anything is signed. It grows with its words. */}
              <div
                id="precheck"
                role="status"
                aria-live="polite"
                data-testid="precheck"
                data-phase={pre.phase}
                className="flex min-h-[3.25rem] items-start gap-3 rounded-lg border border-line bg-panel p-3 text-[14px] leading-relaxed data-[phase=bad]:border-bad/45 data-[phase=bad]:bg-bad/[0.07] data-[phase=ok]:border-signer/40 data-[phase=ok]:bg-signer/[0.06]"
              >
                {pre.phase === "idle" ? <p className="text-muted">Pick an invoice, a transfer and an amount.</p> : null}
                {pre.phase === "ok" ? (
                  <>
                    <Icon name="check" size={16} className="mt-[3px] text-signer" />
                    <p className="min-w-0 text-bone">{pre.plain}</p>
                  </>
                ) : null}
                {pre.phase === "dup" ? (
                  <>
                    <Icon name="dash" size={16} className="mt-[3px] text-muted" />
                    <p className="min-w-0 text-bone">{pre.plain}</p>
                  </>
                ) : null}
                {pre.phase === "bad" ? (
                  <>
                    <Icon name="cross" size={16} className="mt-[3px] text-bad" />
                    <p className="min-w-0 text-bone wrap-anywhere">
                      {pre.plain} {pre.code ? <CodePill>{pre.code}</CodePill> : null}
                    </p>
                  </>
                ) : null}
              </div>
            </div>

            {live ? (
              <div className="grid grid-cols-1 gap-2.5">
                <p className={MICRO}>Sign with</p>
                <div data-testid="alloc-wallet" data-state={live.account ? "ready" : "none"} className="flex items-start gap-2.5 rounded-xl border border-line bg-raised p-3.5 text-[13.5px] leading-relaxed text-bone">
                  <Icon name={live.account ? "check" : "wallet"} size={15} className={`mt-[3px] ${live.account ? "text-chain" : "text-muted"}`} />
                  {live.account ? (
                    <p>
                      Your connected wallet,{" "}
                      <code translate="no" className="font-mono text-[12.5px]">
                        {shortHex(live.account, 6, 4)}
                      </code>
                      . A typed-data signature for QIE mainnet (chain 1990): no transaction, no gas. It counts only if this wallet is one of the ledger's signers.
                    </p>
                  ) : (
                    <p>No wallet is connected. Connect the signer's wallet to sign.</p>
                  )}
                </div>
              </div>
            ) : (
            <fieldset className="grid grid-cols-1 gap-2.5">
                <legend className={`${MICRO} mb-2.5`}>Sign with</legend>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {fixture ? (
                    <Choice name="alloc-signer" value="demo" checked={signerKind === "demo"} onChange={() => setSignerKind("demo")}>
                      <span className="pr-6 text-[14.5px] font-medium text-bone">{DEMO_SIGNER_LABEL.replace(" — ", ": ")}</span>
                      <span className="text-[12.5px] leading-relaxed text-muted">A public test key, authorized on this fixture ledger only. It never holds value.</span>
                    </Choice>
                  ) : null}
                  <Choice name="alloc-signer" value="injected" checked={signerKind === "injected"} onChange={() => setSignerKind("injected")}>
                    <span className="pr-6 text-[14.5px] font-medium text-bone">Your wallet</span>
                    <span className="text-[12.5px] leading-relaxed text-muted">A typed-data signature for QIE mainnet (chain 1990). No transaction, no gas.</span>
                  </Choice>
                </div>
                {signerKind === "injected" ? (
                  <div role="status" aria-live="polite" data-testid="alloc-wallet" data-state={wallet.state} className="grid grid-cols-1 gap-2 rounded-xl border border-line bg-raised p-3.5 text-[13.5px] leading-relaxed">
                    {wallet.state === "none" ? (
                      <p className="flex items-start gap-2.5 text-bone">
                        <Icon name="wallet" size={15} className="mt-[3px] text-muted" />
                        No wallet found in this browser. {fixture ? "Use the demo signer." : "Install a wallet that supports QIE."}
                      </p>
                    ) : null}
                    {wallet.state === "disconnected" ? (
                      <p className="flex flex-wrap items-center gap-x-3 gap-y-2 text-bone">
                        <Icon name="wallet" size={15} className="text-muted" />
                        Wallet not connected.
                        <button type="button" className={SECONDARY_SM} onClick={() => void connect()}>
                          Connect wallet
                        </button>
                      </p>
                    ) : null}
                    {wallet.state === "wrong-network" ? (
                      <p className="flex flex-wrap items-center gap-x-3 gap-y-2 text-bone">
                        <Icon name="alert" size={15} className="text-hint" />
                        Wrong network: your wallet is on chain {wallet.chainId}, not QIE (1990).
                        <button type="button" className={SECONDARY_SM} onClick={() => void switchNet()}>
                          Switch to QIE Mainnet
                        </button>
                      </p>
                    ) : null}
                    {wallet.state === "ready" ? (
                      <p className="flex items-center gap-2.5 text-bone">
                        <Icon name="check" size={15} className="text-chain" />
                        Connected as{" "}
                        <code translate="no" className="font-mono text-[12.5px]">
                          {shortHex(wallet.address, 6, 4)}
                        </code>{" "}
                        on QIE Mainnet.
                      </p>
                    ) : null}
                    {walletMsg ? <p className="text-bad">{walletMsg}</p> : null}
                    {fixture ? <p className="text-muted">This ledger is a local fixture: only the demo signer is authorized, so a real wallet's signature is refused.</p> : null}
                  </div>
                ) : null}
              </fieldset>
  
            )}

            {signError ? (
              <div role="alert" data-testid="sign-error" className="flex items-start gap-3 rounded-xl border border-bad/45 bg-bad/[0.07] p-3.5 text-[14px] leading-relaxed">
                <Icon name="alert" size={16} className="mt-[3px] text-bad" />
                <p className="min-w-0 text-bone wrap-anywhere">
                  {signError.plain} {signError.code ? <CodePill>{signError.code}</CodePill> : null}
                </p>
              </div>
            ) : null}
          </div>

          <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-4 sm:px-7">
            <p className="text-[12.5px] text-muted max-sm:hidden">Nothing is recorded until the signature is checked.</p>
            <div className="ml-auto flex gap-2">
              <button type="button" className={SECONDARY} onClick={onClose}>
                Cancel
              </button>
              <button type="button" className={PRIMARY} disabled={!canSign} onClick={() => void sign()} data-testid="sign-allocate">
                <Icon name="pen" size={14} />
                {signLabel}
              </button>
            </div>
          </footer>
        </div>
      ) : null}
    </dialog>
  );
}
