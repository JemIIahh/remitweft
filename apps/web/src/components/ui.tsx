// RemitWeft's look, as classes and small parts: a black void, glass panels on it, one typeface, and
// white as the only accent. Every page takes its buttons, cards, chips and labels from here, so
// that they are one product with each other.
//
// What is in capitals, and only this: a field's or a row's label, a step's name, and the three
// evidence stamps (CHAIN, SIGNER, IMPORTED). Everything else is written as a sentence.

import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { EvidenceLabel, InvoiceStatus } from "@remitweft/core";
import { explorerTx, formatQusdc, shortHex } from "../lib/format";
import { LABEL_MEANING, invoiceStatusInfo, type ConflictKind, type Tone } from "../lib/status";

// ---- Classes -----------------------------------------------------------------------------------

const BUTTON_BASE =
  "inline-flex shrink-0 items-center justify-center gap-2 rounded-xl font-sans font-bold whitespace-nowrap transition-[background-color,border-color,box-shadow,color,opacity,transform] duration-300 motion-reduce:transition-none active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45 disabled:active:scale-100 aria-disabled:cursor-not-allowed aria-disabled:opacity-45";

/** A button's size: the usual one (48px tall), or the small one for a bar, a card's foot or a table row. */
const PILL = `${BUTTON_BASE} min-h-12 px-6 text-[15px]`;
const PILL_SM = `${BUTTON_BASE} min-h-10 px-4 text-[13.5px]`;

const PRIMARY_INK = "face-primary hover:shadow-glow-soft disabled:hover:shadow-none";
const SECONDARY_INK = "border border-white/10 bg-white/10 text-bone hover:border-white/20 hover:bg-white/20 disabled:hover:border-white/10 disabled:hover:bg-white/10";

/** The white button, running to grey: the one thing to do next. */
export const PRIMARY = `${PILL} ${PRIMARY_INK}`;
export const PRIMARY_SM = `${PILL_SM} ${PRIMARY_INK}`;
/** The glass button: another thing to do. */
export const SECONDARY = `${PILL} ${SECONDARY_INK}`;
export const SECONDARY_SM = `${PILL_SM} ${SECONDARY_INK}`;

/** A glass panel on the void. */
export const CARD = "rounded-3xl glass";
/** The one card a screen is about: darker, and further forward. */
export const CARD_HEAVY = "rounded-3xl glass-heavy";
/** The darker panel a card keeps its rows in. Nothing else sits inside a card. */
export const INNER = "rounded-2xl glass-inner";
/** The ledger board's card: the same edge, on an opaque ground, so that what stays put while the board scrolls can cover what passes under it. */
export const CARD_SOLID = "rounded-3xl border border-glass-border bg-panel shadow-glass";
/** A drawer from the right, and a window in the middle: the heaviest glass, over a dimmed and blurred page. */
export const SHEET_DRAWER = "flex h-full flex-col border-l border-glass-border bg-[#060606]/95 backdrop-blur-2xl";
export const SHEET_WINDOW = "flex max-h-[calc(100dvh-1.5rem)] flex-col overflow-hidden rounded-3xl border border-glass-border bg-[#060606]/95 shadow-2xl shadow-black backdrop-blur-2xl";
/** A sheet's foot: where its buttons are. */
export const SHEET_FOOT = "flex flex-wrap items-center justify-end gap-2 border-t border-rule px-6 py-4 sm:px-8";
/** A sheet's body: what scrolls between its head and its foot. */
export const SHEET_BODY = "grid grid-cols-1 content-start gap-6 overflow-y-auto px-6 py-6 sm:px-8";
/**
 * Where lines that come and go are shown, so that they never sit over what the page says: from
 * laptop width, the foot of the screen at the right; narrower, just above the nav that floats at
 * the foot. The region is as wide as the page's own column, so a toast lines up with its right edge.
 */
