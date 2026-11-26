import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { LedgerView } from "@remitweft/core";
import type { AllocateResult, Session, SessionInfo } from "../engine";
import { formatQusdc, parseQusdc, ratio, shortHex } from "../lib/format";
import { eventStatusInfo, invoiceStatusInfo } from "../lib/status";
import { DEMO_SIGNER_LABEL, ensureQieChain, getInjectedProvider, injectedSigner, plainWalletError, probeWallet, demoSigner, type AllocationSigner, type WalletState } from "../wallet/signer";
import type { AllocatePreset } from "../state/useWeave";
import { Icon, LabelChip, useDialog } from "./ui";

interface Props {
  open: boolean;
  session: Session | null;
  view: LedgerView;
  info: SessionInfo;
  preset: AllocatePreset;
  onClose(): void;
  onCommit(signer: AllocationSigner, invoiceKey: string, eventKey: string, amount: string): Promise<AllocateResult>;
}

type Pre = { phase: "idle" } | { phase: "ok"; plain: string } | { phase: "dup"; plain: string } | { phase: "bad"; plain: string; code?: string };

function Bar({ label, before, add, whole }: { label: string; before: bigint; add: bigint; whole: bigint }) {
  const over = before + add > whole;
  const b = ratio(before, whole);
  const t = ratio(before + add > whole ? whole : before + add, whole);
  return (
    <div className="whatif-row">
      <span className="whatif-label">{label}</span>
      <span className={`whatif-bar${over ? " is-over" : ""}`} aria-hidden="true" style={{ "--b": b, "--w": Math.max(0, t - b) } as CSSProperties}>
        <i className="whatif-before" />
        <i className="whatif-add" />
      </span>
      <span className="whatif-num num">
        {formatQusdc(before)} <span aria-hidden="true">→</span> <b>{formatQusdc(before + add)}</b> <span className="faint">of {formatQusdc(whole)}</span>
      </span>
    </div>
  );
}

