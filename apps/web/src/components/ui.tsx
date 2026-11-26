import { useEffect, useRef, useState, type ReactNode } from "react";
import type { EvidenceLabel } from "@remitweft/core";
import { LABEL_MEANING, invoiceStatusInfo, type Tone } from "../lib/status";
import type { InvoiceStatus } from "@remitweft/core";
import { explorerTx, shortHex } from "../lib/format";

export type IconName =
  | "check" | "cross" | "dash" | "copy" | "out" | "chain" | "pen" | "doc" | "plus" | "upload"
  | "download" | "wallet" | "alert" | "arrow" | "question" | "seal";

const PATHS: Record<IconName, ReactNode> = {
  check: <path d="M3.2 8.6l3 3 6.6-7.2" />,
  cross: <path d="M4 4l8 8M12 4l-8 8" />,
  dash: <path d="M4.5 8h7" />,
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
      <path d="M2.5 5.2A1.7 1.7 0 0 1 4.2 3.5h7.3v2" />
      <rect x="2.5" y="5.2" width="11" height="7.3" rx="1.6" />
      <circle cx="10.6" cy="8.8" r=".7" fill="currentColor" />
    </>
  ),
  alert: <path d="M8 2.8l5.6 9.7H2.4zM8 6.6v2.8M8 11h0" />,
  arrow: <path d="M3 8h9.5M9 4.5L12.5 8 9 11.5" />,
  question: (
    <>
      <path d="M6.1 6.2a2 2 0 1 1 3 1.7c-.7.4-1.1.8-1.1 1.6" />
      <path d="M8 11.8h0" />
    </>
  ),
  seal: (
    <>
      <circle cx="8" cy="7" r="3.6" />
      <path d="M6 10.2l-.9 3.3L8 12l2.9 1.5-.9-3.3" />
    </>
  ),
};

export function Icon({ name, size = 16, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {PATHS[name]}
    </svg>
  );
}

const LABEL_ICON: Record<EvidenceLabel, IconName> = { CHAIN: "chain", SIGNER: "pen", IMPORTED: "doc" };

/** CHAIN / SIGNER / IMPORTED: always an icon + the word, never colour alone. */
export function LabelChip({ kind, quiet }: { kind: EvidenceLabel; quiet?: boolean }) {
  return (
    <span className={`label label-${kind.toLowerCase()}${quiet ? " label-quiet" : ""}`} title={`${kind}: ${LABEL_MEANING[kind].long}`}>
      <Icon name={LABEL_ICON[kind]} size={12} />
      {kind}
    </span>
  );
}

export function StatusChip({ status }: { status: InvoiceStatus }) {
  const s = invoiceStatusInfo(status);
  return (
    <span className={`status status-${s.tone}`} title={s.blurb}>
      <span className="status-dot" aria-hidden="true" />
      {s.label}
    </span>
  );
}

export type { Tone };

export function useCopy() {
  const [copied, setCopied] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = async (text: string) => {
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
  };
  return { copied, copy };
}

export function CopyButton({ value, label, className = "" }: { value: string; label: string; className?: string }) {
  const { copied, copy } = useCopy();
  const done = copied === value;
  return (
    <button type="button" className={`icon-btn ${className}`} onClick={() => void copy(value)} aria-label={done ? "Copied" : `Copy ${label}`} title={done ? "Copied" : `Copy ${label}`}>
      <Icon name={done ? "check" : "copy"} size={14} />
    </button>
  );
}

/** A hash/address: monospace, shortened on screen, whole value copyable, optional explorer link. */
export function Hash({ value, label, tx, head = 8, tail = 6, full }: { value: string; label: string; tx?: boolean; head?: number; tail?: number; full?: boolean }) {
  return (
    <span className="hash">
      <code className="mono" title={value} translate="no">{full ? value : shortHex(value, head, tail)}</code>
      <CopyButton value={value} label={label} />
      {tx && (
        <a className="icon-btn" href={explorerTx(value)} target="_blank" rel="noreferrer" aria-label={`Open ${label} in the QIE explorer`} title="Open in the QIE explorer">
          <Icon name="out" size={14} />
        </a>
      )}
    </span>
  );
}

/** Native <dialog> wiring: showModal/close, Escape, backdrop click. */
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

export function Fact({ k, children, label, wide }: { k: string; children: ReactNode; label?: EvidenceLabel; wide?: boolean }) {
  return (
    <div className={`fact${wide ? " fact-wide" : ""}`}>
      <dt>{k}</dt>
      <dd>{children}</dd>
      {label && <span className="fact-label"><LabelChip kind={label} quiet /></span>}
    </div>
  );
}