export const TOAST_REGION = "pointer-events-none fixed inset-x-0 bottom-24 z-40 px-4 sm:px-6 xl:bottom-6";
export const TOAST_COLUMN = "grid grid-cols-1 justify-items-center gap-2 xl:justify-items-end";
export const TOAST = "rise pointer-events-auto flex max-w-sm items-start gap-3 rounded-2xl border bg-[#0a0a0a]/95 px-5 py-3 text-sm leading-relaxed font-medium text-bone shadow-glass backdrop-blur-xl";
/** A card that is a way on: its edge lifts on hover and while a link inside has the keyboard. */
export const LINK_CARD = `${CARD} relative transition-colors duration-300 hover:border-white/30 has-[:focus-visible]:border-white/50 motion-reduce:transition-none`;

/** The label over a field or beside a row's value: small, bold, in capitals. */
export const MICRO = "font-sans text-[11px] leading-none font-bold tracking-[0.12em] text-soft uppercase";

/** A small glass pill: what the data is (a local fixture, mainnet), an address. */
export const GLASS_PILL =
  "inline-flex min-h-10 shrink-0 items-center gap-2 rounded-full border border-white/15 bg-black/40 px-4 font-sans text-[13px] font-bold whitespace-nowrap text-bone backdrop-blur-xl";

/** A page's headline. */
const H1 = "text-4xl leading-[1.05] font-bold tracking-tighter text-bone sm:text-5xl";
/** A landing section's headline. */
export const H2 = "text-4xl leading-[1.05] font-bold tracking-tight text-bone md:text-5xl";
/** A panel's title. */
export const PANEL_TITLE = "text-xl leading-snug font-bold tracking-tight text-bone";

/** A text field. Its edge is the only thing that says "type here", so it is 3:1 on the ground. */
export const FIELD =
  "min-h-12 w-full rounded-xl border border-dim bg-black/20 px-4 text-[15px] text-bone transition-colors duration-300 placeholder:text-muted hover:border-white/50 focus-visible:border-white motion-reduce:transition-none aria-invalid:border-bad";

/** A segmented control: one rounded track, the chosen choice a white pill. */
export const SEGMENTS = "inline-flex max-w-full items-center gap-1 rounded-xl border border-white/10 bg-black/30 p-1";
export const SEGMENT =
  "inline-flex min-h-9 shrink-0 items-center justify-center gap-2 rounded-lg px-4 font-sans text-sm font-medium whitespace-nowrap text-muted outline-offset-2 transition-colors duration-300 hover:bg-white/[0.08] hover:text-bone motion-reduce:transition-none aria-pressed:bg-white aria-pressed:text-black aria-pressed:hover:bg-white aria-[current=step]:bg-white aria-[current=step]:text-black aria-selected:bg-white aria-selected:text-black";

/** A small square icon button. */
export const ICON_BUTTON = "grid size-9 shrink-0 place-items-center rounded-lg text-muted transition-colors hover:bg-white/10 hover:text-bone motion-reduce:transition-none";
/** The round arrow at the foot of a card: the card's way on. It turns white when the card is pointed at. */
export const ICON_ROUND =
  "grid size-11 shrink-0 place-items-center rounded-full border border-white/10 bg-white/10 text-bone transition-colors duration-300 group-hover:border-white group-hover:bg-white group-hover:text-black motion-reduce:transition-none";

// ---- Icons -------------------------------------------------------------------------------------

export type IconName =
  | "check" | "cross" | "dash" | "copy" | "out" | "chain" | "pen" | "doc" | "plus" | "upload" | "download"
  | "wallet" | "alert" | "arrow" | "back" | "question" | "play" | "pause" | "menu" | "panel" | "route" | "board"
  | "ledger" | "shield" | "book" | "layers" | "terminal" | "replay" | "sliders" | "over";