export function AllocateDialog({ open, session, view, info, preset, onClose, onCommit }: Props) {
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

  // initialise from the preset each time the dialog opens
  useEffect(() => {
    if (!open) return;
    const inv = view.invoices.find((i) => i.invoiceKey === preset.invoiceKey) ?? view.invoices.find((i) => i.status === "unresolved") ?? view.invoices[0];
    const ev = view.events.find((e) => e.eventKey === preset.eventKey) ?? view.events.find((e) => inv && inv.candidateEvents.includes(e.eventKey)) ?? view.events[0];
    setInvoiceKey(inv?.invoiceKey ?? "");
    setEventKey(ev?.eventKey ?? "");
    if (preset.amount) setAmountText(formatQusdc(preset.amount, { group: false }));
    else if (inv && ev) {
      const a = BigInt(inv.remaining), b = BigInt(ev.remaining);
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

  // live pre-check, before anyone signs anything
  useEffect(() => {
    if (!open || !session || !inv || !ev) return setPre({ phase: "idle" });
    if (!parsed.ok) return setPre({ phase: "bad", plain: parsed.error });
    const my = ++seq.current;
    void session.tryAllocate(inv.invoiceKey, ev.eventKey, parsed.units.toString()).then((r) => {
      if (my !== seq.current) return;
      if (!r.ok) setPre({ phase: "bad", plain: r.plain, code: r.code });
      else if (r.note === "duplicate_ignored") setPre({ phase: "dup", plain: r.plain ?? "Already recorded. Signing it again changes nothing." });
      else {
        const after = r.view.invoices.find((i) => i.invoiceKey === inv.invoiceKey);
        setPre({ phase: "ok", plain: after?.status === "settled" ? `${inv.endToEndId} would be settled by this signature.` : `${inv.endToEndId} would be partly paid: ${formatQusdc(after?.remaining ?? "0")} still owed.` });
      }
    });
  }, [open, session, inv?.invoiceKey, ev?.eventKey, amountText]); // eslint-disable-line react-hooks/exhaustive-deps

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
    const signer = signerKind === "demo" ? demoSigner() : injected;
    const r = await onCommit(signer, inv.invoiceKey, ev.eventKey, parsed.units.toString());
    setBusy(false);
    if (r.ok) onClose();
    else setSignError({ plain: r.plain, code: r.code });
  };

  const maxUnits = inv && ev ? (BigInt(inv.amount) > BigInt(ev.value) ? BigInt(inv.amount) : BigInt(ev.value)) : 0n;
  const canSign = pre.phase === "ok" && !busy && (signerKind === "demo" || wallet.state === "ready");
  const signLabel = pre.phase === "dup" ? "Nothing to sign" : busy ? "Waiting for the signature…" : "Sign and allocate";

  return (
    <dialog ref={ref} className="modal" aria-labelledby="alloc-title">
      {open && (
        <div className="modal-in">
          <header className="modal-head">
            <div>
              <h2 id="alloc-title">Allocate a payment</h2>
              <p>Your signature says which invoice this transfer paid. That is the signer's word <LabelChip kind="SIGNER" quiet />, not chain fact.</p>
            </div>
            <button type="button" className="icon-btn icon-btn-lg" onClick={onClose} aria-label="Close"><Icon name="cross" size={18} /></button>
          </header>

          <div className="modal-body">
            <fieldset className="pick">
              <legend>Invoice</legend>
              <div className="pick-grid">
                {view.invoices.map((i) => (
                  <label key={i.invoiceKey} className="opt">
                    <input type="radio" name="alloc-inv" value={i.invoiceKey} checked={i.invoiceKey === invoiceKey} onChange={() => setInvoiceKey(i.invoiceKey)} />
                    <span className="opt-card">
                      <b>{i.endToEndId}</b>
                      <span className="opt-sub">{i.creditorName}</span>
                      <span className="opt-num num">{formatQusdc(i.remaining)} <span className="faint">still owed</span></span>
                      <span className={`opt-status status-${invoiceStatusInfo(i.status).tone}`}>{invoiceStatusInfo(i.status).label}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>

            <fieldset className="pick">
              <legend>Transfer</legend>
              <div className="pick-grid">
                {view.events.map((e) => (
                  <label key={e.eventKey} className="opt">
                    <input type="radio" name="alloc-ev" value={e.eventKey} checked={e.eventKey === eventKey} onChange={() => setEventKey(e.eventKey)} />
                    <span className="opt-card">
                      <b className="mono">{shortHex(e.txHash, 6, 4)}</b>
                      <span className="opt-sub">block {e.blockNumber.toLocaleString()}</span>
                      <span className="opt-num num">{formatQusdc(e.remaining)} <span className="faint">unassigned of {formatQusdc(e.value)}</span></span>
                      <span className="opt-status">{eventStatusInfo(e).label}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>

            <div className="amount">
              <label htmlFor="alloc-amount">Amount (QUSDC)</label>
              <div className="amount-row">
                <input id="alloc-amount" name="amount" className="amount-input num" inputMode="decimal" autoComplete="off" spellCheck={false} value={amountText} onChange={(e) => setAmountText(e.target.value)} aria-describedby="precheck" />
                <input
                  type="range"
                  aria-label="Amount slider"
                  min={0}
                  max={Number(maxUnits)}
                  step={10000}
                  value={parsed.ok ? Math.min(Number(parsed.units), Number(maxUnits)) : 0}
                  onChange={(e) => setAmountText(formatQusdc(BigInt(e.target.value), { group: false }))}
                />
              </div>
              <div className="quick">
                {inv && <button type="button" className="chip-btn" onClick={() => setAmountText(formatQusdc(inv.remaining, { group: false }))}>Invoice remaining {formatQusdc(inv.remaining)}</button>}
                {ev && <button type="button" className="chip-btn" onClick={() => setAmountText(formatQusdc(ev.remaining, { group: false }))}>Transfer remaining {formatQusdc(ev.remaining)}</button>}
              </div>
            </div>

            {inv && ev && (
              <div className="whatif" aria-hidden={!parsed.ok}>
                <Bar label={inv.endToEndId} before={BigInt(inv.allocated)} add={parsed.ok ? parsed.units : 0n} whole={BigInt(inv.amount)} />
                <Bar label="Transfer" before={BigInt(ev.allocated)} add={parsed.ok ? parsed.units : 0n} whole={BigInt(ev.value)} />
              </div>
            )}

            <div id="precheck" className={`precheck precheck-${pre.phase}`} role="status" aria-live="polite">
              {pre.phase === "ok" && <><Icon name="check" size={18} /><p>{pre.plain}</p></>}
              {pre.phase === "dup" && <><Icon name="dash" size={18} /><p>{pre.plain}</p></>}
              {pre.phase === "bad" && (
                <>
                  <Icon name="cross" size={18} />
                  <p>{pre.plain}{pre.code && <code className="code-pill">{pre.code}</code>}</p>
                </>
              )}
              {pre.phase === "idle" && <p className="faint">Pick an invoice, a transfer and an amount.</p>}
            </div>

            <fieldset className="pick signer-pick">
              <legend>Sign with</legend>
              {fixture && (
                <label className="opt opt-wide">
                  <input type="radio" name="alloc-signer" checked={signerKind === "demo"} onChange={() => setSignerKind("demo")} />
                  <span className="opt-card">
                    <b>{DEMO_SIGNER_LABEL}</b>
                    <span className="opt-sub">Public test key, authorized on this fixture ledger only. Never holds value.</span>
                  </span>
                </label>
              )}
              <label className="opt opt-wide">
                <input type="radio" name="alloc-signer" checked={signerKind === "injected"} onChange={() => setSignerKind("injected")} />
                <span className="opt-card">
                  <b>Your wallet</b>
                  <span className="opt-sub">EIP-712 typed-data signature on QIE mainnet (chain 1990). No transaction, no gas.</span>
                </span>
              </label>
              {signerKind === "injected" && (
                <div className={`wallet-state wallet-${wallet.state}`} role="status" aria-live="polite">
                  {wallet.state === "none" && <p><Icon name="wallet" size={16} /> No wallet found in this browser. {fixture ? "Use the demo signer." : "Install a wallet that supports QIE."}</p>}
                  {wallet.state === "disconnected" && (
                    <p>
                      <Icon name="wallet" size={16} /> Wallet not connected.{" "}
                      <button type="button" className="btn btn-small" onClick={() => void connect()}>Connect wallet</button>
                    </p>
                  )}
                  {wallet.state === "wrong-network" && (
                    <p>
                      <Icon name="alert" size={16} /> Wrong network: your wallet is on chain {wallet.chainId}, not QIE (1990).{" "}
                      <button type="button" className="btn btn-small" onClick={() => void switchNet()}>Switch to QIE Mainnet</button>
                    </p>
                  )}
                  {wallet.state === "ready" && <p><Icon name="check" size={16} /> Connected as <code className="mono">{shortHex(wallet.address, 6, 4)}</code> on QIE Mainnet.</p>}
                  {walletMsg && <p className="wallet-msg">{walletMsg}</p>}
                  {fixture && <p className="faint">This ledger is a local fixture: only the demo signer is authorized, so a real wallet will be refused.</p>}
                </div>
              )}
            </fieldset>

            {signError && (
              <div className="callout callout-reject" role="alert">
                <Icon name="alert" size={18} />
                <p>{signError.plain}{signError.code && <code className="code-pill">{signError.code}</code>}</p>
              </div>
            )}
          </div>

          <footer className="modal-foot">
            <button type="button" className="btn" onClick={onClose}>Cancel</button>
            <button type="button" className="btn btn-primary" disabled={!canSign} onClick={() => void sign()}>
              <Icon name="pen" size={15} /> {signLabel}
            </button>
          </footer>
        </div>
      )}
    </dialog>
  );
}
