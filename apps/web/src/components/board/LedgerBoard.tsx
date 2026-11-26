import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FocusEvent, type KeyboardEvent } from "react";
import type { EventView, InvoiceView, LedgerView } from "@remitweft/core";
import { formatQusdc, ratio, shortHex } from "../../lib/format";
import { CONFLICT_WORD, cellState, conflictOf, eventStatusInfo, invoiceEvidenceLabel, isDisplaced } from "../../lib/status";
import { Amount, CONFLICT_ICON, CodePill, EvidenceChip, ICON_BUTTON, Icon, Micro, SEGMENT, SEGMENTS, StatusChip } from "../ui";
import { WeaveCanvas, prefersReducedMotion, type WeaveBuilder } from "../WeaveCanvas";
import { BOARD_PATCH, BOARD_SIZES, boardCells, boardDensity, boardFocus, boardModel, boardWidth, type BoardDensity, type BoardFlash, type BoardGeometry } from "./boardModel";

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
      className="relative z-10 grid w-full grid-cols-1 gap-2 rounded-xl border border-line bg-panel p-2.5 text-left transition-colors hover:border-bone/35 motion-reduce:transition-none phone:p-2 roomy:gap-2.5 roomy:p-3.5"
    >
      <span className="flex items-center justify-between gap-2 dense:hidden">
        <EvidenceChip kind="IMPORTED" quiet />
        <StatusChip status={inv.status} evidence={invoiceEvidenceLabel(inv)} />
      </span>
      <span className="grid grid-cols-1 gap-0.5">
        <span className="flex min-w-0 items-center gap-1.5 text-[15px] leading-tight font-semibold tracking-[-0.02em] text-bone phone:text-[13.5px] roomy:text-[19px]">
          <Icon name="doc" size={11} className="text-imported roomy:hidden" />
          <span className="sr-only roomy:hidden">Imported: </span>
          <span className="min-w-0 truncate">{inv.endToEndId}</span>
        </span>
        <span className="truncate text-[12.5px] text-muted phone:hidden">{inv.creditorName}</span>
      </span>
      <span className="text-[16px] leading-none font-medium tracking-[-0.02em] text-bone roomy:text-xl">
        <span className="hidden phone:inline">
          <Amount units={inv.amount} unit={false} />
        </span>
        <span className="phone:hidden">
          <Amount units={inv.amount} />
        </span>
      </span>
      <Meter chain={sumBy(inv, "CHAIN")} signer={sumBy(inv, "SIGNER")} whole={inv.amount} />
      <span className="roomy:hidden">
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
      className="relative z-10 grid w-full grid-cols-1 content-center gap-2 self-center rounded-xl border border-line bg-panel p-2.5 text-left transition-colors hover:border-bone/35 motion-reduce:transition-none phone:p-2 roomy:p-3.5"
    >
      <span className="flex items-center justify-between gap-2">
        <EvidenceChip kind="CHAIN" quiet />
        <span className="font-mono text-[10px] tracking-[0.12em] text-muted uppercase dense:hidden">Transfer</span>
      </span>
      <span className="text-[16px] leading-none font-medium tracking-[-0.02em] text-bone roomy:text-xl">
        <span className="hidden phone:inline">
          <Amount units={ev.value} unit={false} />
        </span>
        <span className="phone:hidden">
          <Amount units={ev.value} />
        </span>
      </span>
      <span className="grid grid-cols-1 gap-0.5">
        <code translate="no" className="truncate font-mono text-[10.5px] text-bone/80 roomy:text-[11.5px]">
          <span className="hidden phone:inline">{shortHex(ev.txHash, 4, 4)}</span>
          <span className="phone:hidden">{shortHex(ev.txHash, 6, 4)}</span>
        </code>
        {to ? <span className="truncate text-[12.5px] text-muted phone:hidden">to {to}</span> : null}
      </span>
      <Meter chain={ev.allocated} signer={0n} whole={ev.value} className="[&>i:first-child]:bg-bone/70" />
      <span className="flex items-start gap-1.5 font-mono text-[9px] leading-tight tracking-[0.05em] text-bone/85 uppercase roomy:items-center roomy:text-[10px] roomy:tracking-[0.1em]">
        <span aria-hidden="true" className={`mt-[2px] size-1.5 shrink-0 rounded-full roomy:mt-0 ${EVENT_DOT[st.tone]}`} />
        <span className="min-w-0">
          {st.label}
          {ref ? <span className="text-muted phone:hidden"> · carries {ref}</span> : null}
        </span>
      </span>
    </button>
  );
}

