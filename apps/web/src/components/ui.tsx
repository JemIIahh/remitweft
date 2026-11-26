// RemitWeft's look, as classes and small parts: a near-black ground, bone type, hairlines, pills,
// and tiny uppercase mono labels. Every page takes its buttons, cards, chips and labels from here,
// so that they are one product with each other.

import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { EvidenceLabel, InvoiceStatus } from "@remitweft/core";
import { explorerTx, formatQusdc, shortHex } from "../lib/format";
import { LABEL_MEANING, invoiceStatusInfo, type ConflictKind, type Tone } from "../lib/status";

// ---- Classes -----------------------------------------------------------------------------------

const PILL_BASE =
  "inline-flex shrink-0 items-center justify-center gap-2 rounded-full font-mono font-medium tracking-[0.12em] whitespace-nowrap uppercase transition-colors motion-reduce:transition-none disabled:cursor-not-allowed disabled:opacity-45 aria-disabled:cursor-not-allowed aria-disabled:opacity-45";

/** A pill's size: the usual one (44px tall), or the small one for a card's foot or a table row. */
export const PILL = `${PILL_BASE} min-h-11 px-5 text-[11px]`;
export const PILL_SM = `${PILL_BASE} min-h-9 px-3.5 text-[10.5px]`;

const PRIMARY_INK =
  "bg-bone text-ink hover:bg-white disabled:hover:bg-bone [.on-paper_&]:bg-ink [.on-paper_&]:text-bone [.on-paper_&]:hover:bg-black";
const SECONDARY_INK =
  "border border-line bg-raised text-bone hover:border-bone/40 disabled:hover:border-line [.on-paper_&]:border-ink/25 [.on-paper_&]:bg-transparent [.on-paper_&]:text-ink [.on-paper_&]:hover:border-ink/60";

/** The bone pill: the one thing to do next. */
export const PRIMARY = `${PILL} ${PRIMARY_INK}`;
export const PRIMARY_SM = `${PILL_SM} ${PRIMARY_INK}`;
/** The raised dark pill: another thing to do. */
export const SECONDARY = `${PILL} ${SECONDARY_INK}`;
export const SECONDARY_SM = `${PILL_SM} ${SECONDARY_INK}`;

/** A rounded panel on the ground. */
export const CARD = "rounded-2xl border border-line bg-panel";
/** A card that is a way on: its border lifts on hover and while a link inside has the keyboard. */
export const LINK_CARD = `${CARD} relative transition-colors hover:border-bone/30 has-[:focus-visible]:border-bone/50 motion-reduce:transition-none`;

/** The tiny uppercase label over or beside what it names. */
export const MICRO = "font-mono text-[10.5px] leading-none tracking-[0.14em] text-soft uppercase";

/** A page's headline, in the display type. */
export const H1 = "text-[2.15rem] leading-[1.02] font-semibold tracking-[-0.04em] text-bone sm:text-5xl";
/** A landing section's headline. */
export const H2 = "text-[2.1rem] leading-[1.03] font-semibold tracking-[-0.04em] text-bone md:text-[3.4rem]";
/** A panel's title. */
export const PANEL_TITLE = "text-lg leading-snug font-medium tracking-[-0.02em] text-bone";

/** A link in running text. */
export const TEXT_LINK =
  "text-bone underline decoration-bone/40 underline-offset-4 transition-colors hover:decoration-bone motion-reduce:transition-none [.on-paper_&]:text-ink [.on-paper_&]:decoration-ink/40";

/** A text field. Its edge is the only thing that says "type here", so it is 3:1 on the ground. */
export const FIELD =
  "min-h-11 w-full rounded-xl border border-dim bg-ink px-3 text-bone transition-colors placeholder:text-muted hover:border-bone/60 motion-reduce:transition-none aria-invalid:border-bad";

