import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import type { EventView, InvoiceView, LedgerView } from "@remitweft/core";
import { formatQusdc, ratio, shortHex } from "../../lib/format";
import { CONFLICT_WORD, cellState, conflictOf, eventStatusInfo, invoiceEvidenceLabel, isDisplaced } from "../../lib/status";
import { useScrollCue } from "../../lib/useScrollCue";
import { Amount, CONFLICT_ICON, CodePill, EvidenceChip, ICON_BUTTON, Icon, Micro, StatusChip } from "../ui";
import { WeaveCanvas, type WeaveBuilder } from "../WeaveCanvas";
import { BOARD_PATCH, boardCells, boardModel, type BoardFlash, type BoardGeometry } from "./boardModel";

interface Props {
  view: LedgerView;
  flash: BoardFlash | null;
  rejection: { invoiceKey: string; eventKey: string; code: string; plain: string } | null;
  onInvoice(key: string): void;
  onEvent(key: string): void;
  onPair(invoiceKey: string, eventKey: string): void;
  onDismissRejection(): void;
}

const EVENT_DOT: Record<ReturnType<typeof eventStatusInfo>["tone"], string> = {
  full: "bg-chain",
  part: "bg-[linear-gradient(to_right,var(--ev-chain)_50%,transparent_50%)] ring-1 ring-inset ring-chain",
  ambiguous: "bg-hint",
  none: "bg-current opacity-35",
};

/** The hairline under a figure that says how much of it is covered, and by which kind of evidence. */
export function Meter({ chain, signer, whole, className = "" }: { chain: bigint | string; signer: bigint | string; whole: bigint | string; className?: string }) {
  const c = ratio(chain, whole);
  const s = ratio(signer, whole);
  return (
    <span aria-hidden="true" className={`relative block h-[3px] overflow-hidden rounded-full bg-line [.on-paper_&]:bg-ink/15 ${className}`}>
      <i className="absolute inset-y-0 left-0 bg-chain transition-[width] duration-500 motion-reduce:transition-none" style={{ width: `${c * 100}%` }} />
      <i className="absolute inset-y-0 bg-signer transition-[width,left] duration-500 motion-reduce:transition-none" style={{ left: `${c * 100}%`, width: `${s * 100}%` }} />
    </span>
  );
}

/** The crossing's caption at phone width. */
const CONFLICT_SHORT = { reference_displaced: "Displaced", over_cap: "Over cap", other: "Not counted" } as const;

const sumBy = (inv: InvoiceView, label: "CHAIN" | "SIGNER") => inv.allocations.filter((a) => a.label === label && !isDisplaced(a)).reduce((s, a) => s + BigInt(a.amount), 0n);

function InvoiceTag({ inv, onOpen }: { inv: InvoiceView; onOpen(): void }) {
  return (
    <button
      type="button"
      data-testid="invoice-tag"
      data-status={inv.status}
      onClick={onOpen}
      aria-label={`Invoice ${inv.endToEndId}, ${inv.creditorName}, ${formatQusdc(inv.amount)} QUSDC, ${inv.status}. Open evidence.`}
      className="relative z-10 grid w-full grid-cols-1 gap-2 rounded-xl border border-line bg-panel p-2 text-left transition-colors hover:border-bone/35 motion-reduce:transition-none sm:gap-2.5 sm:p-3.5"
    >
      <span className="flex items-center justify-between gap-2 max-sm:hidden">
        <EvidenceChip kind="IMPORTED" quiet />
        <StatusChip status={inv.status} evidence={invoiceEvidenceLabel(inv)} />
      </span>
      <span className="grid grid-cols-1 gap-0.5">
        <span className="flex min-w-0 items-center gap-1.5 text-[13.5px] leading-tight font-semibold tracking-[-0.02em] text-bone sm:text-[19px]">
          <Icon name="doc" size={11} className="text-imported sm:hidden" />
          <span className="sr-only sm:hidden">Imported: </span>
          <span className="min-w-0 truncate">{inv.endToEndId}</span>
        </span>
        <span className="truncate text-[12.5px] text-muted max-sm:hidden">{inv.creditorName}</span>
      </span>
      <span className="text-[16px] leading-none font-medium tracking-[-0.02em] text-bone sm:text-xl">
        <span className="sm:hidden">
          <Amount units={inv.amount} unit={false} />
        </span>
        <span className="max-sm:hidden">
          <Amount units={inv.amount} />
        </span>
      </span>
      <Meter chain={sumBy(inv, "CHAIN")} signer={sumBy(inv, "SIGNER")} whole={inv.amount} />
      <span className="sm:hidden">
        <StatusChip status={inv.status} evidence={invoiceEvidenceLabel(inv)} compact className="text-[9px]! tracking-[0.05em]!" />
      </span>
    </button>
  );
}

