import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import type { InvoiceView } from "@remitweft/core";
import { checksum, formatQusdc, parseQusdc } from "../../lib/format";
import { invoiceEvidenceLabel } from "../../lib/status";
import type { BindQuote, Gate, PayQuote, WorkspaceActions } from "../../workspace/api";
import { Amount, CodePill, DialogHead, EvidenceChip, Hash, Icon, MICRO, Notice, PRIMARY, SECONDARY, StatusChip, useDialog } from "../ui";

/** One of two ways to pay, as a card: the whole card is the radio. */
function Way({ checked, onChange, title, children, chip }: { checked: boolean; onChange(): void; title: string; children: ReactNode; chip: ReactNode }) {
  return (
    <label className="relative block min-w-0 cursor-pointer">
      <input type="radio" name="pay-way" checked={checked} onChange={onChange} className="peer sr-only" />
      <span className="grid h-full grid-cols-1 content-start gap-2 rounded-xl border border-line bg-ink p-4 transition-colors peer-checked:border-bone/70 peer-checked:bg-raised peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-bone hover:border-bone/35 motion-reduce:transition-none">
        <span className="pr-6">{chip}</span>
        <span className="text-[15px] leading-snug font-medium text-bone">{title}</span>
        <span className="text-[13px] leading-relaxed text-muted">{children}</span>
      </span>
      <span aria-hidden="true" className="absolute top-4 right-4 grid size-4 grid-cols-1 place-items-center rounded-full border border-dim text-ink peer-checked:border-bone peer-checked:bg-bone [&>svg]:opacity-0 peer-checked:[&>svg]:opacity-100">
        <Icon name="check" size={10} />
      </span>
    </label>
  );
}

/** The sentences of a confirm sheet, as the workspace wrote them, one to a line. */
function Lines({ lines }: { lines: readonly string[] }) {
  return (
    <ul className="grid grid-cols-1 gap-2">
      {lines.map((line) => (
        <li key={line} className="flex gap-2.5 text-[14px] leading-relaxed text-bone">
          <span aria-hidden="true" className="mt-[0.62em] size-1 shrink-0 rounded-full bg-bone/60" />
          <span className="min-w-0 wrap-anywhere">{line}</span>
        </li>
      ))}
    </ul>
  );
}

function Row({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div className="grid min-h-11 grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-x-4 border-t border-line py-2 first:border-t-0">
      <dt className={MICRO}>{k}</dt>
      <dd className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[14px] text-bone">{children}</dd>
    </div>
  );
}

/**
 * Pay an invoice from the connected wallet. First the choice: with the invoice's reference in the
 * payment (the chain alone then settles it) or plain (it will need a signature). Then the confirm
 * sheet, in the workspace's own sentences, which says that it moves REAL QUSDC on QIE mainnet.
 * Nothing is sent until "Send" is pressed there, and the wallet asks again.
 */