/** A segmented control: one rounded track, the chosen choice filled. */
export const SEGMENTS = "inline-flex max-w-full items-center gap-1 rounded-full border border-line bg-panel p-1";
export const SEGMENT =
  "inline-flex min-h-9 shrink-0 items-center gap-2 rounded-full px-3.5 font-mono text-[10.5px] tracking-[0.12em] whitespace-nowrap text-muted uppercase transition-colors hover:text-bone motion-reduce:transition-none aria-pressed:bg-bone aria-pressed:text-ink aria-[current=step]:bg-bone aria-[current=step]:text-ink aria-selected:bg-bone aria-selected:text-ink";

/** A round icon button. */
export const ICON_BUTTON =
  "grid size-9 shrink-0 place-items-center rounded-full text-muted transition-colors hover:bg-raised hover:text-bone motion-reduce:transition-none [.on-paper_&]:text-ink/60 [.on-paper_&]:hover:bg-ink/10 [.on-paper_&]:hover:text-ink";
/** The round arrow at the foot of a card: the card's way on. */
export const ICON_ROUND =
  "grid size-11 shrink-0 place-items-center rounded-full bg-bone text-ink transition-transform motion-reduce:transition-none [.on-paper_&]:bg-ink [.on-paper_&]:text-bone";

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
      strokeWidth="1.4"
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

/** The tiny label, with the jade mark after it when it heads something. */
export function Micro({
  children,
  marker = false,
  className = "",
  as: As = "p",
  id,
}: {
  children: ReactNode;
  marker?: boolean;
  className?: string;
  as?: "p" | "span" | "h2" | "h3" | "div" | "dt";
  id?: string;
}) {
  return (
    <As id={id} className={`${MICRO} ${className}`}>
      {children}
      {marker ? (
        <span aria-hidden="true" className="text-chain">
          {" "}
          &gt;
        </span>
      ) : null}
    </As>
  );
}

const EVIDENCE: Record<EvidenceLabel, { icon: IconName; ink: string }> = {
  CHAIN: { icon: "chain", ink: "text-chain" },
  SIGNER: { icon: "pen", ink: "text-signer" },
  IMPORTED: { icon: "doc", ink: "text-imported" },
};

/** CHAIN / SIGNER / IMPORTED: always an icon and the word, never the colour alone. */
export function EvidenceChip({ kind, quiet = false, className = "" }: { kind: EvidenceLabel; quiet?: boolean; className?: string }) {
  const { icon, ink } = EVIDENCE[kind];
  return (
    <span
      title={`${kind}: ${LABEL_MEANING[kind].long}`}
      data-evidence={kind}
      className={`inline-flex shrink-0 items-center gap-1.5 font-mono text-[10px] leading-none tracking-[0.12em] uppercase ${ink} ${
        quiet ? "" : "rounded-full border border-current/30 px-2 py-[5px]"
      } ${className}`}
    >
      <Icon name={icon} size={11} />
      {kind}
    </span>
  );
}

const STATUS_DOT: Record<Tone, string> = {
  settled: "bg-[var(--dot)]",
  partial: "bg-[linear-gradient(to_right,var(--dot)_50%,transparent_50%)] ring-1 ring-inset ring-[var(--dot)]",
  unresolved: "bg-hint",
  outstanding: "bg-current opacity-35",
};

/**
 * An invoice's status, in a word with a dot. The dot takes the colour of the evidence that covers
 * the invoice (jade CHAIN, periwinkle SIGNER), amber when a payment fits and nothing proves it.
 */