const PATHS: Record<IconName, ReactNode> = {
  check: <path d="M3.2 8.6l3 3 6.6-7.2" />,
  cross: <path d="M4 4l8 8M12 4l-8 8" />,
  dash: <path d="M4.5 8h7" />,
  // past a cap: an arrow that rises through a line
  over: <path d="M2.6 8h10.8M8 13.4V2.8M5.2 5.4L8 2.6l2.8 2.8" />,
  copy: (
    <>
      <rect x="5.6" y="5.6" width="7.9" height="7.9" rx="1.6" />
      <path d="M10.4 5.6V4A1.5 1.5 0 0 0 8.9 2.5H4A1.5 1.5 0 0 0 2.5 4v4.9A1.5 1.5 0 0 0 4 10.4h1.6" />
    </>
  ),
  out: <path d="M9 3h4v4M13 3L7.4 8.6M11.5 9.6v2.4a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5.5a1 1 0 0 1 1-1h2.4" />,
  chain: (
    <>
      <path d="M6.6 9.4l2.8-2.8" />
      <path d="M7.2 4.6l.9-.9a2.5 2.5 0 0 1 3.5 3.5l-.9.9" />
      <path d="M8.8 11.4l-.9.9a2.5 2.5 0 0 1-3.5-3.5l.9-.9" />
    </>
  ),
  pen: (
    <>
      <path d="M3 13l.7-3.1 6.8-6.8a1.5 1.5 0 0 1 2.1 2.1L5.8 12.1z" />
      <path d="M9.4 4.3l2.1 2.1" />
    </>
  ),
  doc: (
    <>
      <path d="M4 2.5h5l3 3v8H4z" />
      <path d="M9 2.5v3h3M6.2 8.6h3.6M6.2 11h3.6" />
    </>
  ),
  plus: <path d="M8 3.5v9M3.5 8h9" />,
  upload: <path d="M8 11V3.5M5 6.3L8 3.4l3 2.9M3 12.5h10" />,
  download: <path d="M8 3v7.6M5 7.8l3 3 3-3M3 13h10" />,
  wallet: (
    <>
      <rect x="2" y="4" width="12" height="9" rx="1.6" />
      <path d="M2 6.5h9.5M10.5 9.6h1.5" />
    </>
  ),
  alert: <path d="M8 2.8l5.6 9.7H2.4zM8 6.6v2.8M8 11h0" />,
  arrow: <path d="M3 8h10M9 4l4 4-4 4" />,
  back: <path d="M13 8H3M7 4L3 8l4 4" />,
  question: (
    <>
      <path d="M6.1 6.2a2 2 0 1 1 3 1.7c-.7.4-1.1.8-1.1 1.6" />
      <path d="M8 11.8h0" />
    </>
  ),
  play: <path d="M5.2 3.4v9.2l7.4-4.6z" fill="currentColor" stroke="none" />,
  pause: <path d="M5.4 3.6v8.8M10.6 3.6v8.8" />,
  menu: <path d="M2 4.5h12M2 8h12M2 11.5h12" />,
  panel: (
    <>
      <rect x="1.8" y="2.8" width="12.4" height="10.4" rx="1.8" />
      <path d="M6 2.8v10.4" />
    </>
  ),
  // A path with stops: the judge path.
  route: (
    <>
      <circle cx="3.6" cy="12.2" r="1.5" />
      <circle cx="12.4" cy="3.8" r="1.5" />
      <path d="M5.1 12.2h4.4a2.1 2.1 0 0 0 0-4.2H6.5a2.1 2.1 0 0 1 0-4.2h4.4" />
    </>
  ),
  // Threads crossing: the board.
  board: <path d="M5 2v12M11 2v12M2 5h12M2 11h12" />,
  ledger: (
    <>
      <rect x="2.5" y="2.5" width="11" height="11" rx="1.6" />
      <path d="M5.4 6h5.2M5.4 8.6h5.2M5.4 11.2h3" />
    </>
  ),
  shield: (
    <>
      <path d="M8 2l5 1.8v3.9c0 3-2 5.2-5 6.3-3-1.1-5-3.3-5-6.3V3.8z" />
      <path d="M5.8 8.1l1.6 1.6 2.9-3.2" />
    </>
  ),
  book: (
    <>
      <circle cx="8" cy="8" r="6" />
      <path d="M6.2 6.3a1.9 1.9 0 0 1 3.7.5c0 1.3-1.9 1.6-1.9 2.8" />
      <path d="M8 11.5v.1" />
    </>
  ),
  layers: <path d="M8 2.2l5.8 3L8 8.2l-5.8-3zM2.2 8.2L8 11.2l5.8-3M2.2 11L8 14l5.8-3" />,
  terminal: (
    <>
      <rect x="1.8" y="2.8" width="12.4" height="10.4" rx="1.8" />
      <path d="M4.6 6.2L6.6 8l-2 1.8M8.4 10h3" />
    </>
  ),
  replay: <path d="M3 8a5 5 0 1 0 1.6-3.7M3 2.6v2.8h2.8" />,
  sliders: (
    <>
      <path d="M2.3 4.8h4M9.7 4.8h4M2.3 11.2h6.4M12.1 11.2h1.6" />
      <circle cx="8" cy="4.8" r="1.7" />
      <circle cx="10.4" cy="11.2" r="1.7" />
    </>
  ),
};

