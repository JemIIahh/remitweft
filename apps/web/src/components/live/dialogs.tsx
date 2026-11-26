import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { InvoiceView } from "@remitweft/core";
import { checksum, formatQusdc, parseQusdc, shortHex } from "../../lib/format";
import { invoiceEvidenceLabel } from "../../lib/status";
import type { AnchorQuote, AnchorTrust, BindQuote, Gate, Outcome, PayQuote, WalletStatus, WorkspaceActions } from "../../workspace/api";
import { TrustChip } from "../TrustChip";
import { Amount, CodePill, DialogHead, EvidenceChip, Hash, Icon, MICRO, Notice, PRIMARY, SECONDARY, StatusChip, useDialog } from "../ui";

// ---- What every confirm sheet shares ------------------------------------------------------------
//
// A sheet quotes what is about to be signed. Between the quote and the click a person can switch
// the account or the network in their wallet, so a sheet (1) always shows the account the wallet
// reports at this moment, (2) quotes again when that changes and asks to be read again, and
// (3) hands the quote it showed back to the action, which refuses a stale one (`quote_stale`).

/** The wallet as it reports itself right now: the account that would sign, and its network. */
export interface SheetWallet {
  account: string | null;
  chainId: number | null;
  chainOk: boolean;
  /** the page is asking the wallet where it is: for that moment it knows nothing, and says nothing changed */
  reading?: boolean;
}

export const sheetWallet = (w: WalletStatus): SheetWallet =>
  w.status === "connected" ? { account: w.account, chainId: w.chainId, chainOk: w.chainOk } : { account: null, chainId: null, chainOk: false, ...(w.status === "connecting" ? { reading: true } : {}) };

/** Changes whenever the signing account or its network does. */
export const walletKey = (w: SheetWallet): string => (w.reading ? "reading" : `${w.account?.toLowerCase() ?? "none"}|${w.chainId ?? "?"}|${w.chainOk ? "ok" : "other"}`);

const same = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

interface Refusal {
  plain: string;
  code: string;
}

/**
 * Sends what a sheet confirmed, and decides where the answer is shown. The workspace checks the
 * quote against the wallet as it is at that moment, and only then asks the wallet. Until the wallet
 * has been asked the sheet stays: a refusal (the quote went stale, a gate closed) is said here, and
 * `onSaidHere` lets the page drop its own report of the same thing. Once the wallet has been asked
 * the sheet closes: the page's operation panel has it from there.
 */