/** How many invoices lie past each edge of the board's window, for the cue that says so. */
interface Beyond {
  left: number;
  right: number;
}

/**
 * The woven ledger board. Invoices hang as warp threads, transfers run across as weft, and each
 * crossing is a button that asks one question: did this transfer pay this invoice?
 *
 * A crossing is empty, a hint ("not evidence": amber, dashed), referenced on chain (jade, CHAIN),
 * signed (periwinkle, SIGNER), part filled, or just refused (a red cross). The cloth is drawn on a
 * canvas behind the buttons; every crossing also says what it is in words, and to a screen reader.
 *
 * With more invoices than fit, the columns tighten first; then the board scrolls sideways under
 * transfer heads that stay put, with a fading edge and a button that says how many more there are
 * (the arrow keys, Home and End do the same once the board has the keyboard). A large ledger opens
 * on what still needs attention, with what is settled folded away behind one switch.
 */
export function LedgerBoard({ view: whole, flash, rejection, onInvoice, onEvent, onPair, onDismissRejection }: Props) {
  const grid = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const [geometry, setGeometry] = useState<BoardGeometry | null>(null);
  const [width, setWidth] = useState(0);
  const [beyond, setBeyond] = useState<Beyond>({ left: 0, right: 0 });
  const [showAll, setShowAll] = useState(false);

  // What is drawn: the whole ledger, or (for a large one) only what still needs attention. Whatever was just
  // refused or just changed stays in view.
  const keep = useMemo(
    () => ({
      invoiceKeys: [rejection?.invoiceKey, flash?.invoiceKey].filter((k): k is string => !!k),
      eventKeys: [rejection?.eventKey, flash?.eventKey].filter((k): k is string => !!k),
    }),
    [rejection?.invoiceKey, rejection?.eventKey, flash?.invoiceKey, flash?.eventKey],
  );
  const focus = useMemo(() => boardFocus(whole, showAll, keep), [whole, showAll, keep]);
  const view = focus.view;
  const rejectedInvoice = rejection ? whole.invoices.find((i) => i.invoiceKey === rejection.invoiceKey) : undefined;
  const cols = view.invoices.length;
  const rows = view.events.length;
  const density: BoardDensity = boardDensity(width, cols);
  const size = BOARD_SIZES[density];

  // The board's own width decides how its columns are drawn.
  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    const read = () => setWidth(el.clientWidth);
    read();
    const resized = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(read);
    resized?.observe(el);
    return () => resized?.disconnect();
  }, []);

  // Where the columns and rows are, measured from the page: the cloth is drawn to meet them. A transfer's head
  // stays put while the board scrolls, so its weft is measured from where the head belongs, not from where it is.
  useEffect(() => {
    const el = grid.current;
    if (!el) return;
    const measure = () => {
      const box = el.getBoundingClientRect();
      const tags = [...el.querySelectorAll<HTMLElement>("[data-col]")].map((t) => t.getBoundingClientRect());
      const heads = [...el.querySelectorAll<HTMLElement>("[data-row]")].map((h) => h.getBoundingClientRect());
      const fringe = el.querySelector<HTMLElement>("[data-fringe]")?.getBoundingClientRect();
      if (tags.length === 0) return setGeometry(null);
      const pad = Number.parseFloat(getComputedStyle(el).paddingLeft) || 0;
      setGeometry({
        cols: tags.map((t) => ({ x: t.left + t.width / 2 - box.left, top: t.bottom - box.top - 2 })),
        rows: heads.map((h) => ({ y: h.top + h.height / 2 - box.top, from: pad + h.width - 2 })),
        right: box.width - 14,
        bottom: (fringe ? fringe.top - box.top : box.height - 40) + 6,
        fringe: fringe ? Math.max(12, fringe.height - 14) : 24,
      });
    };
    measure();
    const resized = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    resized?.observe(el);
    return () => resized?.disconnect();
  }, [cols, rows, density]);

  // How many invoices lie past each edge: under the transfer heads on the left, beyond the window on the right.
  const readBeyond = useCallback(() => {
    const el = scroller.current;
    const g = grid.current;
    if (!el || !g) return;
    const box = el.getBoundingClientRect();
    const leftEdge = box.left + size.pad + size.head;
    let left = 0;
    let right = 0;
    for (const tag of g.querySelectorAll<HTMLElement>("[data-col]")) {
      const r = tag.getBoundingClientRect();
      if (r.left + r.width / 2 < leftEdge) left += 1;
      else if (r.right > box.right + 6) right += 1;
    }
    setBeyond((was) => (was.left === left && was.right === right ? was : { left, right }));
  }, [size.pad, size.head]);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    readBeyond();
    el.addEventListener("scroll", readBeyond, { passive: true });
    const resized = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(readBeyond);
    resized?.observe(el);
    if (grid.current) resized?.observe(grid.current);
    return () => {
      el.removeEventListener("scroll", readBeyond);
      resized?.disconnect();
    };
  }, [readBeyond, cols, rows, density]);

  /** One window's worth of invoices to the side, landing on a column's edge. */
  const page = useCallback(
    (direction: 1 | -1) => {
      const el = scroller.current;
      if (!el) return;
      const step = size.col + size.gap;
      const visible = Math.max(1, Math.floor((el.clientWidth - size.pad - size.head - size.gap) / step));
      const target = Math.round((el.scrollLeft + direction * visible * step) / step) * step;
      el.scrollTo({ left: Math.max(0, target), behavior: prefersReducedMotion() ? "auto" : "smooth" });
    },
    [size.col, size.gap, size.pad, size.head],
  );

  // Arrow keys scroll a focused region by themselves. Home and End go to the first and the last invoice.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    const el = e.currentTarget;
    if (e.key === "Home") el.scrollTo({ left: 0 });
    else if (e.key === "End") el.scrollTo({ left: el.scrollWidth });
    else if (e.key === "PageDown") page(1);
    else if (e.key === "PageUp") page(-1);
    else return;
    e.preventDefault();
  };

  // Whatever takes the keyboard is brought into the window: clear of the transfer heads on the left, inside the
  // edge on the right. (A browser's own scroll-to-focus does not know that the heads cover part of the board.)
  const reveal = (e: FocusEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    const target = e.target as HTMLElement;
    if (target === el || target.closest("[data-row]")) return;
    const box = el.getBoundingClientRect();
    const r = target.getBoundingClientRect();
    const leftEdge = box.left + size.pad + size.head + size.gap;
    const rightEdge = box.right - size.pad;
    if (r.left < leftEdge) el.scrollBy({ left: r.left - leftEdge });
    else if (r.right > rightEdge) el.scrollBy({ left: Math.min(r.right - rightEdge, r.left - leftEdge) });
  };

  const build = useCallback<WeaveBuilder>(
    ({ cell }, t) => (geometry ? boardModel(geometry, cell, view, boardCells(view, rejection), flash, t) : { warps: [], wefts: [], crossings: [], patch: 4 }),
    [geometry, view, rejection, flash],
  );

  const scrolls = beyond.left + beyond.right > 0;
  // A cell that stays at the left while the board scrolls: opaque from the board's edge to its own, so that the
  // cloth passes under it, with a soft edge where threads come out from beneath.
  const stuck =
    "sticky left-(--pad) z-20 before:absolute before:inset-y-0 before:-left-(--pad) before:right-[-0.25rem] before:-z-10 before:bg-panel after:pointer-events-none after:absolute after:inset-y-0 after:left-[calc(100%+0.25rem)] after:w-5 after:bg-linear-to-r after:from-panel after:to-transparent after:opacity-0 after:transition-opacity group-data-[under=true]/board:after:opacity-100 motion-reduce:after:transition-none";

  return (
    <div data-testid="ledger-board" data-density={density} data-folded={focus.foldable && !showAll}>
      {focus.foldable ? (
        <div data-testid="board-fold" className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5 border-b border-line px-4 py-3 sm:px-5">
          <p className="min-w-0 text-[13px] leading-snug text-muted">
            {showAll
              ? `All ${focus.total.invoices} invoices and ${focus.total.transfers} transfers.`
              : `${cols} of ${focus.total.invoices} invoices, ${rows} of ${focus.total.transfers} transfers. What is settled is folded away.`}
          </p>
          <div className={SEGMENTS} role="group" aria-label="How much of the ledger the board shows">
            <button type="button" aria-pressed={!showAll} onClick={() => setShowAll(false)} className={SEGMENT} data-testid="board-fold-open">
              Needs attention<span className="num ml-1.5 opacity-70">{focus.total.invoices - focus.folded.invoices}</span>
            </button>
            <button type="button" aria-pressed={showAll} onClick={() => setShowAll(true)} className={SEGMENT} data-testid="board-fold-all">
              All<span className="num ml-1.5 opacity-70">{focus.total.invoices}</span>
            </button>
          </div>
        </div>
      ) : null}

      {cols === 0 && focus.foldable ? (
        <div data-testid="board-all-settled" className="grid grid-cols-1 justify-items-start gap-3 px-4 py-8 sm:px-5">
          <p className="flex items-center gap-2 text-[15px] text-bone">
            <Icon name="check" size={15} className="text-chain" />
            Nothing here needs attention: every invoice is settled.
          </p>
          <button type="button" className={`${SEGMENT} rounded-full border border-line`} onClick={() => setShowAll(true)}>
            Show all {focus.total.invoices}
          </button>
        </div>
      ) : (
        <div ref={frame} className="relative">
          <div
            ref={scroller}
            role="group"
            tabIndex={scrolls ? 0 : -1}
            aria-label={`Ledger board: ${cols} ${cols === 1 ? "invoice" : "invoices"} across, ${rows} ${rows === 1 ? "transfer" : "transfers"} down${scrolls ? ". It scrolls sideways: use the arrow keys, Home and End" : ""}.`}
            onKeyDown={onKeyDown}
            onFocus={reveal}
            data-testid="board-scroll"
            data-more-right={beyond.right > 0}
            className="board-scroll group/board overflow-x-auto outline-offset-[-3px] focus-visible:outline-2 focus-visible:outline-bone/70"
            data-under={beyond.left > 0}
            style={{ scrollPaddingLeft: size.pad + size.head + size.gap, scrollPaddingRight: size.pad } as CSSProperties}
          >
            <div
              ref={grid}
              className={`relative isolate grid w-full gap-x-(--gap) px-(--pad) ${scrolls ? "pt-14" : "pt-4 sm:pt-5"}`}
              style={
                {
                  "--col": `${size.col}px`,
                  "--head": `${size.head}px`,
                  "--gap": `${size.gap}px`,
                  "--pad": `${size.pad}px`,
                  "--end": `${size.end}px`,
                  gridTemplateColumns: `var(--head) repeat(${Math.max(cols, 1)}, minmax(var(--col), 1fr)) var(--end)`,
                  // Never narrower than its columns: past that the board scrolls sideways, cloth and all.
                  minWidth: boardWidth(density, cols),
                } as CSSProperties
              }
            >
              <WeaveCanvas build={build} cell={3} className="pointer-events-none absolute inset-0 -z-10 size-full" testId="board-art" />

              <div className={`${stuck} flex items-end pb-3`}>
                <p className="max-w-[11rem] text-[12.5px] leading-snug text-muted dense:hidden">Each crossing asks one question: did this transfer pay this invoice?</p>
              </div>
              {view.invoices.map((inv) => (
                <div key={inv.invoiceKey} data-col className="mx-auto w-full max-w-[15rem] self-end">
                  <InvoiceTag inv={inv} onOpen={() => onInvoice(inv.invoiceKey)} />
                </div>
              ))}
              <div aria-hidden="true" />

              {rows === 0 ? (
                <>
                  <div data-testid="board-no-transfers" className={`${stuck} flex min-h-[8.5rem] items-center py-3`}>
                    <p className="relative z-10 w-full rounded-xl border border-dashed border-line bg-panel p-3 text-[12.5px] leading-snug text-muted roomy:p-3.5">
                      {focus.foldable && !showAll ? (
                        "No transfer here still needs attention."
                      ) : (
                        <>
                          No transfers yet<span className="dense:hidden">. A payment will run across here, and until one does the invoices stay outstanding</span>.
                        </>
                      )}
                    </p>
                  </div>
                  <div aria-hidden="true" style={{ gridColumn: `span ${Math.max(cols, 1) + 1}` }} />
                </>
              ) : null}

              {view.events.map((ev) => (
                <div key={ev.eventKey} className="contents">
                  <div data-row className={`${stuck} flex min-h-[9.25rem] items-center py-3 roomy:min-h-[9.75rem]`}>
                    <TransferHead ev={ev} view={whole} onOpen={() => onEvent(ev.eventKey)} />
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
                              <span className="phone:hidden">{CONFLICT_WORD[conflictOf(cs.displaced[0] ?? {}) ?? "other"]}</span>
                              <span className="hidden phone:inline">{CONFLICT_SHORT[conflictOf(cs.displaced[0] ?? {}) ?? "other"]}</span>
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
                                  <span className="dense:hidden">{CONFLICT_WORD[conflictOf(cs.displaced[0] ?? {}) ?? "other"]}</span>
                                </span>
                              ) : null}
                            </span>
                          ) : cs.kind === "hint" ? (
                            <span className="flex items-center gap-1.5 font-mono text-[10px] tracking-[0.1em] whitespace-nowrap text-hint uppercase">
                              <Icon name="question" size={12} />
                              <span>
                                Hint<span className="dense:hidden">, not evidence</span>
                              </span>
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

          {/* What lies past each edge, and the way to it. Outside the scrolling window, so they stay where they are. */}
          {beyond.right > 0 ? (
            <button
              type="button"
              data-testid="board-more-right"
              onClick={() => page(1)}
              aria-label={`${beyond.right} more ${beyond.right === 1 ? "invoice" : "invoices"} to the right. Scroll to them.`}
              className="absolute top-2.5 right-2.5 z-30 inline-flex min-h-9 items-center gap-1.5 rounded-full border border-bone/35 bg-raised px-3 font-mono text-[10.5px] tracking-[0.1em] text-bone uppercase transition-colors hover:border-bone/70 motion-reduce:transition-none"
            >
              <span className="num">{beyond.right}</span> more
              <Icon name="arrow" size={12} />
            </button>
          ) : null}
          {beyond.left > 0 ? (
            <button
              type="button"
              data-testid="board-more-left"
              onClick={() => page(-1)}
              aria-label={`${beyond.left} ${beyond.left === 1 ? "invoice" : "invoices"} back to the left. Scroll to them.`}
              style={{ left: size.pad + size.head + size.gap }}
              className="absolute top-2.5 z-30 inline-flex min-h-9 items-center gap-1.5 rounded-full border border-bone/35 bg-raised px-3 font-mono text-[10.5px] tracking-[0.1em] text-bone uppercase transition-colors hover:border-bone/70 motion-reduce:transition-none"
            >
              <Icon name="back" size={12} />
              <span className="num">{beyond.left}</span> back
            </button>
          ) : null}
        </div>
      )}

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