/** The mark for each reason a signature counts for nothing: struck out by a reference, or risen past a cap. */
export const CONFLICT_ICON: Record<ConflictKind, IconName> = { reference_displaced: "cross", over_cap: "over", other: "cross" };

export function Icon({ name, size = 16, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg
      className={`shrink-0 ${className ?? ""}`}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  );
}

// ---- Labels and chips --------------------------------------------------------------------------

/** The small label in capitals. */
export function Micro({
  children,
  className = "",
  as: As = "p",
  id,
}: {
  children: ReactNode;
  className?: string;
  as?: "p" | "span" | "h2" | "h3" | "div" | "dt";
  id?: string;
}) {
  return (
    <As id={id} className={`${MICRO} ${className}`}>
      {children}
    </As>
  );
}

const EVIDENCE: Record<EvidenceLabel, { icon: IconName; ink: string }> = {
  CHAIN: { icon: "chain", ink: "text-chain" },
  SIGNER: { icon: "pen", ink: "text-signer" },
  IMPORTED: { icon: "doc", ink: "text-imported" },
};

/**
 * CHAIN / SIGNER / IMPORTED, as a stamp: always an icon and the word, never the colour alone. The
 * colour is the word's and a thin edge's, and never a fill.
 */
export function EvidenceChip({ kind, quiet = false, className = "" }: { kind: EvidenceLabel; quiet?: boolean; className?: string }) {
  const { icon, ink } = EVIDENCE[kind];
  return (
    <span
      title={`${kind}: ${LABEL_MEANING[kind].long}`}
      data-evidence={kind}
      className={`inline-flex shrink-0 items-center gap-1.5 font-sans text-[10.5px] leading-none font-bold tracking-[0.1em] uppercase ${ink} ${
        quiet ? "" : "rounded-full border border-current/35 px-2.5 py-1.5"
      } ${className}`}
    >
      <Icon name={icon} size={12} />
      {kind}
    </span>
  );
}

const STATUS_DOT: Record<Tone, string> = {
  settled: "bg-[var(--dot)] shadow-[0_0_8px_var(--dot)]",
  partial: "bg-[linear-gradient(to_right,var(--dot)_50%,transparent_50%)] ring-1 ring-inset ring-[var(--dot)]",
  unresolved: "bg-hint",
  outstanding: "bg-current opacity-40",
};

/**
 * An invoice's status, in a word with a dot. The dot takes the colour of the evidence that covers
 * the invoice (CHAIN, SIGNER), amber when a payment fits and nothing proves it.
 */