export function PayDialog({
  open,
  invoice,
  gate,
  actions,
  onClose,
}: {
  open: boolean;
  invoice: InvoiceView | null;
  gate: Gate;
  actions: Pick<WorkspaceActions, "quotePay" | "payWithReference" | "payPlain">;
  onClose(): void;
}) {
  const ref = useDialog(open, onClose);
  const [withReference, setWithReference] = useState(true);
  const [amountText, setAmountText] = useState("");
  const [quote, setQuote] = useState<PayQuote | null>(null);
  const [error, setError] = useState<{ plain: string; code?: string } | null>(null);

  useEffect(() => {
    if (!open || !invoice) return;
    setWithReference(true);
    setAmountText(formatQusdc(invoice.remaining, { group: false }));
    setQuote(null);
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, invoice?.invoiceKey]);

  const parsed = parseQusdc(amountText);
  const review = () => {
    if (!invoice) return;
    if (!parsed.ok) return setError({ plain: parsed.error });
    if (parsed.units <= 0n) return setError({ plain: "The amount must be above zero." });
    const r = actions.quotePay(invoice.invoiceKey, { withReference, amount: parsed.units.toString() });
    if (!r.ok) return setError({ plain: r.plain, code: r.code });
    setError(null);
    setQuote(r.quote);
  };
  const send = () => {
    if (!invoice || !quote) return;
    // The wallet asks next, and the page's operation panel takes it from there.
    void (quote.withReference ? actions.payWithReference(invoice.invoiceKey, { confirmed: true, amount: quote.amount }) : actions.payPlain(invoice.invoiceKey, quote.amount, { confirmed: true }));
    onClose();
  };

  return (
    <dialog ref={ref} className="window" aria-labelledby="pay-title" style={{ "--window-w": "40rem" } as CSSProperties}>
      {open && invoice ? (
        <div data-testid="pay-dialog" data-step={quote ? "confirm" : "choose"} className="flex max-h-[calc(100dvh-1.5rem)] flex-col overflow-hidden rounded-2xl border border-line bg-panel">
          <DialogHead kicker={quote ? "Confirm the payment" : "Pay an invoice"} title={quote ? `Send ${quote.amountText} QUSDC` : invoice.endToEndId} titleId="pay-title" onClose={onClose}>
            {quote ? "Read it once more. Your wallet will ask you to approve it, and it costs a little QIE for gas." : `${invoice.creditorName} is owed ${formatQusdc(invoice.remaining)} QUSDC on this invoice.`}
          </DialogHead>

          {quote ? (
            <div className="grid grid-cols-1 gap-5 overflow-y-auto px-5 py-6 sm:px-7">
              <div data-testid="real-funds" className="grid grid-cols-1 gap-3 rounded-xl border border-hint/55 bg-hint/[0.07] p-4">
                <p className="flex items-center gap-2 font-mono text-[10.5px] tracking-[0.14em] text-hint uppercase">
                  <Icon name="alert" size={14} />
                  Real QUSDC · QIE mainnet · cannot be undone
                </p>
                <Lines lines={quote.lines} />
              </div>
              <dl>
                <Row k="Amount">
                  <span className="text-[17px] font-medium tracking-[-0.02em]">
                    <Amount units={quote.amount} />
                  </span>
                </Row>
                <Row k="To">
                  <span>{invoice.creditorName}</span>
                  <Hash value={checksum(quote.to)} label="the supplier's wallet" />
                </Row>
                <Row k="From">
                  <Hash value={checksum(quote.from)} label="your wallet" />
                </Row>
                <Row k="For">
                  <span>{quote.invoice}</span>
                  {quote.withReference ? <EvidenceChip kind="CHAIN" quiet /> : <span className="font-mono text-[10px] tracking-[0.12em] text-hint uppercase">No reference</span>}
                </Row>
                {quote.reference ? (
                  <Row k="Reference">
                    <Hash value={quote.reference} label="the reference" head={10} tail={8} />
                  </Row>
                ) : null}
              </dl>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-6 overflow-y-auto px-5 py-6 sm:px-7">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-raised p-4">
                <span className="grid grid-cols-1 gap-1">
                  <span className="text-[13px] text-muted">{invoice.creditorName}</span>
                  <span className="text-xl leading-tight font-medium tracking-[-0.02em] text-bone">
                    <Amount units={invoice.remaining} />
                  </span>
                </span>
                <StatusChip status={invoice.status} evidence={invoiceEvidenceLabel(invoice)} />
              </div>
              <fieldset className="grid grid-cols-1 gap-2.5">
                <legend className={`${MICRO} mb-2.5`}>How the payment says what it is for</legend>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <Way checked={withReference} onChange={() => setWithReference(true)} title="With its reference" chip={<EvidenceChip kind="CHAIN" quiet />}>
                    The payment carries this invoice's own id in its calldata. The ledger settles it from the chain alone, with no signature.
                  </Way>
                  <Way checked={!withReference} onChange={() => setWithReference(false)} title="A plain transfer" chip={<span className="font-mono text-[10px] tracking-[0.12em] text-hint uppercase">Hint, until signed</span>}>
                    Nothing in it names the invoice. It shows as a hint, and settles nothing until a signer says what it paid.
                  </Way>
                </div>
              </fieldset>
              <div className="grid grid-cols-1 gap-2">
                <label htmlFor="pay-amount" className={MICRO}>
                  Amount
                </label>
                <div className="flex items-baseline gap-2">
                  <input
                    id="pay-amount"
                    inputMode="decimal"
                    autoComplete="off"
                    spellCheck={false}
                    value={amountText}
                    onChange={(e) => setAmountText(e.target.value)}
                    aria-invalid={!parsed.ok}
                    className="num w-[9.5rem] rounded-lg border border-dim bg-transparent px-2.5 py-1 text-[1.75rem] leading-tight font-medium tracking-[-0.03em] text-bone transition-colors hover:border-bone/60 aria-invalid:border-bad motion-reduce:transition-none"
                  />
                  <span className="font-mono text-[11px] tracking-[0.1em] text-muted">QUSDC</span>
                </div>
                <p className="text-[13px] text-muted">Less than the whole is a part payment: the invoice stays partly owed.</p>
              </div>
              {!gate.ok ? (
                <Notice tone="hint" icon="alert">
                  {gate.plain} <CodePill tone="plain">{gate.code}</CodePill>
                </Notice>
              ) : null}
              {error ? (
                <div role="alert">
                  <Notice tone="bad" icon="alert">
                    {error.plain} {error.code ? <CodePill>{error.code}</CodePill> : null}
                  </Notice>
                </div>
              ) : null}
            </div>
          )}

          <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-4 sm:px-7">
            <p className="text-[12.5px] text-muted max-sm:hidden">{quote ? "Nothing has been sent yet." : "Nothing is sent by reviewing."}</p>
            <div className="ml-auto flex gap-2">
              <button type="button" className={SECONDARY} onClick={quote ? () => setQuote(null) : onClose}>
                {quote ? "Back" : "Cancel"}
              </button>
              {quote ? (
                <button type="button" className={PRIMARY} onClick={send} data-testid="pay-send">
                  <Icon name="wallet" size={14} />
                  Send {quote.amountText} QUSDC
                </button>
              ) : (
                <button type="button" className={PRIMARY} disabled={!gate.ok} onClick={review} data-testid="pay-review">
                  Review the payment
                </button>
              )}
            </div>
          </footer>
        </div>
      ) : null}
    </dialog>
  );
}