export function useSheetSend(open: boolean, walletAsked: boolean, onClose: () => void, onSaidHere?: () => void) {
  const [sending, setSending] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const waiting = useRef(false);
  const close = useRef(onClose);
  close.current = onClose;
  const said = useRef(onSaidHere);
  said.current = onSaidHere;

  useEffect(() => {
    if (open) return;
    waiting.current = false;
    setSending(false);
    setRefusal(null);
  }, [open]);

  useEffect(() => {
    if (!waiting.current || !walletAsked) return;
    waiting.current = false;
    setSending(false);
    close.current();
  }, [walletAsked]);

  const send = useCallback((run: () => Promise<Outcome<object>>, onRefused?: (code: string) => void) => {
    waiting.current = true;
    setSending(true);
    setRefusal(null);
    void run().then((r) => {
      if (!waiting.current) return;
      waiting.current = false;
      setSending(false);
      if (r.ok) return close.current();
      setRefusal({ plain: r.plain, code: r.code });
      said.current?.();
      onRefused?.(r.code);
    });
  }, []);

  return { sending, refusal, send, clearRefusal: useCallback(() => setRefusal(null), []) };
}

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
  const differs = wallet.account !== null && quoted !== null && !same(wallet.account, quoted);
  return (
    <div data-testid="signs-as" data-account={wallet.account ?? ""} data-doubted={doubted} className={`flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl border px-4 py-3 ${doubted || differs || !wallet.account || !wallet.chainOk ? "border-hint/55 bg-hint/[0.06]" : "border-line bg-ink"}`}>
      <span className={MICRO}>{wallet.reading ? "Reading your wallet" : doubted ? "This page last read your wallet as" : "Your wallet signs as"}</span>
      {wallet.reading ? <span className="skeleton block h-4 w-36 rounded" aria-hidden="true" /> : wallet.account ? <Hash value={checksum(wallet.account)} label="the account that will sign" head={8} tail={6} /> : <span className="text-[14px] text-hint">No account connected</span>}
      {/* after a stale refusal the wallet has said otherwise, and until the page reads it again "right now" would be a guess */}
      <span className={`font-mono text-[10px] tracking-[0.12em] uppercase ${doubted ? "text-hint" : "text-muted"}`}>{wallet.reading ? "" : doubted ? "it has moved since" : wallet.account && !wallet.chainOk ? "on another network" : "right now"}</span>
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
  const mono = (a: string) => <span className="font-mono text-[12.5px]">{shortHex(checksum(a), 8, 6)}</span>;
  const ref = useReveal(`${walletKey(wallet)}|${verb}`);
  return (
    <div ref={ref} role="alert" data-testid="wallet-changed" className="scroll-my-4">
      <Notice tone="hint" icon="alert">
        <span className="font-medium">Your wallet changed.</span>{" "}
        {!now ? (
          "No account is connected now."
        ) : verb ? (
          <>
            This now {verb} {mono(now)}
            {was && !same(now, was) ? <>, not {mono(was)}</> : null}. Read it again before you go on.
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

/** The tick that a changed sheet asks for again. */
function ReadAgain({ checked, onChange, children, testid }: { checked: boolean; onChange(next: boolean): void; children: ReactNode; testid: string }) {
  return (
    <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-line bg-ink p-4 has-[:checked]:border-bone/60 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-bone">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} data-testid={testid} className="mt-[3px] size-4 shrink-0 accent-[var(--color-bone)]" />
      <span className="text-[14px] leading-relaxed text-bone">{children}</span>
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
        {refusal.code === "quote_stale" && onReadWallet ? (
          <button type="button" onClick={onReadWallet} data-testid="read-wallet" className="mt-2.5 inline-flex min-h-9 items-center gap-2 rounded-full border border-bone/35 px-3.5 font-mono text-[10.5px] tracking-[0.12em] text-bone uppercase transition-colors hover:border-bone/70 motion-reduce:transition-none">
            <Icon name="replay" size={12} />
            Read my wallet again
          </button>
        ) : null}
      </Notice>
    </div>
  );
}

// The actions take the quote a sheet showed back with the confirmation.
type Confirmed<Q> = { confirmed: true; quote: Q };

/** "Read my wallet again": the refusal comes down, because the page is about to know where the wallet is. */
const readingAgain = (onReadWallet: (() => void) | undefined, clearRefusal: () => void) =>
  onReadWallet
    ? () => {
        clearRefusal();
        onReadWallet();
      }
    : undefined;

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
 * Nothing is sent until "Send" is pressed there, and the wallet asks again. If the wallet's account
 * or network changes while the sheet is open, it is quoted again and has to be read again.
 */
export function PayDialog({
  open,
  invoice,
  gate,
  actions,
  wallet,
  walletAsked,
  onSaidHere,
  onReadWallet,
  onClose,
}: {
  open: boolean;
  invoice: InvoiceView | null;
  gate: Gate;
  actions: Pick<WorkspaceActions, "quotePay" | "payWithReference" | "payPlain">;
  wallet: SheetWallet;
  /** the wallet has been asked for what this sheet confirmed: the page's panel reports it from here */
  walletAsked: boolean;
  /** a refusal was said on this sheet: the page need not say it too */
  onSaidHere?: () => void;
  /** makes the page read the wallet again; the person's to ask for, because it may open the wallet */
  onReadWallet?: () => void;
  onClose(): void;
}) {
  const ref = useDialog(open, onClose);
  const [withReference, setWithReference] = useState(true);
  const [amountText, setAmountText] = useState("");
  const [quote, setQuote] = useState<PayQuote | null>(null);
  const [error, setError] = useState<{ plain: string; code?: string } | null>(null);
  // the wallet the sheet was quoted for, what it was before it changed, and whether the new sheet was read
  const [quotedFor, setQuotedFor] = useState<string | null>(null);
  const [changed, setChanged] = useState<{ was: string | null } | null>(null);
  const [reread, setReread] = useState(false);
  const { sending, refusal, send: sendSheet, clearRefusal } = useSheetSend(open, walletAsked, onClose, onSaidHere);
  const key = walletKey(wallet);

  // Before anything is painted, so that a sheet never opens on what the last one showed.
  useLayoutEffect(() => {
    setQuote(null);
    setError(null);
    setChanged(null);
    setReread(false);
    if (!open || !invoice) return;
    setWithReference(true);
    setAmountText(formatQusdc(invoice.remaining, { group: false }));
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
    setQuotedFor(key);
    setChanged(null);
    setReread(false);
    clearRefusal();
  };

  /** The same payment, quoted again for the wallet as this page knows it now. A quote works once, so a refused one is replaced too. */
  const requote = (shown: PayQuote) => {
    if (!invoice) return;
    const r = actions.quotePay(invoice.invoiceKey, { withReference: shown.withReference, amount: shown.amount });
    setQuotedFor(key);
    // "your wallet changed" is said only when the new quote really is for another account
    setChanged(r.ok && same(r.quote.from, shown.from) ? null : { was: shown.from });
    setReread(false);
    if (r.ok) return setQuote(r.quote);
    // it can no longer be paid from this wallet: back to the choice, with the reason
    setQuote(null);
    setError({ plain: r.plain, code: r.code });
  };

  // The wallet's account or network changed while the confirm sheet was open.
  useLayoutEffect(() => {
    if (!open || !quote || wallet.reading || quotedFor === null || quotedFor === key) return;
    requote(quote);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, key]);

  const signerOk = quote !== null && wallet.chainOk && same(wallet.account, quote.from);
  // refused as stale, and the page has not heard from the wallet since: what it shows about the wallet is in doubt
  const doubted = refusal?.code === "quote_stale" && !changed;
  const mustReread = changed !== null;
  const canSend = signerOk && !sending && !doubted && (!mustReread || reread);
  const send = () => {
    if (!invoice || !quote || !canSend) return;
    const shown = quote;
    const confirmed: Confirmed<PayQuote> = { confirmed: true, quote: shown };
    // The wallet asks next, and the page's operation panel takes it from there.
    sendSheet(
      () => (shown.withReference ? actions.payWithReference(invoice.invoiceKey, { ...confirmed, amount: shown.amount }) : actions.payPlain(invoice.invoiceKey, shown.amount, confirmed)),
      (code) => {
        if (code === "quote_stale") requote(shown);
      },
    );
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
              <Refused refusal={refusal} onReadWallet={readingAgain(onReadWallet, clearRefusal)} />
              {changed ? <WalletChanged wallet={wallet} was={changed.was} verb="sends from" /> : null}
              <div data-testid="real-funds" className="grid grid-cols-1 gap-3 rounded-xl border border-hint/55 bg-hint/[0.07] p-4">
                <p className="flex items-center gap-2 font-mono text-[10.5px] tracking-[0.14em] text-hint uppercase">
                  <Icon name="alert" size={14} />
                  Real QUSDC · QIE mainnet · cannot be undone
                </p>
                <Lines lines={quote.lines} />
              </div>
              <SignsAs wallet={wallet} quoted={quote.from} doubted={doubted} />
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
              {mustReread ? (
                <ReadAgain checked={reread} onChange={setReread} testid="pay-reread">
                  I have read it again: this sends {quote.amountText} QUSDC from {shortHex(checksum(quote.from), 8, 6)}.
                </ReadAgain>
              ) : null}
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

          <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-4 sm:px-7">
            <p className="text-[12.5px] text-muted max-sm:hidden">{quote ? "Nothing has been sent yet." : "Nothing is sent by reviewing."}</p>
            <div className="ml-auto flex gap-2">
              <button type="button" className={SECONDARY} onClick={quote ? () => setQuote(null) : onClose}>
                {quote ? "Back" : "Cancel"}
              </button>
              {quote ? (
                <button type="button" className={PRIMARY} disabled={!canSend} onClick={send} data-testid="pay-send">
                  <Icon name="wallet" size={14} />
                  {sending ? "Asking your wallet…" : `Send ${quote.amountText} QUSDC`}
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
 * this ledger. The button is closed until the person has ticked that they understand. If the
 * wallet's account or network changes while the sheet is open, it is quoted again for the wallet as
 * it is now, and the tick is asked for again.
 */
export function BindDialog({
  open,
  actions,
  wallet,
  walletAsked,
  onSaidHere,
  onReadWallet,
  onClose,
}: {
  open: boolean;
  actions: Pick<WorkspaceActions, "quoteBindPayer" | "bindPayer">;
  wallet: SheetWallet;
  walletAsked: boolean;
  onSaidHere?: () => void;
  /** makes the page read the wallet again; the person's to ask for, because it may open the wallet */
  onReadWallet?: () => void;
  onClose(): void;
}) {
  const ref = useDialog(open, onClose);
  const [quote, setQuote] = useState<BindQuote | null>(null);
  const [error, setError] = useState<{ plain: string; code: string } | null>(null);
  const [understood, setUnderstood] = useState(false);
  const [changed, setChanged] = useState<{ was: string | null } | null>(null);
  const shownFor = useRef<{ key: string; account: string | null } | null>(null);
  const { sending, refusal, send: sendSheet, clearRefusal } = useSheetSend(open, walletAsked, onClose, onSaidHere);
  const key = walletKey(wallet);

  const quoteNow = () => {
    setUnderstood(false);
    const r = actions.quoteBindPayer();
    if (r.ok) {
      setQuote(r.quote);
      setError(null);
    } else {
      setQuote(null);
      setError({ plain: r.plain, code: r.code });
    }
    shownFor.current = { key, account: r.ok ? r.quote.account : wallet.account };
  };

  // Quoted when it opens, and again whenever the wallet's account or network changes under it.
  // Before anything is painted, so that a sheet never opens on what the last one showed.
  useLayoutEffect(() => {
    if (!open) {
      shownFor.current = null;
      setChanged(null);
      setQuote(null);
      setError(null);
      setUnderstood(false);
      return;
    }
    if (wallet.reading) return;
    const before = shownFor.current;
    if (before && before.key === key) return;
    if (before) setChanged({ was: before.account });
    quoteNow();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, key]);

  const signerOk = quote !== null && wallet.chainOk && same(wallet.account, quote.account);
  // refused as stale, and the page has not heard from the wallet since: nothing is confirmed on a guess
  const doubted = refusal?.code === "quote_stale" && !changed;
  const canBind = signerOk && understood && !sending && !doubted;
  const bind = () => {
    if (!quote || !canBind) return;
    const shown = quote;
    const confirmed: Confirmed<BindQuote> = { confirmed: true, quote: shown };
    sendSheet(
      () => actions.bindPayer(confirmed),
      (code) => {
        if (code !== "quote_stale") return;
        // a quote works once: a new one, and the tick again. Whether the wallet changed is said when the page hears of it
        setChanged(null);
        quoteNow();
      },
    );
  };

  return (
    <dialog ref={ref} className="window" aria-labelledby="bind-title" style={{ "--window-w": "38rem" } as CSSProperties}>
      {open ? (
        <div data-testid="bind-dialog" className="flex max-h-[calc(100dvh-1.5rem)] flex-col overflow-hidden rounded-2xl border border-line bg-panel">
          <DialogHead kicker="Paying wallet" title="Bind this wallet to the ledger" titleId="bind-title" onClose={onClose}>
            A wallet's payments count for a ledger only once the wallet itself has said, on chain, that it serves that ledger.
          </DialogHead>
          <div className="grid grid-cols-1 gap-5 overflow-y-auto px-5 py-6 sm:px-7">
            <Refused refusal={refusal} onReadWallet={readingAgain(onReadWallet, clearRefusal)} />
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
                <div data-testid="permanent" className="grid grid-cols-1 gap-3 rounded-xl border border-hint/55 bg-hint/[0.07] p-4">
                  <p className="flex items-center gap-2 font-mono text-[10.5px] tracking-[0.14em] text-hint uppercase">
                    <Icon name="alert" size={14} />
                    Permanent · one ledger, for good
                  </p>
                  <Lines lines={quote.lines} />
                </div>
                <SignsAs wallet={wallet} quoted={quote.account} doubted={doubted} />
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
              <button type="button" className={PRIMARY} disabled={!canBind} onClick={bind} data-testid="bind-confirm">
                {sending ? "Asking your wallet…" : "Bind, permanently"}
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
 * says so.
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
}: {
  open: boolean;
  /** the built report's hash: a report built again under the open sheet is quoted again */
  reportHash: string | null;
  trust: AnchorTrust;
  actions: Pick<WorkspaceActions, "quoteAnchor" | "anchor">;
  wallet: SheetWallet;
  walletAsked: boolean;
  onSaidHere?: () => void;
  /** makes the page read the wallet again; the person's to ask for, because it may open the wallet */
  onReadWallet?: () => void;
  onClose(): void;
}) {
  const ref = useDialog(open, onClose);
  const [quote, setQuote] = useState<AnchorQuote | null>(null);
  const [error, setError] = useState<{ plain: string; code: string } | null>(null);
  const [changed, setChanged] = useState<{ was: string | null } | null>(null);
  const [reread, setReread] = useState(false);
  const shownFor = useRef<{ key: string; account: string | null } | null>(null);
  const { sending, refusal, send: sendSheet, clearRefusal } = useSheetSend(open, walletAsked, onClose, onSaidHere);
  const key = walletKey(wallet);

  const quoteNow = () => {
    setReread(false);
    const r = actions.quoteAnchor();
    if (r.ok) {
      setQuote(r.quote);
      setError(null);
    } else {
      setQuote(null);
      setError({ plain: r.plain, code: r.code });
    }
    shownFor.current = { key, account: r.ok ? r.quote.account : wallet.account };
  };

  // Quoted when it opens, again when the report under it changes, and again when the wallet does.
  // Before anything is painted, so that a sheet never opens on what the last one showed.
  useLayoutEffect(() => {
    if (!open) {
      shownFor.current = null;
      setChanged(null);
      setQuote(null);
      setError(null);
      setReread(false);
      return;
    }
    if (wallet.reading) return;
    const before = shownFor.current;
    if (before && before.key !== key) setChanged({ was: before.account });
    quoteNow();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, key, reportHash]);

  const signerOk = quote !== null && wallet.chainOk && same(wallet.account, quote.account);
  const doubted = refusal?.code === "quote_stale" && !changed;
  const mustReread = changed !== null;
  const canSend = signerOk && !sending && !doubted && (!mustReread || reread);
  const send = () => {
    if (!quote || !canSend) return;
    const shown = quote;
    const confirmed: Confirmed<AnchorQuote> = { confirmed: true, quote: shown };
    sendSheet(
      () => actions.anchor(confirmed),
      (code) => {
        if (code !== "quote_stale") return;
        setChanged(null);
        quoteNow();
      },
    );
  };

  return (
    <dialog ref={ref} className="window" aria-labelledby="anchor-title" style={{ "--window-w": "38rem" } as CSSProperties}>
      {open ? (
        <div data-testid="anchor-dialog" className="flex max-h-[calc(100dvh-1.5rem)] flex-col overflow-hidden rounded-2xl border border-line bg-panel">
          <DialogHead kicker="Confirm the anchor" title="Anchor this report's hash" titleId="anchor-title" onClose={onClose}>
            Only the hash goes on chain. Invoice ids, suppliers and amounts stay in the file.
          </DialogHead>
          <div className="grid grid-cols-1 gap-5 overflow-y-auto px-5 py-6 sm:px-7">
            <Refused refusal={refusal} onReadWallet={readingAgain(onReadWallet, clearRefusal)} />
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
                <div data-testid="anchor-real" className="grid grid-cols-1 gap-3 rounded-xl border border-hint/55 bg-hint/[0.07] p-4">
                  <p className="flex items-center gap-2 font-mono text-[10.5px] tracking-[0.14em] text-hint uppercase">
                    <Icon name="alert" size={14} />
                    A real transaction · QIE mainnet · costs gas
                  </p>
                  <Lines lines={quote.lines} />
                </div>
                <SignsAs wallet={wallet} quoted={quote.account} doubted={doubted} />
                <dl>
                  <Row k="Report hash">
                    <Hash value={quote.reportHash} label="the report hash" head={12} tail={8} />
                  </Row>
                  <Row k="Position">
                    <span className="num text-[15px]">{quote.seq}</span>
                    <span className="text-[13px] text-muted">{quote.prevReportHash ? "after the report it follows" : "the first for this ledger"}</span>
                  </Row>
                  <Row k="Registry">
                    <Hash value={checksum(quote.contract)} label="the ReportAnchor contract" />
                    <TrustChip trust={trust} />
                  </Row>
                </dl>
                {mustReread ? (
                  <ReadAgain checked={reread} onChange={setReread} testid="anchor-reread">
                    I have read it again: {shortHex(checksum(quote.account), 8, 6)} signs the anchor.
                  </ReadAgain>
                ) : null}
              </>
            ) : null}
          </div>
          <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-4 sm:px-7">
            <p className="text-[12.5px] text-muted max-sm:hidden">Nothing has been sent yet.</p>
            <div className="ml-auto flex gap-2">
              <button type="button" className={SECONDARY} onClick={onClose}>
                Cancel
              </button>
              <button type="button" className={PRIMARY} disabled={!canSend} onClick={send} data-testid="anchor-confirm">
                <Icon name="chain" size={14} />
                {sending ? "Asking your wallet…" : "Anchor the hash"}
              </button>
            </div>
          </footer>
        </div>
      ) : null}
    </dialog>
  );
}
