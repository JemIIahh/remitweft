import type { ReactNode } from "react";
import type { EventView, EvidenceLabel, InvoiceView, LedgerView } from "@remitweft/core";
import { formatQusdc, plural, shortHex } from "../../lib/format";
import { CONFLICT_WORD, conflictOf, eventStatusInfo, invoiceEvidenceLabel, isDisplaced, type ConflictKind } from "../../lib/status";
import { Meter } from "../board/LedgerBoard";
import { Amount, CARD, CONFLICT_ICON, DotChip, EvidenceChip, ICON_ROUND, Icon, LINK_CARD, MICRO, StatusChip } from "../ui";

const SOURCE_TEXT: Record<InvoiceView["source"], string> = {
  sample: "Sample pain.001 file",
  uploaded: "Uploaded pain.001 file",
  gateway: "QIE gateway record",
};

const sumBy = (inv: InvoiceView, label: "CHAIN" | "SIGNER") => inv.allocations.filter((a) => a.label === label && !isDisplaced(a)).reduce((s, a) => s + BigInt(a.amount), 0n);

/**
 * An invoice, as one of the grid's cards: its status and amount at the top, its name and supplier,
 * the kinds of evidence behind it, how much of it is covered, and at its foot where it came from
 * and the round arrow that opens its evidence (the whole card is that link).
 */
export function InvoiceCard({ inv, onOpen, action }: { inv: InvoiceView; onOpen(): void; action?: ReactNode }) {
  const kinds: EvidenceLabel[] = ["IMPORTED", ...(["CHAIN", "SIGNER"] as const).filter((k) => inv.allocations.some((a) => a.label === k && !isDisplaced(a)))];
  const conflicted = inv.allocations.filter(isDisplaced);
  const displaced = conflicted.length;
  return (
    <li data-testid="invoice-card" data-status={inv.status} className={`${LINK_CARD} group flex min-w-0 flex-col p-6 sm:p-8`}>
      <div className="flex items-center gap-3">
        <StatusChip status={inv.status} evidence={invoiceEvidenceLabel(inv)} />
        <span className="ml-auto text-2xl leading-tight font-bold tracking-tight text-bone">
          <Amount units={inv.amount} />
        </span>
      </div>
      <h3 className="mt-6 text-xl leading-snug font-bold tracking-tight text-bone">{inv.endToEndId}</h3>
      <p className="mt-1 truncate text-[15px] text-muted">{inv.creditorName}</p>
      <ul aria-label="Kinds of fact behind this invoice" className="mt-4 flex flex-wrap gap-2">
        {kinds.map((kind) => (
          <li key={kind}>
            <EvidenceChip kind={kind} />
          </li>
        ))}
        {displaced > 0 ? (
          <li>
            <DisplacedChip count={displaced} kind={conflictOf(conflicted[0] ?? {}) ?? "other"} />
          </li>
        ) : null}
      </ul>
      <div className="mt-6 grid grid-cols-1 gap-2">
        <Meter chain={sumBy(inv, "CHAIN")} signer={sumBy(inv, "SIGNER")} whole={inv.amount} />
        <p className="text-sm text-muted">
          <span className="num text-bone">{formatQusdc(inv.allocated)}</span> of <span className="num">{formatQusdc(inv.amount)}</span> covered by evidence
        </p>
      </div>
      {action ? <div className="relative z-10 mt-6 flex flex-wrap gap-2">{action}</div> : null}
      <div className="mt-auto flex items-center gap-4 pt-8">
        <div className="grid min-w-0 flex-1 grid-cols-1 gap-1">
          <p className="truncate text-sm leading-snug text-bone">{SOURCE_TEXT[inv.source]}</p>
          <p translate="no" className="truncate font-mono text-[12px] text-muted">
            {inv.msgId}
          </p>
        </div>
        <button type="button" onClick={onOpen} aria-label={`Open the evidence for ${inv.endToEndId}`} className={`${ICON_ROUND} after:absolute after:inset-0 after:rounded-3xl after:content-['']`}>
          <Icon name="arrow" size={16} className="transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none motion-reduce:group-hover:translate-x-0" />
        </button>
      </div>
    </li>
  );
}

