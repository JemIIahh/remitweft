import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FocusEvent, type KeyboardEvent } from "react";
import type { EventView, InvoiceView, LedgerView } from "@remitweft/core";
import { formatQusdc, ratio, shortHex } from "../../lib/format";
import { CONFLICT_WORD, cellState, conflictOf, eventStatusInfo, invoiceEvidenceLabel, isDisplaced } from "../../lib/status";
import { prefersReducedMotion } from "../../lib/motion";
import { Amount, CONFLICT_ICON, CodePill, EvidenceChip, ICON_BUTTON, Icon, Micro, SECONDARY_SM, SEGMENT, SEGMENTS, StatusChip } from "../ui";
import { Knot } from "./Knot";
import { BOARD_SIZES, boardCells, boardDensity, boardFocus, boardWidth, type BoardDensity, type BoardFlash } from "./boardModel";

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
    <span aria-hidden="true" className={`relative block h-[3px] overflow-hidden rounded-full bg-white/10 ${className}`}>
      <i className="absolute inset-y-0 left-0 bg-chain transition-[width] duration-500 motion-reduce:transition-none" style={{ width: `${c * 100}%` }} />
      <i className="absolute inset-y-0 bg-signer transition-[width,left] duration-500 motion-reduce:transition-none" style={{ left: `${c * 100}%`, width: `${s * 100}%` }} />
    </span>
  );
}

/** An invoice's tag or a transfer's head: the one inner panel a thread hangs from, and a way to its evidence. */
const TAG =
  "relative z-10 grid w-full grid-cols-1 rounded-2xl border border-white/10 bg-[#050505] p-3 text-left transition-colors duration-300 hover:border-white/30 motion-reduce:transition-none phone:rounded-xl phone:p-2 roomy:p-4";

/** What is written under a crossing's knot. */
const SAY = "flex items-center gap-1.5 text-xs font-medium whitespace-nowrap";

/** The pill that says how many invoices lie past an edge, and goes to them. */
const MORE =
  "absolute top-3 z-30 inline-flex min-h-8 items-center gap-2 rounded-full border border-white/25 bg-black/80 px-3 text-xs font-bold text-bone backdrop-blur-xl transition-colors duration-300 hover:border-white/60 motion-reduce:transition-none";