export function StatusChip({ status, evidence = "CHAIN", compact = false, className = "" }: { status: InvoiceStatus; evidence?: EvidenceLabel; compact?: boolean; className?: string }) {
  const s = invoiceStatusInfo(status);
  const dot = evidence === "SIGNER" ? "var(--ev-signer)" : "var(--ev-chain)";
  return (
    <span
      title={s.blurb}
      data-status={status}
      className={`inline-flex shrink-0 items-center gap-1.5 font-sans leading-none font-medium whitespace-nowrap ${s.tone === "unresolved" ? "text-hint" : "text-bone"} ${
        compact ? "text-[11.5px]" : "rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-xs"
      } ${className}`}
      style={{ "--dot": dot } as CSSProperties}
    >
      <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${STATUS_DOT[s.tone]}`} />
      {s.label}
    </span>
  );
}

/** A plain chip with a dot: a transfer's state, a mode, a verdict. */
export function DotChip({
  children,
  dot = "bg-current opacity-40",
  className = "",
  title,
}: {
  children: ReactNode;
  dot?: string;
  className?: string;
  title?: string;
}) {
  return (
    <span
      title={title}
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1.5 font-sans text-xs leading-none font-medium whitespace-nowrap ${className}`}
    >
      <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${dot}`} />
      {children}
    </span>
  );
}

/** A machine code, as it is written: `event_overallocated`. */
export function CodePill({ children, tone = "bad" }: { children: ReactNode; tone?: "bad" | "plain" }) {
  return (
    <code
      translate="no"
      className={`inline-block max-w-full rounded-md border px-1.5 py-0.5 align-baseline font-mono text-[11px] leading-tight break-all ${
        tone === "bad" ? "border-bad/45 text-bad" : "border-white/15 text-soft"
      }`}
    >
      {children}
    </code>
  );
}

/** An amount of QUSDC: the figure large, the unit small and quiet beside it. */
export function Amount({ units, unit = true, className = "" }: { units: string | bigint; unit?: boolean; className?: string }) {
  return (
    <span className={`whitespace-nowrap ${className}`}>
      <span className="num">{formatQusdc(units)}</span>
      {unit ? <span className="ml-[0.4em] font-sans text-[max(0.5em,11px)] font-normal tracking-normal text-soft">QUSDC</span> : null}
    </span>
  );
}

// ---- Copy, hashes ------------------------------------------------------------------------------

export function useCopy() {
  const [copied, setCopied] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = useCallback(async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand("copy");
      } finally {
        ta.remove();
      }
    }
    setCopied(text);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(null), 1500);
  }, []);
  return { copied, copy };
}

export function CopyButton({ value, label, className = "" }: { value: string; label: string; className?: string }) {
  const { copied, copy } = useCopy();
  const done = copied === value;
  return (
    <button
      type="button"
      className={`${ICON_BUTTON} size-7 ${done ? "text-bone" : ""} ${className}`}
      onClick={() => void copy(value)}
      aria-label={done ? "Copied" : `Copy ${label}`}
      title={done ? "Copied" : `Copy ${label}`}
    >
      <Icon name={done ? "check" : "copy"} size={13} />
    </button>
  );
}

/** A hash or an address: mono in a small dark pill, shortened on screen, whole when copied, with a way to the explorer. */
export function Hash({
  value,
  label,
  tx = false,
  head = 8,
  tail = 6,
  full = false,
}: {
  value: string;
  label: string;
  tx?: boolean;
  head?: number;
  tail?: number;
  full?: boolean;
}) {
  return (
    <span className="inline-flex max-w-full min-w-0 items-center gap-0.5 align-middle">
      <code translate="no" title={value} className={`min-w-0 rounded-md bg-white/[0.06] px-2 py-1 font-mono text-[12.5px] text-bone ${full ? "break-all" : "truncate"}`}>
        {full ? value : shortHex(value, head, tail)}
      </code>
      <CopyButton value={value} label={label} />
      {tx ? (
        <a
          className={`${ICON_BUTTON} size-7`}
          href={explorerTx(value)}
          target="_blank"
          rel="noreferrer"
          aria-label={`Open ${label} in the QIE explorer`}
          title="Open in the QIE explorer"
        >
          <Icon name="out" size={13} />
        </a>
      ) : null}
    </span>
  );
}

/** One fact of a list, as a row: its label at the left, its value at the right, a hairline between rows. */
export function Fact({ k, children, label }: { k: string; children: ReactNode; label?: EvidenceLabel }) {
  return (
    <div className="flex min-h-14 flex-wrap items-center justify-between gap-x-6 gap-y-2 border-t border-rule py-3 first:border-t-0">
      <dt className={MICRO}>{k}</dt>
      <dd className="flex min-w-0 flex-wrap items-center justify-end gap-x-2 gap-y-1 text-right text-[15px] text-bone">
        {children}
        {label ? <EvidenceChip kind={label} quiet /> : null}
      </dd>
    </div>
  );
}

// ---- Dialogs -----------------------------------------------------------------------------------

/** Native <dialog> wiring: showModal and close, Escape, and a press on the backdrop. */
export function useDialog(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    const onCancel = (e: Event) => {
      e.preventDefault();
      onClose();
    };
    const onBackdrop = (e: MouseEvent) => {
      if (e.target === d) onClose();
    };
    d.addEventListener("cancel", onCancel);
    d.addEventListener("click", onBackdrop);
    return () => {
      d.removeEventListener("cancel", onCancel);
      d.removeEventListener("click", onBackdrop);
    };
  }, [onClose]);
  return ref;
}

/** The head of a drawer or a window: a label, the title, and the way out. */
export function DialogHead({
  kicker,
  title,
  titleId,
  children,
  onClose,
  closeLabel = "Close",
}: {
  kicker: ReactNode;
  title: ReactNode;
  titleId: string;
  children?: ReactNode;
  onClose: () => void;
  closeLabel?: string;
}) {
  return (
    <header className="flex items-start gap-4 border-b border-rule px-6 pt-6 pb-5 sm:px-8 sm:pt-8">
      <div className="grid min-w-0 flex-1 grid-cols-1 gap-3">
        <Micro>{kicker}</Micro>
        <h2 id={titleId} className="text-2xl leading-[1.1] font-bold tracking-tight text-bone wrap-anywhere">
          {title}
        </h2>
        {children ? <div className="max-w-xl text-[15px] leading-relaxed text-muted">{children}</div> : null}
      </div>
      <button type="button" className={`${ICON_BUTTON} -mt-1 -mr-2`} onClick={onClose} aria-label={closeLabel}>
        <Icon name="cross" size={16} />
      </button>
    </header>
  );
}

// ---- States ------------------------------------------------------------------------------------

/** A block that holds the place of something still loading. */
export function Skeleton({ className = "" }: { className?: string }) {
  return <span aria-hidden="true" className={`skeleton block ${className}`} />;
}

/** Nothing to show here yet: one line that says so, one sentence on what to do, and the thing to do. */
export function EmptyState({
  title,
  children,
  action,
  testId,
}: {
  title: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  testId?: string;
}) {
  return (
    <div data-testid={testId} className={`${CARD} flex flex-col items-start gap-6 p-6 sm:flex-row sm:items-center sm:justify-between sm:gap-8 sm:p-8`}>
      <div className="grid min-w-0 grid-cols-1 gap-2">
        <p className={PANEL_TITLE}>{title}</p>
        {children ? <div className="max-w-xl text-[15px] leading-relaxed text-muted">{children}</div> : null}
      </div>
      {action ? <div className="flex shrink-0 flex-wrap gap-2">{action}</div> : null}
    </div>
  );
}

/** Why something could not be shown, in words for a person, and a button to try again. */
export function ErrorState({ message, code, onRetry, retrying = false }: { message: string; code?: string; onRetry?: () => void; retrying?: boolean }) {
  return (
    <div role="alert" data-testid="error-state" className="grid grid-cols-1 gap-4 rounded-2xl border border-bad/50 bg-black/40 p-6 text-bone sm:flex sm:items-center sm:justify-between sm:gap-6">
      <p className="flex min-w-0 gap-3 text-[15px] leading-relaxed wrap-anywhere">
        <Icon name="alert" size={16} className="mt-1 text-bad" />
        <span>
          {message} {code ? <CodePill>{code}</CodePill> : null}
        </span>
      </p>
      {onRetry ? (
        <button type="button" aria-disabled={retrying} onClick={retrying ? undefined : onRetry} className={`${PRIMARY_SM} shrink-0`}>
          {retrying ? "Retrying…" : "Retry"}
        </button>
      ) : null}
    </div>
  );
}

/** A line a person is told, in a box. Its tone is the colour of its edge and its mark, never of its ground. */
export function Notice({ tone = "plain", icon, children, className = "" }: { tone?: "plain" | "hint" | "bad" | "ok" | "signer"; icon?: IconName; children: ReactNode; className?: string }) {
  const edge = tone === "hint" ? "border-hint/45" : tone === "bad" ? "border-bad/50" : tone === "ok" ? "border-chain/45" : tone === "signer" ? "border-signer/45" : "border-white/10";
  const mark = tone === "hint" ? "text-hint" : tone === "bad" ? "text-bad" : tone === "ok" ? "text-chain" : tone === "signer" ? "text-signer" : "text-muted";
  return (
    <div className={`flex min-w-0 items-start gap-3 rounded-xl border bg-white/[0.04] p-4 text-[14.5px] leading-relaxed text-bone ${edge} ${className}`}>
      {icon ? <Icon name={icon} size={16} className={`mt-[3px] ${mark}`} /> : null}
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

/**
 * A shell command that wraps between its words and never inside one: "--fixture" stays whole.
 * The text a person selects is the command, unchanged.
 */
export function CommandText({ text }: { text: string }) {
  const words = text.split(" ");
  return (
    <>
      {words.map((word, i) => (
        <span key={i}>
          {/* a box of its own: it moves to the next line whole, and breaks only if it is wider than the line */}
          <span className="inline-block max-w-full align-top wrap-anywhere">{word}</span>
          {i < words.length - 1 ? " " : null}
        </span>
      ))}
    </>
  );
}

// ---- Steps -------------------------------------------------------------------------------------

export interface Step {
  key: string;
  label: string;
}

/** From which width every step shows its name. Narrower, only the current one does. */
const NAMES = {
  sm: { rest: "max-sm:hidden", now: "max-sm:left-1/2 max-sm:-translate-x-1/2" },
  lg: { rest: "max-lg:hidden", now: "max-lg:left-1/2 max-lg:-translate-x-1/2" },
} as const;

/**
 * Steps on a line: a lit dot for each one reached, a dark one for each still ahead, and the
 * current one glowing. The dots are evenly spaced and every dot is a button. Where there is no
 * room for six names, only the current step keeps its own.
 * `fillMs` runs light along the line from the current step to the next one, for a path that plays.
 */
export function Stepper({
  steps,
  current,
  onGo,
  label,
  testId,
  stepTestId,
  fillMs,
  fillKey,
  numbered = true,
  namesFrom = "lg",
  className = "",
}: {
  steps: readonly Step[];
  current: number;
  onGo(index: number): void;
  label: string;
  testId?: string;
  stepTestId?: (step: Step, index: number) => string;
  fillMs?: number | null;
  fillKey?: string | number;
  /** whether a step's name carries its number ("1. Connect") */
  numbered?: boolean;
  namesFrom?: keyof typeof NAMES;
  className?: string;
}) {
  const last = Math.max(1, steps.length - 1);
  const names = NAMES[namesFrom];
  return (
    <nav aria-label={label} data-testid={testId} className={`min-w-0 ${className}`}>
      <ol className="relative flex justify-between pb-8">
        {/* the line the dots sit on: lit as far as the current step, and filling toward the next while it plays */}
        <li aria-hidden="true" className="absolute top-4 right-4 left-4 h-0.5 -translate-y-1/2 bg-white/10">
          <i className="absolute inset-y-0 left-0 bg-white/60 transition-[width] duration-500 motion-reduce:transition-none" style={{ width: `${(current / last) * 100}%` }} />
          {fillMs && current < last ? (
            <i key={fillKey} className="stage-fill absolute inset-y-0 bg-white/60" style={{ left: `${(current / last) * 100}%`, width: `${100 / last}%`, "--stage-ms": `${fillMs}ms` } as CSSProperties} />
          ) : null}
        </li>
        {steps.map((step, i) => {
          const reached = i <= current;
          const now = i === current;
          const side = i === 0 ? "left-0" : i === steps.length - 1 ? "right-0" : "left-1/2 -translate-x-1/2";
          return (
            <li key={step.key} className="relative z-10">
              <button
                type="button"
                data-testid={stepTestId?.(step, i)}
                aria-current={now ? "step" : undefined}
                aria-label={`Step ${i + 1}: ${step.label}`}
                onClick={() => onGo(i)}
                className="group relative block rounded-full"
              >
                <span
                  aria-hidden="true"
                  className={`grid size-8 place-items-center rounded-full border-2 text-xs font-bold transition-[background-color,border-color,box-shadow,color] duration-300 motion-reduce:transition-none ${
                    now ? "border-white bg-white text-black shadow-glow" : reached ? "border-white bg-white text-black" : "border-white/20 bg-black text-muted group-hover:border-white/50 group-hover:text-bone"
                  }`}
                >
                  {now ? <i className="size-2 rounded-full bg-black" /> : reached ? <Icon name="check" size={14} /> : i + 1}
                </span>
                <span
                  aria-hidden="true"
                  className={`absolute top-11 text-[11px] leading-none font-bold tracking-[0.08em] whitespace-nowrap uppercase transition-colors motion-reduce:transition-none ${side} ${
                    reached ? "text-bone" : "text-muted group-hover:text-bone"
                  } ${now ? (i === 0 || i === steps.length - 1 ? "" : names.now) : names.rest}`}
                >
                  {numbered ? `${i + 1}. ` : ""}
                  {step.label}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

// ---- Page furniture ----------------------------------------------------------------------------

/** A section's head: its title, and a few words or a button at its far end. */
export function SectionRule({ title, aside, id }: { title: ReactNode; aside?: ReactNode; id?: string }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-6 gap-y-3">
      <h2 id={id} className="min-w-0 text-2xl leading-tight font-bold tracking-tight text-bone wrap-anywhere">
        {title}
      </h2>
      {aside ? <div className="flex min-w-0 items-center gap-3 text-sm text-muted">{aside}</div> : null}
    </div>
  );
}

/** The head of an app page: the headline in two tones (white, then fading to grey), and a line under it. */
export function PageHead({ title, muted, children, titleId }: { title: ReactNode; muted?: ReactNode; children?: ReactNode; titleId?: string }) {
  return (
    <header className="grid grid-cols-1 gap-4">
      <h1 id={titleId} className={`${H1} text-balance wrap-anywhere`}>
        {title}
        {muted ? (
          <>
            {" "}
            <span className="text-fade">{muted}</span>
          </>
        ) : null}
      </h1>
      {children ? <div className="max-w-2xl text-lg leading-relaxed font-light text-pretty text-muted">{children}</div> : null}
    </header>
  );
}

export type { Tone };
