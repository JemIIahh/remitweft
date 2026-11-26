import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { InvoiceView } from "@remitweft/core";
import { checksum, formatQusdc, parseQusdc, shortHex } from "../../lib/format";
import { invoiceEvidenceLabel } from "../../lib/status";
import type { AnchorQuote, AnchorTrust, BindQuote, Gate, PayQuote, WorkspaceActions } from "../../workspace/api";
import { TrustChip } from "../TrustChip";
import { Amount, CodePill, DialogHead, EvidenceChip, FIELD, Hash, INNER, Icon, MICRO, Notice, PRIMARY, SECONDARY, SECONDARY_SM, SHEET_BODY, SHEET_FOOT, SHEET_WINDOW, StatusChip, useDialog } from "../ui";
import { sameAccount, useConfirmSheet, walletKey, type Refusal, type SheetWallet } from "./useSheet";

// The pay, bind and anchor sheets: markup only. What a sheet does (its quote, kept true to the
// wallet; the tick; the confirmation that hands the quote back; a stale refusal answered on the
// sheet) is `useConfirmSheet` in ./useSheet.ts.

/** A notice that arrives on a sheet the person may have scrolled down: it is brought into view when it appears, and when what it says changes. */
function useReveal(said: string) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // to the middle of the sheet: what is said next (the reason, the new quote) is then in view under it
    ref.current?.scrollIntoView({ block: "center" });
  }, [said]);
  return ref;
}

/** The account that will sign, as the wallet reports it at this moment. Never the one a quote remembered. */
function SignsAs({ wallet, quoted, doubted = false }: { wallet: SheetWallet; quoted: string | null; doubted?: boolean }) {
  const differs = wallet.account !== null && quoted !== null && !sameAccount(wallet.account, quoted);
  return (
    <div data-testid="signs-as" data-account={wallet.account ?? ""} data-doubted={doubted} className={`flex min-h-14 flex-wrap items-center gap-x-4 gap-y-2 rounded-2xl border bg-black/30 px-6 py-3 ${doubted || differs || !wallet.account || !wallet.chainOk ? "border-hint/60" : "border-white/[0.06]"}`}>
      <span className={MICRO}>{wallet.reading ? "Reading your wallet" : doubted ? "This page last read your wallet as" : "Your wallet signs as"}</span>
      {wallet.reading ? <span className="skeleton block h-4 w-36 rounded" aria-hidden="true" /> : wallet.account ? <Hash value={checksum(wallet.account)} label="the account that will sign" head={8} tail={6} /> : <span className="text-sm text-hint">No account connected</span>}
      {/* after a stale refusal the wallet has said otherwise, and until the page reads it again "right now" would be a guess */}
      <span className={`ml-auto text-xs font-medium ${doubted ? "text-hint" : "text-muted"}`}>{wallet.reading ? "" : doubted ? "it has moved since" : wallet.account && !wallet.chainOk ? "on another network" : "right now"}</span>
    </div>
  );
}

/**
 * Said when the wallet changed under an open sheet. Where the sheet could be quoted again: what it
 * does now, what it would have done, and that it must be read again. Where it could not: only what
 * the wallet reports now, because the reason is given under it.
 */
function WalletChanged({ wallet, was, verb }: { wallet: SheetWallet; was: string | null; verb: string | null }) {
  const now = wallet.account;
  const mono = (a: string) => <span className="font-mono text-[13px]">{shortHex(checksum(a), 8, 6)}</span>;
  const ref = useReveal(`${walletKey(wallet)}|${verb}`);
  return (
    <div ref={ref} role="alert" data-testid="wallet-changed" className="scroll-my-4">
      <Notice tone="hint" icon="alert">
        <span className="font-bold">Your wallet changed.</span>{" "}
        {!now ? (
          "No account is connected now."
        ) : verb ? (
          <>
            This now {verb} {mono(now)}
            {was && !sameAccount(now, was) ? <>, not {mono(was)}</> : null}. Read it again before you go on.
          </>
        ) : (
          <>
            It now reports {mono(now)}
            {wallet.chainOk ? "" : ", on another network"}.
          </>
        )}
      </Notice>
    </div>
  );
}