/**
 * Bind the connected wallet to this ledger as its paying wallet. The sheet is the workspace's own
 * sentences, and says what cannot be said softly: it is PERMANENT, and this wallet will serve only
 * this ledger. The button is closed until the person has ticked that they understand.
 */
export function BindDialog({ open, actions, onClose }: { open: boolean; actions: Pick<WorkspaceActions, "quoteBindPayer" | "bindPayer">; onClose(): void }) {
  const ref = useDialog(open, onClose);
  const [quote, setQuote] = useState<BindQuote | null>(null);
  const [error, setError] = useState<{ plain: string; code: string } | null>(null);
  const [understood, setUnderstood] = useState(false);

  useEffect(() => {
    if (!open) return;
    setUnderstood(false);
    const r = actions.quoteBindPayer();
    if (r.ok) {
      setQuote(r.quote);
      setError(null);
    } else {
      setQuote(null);
      setError({ plain: r.plain, code: r.code });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const bind = () => {
    void actions.bindPayer({ confirmed: true });
    onClose();
  };

  return (
    <dialog ref={ref} className="window" aria-labelledby="bind-title" style={{ "--window-w": "38rem" } as CSSProperties}>
      {open ? (
        <div data-testid="bind-dialog" className="flex max-h-[calc(100dvh-1.5rem)] flex-col overflow-hidden rounded-2xl border border-line bg-panel">
          <DialogHead kicker="Paying wallet" title="Bind this wallet to the ledger" titleId="bind-title" onClose={onClose}>
            A wallet's payments count for a ledger only once the wallet itself has said, on chain, that it serves that ledger.
          </DialogHead>
          <div className="grid grid-cols-1 gap-5 overflow-y-auto px-5 py-6 sm:px-7">
            {error ? (
              <div role="alert">
                <Notice tone="bad" icon="alert">
                  {error.plain} <CodePill>{error.code}</CodePill>
                </Notice>
              </div>
            ) : null}
            {quote ? (
              <>
                <div data-testid="permanent" className="grid grid-cols-1 gap-3 rounded-xl border border-hint/55 bg-hint/[0.07] p-4">
                  <p className="flex items-center gap-2 font-mono text-[10.5px] tracking-[0.14em] text-hint uppercase">
                    <Icon name="alert" size={14} />
                    Permanent · one ledger, for good
                  </p>
                  <Lines lines={quote.lines} />
                </div>
                <dl>
                  <Row k="Wallet">
                    <Hash value={checksum(quote.account)} label="the wallet" />
                  </Row>
                  <Row k="Ledger">
                    <Hash value={quote.ledgerId} label="the ledger id" head={10} tail={8} />
                  </Row>
                  <Row k="Registry">
                    <Hash value={checksum(quote.contract)} label="the ReportAnchor contract" />
                  </Row>
                </dl>
                <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-line bg-ink p-4 has-[:checked]:border-bone/60 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-bone">
                  <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} data-testid="bind-understood" className="mt-[3px] size-4 shrink-0 accent-[var(--color-bone)]" />
                  <span className="text-[14px] leading-relaxed text-bone">I understand that this cannot be undone, and that this wallet will serve only this ledger from now on.</span>
                </label>
              </>
            ) : null}
          </div>
          <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-4 sm:px-7">
            <p className="text-[12.5px] text-muted max-sm:hidden">It costs a little QIE for gas, and no QUSDC.</p>
            <div className="ml-auto flex gap-2">
              <button type="button" className={SECONDARY} onClick={onClose}>
                Cancel
              </button>
              <button type="button" className={PRIMARY} disabled={!quote || !understood} onClick={bind} data-testid="bind-confirm">
                Bind, permanently
              </button>
            </div>
          </footer>
        </div>
      ) : null}
    </dialog>
  );
}