/** A signature that no longer counts (displaced by a reference, or over a cap): shown, counted nowhere, waiting to be withdrawn. */
export function DisplacedChip({ count = 1, kind = "reference_displaced" }: { count?: number; kind?: ConflictKind }) {
  const word = CONFLICT_WORD[kind];
  return (
    <span
      data-testid="displaced-chip"
      data-kind={kind}
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1.5 font-sans text-xs leading-none font-medium text-bad ${kind === "over_cap" ? "border-dashed border-bad/70" : "border-bad/55"}`}
    >
      <Icon name={CONFLICT_ICON[kind]} size={12} />
      {count > 1 ? `${count} ${word.toLowerCase()}` : word}
    </span>
  );
}

/** The grid's last place: a way to bring more instructions in. */
export function ImportCard({ onImport }: { onImport(): void }) {
  return (
    <li className="flex min-h-56 min-w-0">
      <button
        type="button"
        onClick={onImport}
        data-testid="import-card"
        className="group flex w-full flex-col items-start justify-between gap-6 rounded-3xl border border-dashed border-dim p-6 text-left transition-colors duration-300 hover:border-white/50 hover:bg-white/[0.03] motion-reduce:transition-none sm:p-8"
      >
        <span className="grid size-11 grid-cols-1 place-items-center rounded-full border border-white/15 text-muted transition-colors duration-300 group-hover:border-white/40 group-hover:text-bone motion-reduce:transition-none">
          <Icon name="plus" size={16} />
        </span>
        <span className="grid grid-cols-1 gap-2">
          <span className="text-xl leading-snug font-bold tracking-tight text-bone">Import pain.001</span>
          <span className="max-w-[18rem] text-[15px] leading-relaxed text-muted">Add instructions from a file. Importing the same file twice changes nothing.</span>
        </span>
      </button>
    </li>
  );
}

const EVENT_DOT: Record<ReturnType<typeof eventStatusInfo>["tone"], string> = {
  full: "bg-chain",
  part: "bg-[linear-gradient(to_right,var(--ev-chain)_50%,transparent_50%)] ring-1 ring-inset ring-chain",
  ambiguous: "bg-hint",
  none: "bg-current opacity-35",
};

/** The transfers the ledger relies on, as rows: what the chain says, and how much of each is assigned. */
export function TransferList({ view, onOpen }: { view: LedgerView; onOpen(eventKey: string): void }) {
  const nameOf = (address: string) => view.invoices.find((i) => i.creditorWallet.toLowerCase() === address.toLowerCase())?.creditorName;
  const refOf = (ev: EventView) => (ev.refUetr ? view.invoices.find((i) => i.uetr.toLowerCase() === ev.refUetr?.toLowerCase())?.endToEndId : undefined);
  if (view.events.length === 0) {
    return <p className={`${CARD} p-6 text-[15px] text-muted sm:p-8`}>No QUSDC transfers to these suppliers yet. Invoices stay outstanding until evidence arrives.</p>;
  }
  return (
    <ul className={`${CARD} overflow-hidden`} data-testid="transfer-list">
      {view.events.map((ev) => {
        const st = eventStatusInfo(ev);
        const ref = refOf(ev);
        return (
          <li key={ev.eventKey} className="group relative grid grid-cols-1 items-center gap-x-6 gap-y-4 border-t border-rule p-6 transition-colors duration-300 first:border-t-0 hover:bg-white/[0.03] motion-reduce:transition-none sm:px-8 md:grid-cols-[minmax(0,1.5fr)_minmax(0,1.3fr)_minmax(0,1fr)_auto]">
            <div className="grid grid-cols-1 min-w-0 gap-2">
              <div className="flex items-center gap-3">
                <EvidenceChip kind="CHAIN" />
                <code translate="no" className="truncate rounded-md bg-white/[0.06] px-2 py-1 font-mono text-[12.5px] text-bone">
                  {shortHex(ev.txHash, 8, 6)}
                </code>
              </div>
              <p className="num text-sm text-muted">
                Block {ev.blockNumber.toLocaleString("en-US")}, log {ev.logIndex}
              </p>
            </div>
            <div className="grid grid-cols-1 min-w-0 gap-1">
              <p className="truncate text-[15px] text-bone">to {nameOf(ev.to) ?? shortHex(ev.to, 6, 4)}</p>
              <p className="truncate text-sm text-muted">{ref ? `Carries ${ref}'s reference in its calldata` : ev.refUetr ? "Carries a reference that matches no invoice" : "A plain transfer: it carries no reference"}</p>
            </div>
            <div className="grid grid-cols-1 justify-items-start gap-2 md:justify-items-end">
              <span className="text-2xl leading-tight font-bold tracking-tight text-bone">
                <Amount units={ev.value} />
              </span>
              <DotChip dot={EVENT_DOT[st.tone]} className={st.tone === "ambiguous" ? "text-hint" : ""}>
                {st.label}
              </DotChip>
            </div>
            <button type="button" onClick={() => onOpen(ev.eventKey)} aria-label={`Open the evidence for transfer ${shortHex(ev.txHash)}`} className={`${ICON_ROUND} justify-self-end after:absolute after:inset-0 after:content-[''] max-md:absolute max-md:top-6 max-md:right-6`}>
              <Icon name="arrow" size={16} className="transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none motion-reduce:group-hover:translate-x-0" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

interface Stat {
  label: string;
  units: string;
  note: string;
  kinds: EvidenceLabel[];
  testId: string;
}

/** The ledger's four totals, each a block of its own, each saying which kind of fact it is. */
export function StatBlocks({ view }: { view: LedgerView }) {
  const stats: Stat[] = [
    { label: "Owed", units: view.totals.due, note: `What the file says, across ${plural(view.invoices.length, "invoice")}.`, kinds: ["IMPORTED"], testId: "stat-owed" },
    { label: "Settled by evidence", units: view.totals.allocated, note: "Covered by a reference or a signature.", kinds: ["CHAIN", "SIGNER"], testId: "stat-settled" },
    { label: "Still owed", units: view.totals.outstanding, note: "Owed, less what evidence covers.", kinds: [], testId: "stat-outstanding" },
    { label: "On chain, not assigned", units: view.totals.unallocatedOnChain, note: "Arrived, and tied to no invoice.", kinds: ["CHAIN"], testId: "stat-unassigned" },
  ];
  return (
    <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2 sm:gap-6 xl:grid-cols-4" data-testid="stats">
      {stats.map((stat) => (
        <div key={stat.label} data-testid={stat.testId} className={`${CARD} flex min-w-0 flex-col gap-4 p-6`}>
          <dt className={`${MICRO} leading-tight`}>{stat.label}</dt>
          <dd className="grid grid-cols-1 gap-2">
            <span className="block text-4xl leading-none font-bold tracking-tight text-bone">
              <Amount units={stat.units} />
            </span>
            <span className="block text-sm leading-snug text-muted">{stat.note}</span>
          </dd>
          <dd className="mt-auto border-t border-rule pt-4">
            {/* one line, one height, whatever it holds: the four feet stay on one line across the row */}
            <span className="flex h-4 items-center gap-3">
              {stat.kinds.length === 0 ? <span className="text-[10.5px] leading-none font-bold tracking-[0.1em] text-muted uppercase">Derived</span> : null}
              {stat.kinds.map((kind) => (
                <EvidenceChip key={kind} kind={kind} quiet />
              ))}
            </span>
          </dd>
        </div>
      ))}
    </dl>
  );
}