/** The box a tick sits in: its edge turns white once it is ticked. */
const TICK = `${INNER} flex cursor-pointer items-start gap-3 p-4 transition-colors duration-300 has-[:checked]:border-white has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-white motion-reduce:transition-none`;

/** What a sheet must say plainly before it is confirmed: real funds, for good, costs gas. Amber-edged, never amber-filled. */
const WARN = "grid grid-cols-1 gap-4 rounded-2xl border border-hint/55 bg-white/[0.03] p-6";
const WARN_HEAD = "flex items-center gap-2 text-[15px] font-bold text-hint";

/** The tick that a changed sheet asks for again. */
function ReadAgain({ checked, onChange, children, testid }: { checked: boolean; onChange(next: boolean): void; children: ReactNode; testid: string }) {
  return (
    <label className={TICK}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} data-testid={testid} className="mt-[3px] size-4 shrink-0 accent-white" />
      <span className="text-[15px] leading-relaxed text-bone">{children}</span>
    </label>
  );
}

/**
 * A refusal said on the sheet. A stale quote means the wallet is not where this page thinks it is,
 * and the page may never have been told (not every wallet announces a change): the notice offers to
 * read the wallet again, which is the person's to ask for because it may open the wallet.
 */
function Refused({ refusal, onReadWallet }: { refusal: Refusal | null; onReadWallet?: (() => void) | undefined }) {
  const ref = useReveal(refusal ? `${refusal.code}|${refusal.plain}` : "");
  if (!refusal) return null;
  return (
    <div ref={ref} role="alert" data-testid="sheet-refused" data-code={refusal.code} className="scroll-my-4">
      <Notice tone="bad" icon="alert">
        <p>
          {refusal.plain} <CodePill>{refusal.code}</CodePill>
        </p>
        {onReadWallet ? (
          <button type="button" onClick={onReadWallet} data-testid="read-wallet" className={`${SECONDARY_SM} mt-4`}>
            <Icon name="replay" size={14} />
            Read my wallet again
          </button>
        ) : null}
      </Notice>
    </div>
  );
}

/** One of two ways to pay, as a card: the whole card is the radio. */
function Way({ checked, onChange, title, children, chip }: { checked: boolean; onChange(): void; title: string; children: ReactNode; chip: ReactNode }) {
  return (
    <label className="relative block min-w-0 cursor-pointer">
      <input type="radio" name="pay-way" checked={checked} onChange={onChange} className="peer sr-only" />
      <span className={`${INNER} grid h-full grid-cols-1 content-start gap-2 p-4 transition-colors duration-300 peer-checked:border-white peer-checked:bg-white/[0.06] peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-white hover:border-white/30 motion-reduce:transition-none`}>
        <span className="flex min-h-4 items-center pr-6">{chip}</span>
        <span className="text-[15px] leading-snug font-bold text-bone">{title}</span>
        <span className="text-[13px] leading-relaxed text-muted">{children}</span>
      </span>
      <span aria-hidden="true" className="absolute top-4 right-4 grid size-4 grid-cols-1 place-items-center rounded-full border border-dim text-black peer-checked:border-white peer-checked:bg-white [&>svg]:opacity-0 peer-checked:[&>svg]:opacity-100">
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
        <li key={line} className="flex gap-3 text-[15px] leading-relaxed text-bone">
          <span aria-hidden="true" className="mt-[0.6em] size-1 shrink-0 rounded-full bg-white/60" />
          <span className="min-w-0 wrap-anywhere">{line}</span>
        </li>
      ))}
    </ul>
  );
}

/** A sheet's facts, as rows in one inner panel. */
const ROWS = `${INNER} px-6 py-2`;

function Row({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div className="flex min-h-14 flex-wrap items-center justify-between gap-x-6 gap-y-2 border-t border-rule py-3 first:border-t-0">
      <dt className={MICRO}>{k}</dt>
      <dd className="flex min-w-0 flex-wrap items-center justify-end gap-x-3 gap-y-1 text-right text-[15px] text-bone">{children}</dd>
    </div>
  );
}