function TransferHead({ ev, view, onOpen }: { ev: EventView; view: LedgerView; onOpen(): void }) {
  const st = eventStatusInfo(ev);
  const to = view.invoices.find((i) => i.creditorWallet.toLowerCase() === ev.to.toLowerCase())?.creditorName;
  const ref = ev.refUetr ? view.invoices.find((i) => i.uetr.toLowerCase() === ev.refUetr?.toLowerCase())?.endToEndId : undefined;
  return (
    <button
      type="button"
      data-testid="transfer-head"
      onClick={onOpen}
      aria-label={`Transfer ${shortHex(ev.txHash)} of ${formatQusdc(ev.value)} QUSDC, ${st.label}. Open evidence.`}
      className="relative z-10 grid w-full grid-cols-1 content-center gap-2 self-center rounded-xl border border-line bg-panel p-2 text-left transition-colors hover:border-bone/35 motion-reduce:transition-none sm:p-3.5"
    >
      <span className="flex items-center justify-between gap-2">
        <EvidenceChip kind="CHAIN" quiet />
        <span className="font-mono text-[10px] tracking-[0.12em] text-muted uppercase max-sm:hidden">Transfer</span>
      </span>
      <span className="text-[16px] leading-none font-medium tracking-[-0.02em] text-bone sm:text-xl">
        <span className="sm:hidden">
          <Amount units={ev.value} unit={false} />
        </span>
        <span className="max-sm:hidden">
          <Amount units={ev.value} />
        </span>
      </span>
      <span className="grid grid-cols-1 gap-0.5">
        <code translate="no" className="truncate font-mono text-[10.5px] text-bone/80 sm:text-[11.5px]">
          <span className="sm:hidden">{shortHex(ev.txHash, 4, 4)}</span>
          <span className="max-sm:hidden">{shortHex(ev.txHash, 6, 4)}</span>
        </code>
        {to ? <span className="truncate text-[12.5px] text-muted max-sm:hidden">to {to}</span> : null}
      </span>
      <Meter chain={ev.allocated} signer={0n} whole={ev.value} className="[&>i:first-child]:bg-bone/70" />
      <span className="flex items-start gap-1.5 font-mono text-[9px] leading-tight tracking-[0.05em] text-bone/85 uppercase sm:items-center sm:text-[10px] sm:tracking-[0.1em]">
        <span aria-hidden="true" className={`mt-[2px] size-1.5 shrink-0 rounded-full sm:mt-0 ${EVENT_DOT[st.tone]}`} />
        <span className="min-w-0">
          {st.label}
          {ref ? <span className="text-muted max-sm:hidden"> · carries {ref}</span> : null}
        </span>
      </span>
    </button>
  );
}

/**
 * The woven ledger board. Invoices hang as warp threads, transfers run across as weft, and each
 * crossing is a button that asks one question: did this transfer pay this invoice?
 *
 * A crossing is empty, a hint ("not evidence": amber, dashed), referenced on chain (jade, CHAIN),
 * signed (periwinkle, SIGNER), part filled, or just refused (a red cross). The cloth is drawn on a
 * canvas behind the buttons; every crossing also says what it is in words, and to a screen reader.
 */