export function StatusChip({ status, evidence = "CHAIN", compact = false, className = "" }: { status: InvoiceStatus; evidence?: EvidenceLabel; compact?: boolean; className?: string }) {
  const s = invoiceStatusInfo(status);
  const dot = evidence === "SIGNER" ? "var(--ev-signer)" : "var(--ev-chain)";
  return (
    <span
      title={s.blurb}
      data-status={status}
      className={`inline-flex shrink-0 items-center gap-1.5 font-mono leading-none whitespace-nowrap uppercase ${
        compact ? "text-[9.5px] tracking-[0.1em]" : "rounded-full border border-current/25 px-2.5 py-[5px] text-[10.5px] tracking-[0.12em]"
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
  dot = "bg-current opacity-35",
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
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border border-current/25 px-2.5 py-[5px] font-mono text-[10.5px] leading-none tracking-[0.12em] whitespace-nowrap uppercase ${className}`}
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
        tone === "bad" ? "border-bad/40 text-bad" : "border-current/25 text-soft"
      }`}
    >
      {children}
    </code>
  );
}

/** An amount of QUSDC: the figure in the text's type, the unit small and mono beside it. */
export function Amount({ units, unit = true, className = "" }: { units: string | bigint; unit?: boolean; className?: string }) {
  return (
    <span className={`whitespace-nowrap ${className}`}>
      <span className="num">{formatQusdc(units)}</span>
      {unit ? <span className="ml-[0.35em] font-mono text-[0.58em] font-normal tracking-[0.1em] text-soft">QUSDC</span> : null}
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
      className={`${ICON_BUTTON} size-7 ${done ? "text-chain" : ""} ${className}`}
      onClick={() => void copy(value)}
      aria-label={done ? "Copied" : `Copy ${label}`}
      title={done ? "Copied" : `Copy ${label}`}
    >
      <Icon name={done ? "check" : "copy"} size={13} />
    </button>
  );
}

/** A hash or an address: mono, shortened on screen, whole when copied, with a way to the explorer. */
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
      <code translate="no" title={value} className={`min-w-0 font-mono text-[12.5px] text-bone [.on-paper_&]:text-ink ${full ? "break-all" : "truncate"}`}>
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

/** One fact of a list: its name, its value, and which kind of fact it is when that matters. */
export function Fact({ k, children, label }: { k: string; children: ReactNode; label?: EvidenceLabel }) {
  return (
    <div className="grid min-h-12 grid-cols-[8.5rem_minmax(0,1fr)] items-center gap-x-4 gap-y-1 border-t border-rule py-2 first:border-t-0 max-sm:grid-cols-1 max-sm:gap-y-1.5 max-sm:py-2.5">
      <dt className={MICRO}>{k}</dt>
      <dd className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[14px] text-bone [.on-paper_&]:text-ink">
        {children}
        {label ? <EvidenceChip kind={label} quiet className="ml-auto" /> : null}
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
    <header className="flex items-start gap-4 border-b border-line px-5 pt-5 pb-4 sm:px-7 sm:pt-6">
      <div className="grid grid-cols-1 min-w-0 flex-1 gap-2.5">
        <Micro marker>{kicker}</Micro>
        <h2 id={titleId} className="text-[1.6rem] leading-[1.08] font-semibold tracking-[-0.03em] text-bone wrap-anywhere">
          {title}
        </h2>
        {children ? <div className="max-w-xl text-[14px] leading-relaxed text-muted">{children}</div> : null}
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
  art,
  testId,
}: {
  title: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  art?: ReactNode;
  testId?: string;
}) {
  return (
    <div data-testid={testId} className={`${CARD} relative isolate flex flex-col items-start gap-5 overflow-hidden p-6 sm:flex-row sm:items-center sm:justify-between sm:gap-8 sm:p-7`}>
      {art}
      <div className="grid grid-cols-1 min-w-0 gap-1.5">
        <p className="text-lg leading-snug font-medium tracking-[-0.02em] text-bone">{title}</p>
        {children ? <div className="max-w-xl text-[14.5px] leading-relaxed text-muted">{children}</div> : null}
      </div>
      {action ? <div className="flex shrink-0 flex-wrap gap-2">{action}</div> : null}
    </div>
  );
}

/** Why something could not be shown, in words for a person, and a button to try again. */
export function ErrorState({ message, code, onRetry, retrying = false }: { message: string; code?: string; onRetry?: () => void; retrying?: boolean }) {
  return (
    <div role="alert" data-testid="error-state" className="grid grid-cols-1 gap-4 rounded-2xl border border-bad/45 bg-bad/[0.06] p-5 text-bone sm:flex sm:items-center sm:justify-between sm:gap-6">
      <p className="flex min-w-0 gap-3 text-[14.5px] leading-relaxed wrap-anywhere">
        <span aria-hidden="true" className="mt-[0.6em] size-1.5 shrink-0 rounded-full bg-bad" />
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

/** A line a person is told, in a box. */
export function Notice({ tone = "plain", icon, children, className = "" }: { tone?: "plain" | "hint" | "bad" | "ok" | "signer"; icon?: IconName; children: ReactNode; className?: string }) {
  const ink =
    tone === "hint"
      ? "border-hint/40 bg-hint/[0.07]"
      : tone === "bad"
        ? "border-bad/45 bg-bad/[0.07]"
        : tone === "ok"
          ? "border-chain/40 bg-chain/[0.07]"
          : tone === "signer"
            ? "border-signer/40 bg-signer/[0.07]"
            : "border-line bg-raised";
  const mark = tone === "hint" ? "text-hint" : tone === "bad" ? "text-bad" : tone === "ok" ? "text-chain" : tone === "signer" ? "text-signer" : "text-muted";
  return (
    <div className={`flex min-w-0 items-start gap-3 rounded-xl border p-3.5 text-[14px] leading-relaxed text-bone ${ink} ${className}`}>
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

// ---- Page furniture ----------------------------------------------------------------------------

/** A numbered section's head: "01  Invoices", a hairline to the right edge, and a few words at its end. */
export function SectionRule({ n, title, aside, id }: { n: number; title: ReactNode; aside?: ReactNode; id?: string }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
      <h2 id={id} className="flex min-w-0 items-baseline gap-3 text-[16px] font-medium tracking-[-0.01em] text-bone">
        <span aria-hidden="true" className="font-mono text-[12px] text-muted">
          {String(n).padStart(2, "0")}
        </span>
        <span className="min-w-0 wrap-anywhere">{title}</span>
      </h2>
      <span aria-hidden="true" className="h-px min-w-6 flex-1 bg-line" />
      {aside ? <div className="flex min-w-0 items-center gap-2 text-[13px] text-muted">{aside}</div> : null}
    </div>
  );
}

/**
 * The head of an app page: a tiny label, the headline in two tones (bone, then muted), a line
 * under it, and the page's own swatch of cloth at its right.
 */
export function PageHead({
  label,
  title,
  muted,
  children,
  art,
  titleId,
}: {
  label: ReactNode;
  title: ReactNode;
  muted?: ReactNode;
  children?: ReactNode;
  art?: ReactNode;
  titleId?: string;
}) {
  return (
    <header className={`relative isolate grid grid-cols-1 content-center gap-3.5 ${art ? "lg:min-h-[10.5rem]" : ""}`}>
      {art ? (
        <div className="pointer-events-none absolute -inset-y-3 right-0 -z-10 hidden w-[22rem] [mask-image:linear-gradient(to_bottom,black_65%,transparent)] lg:block">{art}</div>
      ) : null}
      <Micro marker>{label}</Micro>
      <h1 id={titleId} className={`${H1} text-balance wrap-anywhere ${art ? "lg:max-w-[calc(100%-21rem)]" : ""}`}>
        {title}
        {muted ? (
          <>
            {" "}
            <span className="text-muted sm:block">{muted}</span>
          </>
        ) : null}
      </h1>
      {children ? <div className={`max-w-2xl text-[15px] leading-relaxed text-pretty text-muted ${art ? "lg:max-w-[min(42rem,calc(100%-21rem))]" : ""}`}>{children}</div> : null}
    </header>
  );
}

export type { Tone };
