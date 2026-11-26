// What a confirm sheet DOES, apart from how it looks. The pay, bind and anchor sheets are markup
// over this.
//
// A sheet quotes what is about to be signed. Between the quote and the click a person can switch
// the account or the network in their wallet, so a sheet
//   1. always shows the account the wallet reports at this moment;
//   2. quotes again when that changes, says what it is for now, and asks to be read again;
//   3. hands the quote it showed back to the action, which checks it against the wallet right
//      before asking it and refuses a stale one (`quote_stale`) with nothing sent;
//   4. stays open until the wallet has actually been asked, so that such a refusal is answered on
//      the sheet, with a fresh quote.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Outcome, WalletStatus } from "../../workspace/api";

/** The wallet as the workspace last read it: the account that would sign, and its network. */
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

export const sameAccount = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

export interface Refusal {
  plain: string;
  code: string;
}

/**
 * Has the sheet come to be for another account than the one the person read it for, or has the
 * wallet left the network? Worked out from where things stand, never from the order in which the
 * page happened to hear of them. `readAs` is the account the person last read the sheet for.
 */
export function sheetChanged(readAs: string | null, sheetAccount: string | null, wallet: SheetWallet): { was: string | null } | null {
  if (readAs === null || wallet.reading) return null;
  return !sameAccount(sheetAccount, readAs) || !wallet.chainOk ? { was: readAs } : null;
}

/**
 * Sends what a sheet confirmed, and decides where the answer is shown. Until the wallet has been
 * asked the sheet stays: a refusal (the quote went stale, a gate closed) is said there, and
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

export interface ConfirmSheetOptions<Q> {
  open: boolean;
  wallet: SheetWallet;
  /** the wallet has been asked for what this sheet confirmed: the page's panel reports it from here */
  walletAsked: boolean;
  /** Asks the workspace for the quote. Null while there is nothing to ask yet (a payment before its amount is chosen). */
  ask: (() => Outcome<{ quote: Q }>) | null;
  /** the account a quote says will sign */
  accountOf(quote: Q): string;
  /** anything else the quote is about (a built report's hash, the chosen amount): a change in it is quoted again */
  about?: string;
  /** "always": the tick is part of every confirmation (a permanent binding). "when-changed": only after the sheet changed under the person. */
  tick: "always" | "when-changed";
  onClose(): void;
  /** a refusal was said on this sheet: the page need not say it too */
  onSaidHere?: (() => void) | undefined;
  /** makes the page read the wallet again; the person's to ask for, because it may open the wallet */
  onReadWallet?: (() => void) | undefined;
}

export interface ConfirmSheet<Q> {
  quote: Q | null;
  /** why there is no quote to show */
  error: Refusal | null;
  /** a refusal that came back before the wallet was asked */
  refusal: Refusal | null;
  /** the sheet is now for another account than the one the person read it for, or the wallet left the network */
  changed: { was: string | null } | null;
  /** refused as stale, and the page has not heard that the wallet moved: what it shows about the wallet is in doubt */
  doubted: boolean;
  /** whether the tick is asked for now */
  tickAsked: boolean;
  ticked: boolean;
  setTicked(next: boolean): void;
  /** the wallet is where the quote says, nothing is in doubt, and whatever tick is asked for is given */
  canConfirm: boolean;
  sending: boolean;
  /** Hands the quote that was shown back with the confirmation. */
  confirm(run: (quote: Q) => Promise<Outcome<object>>): void;
  /** "Read my wallet again", offered only while in doubt */
  readWallet: (() => void) | undefined;
  clearRefusal(): void;
}

/** Everything one confirm sheet does. Its markup shows what this returns and calls `confirm`. */
export function useConfirmSheet<Q extends { id: string }>(o: ConfirmSheetOptions<Q>): ConfirmSheet<Q> {
  const { open, wallet, walletAsked, about = "", tick } = o;
  const [quote, setQuote] = useState<Q | null>(null);
  const [error, setError] = useState<Refusal | null>(null);
  const [readAs, setReadAs] = useState<string | null>(null);
  const [ticked, setTicked] = useState(false);
  const { sending, refusal, send, clearRefusal } = useSheetSend(open, walletAsked, o.onClose, o.onSaidHere);
  const latest = useRef(o);
  latest.current = o;
  const key = walletKey(wallet);
  const asks = o.ask !== null;

  /** A new quote, for the wallet as the workspace knows it now. A quote works once, so a refused one is replaced too. */
  const requote = useCallback(() => {
    const { ask, accountOf } = latest.current;
    setTicked(false);
    if (!ask) {
      setQuote(null);
      setError(null);
      return;
    }
    const r = ask();
    if (r.ok) {
      const account = accountOf(r.quote);
      setQuote(r.quote);
      setError(null);
      // the first quote of a sheet is the one the person reads it for
      setReadAs((was) => was ?? account);
    } else {
      setQuote(null);
      setError({ plain: r.plain, code: r.code });
    }
  }, []);

  // Quoted when the sheet opens or first has something to ask, and again whenever the wallet's account or
  // network, or what the quote is about, changes under it. Before anything is painted, so that a sheet never
  // opens on what the last one showed.
  useLayoutEffect(() => {
    if (!open) {
      setQuote(null);
      setError(null);
      setReadAs(null);
      setTicked(false);
      return;
    }
    if (wallet.reading) return;
    requote();
  }, [open, key, about, asks, wallet.reading, requote]);

  const account = quote ? o.accountOf(quote) : wallet.account;
  const changed = sheetChanged(readAs, account, wallet);
  const doubted = refusal?.code === "quote_stale" && changed === null && !wallet.reading;
  const tickAsked = quote !== null && (tick === "always" || changed !== null);
  const signerOk = quote !== null && wallet.chainOk && sameAccount(wallet.account, o.accountOf(quote));
  const canConfirm = signerOk && !sending && !doubted && (!tickAsked || ticked);

  const confirm = (run: (quote: Q) => Promise<Outcome<object>>) => {
    if (!quote || !canConfirm) return;
    const shown = quote;
    // what the person has now read and confirmed: a later change is measured from here
    setReadAs(o.accountOf(shown));
    send(
      () => run(shown),
      (code) => {
        if (code === "quote_stale") requote();
      },
    );
  };

  const onReadWallet = o.onReadWallet;
  const readWallet =
    doubted && onReadWallet
      ? () => {
          // the refusal comes down: the page is about to know where the wallet is
          clearRefusal();
          onReadWallet();
        }
      : undefined;

  return { quote, error, refusal, changed, doubted, tickAsked, ticked, setTicked, canConfirm, sending, confirm, readWallet, clearRefusal };
}