export function LedgerBoard({ view, flash, rejection, onInvoice, onEvent, onPair, onDismissRejection }: Props) {
  const grid = useRef<HTMLDivElement>(null);
  const scroller = useScrollCue<HTMLDivElement>();
  const [geometry, setGeometry] = useState<BoardGeometry | null>(null);
  const rejectedInvoice = rejection ? view.invoices.find((i) => i.invoiceKey === rejection.invoiceKey) : undefined;
  const cols = view.invoices.length;
  const rows = view.events.length;

  // Where the columns and rows are, measured from the page: the cloth is drawn to meet them.
  useEffect(() => {
    const el = grid.current;
    if (!el) return;
    const measure = () => {
      const box = el.getBoundingClientRect();
      const tags = [...el.querySelectorAll<HTMLElement>("[data-col]")].map((t) => t.getBoundingClientRect());
      const heads = [...el.querySelectorAll<HTMLElement>("[data-row]")].map((h) => h.getBoundingClientRect());
      const fringe = el.querySelector<HTMLElement>("[data-fringe]")?.getBoundingClientRect();
      if (tags.length === 0) return setGeometry(null);
      setGeometry({
        cols: tags.map((t) => ({ x: t.left + t.width / 2 - box.left, top: t.bottom - box.top - 2 })),
        rows: heads.map((h) => ({ y: h.top + h.height / 2 - box.top, from: h.right - box.left - 2 })),
        right: box.width - 14,
        bottom: (fringe ? fringe.top - box.top : box.height - 40) + 6,
        fringe: fringe ? Math.max(12, fringe.height - 14) : 24,
      });
    };
    measure();
    const resized = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    resized?.observe(el);
    return () => resized?.disconnect();
  }, [cols, rows]);

  const build = useCallback<WeaveBuilder>(
    ({ cell }, t) => (geometry ? boardModel(geometry, cell, view, boardCells(view, rejection), flash, t) : { warps: [], wefts: [], crossings: [], patch: 4 }),
    [geometry, view, rejection, flash],
  );

  return (
    <div data-testid="ledger-board">
      <div ref={scroller} className="scroll-cue overflow-x-auto">
        <div
          ref={grid}
          className="relative isolate grid w-full gap-x-(--gap) px-(--pad) pt-4 [--col:6.1rem] [--end:0rem] [--gap:0.375rem] [--head:6.25rem] [--pad:0.75rem] sm:pt-5 sm:[--col:12rem] sm:[--end:0.75rem] sm:[--gap:1rem] sm:[--head:13.25rem] sm:[--pad:1.25rem]"
          style={
            {
              gridTemplateColumns: `var(--head) repeat(${Math.max(cols, 1)}, minmax(var(--col), 1fr)) var(--end)`,
              // Never narrower than its columns: past that the board scrolls sideways, cloth and all.
              minWidth: `calc(var(--head) + ${Math.max(cols, 1)} * var(--col) + ${Math.max(cols, 1) + 1} * var(--gap) + var(--end) + 2 * var(--pad))`,
            } as CSSProperties
          }
        >
          <WeaveCanvas build={build} cell={3} className="pointer-events-none absolute inset-0 -z-10 size-full" testId="board-art" />

          <div className="flex items-end pb-3">
            <p className="max-w-[11rem] text-[12.5px] leading-snug text-muted max-sm:hidden">Each crossing asks one question: did this transfer pay this invoice?</p>
          </div>
          {view.invoices.map((inv) => (
            <div key={inv.invoiceKey} data-col className="mx-auto w-full max-w-[15rem] self-end">
              <InvoiceTag inv={inv} onOpen={() => onInvoice(inv.invoiceKey)} />
            </div>
          ))}
          <div aria-hidden="true" />

          {rows === 0 ? (
            <>
              <div data-testid="board-no-transfers" className="flex min-h-[8.5rem] items-center py-3">
                <p className="relative z-10 w-full rounded-xl border border-dashed border-line bg-panel p-3 text-[12.5px] leading-snug text-muted sm:p-3.5">
                  No transfers yet<span className="max-sm:hidden">. A payment will run across here, and until one does the invoices stay outstanding</span>.
                </p>
              </div>
              <div aria-hidden="true" style={{ gridColumn: `span ${Math.max(cols, 1) + 1}` }} />
            </>
          ) : null}

          {view.events.map((ev) => (
            <div key={ev.eventKey} className="contents">
              <div data-row className="flex min-h-[9.25rem] items-center py-3 sm:min-h-[9.75rem]">
                <TransferHead ev={ev} view={view} onOpen={() => onEvent(ev.eventKey)} />
              </div>
              {view.invoices.map((inv) => {
                const cs = cellState(inv, ev);
                const refused = rejection?.invoiceKey === inv.invoiceKey && rejection.eventKey === ev.eventKey;
                const fresh = flash?.invoiceKey === inv.invoiceKey && flash.eventKey === ev.eventKey;
                const pair = `${inv.endToEndId} and transfer ${shortHex(ev.txHash)}`;
                const aria = refused
                  ? `${pair}: refused, ${rejection?.code}. Open details.`
                  : cs.kind === "displaced"
                    ? `${pair}: a signed allocation here is not counted (${CONFLICT_WORD[conflictOf(cs.displaced[0] ?? {}) ?? "other"].toLowerCase()}). Open it to withdraw.`
                    : cs.kind === "allocated"
                      ? `${pair}: ${formatQusdc(cs.amount)} QUSDC assigned, ${cs.labels.join(" and ")}${cs.displaced.length > 0 ? ", and a signature that is not counted, to withdraw" : ""}. Open evidence.`
                    : cs.kind === "hint"
                      ? `${pair}: could fit, but that is a hint, not evidence. Open details.`
                      : `${pair}: no link. Open details.`;
                return (
                  <button
                    type="button"
                    key={inv.invoiceKey}
                    data-testid="crossing"
                    data-kind={refused ? "reject" : cs.kind}
                    onClick={() => onPair(inv.invoiceKey, ev.eventKey)}
                    aria-label={aria}
                    className="group relative grid grid-cols-1 place-items-center rounded-xl outline-offset-[-6px]"
                  >
                    {/* The patch's place: the cloth draws it; this ring only answers the pointer. */}
                    <span
                      aria-hidden="true"
                      className="rounded-md border border-transparent transition-colors group-hover:border-bone/30 motion-reduce:transition-none"
                      style={{ width: BOARD_PATCH + 14, height: BOARD_PATCH + 14 }}
                    />
                    <span key={`${cs.kind}-${refused}-${fresh ? flash?.at : ""}`} className={`absolute top-[calc(50%+3.1rem)] rounded-md bg-panel/90 px-1.5 py-1 ${fresh || refused ? "rise" : ""}`}>
                      {refused ? (
                        <span className="flex items-center gap-1.5 font-mono text-[10px] tracking-[0.1em] whitespace-nowrap text-bad uppercase">
                          <Icon name="cross" size={12} />
                          Refused
                        </span>
                      ) : cs.kind === "displaced" ? (
                        <span className="flex items-center gap-1.5 font-mono text-[10px] tracking-[0.1em] whitespace-nowrap text-bad uppercase">
                          <Icon name={CONFLICT_ICON[conflictOf(cs.displaced[0] ?? {}) ?? "other"]} size={12} />
                          {/* a phone's columns are narrow: the caption must not run under its neighbour's */}
                          <span className="max-sm:hidden">{CONFLICT_WORD[conflictOf(cs.displaced[0] ?? {}) ?? "other"]}</span>
                          <span className="sm:hidden">{CONFLICT_SHORT[conflictOf(cs.displaced[0] ?? {}) ?? "other"]}</span>
                        </span>
                      ) : cs.kind === "allocated" ? (
                        <span className="flex items-center gap-2 whitespace-nowrap">
                          {cs.labels.map((label) => (
                            <EvidenceChip key={label} kind={label} quiet />
                          ))}
                          <span className="num font-mono text-[11px] text-bone">{formatQusdc(cs.amount)}</span>
                          {cs.displaced.length > 0 ? (
                            <span className="flex items-center gap-1 font-mono text-[10px] tracking-[0.1em] text-bad uppercase">
                              <Icon name={CONFLICT_ICON[conflictOf(cs.displaced[0] ?? {}) ?? "other"]} size={11} />
                              <span className="max-sm:hidden">{CONFLICT_WORD[conflictOf(cs.displaced[0] ?? {}) ?? "other"]}</span>
                            </span>
                          ) : null}
                        </span>
                      ) : cs.kind === "hint" ? (
                        <span className="flex items-center gap-1.5 font-mono text-[10px] tracking-[0.1em] whitespace-nowrap text-hint uppercase">
                          <Icon name="question" size={12} />
                          Hint<span className="max-sm:hidden">, not evidence</span>
                        </span>
                      ) : (
                        <span className="flex items-center gap-1.5 font-mono text-[10px] tracking-[0.1em] whitespace-nowrap text-muted uppercase opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100 motion-reduce:transition-none">
                          <Icon name="plus" size={12} />
                          Allocate
                        </span>
                      )}
                    </span>
                  </button>
                );
              })}
              <div aria-hidden="true" />
            </div>
          ))}

          <div data-fringe aria-hidden="true" className="col-span-full h-12" />
        </div>
      </div>

      {rejection ? (
        <div role="alert" data-testid="board-rejection" className="shake mx-3 mb-4 flex items-start gap-3 rounded-xl border border-bad/45 bg-bad/[0.07] p-3.5 sm:mx-5 sm:mb-5">
          <Icon name="alert" size={16} className="mt-[3px] text-bad" />
          <div className="grid grid-cols-1 min-w-0 flex-1 gap-1.5">
            <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-[14px] font-medium text-bone">
              Refused{rejectedInvoice ? ` for ${rejectedInvoice.endToEndId}` : ""}
              <CodePill>{rejection.code}</CodePill>
            </p>
            <p className="text-[14px] leading-relaxed text-bone/80">{rejection.plain}</p>
          </div>
          <button type="button" className={`${ICON_BUTTON} -mt-1.5 -mr-1.5`} onClick={onDismissRejection} aria-label="Dismiss">
            <Icon name="cross" size={14} />
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** The board's legend: the three kinds of fact, and the one thing that is none of them. */
export function BoardLegend() {
  return (
    <ul aria-label="Evidence labels" className="flex flex-wrap items-center gap-x-2 gap-y-2">
      <li>
        <EvidenceChip kind="CHAIN" />
      </li>
      <li>
        <EvidenceChip kind="SIGNER" />
      </li>
      <li>
        <EvidenceChip kind="IMPORTED" />
      </li>
      <li className="flex items-center gap-1.5 pl-1.5 font-mono text-[10px] tracking-[0.12em] text-hint uppercase">
        <span aria-hidden="true" className="size-3 rounded-[3px] border border-dashed border-hint" />
        Hint, not evidence
      </li>
    </ul>
  );
}

export { Micro };