/** The shape every sheet takes its wiring in. */
interface SheetProps {
  open: boolean;
  wallet: SheetWallet;
  /** the wallet has been asked for what this sheet confirmed: the page's panel reports it from here */
  walletAsked: boolean;
  /** a refusal was said on this sheet: the page need not say it too */
  onSaidHere?: () => void;
  /** makes the page read the wallet again; the person's to ask for, because it may open the wallet */
  onReadWallet?: () => void;
  onClose(): void;
}

/**
 * Pay an invoice from the connected wallet. First the choice: with the invoice's reference in the
 * payment (the chain alone then settles it) or plain (it will need a signature). Then the confirm
 * sheet, in the workspace's own sentences, which says that it moves REAL QUSDC on QIE mainnet.
 * Nothing is sent until "Send" is pressed there, and the wallet asks again.
 */
export function PayDialog({ open, invoice, gate, actions, wallet, walletAsked, onSaidHere, onReadWallet, onClose }: SheetProps & { invoice: InvoiceView | null; gate: Gate; actions: Pick<WorkspaceActions, "quotePay" | "payWithReference" | "payPlain"> }) {
  const ref = useDialog(open, onClose);
  const [withReference, setWithReference] = useState(true);
  const [amountText, setAmountText] = useState("");
  // what the person asked to review: nothing is quoted before that
  const [asked, setAsked] = useState<{ withReference: boolean; amount: string } | null>(null);
  const [inputError, setInputError] = useState<string | null>(null);
  const invoiceKey = invoice?.invoiceKey ?? null;

  const sheet = useConfirmSheet<PayQuote>({
    open: open && invoiceKey !== null,
    wallet,
    walletAsked,
    ask: asked && invoiceKey ? () => actions.quotePay(invoiceKey, asked) : null,
    accountOf: (q) => q.from,
    about: asked ? `${invoiceKey}|${asked.withReference}|${asked.amount}` : "",
    tick: "when-changed",
    onClose,
    onSaidHere,
    onReadWallet,
  });
  const { quote, changed } = sheet;

  // Before anything is painted, so that a sheet never opens on what the last one showed.
  useLayoutEffect(() => {
    setAsked(null);
    setInputError(null);
    if (!open || !invoice) return;
    setWithReference(true);
    setAmountText(formatQusdc(invoice.remaining, { group: false }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, invoiceKey]);

  const parsed = parseQusdc(amountText);
  const review = () => {
    if (!parsed.ok) return setInputError(parsed.error);
    if (parsed.units <= 0n) return setInputError("The amount must be above zero.");
    setInputError(null);
    sheet.clearRefusal();
    setAsked({ withReference, amount: parsed.units.toString() });
  };
  const send = () =>
    sheet.confirm((shown) =>
      shown.withReference ? actions.payWithReference(shown.invoiceKey, { confirmed: true, amount: shown.amount, quote: shown }) : actions.payPlain(shown.invoiceKey, shown.amount, { confirmed: true, quote: shown }),
    );
  // why the review did not become a sheet: a bad amount, or the workspace's refusal to quote
  const error: { plain: string; code?: string } | null = inputError ? { plain: inputError } : asked ? sheet.error : null;

  return (
    <dialog ref={ref} className="window" aria-labelledby="pay-title" style={{ "--window-w": "40rem" } as CSSProperties}>
      {open && invoice ? (
        <div data-testid="pay-dialog" data-step={quote ? "confirm" : "choose"} className={SHEET_WINDOW}>
          <DialogHead kicker={quote ? "Confirm the payment" : "Pay an invoice"} title={quote ? `Send ${quote.amountText} QUSDC` : invoice.endToEndId} titleId="pay-title" onClose={onClose}>
            {quote ? "Read it once more. Your wallet will ask you to approve it, and it costs a little QIE for gas." : `${invoice.creditorName} is owed ${formatQusdc(invoice.remaining)} QUSDC on this invoice.`}
          </DialogHead>

          {quote ? (
            <div className={SHEET_BODY}>
              <Refused refusal={sheet.refusal} onReadWallet={sheet.readWallet} />
              {changed ? <WalletChanged wallet={wallet} was={changed.was} verb="sends from" /> : null}
              <div data-testid="real-funds" className={WARN}>
                <p className={WARN_HEAD}>
                  <Icon name="alert" size={16} />
                  Real QUSDC on QIE mainnet. It cannot be undone.
                </p>
                <Lines lines={quote.lines} />
              </div>
              <SignsAs wallet={wallet} quoted={quote.from} doubted={sheet.doubted} />
              <dl className={ROWS}>
                <Row k="Amount">
                  <span className="text-2xl leading-none font-bold tracking-tight">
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
                  {quote.withReference ? <EvidenceChip kind="CHAIN" quiet /> : <span className="text-xs font-bold text-hint">No reference</span>}
                </Row>
                {quote.reference ? (
                  <Row k="Reference">
                    <Hash value={quote.reference} label="the reference" head={10} tail={8} />
                  </Row>
                ) : null}
              </dl>
              {sheet.tickAsked ? (
                <ReadAgain checked={sheet.ticked} onChange={sheet.setTicked} testid="pay-reread">
                  I have read it again: this sends {quote.amountText} QUSDC from {shortHex(checksum(quote.from), 8, 6)}.
                </ReadAgain>
              ) : null}
            </div>
          ) : (
            <div className={SHEET_BODY}>
              <div className={`${INNER} flex flex-wrap items-center justify-between gap-4 p-6`}>
                <span className="grid grid-cols-1 gap-2">
                  <span className={MICRO}>{invoice.creditorName}</span>
                  <span className="text-3xl leading-none font-bold tracking-tight text-bone">
                    <Amount units={invoice.remaining} />
                  </span>
                </span>
                <StatusChip status={invoice.status} evidence={invoiceEvidenceLabel(invoice)} />
              </div>
              <fieldset className="grid grid-cols-1 gap-2">
                <legend className={`${MICRO} mb-3`}>How the payment says what it is for</legend>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <Way checked={withReference} onChange={() => setWithReference(true)} title="With its reference" chip={<EvidenceChip kind="CHAIN" quiet />}>
                    The payment carries this invoice's own id in its calldata. The ledger settles it from the chain alone, with no signature.
                  </Way>
                  <Way checked={!withReference} onChange={() => setWithReference(false)} title="A plain transfer" chip={<span className="text-xs font-bold text-hint">Hint, until signed</span>}>
                    Nothing in it names the invoice. It shows as a hint, and settles nothing until a signer says what it paid.
                  </Way>
                </div>
              </fieldset>
              <div className="grid grid-cols-1 gap-2">
                <label htmlFor="pay-amount" className={MICRO}>
                  Amount
                </label>
                <div className="flex items-baseline gap-3">
                  <input
                    id="pay-amount"
                    inputMode="decimal"
                    autoComplete="off"
                    spellCheck={false}
                    value={amountText}
                    onChange={(e) => setAmountText(e.target.value)}
                    aria-invalid={!parsed.ok}
                    className={`${FIELD} num w-40 py-1 text-[1.75rem] leading-tight font-bold tracking-tight`}
                  />
                  <span className="text-sm text-muted">QUSDC</span>
                </div>
                <p className="text-[13px] text-muted">Less than the whole is a part payment: the invoice stays partly owed.</p>
              </div>
              {changed ? <WalletChanged wallet={wallet} was={changed.was} verb={null} /> : null}
              {!gate.ok ? (
                <Notice tone="hint" icon="alert">
                  {gate.plain} <CodePill tone="plain">{gate.code}</CodePill>
                </Notice>
              ) : null}
              {/* said once: where the gate is closed for the same reason, its notice above is the reason */}
              {error && (gate.ok || gate.code !== error.code) ? (
                <div role="alert">
                  <Notice tone="bad" icon="alert">
                    {error.plain} {error.code ? <CodePill>{error.code}</CodePill> : null}
                  </Notice>
                </div>
              ) : null}
            </div>
          )}

          <footer className={`${SHEET_FOOT} justify-between!`}>
            <p className="text-[13px] text-muted max-sm:hidden">{quote ? "Nothing has been sent yet." : "Nothing is sent by reviewing."}</p>
            <div className="ml-auto flex gap-2">
              <button type="button" className={SECONDARY} onClick={quote ? () => setAsked(null) : onClose}>
                {quote ? "Back" : "Cancel"}
              </button>
              {quote ? (
                <button type="button" className={PRIMARY} disabled={!sheet.canConfirm} onClick={send} data-testid="pay-send">
                  <Icon name="wallet" size={14} />
                  {sheet.sending ? "Asking your wallet…" : `Send ${quote.amountText} QUSDC`}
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
 * this ledger. The button is closed until the person has ticked that they understand, and the tick
 * is asked for again whenever the sheet is quoted again.
 */
export function BindDialog({ open, actions, wallet, walletAsked, onSaidHere, onReadWallet, onClose }: SheetProps & { actions: Pick<WorkspaceActions, "quoteBindPayer" | "bindPayer"> }) {
  const ref = useDialog(open, onClose);
  const sheet = useConfirmSheet<BindQuote>({ open, wallet, walletAsked, ask: () => actions.quoteBindPayer(), accountOf: (q) => q.account, tick: "always", onClose, onSaidHere, onReadWallet });
  const { quote, error, changed } = sheet;
  const bind = () => sheet.confirm((shown) => actions.bindPayer({ confirmed: true, quote: shown }));

  return (
    <dialog ref={ref} className="window" aria-labelledby="bind-title" style={{ "--window-w": "38rem" } as CSSProperties}>
      {open ? (
        <div data-testid="bind-dialog" className={SHEET_WINDOW}>
          <DialogHead kicker="Paying wallet" title="Bind this wallet to the ledger" titleId="bind-title" onClose={onClose}>
            A wallet's payments count for a ledger only once the wallet itself has said, on chain, that it serves that ledger.
          </DialogHead>
          <div className={SHEET_BODY}>
            <Refused refusal={sheet.refusal} onReadWallet={sheet.readWallet} />
            {changed ? <WalletChanged wallet={wallet} was={changed.was} verb={quote ? "binds" : null} /> : null}
            {error ? (
              <div role="alert">
                <Notice tone="bad" icon="alert">
                  {error.plain} <CodePill>{error.code}</CodePill>
                </Notice>
              </div>
            ) : null}
            {quote ? (
              <>
                <div data-testid="permanent" className={WARN}>
                  <p className={WARN_HEAD}>
                    <Icon name="alert" size={16} />
                    Permanent: one ledger, for good.
                  </p>
                  <Lines lines={quote.lines} />
                </div>
                <SignsAs wallet={wallet} quoted={quote.account} doubted={sheet.doubted} />
                <dl className={ROWS}>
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
                <label className={TICK}>
                  <input type="checkbox" checked={sheet.ticked} onChange={(e) => sheet.setTicked(e.target.checked)} data-testid="bind-understood" className="mt-[3px] size-4 shrink-0 accent-white" />
                  <span className="text-[15px] leading-relaxed text-bone">I understand that this cannot be undone, and that this wallet will serve only this ledger from now on.</span>
                </label>
              </>
            ) : null}
          </div>
          <footer className={`${SHEET_FOOT} justify-between!`}>
            <p className="text-[13px] text-muted max-sm:hidden">It costs a little QIE for gas, and no QUSDC.</p>
            <div className="ml-auto flex gap-2">
              <button type="button" className={SECONDARY} onClick={onClose}>
                Cancel
              </button>
              <button type="button" className={PRIMARY} disabled={!sheet.canConfirm} onClick={bind} data-testid="bind-confirm">
                {sheet.sending ? "Asking your wallet…" : "Bind, permanently"}
              </button>
            </div>
          </footer>
        </div>
      ) : null}
    </dialog>
  );
}

/**
 * Anchor the built report: one transaction that writes its hash, at its position, on the registry.
 * It is a real transaction on QIE mainnet and costs gas, so it gets a sheet like every other one,
 * from the workspace's own quote: the hash, the position, the registry and how it is trusted, and
 * the account that will sign. There is nothing to quote until a report is built, and the workspace
 * says so. A report built again under the open sheet is quoted again.
 */
export function AnchorDialog({
  open,
  reportHash,
  trust,
  actions,
  wallet,
  walletAsked,
  onSaidHere,
  onReadWallet,
  onClose,
}: SheetProps & { /** the built report's hash */ reportHash: string | null; trust: AnchorTrust; actions: Pick<WorkspaceActions, "quoteAnchor" | "anchor"> }) {
  const ref = useDialog(open, onClose);
  const sheet = useConfirmSheet<AnchorQuote>({ open, wallet, walletAsked, ask: () => actions.quoteAnchor(), accountOf: (q) => q.account, about: reportHash ?? "", tick: "when-changed", onClose, onSaidHere, onReadWallet });
  const { quote, error, changed } = sheet;
  const send = () => sheet.confirm((shown) => actions.anchor({ confirmed: true, quote: shown }));

  return (
    <dialog ref={ref} className="window" aria-labelledby="anchor-title" style={{ "--window-w": "38rem" } as CSSProperties}>
      {open ? (
        <div data-testid="anchor-dialog" className={SHEET_WINDOW}>
          <DialogHead kicker="Confirm the anchor" title="Anchor this report's hash" titleId="anchor-title" onClose={onClose}>
            Only the hash goes on chain. Invoice ids, suppliers and amounts stay in the file.
          </DialogHead>
          <div className={SHEET_BODY}>
            <Refused refusal={sheet.refusal} onReadWallet={sheet.readWallet} />
            {changed ? <WalletChanged wallet={wallet} was={changed.was} verb={quote ? "is signed by" : null} /> : null}
            {error ? (
              <div role="alert">
                <Notice tone="bad" icon="alert">
                  {error.plain} <CodePill>{error.code}</CodePill>
                </Notice>
              </div>
            ) : null}
            {quote ? (
              <>
                <div data-testid="anchor-real" className={WARN}>
                  <p className={WARN_HEAD}>
                    <Icon name="alert" size={16} />
                    A real transaction on QIE mainnet. It costs gas.
                  </p>
                  <Lines lines={quote.lines} />
                </div>
                <SignsAs wallet={wallet} quoted={quote.account} doubted={sheet.doubted} />
                <dl className={ROWS}>
                  <Row k="Report hash">
                    <Hash value={quote.reportHash} label="the report hash" head={12} tail={8} />
                  </Row>
                  <Row k="Position">
                    <span className="num font-bold">{quote.seq}</span>
                    <span className="text-[13px] text-muted">{quote.prevReportHash ? "after the report it follows" : "the first for this ledger"}</span>
                  </Row>
                  <Row k="Registry">
                    <Hash value={checksum(quote.contract)} label="the ReportAnchor contract" />
                    <TrustChip trust={trust} />
                  </Row>
                </dl>
                {sheet.tickAsked ? (
                  <ReadAgain checked={sheet.ticked} onChange={sheet.setTicked} testid="anchor-reread">
                    I have read it again: {shortHex(checksum(quote.account), 8, 6)} signs the anchor.
                  </ReadAgain>
                ) : null}
              </>
            ) : null}
          </div>
          <footer className={`${SHEET_FOOT} justify-between!`}>
            <p className="text-[13px] text-muted max-sm:hidden">Nothing has been sent yet.</p>
            <div className="ml-auto flex gap-2">
              <button type="button" className={SECONDARY} onClick={onClose}>
                Cancel
              </button>
              <button type="button" className={PRIMARY} disabled={!sheet.canConfirm} onClick={send} data-testid="anchor-confirm">
                <Icon name="chain" size={14} />
                {sheet.sending ? "Asking your wallet…" : "Anchor the hash"}
              </button>
            </div>
          </footer>
        </div>
      ) : null}
    </dialog>
  );
}