// The threads, as thin clean lines. An invoice's hangs: quieter, the file's word. A transfer's runs across: bright,
// the chain's word, with a little light. They sit on whole pixels where the browser can round, so they stay crisp.
const THREAD = "pointer-events-none absolute -z-10";
/** A one-pixel line through the middle of its cell: centred, and on a whole pixel where the browser can round. */
const MID_X = "left-[calc(50%-0.5px)] supports-[left:round(50%,1px)]:left-[round(50%_-_0.5px,1px)]";
const MID_Y = "top-[calc(50%-0.5px)] supports-[top:round(50%,1px)]:top-[round(50%_-_0.5px,1px)]";
const WARP = `${THREAD} inset-y-0 w-px bg-white/40 ${MID_X}`;
/** Under the last transfer an invoice's thread runs out, through the fringe. */
const WARP_END = `${THREAD} top-full h-12 w-px bg-linear-to-b from-white/40 to-transparent ${MID_X}`;
/** From the gap at this cell's left to its right edge: with its neighbours', one line from the transfer's head across. */
const WEFT = `${THREAD} right-0 -left-(--gap) h-px bg-white/90 shadow-[0_0_8px_rgb(255_255_255/0.45)] ${MID_Y}`;
/** Past the last invoice a transfer's thread runs out toward the board's edge. */
const WEFT_END = `${THREAD} left-full h-px w-[calc(var(--end)+var(--pad))] bg-linear-to-r from-white/90 to-transparent ${MID_Y}`;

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
      className={`${TAG} gap-2 roomy:gap-3`}
    >
      <span className="flex items-center justify-between gap-2 dense:hidden">
        <EvidenceChip kind="IMPORTED" quiet />
        <StatusChip status={inv.status} evidence={invoiceEvidenceLabel(inv)} />
      </span>
      <span className="grid grid-cols-1 gap-0.5">
        <span className="flex min-w-0 items-center gap-1.5 text-[15px] leading-tight font-bold tracking-tight text-bone phone:text-sm roomy:text-lg">
          <Icon name="doc" size={11} className="text-imported roomy:hidden" />
          <span className="sr-only roomy:hidden">Imported: </span>
          <span className="min-w-0 truncate">{inv.endToEndId}</span>
        </span>
        <span className="truncate text-[13px] text-muted phone:hidden">{inv.creditorName}</span>
      </span>
      <span className="text-base leading-none font-bold tracking-tight text-bone roomy:text-xl">
        <span className="hidden phone:inline">
          <Amount units={inv.amount} unit={false} />
        </span>
        <span className="phone:hidden">
          <Amount units={inv.amount} />
        </span>
      </span>
      <Meter chain={sumBy(inv, "CHAIN")} signer={sumBy(inv, "SIGNER")} whole={inv.amount} />
      <span className="roomy:hidden">
        <StatusChip status={inv.status} evidence={invoiceEvidenceLabel(inv)} compact className="text-[10.5px]!" />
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
      className={`${TAG} content-center gap-2 self-center`}
    >
      <span className="flex items-center justify-between gap-2">
        <EvidenceChip kind="CHAIN" quiet />
        <span className="text-xs font-medium text-muted dense:hidden">Transfer</span>
      </span>
      <span className="text-base leading-none font-bold tracking-tight text-bone roomy:text-xl">
        <span className="hidden phone:inline">
          <Amount units={ev.value} unit={false} />
        </span>
        <span className="phone:hidden">
          <Amount units={ev.value} />
        </span>
      </span>
      <span className="grid grid-cols-1 gap-0.5">
        <code translate="no" className="truncate font-mono text-[10.5px] text-bone roomy:text-[11.5px]">
          <span className="hidden phone:inline">{shortHex(ev.txHash, 4, 4)}</span>
          <span className="phone:hidden">{shortHex(ev.txHash, 6, 4)}</span>
        </code>
        {to ? <span className="truncate text-[13px] text-muted phone:hidden">to {to}</span> : null}
      </span>
      <Meter chain={ev.allocated} signer={0n} whole={ev.value} className="[&>i:first-child]:bg-white" />
      <span className={`flex items-start gap-1.5 text-[10.5px] leading-tight font-medium roomy:items-center roomy:text-xs ${st.tone === "ambiguous" ? "text-hint" : "text-bone"}`}>
        <span aria-hidden="true" className={`mt-[3px] size-1.5 shrink-0 rounded-full roomy:mt-0 ${EVENT_DOT[st.tone]}`} />
        <span className="min-w-0">
          {st.label}
          {ref ? (
            <span className="text-muted phone:hidden">
              , carries <span className="whitespace-nowrap">{ref}</span>
            </span>
          ) : null}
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
 * A crossing is empty, a hint ("not evidence": a dashed amber ring), tied by evidence (a white knot
 * with a soft glow, ringed in the colour of CHAIN or SIGNER), part tied, or just refused (a red
 * ring with a cross). The threads are thin lines behind the buttons; every crossing also says what
 * it is in words, and to a screen reader.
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

  // What each crossing shows: its knot is drawn from this, and the threads from where the board measured them.
  const cells = useMemo(() => boardCells(view, rejection), [view, rejection]);

  const scrolls = beyond.left + beyond.right > 0;
  // A cell that stays at the left while the board scrolls: opaque from the board's edge to its own, so that the
  // threads pass under it, with a soft edge where they come out from beneath.
  const stuck =
    "sticky left-(--pad) z-20 before:absolute before:inset-y-0 before:-left-(--pad) before:right-[-0.25rem] before:-z-10 before:bg-panel after:pointer-events-none after:absolute after:inset-y-0 after:left-[calc(100%+0.25rem)] after:w-5 after:bg-linear-to-r after:from-panel after:to-transparent after:opacity-0 after:transition-opacity group-data-[under=true]/board:after:opacity-100 motion-reduce:after:transition-none";

  return (
    <div data-testid="ledger-board" data-density={density} data-folded={focus.foldable && !showAll}>
      {focus.foldable ? (
        <div data-testid="board-fold" className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-b border-rule px-4 py-4 sm:px-8">
          <p className="min-w-0 text-sm leading-snug text-muted">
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
        <div data-testid="board-all-settled" className="grid grid-cols-1 justify-items-start gap-4 px-4 py-8 sm:px-8">
          <p className="flex items-center gap-3 text-[15px] text-bone">
            <Icon name="check" size={16} />
            Nothing here needs attention: every invoice is settled.
          </p>
          <button type="button" className={SECONDARY_SM} onClick={() => setShowAll(true)}>
            Show all {focus.total.invoices}
          </button>
        </div>
      ) : (
        <div className="px-1 sm:roomy:px-3 sm:dense:px-4">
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
            className="board-scroll group/board overflow-x-auto outline-offset-[-3px] focus-visible:outline-2 focus-visible:outline-white/70"
            data-under={beyond.left > 0}
            style={{ scrollPaddingLeft: size.pad + size.head + size.gap, scrollPaddingRight: size.pad } as CSSProperties}
          >
            <div
              ref={grid}
              className={`relative isolate grid w-full gap-x-(--gap) px-(--pad) ${scrolls ? "pt-14" : "pt-6 sm:pt-8"}`}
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
              {/* the corner over the transfer heads: empty, and opaque, so that invoices scroll under it */}
              <div aria-hidden="true" className={stuck} />
              {view.invoices.map((inv) => (
                <div key={inv.invoiceKey} data-col className="mx-auto w-full max-w-[15rem] self-end">
                  <InvoiceTag inv={inv} onOpen={() => onInvoice(inv.invoiceKey)} />
                </div>
              ))}
              <div aria-hidden="true" />

              {rows === 0 ? (
                <>
                  <div data-testid="board-no-transfers" className={`${stuck} flex min-h-[8.5rem] items-center py-3`}>
                    <p className="relative z-10 w-full rounded-2xl border border-dashed border-white/20 bg-[#050505] p-3 text-[13px] leading-snug text-muted roomy:p-4">
                      {focus.foldable && !showAll ? (
                        "No transfer here still needs attention."
                      ) : (
                        <>
                          No transfers yet<span className="dense:hidden">. A payment will run across here, and until one does the invoices stay outstanding</span>.
                        </>
                      )}
                    </p>
                  </div>
                  {/* with no transfer to cross them, the invoices' threads still hang */}
                  {view.invoices.map((inv) => (
                    <div key={inv.invoiceKey} aria-hidden="true" className="relative">
                      <i className={WARP} />
                      <i className={WARP_END} />
                    </div>
                  ))}
                  <div aria-hidden="true" style={{ gridColumn: `span ${cols === 0 ? 2 : 1}` }} />
                </>
              ) : null}

              {view.events.map((ev, r) => (
                <div key={ev.eventKey} className="contents">
                  <div data-row className={`${stuck} flex min-h-[9.25rem] items-center py-3 roomy:min-h-[9.75rem]`}>
                    <TransferHead ev={ev} view={whole} onOpen={() => onEvent(ev.eventKey)} />
                  </div>
                  {view.invoices.map((inv, c) => {
                    const cs = cellState(inv, ev);
                    const cell = cells[r]?.[c] ?? { state: "plain" as const };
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
                        className="group relative grid grid-cols-1 place-items-center rounded-2xl outline-offset-[-6px]"
                      >
                        {/* The threads through this crossing: the invoice's hangs, the transfer's runs across. Each cell draws
                            its own piece, so the lines are where the cells are, however the board is sized or scrolled. */}
                        <i aria-hidden="true" className={WARP} />
                        {r === rows - 1 ? <i aria-hidden="true" className={WARP_END} /> : null}
                        <i aria-hidden="true" className={WEFT} />
                        {c === cols - 1 ? <i aria-hidden="true" className={WEFT_END} /> : null}
                        {/* The knot says what ties these two; the ring around it only answers the pointer. */}
                        <span aria-hidden="true" className="grid size-14 place-items-center rounded-full border border-transparent transition-colors duration-300 group-hover:border-white/25 motion-reduce:transition-none">
                          <Knot
                            key={`${cell.state}-${fresh ? flash?.at : ""}`}
                            state={cell.state}
                            ink={cell.ink === "peri" ? "signer" : "chain"}
                            fill={cell.fill ?? 1}
                            className={refused ? "shake" : fresh ? "pop" : ""}
                          />
                        </span>
                        <span
                          key={`${cs.kind}-${refused}-${fresh ? flash?.at : ""}`}
                          className={`absolute top-[calc(50%+2.25rem)] rounded-md px-2 py-1 ${cs.kind === "empty" && !refused ? "" : "bg-black/80"} ${fresh || refused ? "rise" : ""}`}
                        >
                          {refused ? (
                            <span className={`${SAY} font-bold text-bad`}>Refused</span>
                          ) : cs.kind === "displaced" ? (
                            <span className={`${SAY} text-bad`}>
                              {/* a phone's columns are narrow: the caption must not run under its neighbour's */}
                              <span className="phone:hidden">{CONFLICT_WORD[conflictOf(cs.displaced[0] ?? {}) ?? "other"]}</span>
                              <span className="hidden phone:inline">{CONFLICT_SHORT[conflictOf(cs.displaced[0] ?? {}) ?? "other"]}</span>
                            </span>
                          ) : cs.kind === "allocated" ? (
                            <span className="flex items-center gap-2 whitespace-nowrap">
                              {cs.labels.map((label) => (
                                <EvidenceChip key={label} kind={label} quiet />
                              ))}
                              <span className="num text-xs font-bold text-bone">{formatQusdc(cs.amount)}</span>
                              {cs.displaced.length > 0 ? (
                                <span className={`${SAY} gap-1 text-bad`}>
                                  <Icon name={CONFLICT_ICON[conflictOf(cs.displaced[0] ?? {}) ?? "other"]} size={12} />
                                  <span className="dense:hidden">{CONFLICT_WORD[conflictOf(cs.displaced[0] ?? {}) ?? "other"]}</span>
                                </span>
                              ) : null}
                            </span>
                          ) : cs.kind === "hint" ? (
                            <span className={`${SAY} text-hint`}>
                              <span>
                                Hint<span className="dense:hidden">, not evidence</span>
                              </span>
                            </span>
                          ) : (
                            <span className={`${SAY} text-muted opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100 motion-reduce:transition-none`}>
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

              <div data-fringe aria-hidden="true" className="col-span-full h-12">
                {/* under the transfer heads, which stay put: the tail of a thread that has scrolled beneath them stays hidden */}
                <div className="sticky left-0 -ml-(--pad) h-full w-[calc(var(--pad)+var(--head)+0.25rem)] bg-panel" />
              </div>
            </div>
          </div>

          {/* What lies past each edge, and the way to it. Outside the scrolling window, so they stay where they are. */}
          {beyond.right > 0 ? (
            <button
              type="button"
              data-testid="board-more-right"
              onClick={() => page(1)}
              aria-label={`${beyond.right} more ${beyond.right === 1 ? "invoice" : "invoices"} to the right. Scroll to them.`}
              className={`${MORE} right-3`}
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
              className={MORE}
            >
              <Icon name="back" size={12} />
              <span className="num">{beyond.left}</span> back
            </button>
          ) : null}
        </div>
        </div>
      )}

      {rejection ? (
        <div role="alert" data-testid="board-rejection" className="shake mx-4 mb-4 flex items-start gap-3 rounded-2xl border border-bad/50 bg-black/40 p-4 sm:mx-8 sm:mb-8">
          <Icon name="alert" size={16} className="mt-[3px] text-bad" />
          <div className="grid grid-cols-1 min-w-0 flex-1 gap-1.5">
            <p className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[15px] font-bold text-bone">
              Refused{rejectedInvoice ? ` for ${rejectedInvoice.endToEndId}` : ""}
              <CodePill>{rejection.code}</CodePill>
            </p>
            <p className="text-sm leading-relaxed text-muted">{rejection.plain}</p>
          </div>
          <button type="button" className={`${ICON_BUTTON} -mt-1.5 -mr-1.5`} onClick={onDismissRejection} aria-label="Dismiss">
            <Icon name="cross" size={14} />
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** The head of the board's card: its title, the one question every crossing asks, and the legend. */
export function BoardHead({ id }: { id: string }) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-4 border-b border-rule px-4 py-4 sm:px-8 sm:py-6">
      <div className="grid grid-cols-1 gap-1">
        <h2 id={id} className="text-lg leading-tight font-bold tracking-tight text-bone">
          Ledger board
        </h2>
        <p className="text-sm leading-snug text-muted">Each crossing asks one question: did this transfer pay this invoice?</p>
      </div>
      <BoardLegend />
    </header>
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
      <li className="flex items-center gap-1.5 pl-2 text-xs font-medium text-hint">
        <span aria-hidden="true" className="size-3 rounded-full border border-dashed border-hint" />
        Hint, not evidence
      </li>
    </ul>
  );
}

export { Micro };
