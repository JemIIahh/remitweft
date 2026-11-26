// The ledger board's cloth, built from the real ledger: every invoice is a warp, every transfer a
// weft, and each crossing shows what the ledger knows about that pair. Pure: the board measures
// where its columns and rows are, and this turns that and the ledger into a model to draw.

import type { LedgerView } from "@remitweft/core";
import type { Ink } from "../../art/dither";
import { easeOut } from "../../art/scenes";
import type { Crossing, WeaveModel } from "../../art/weave";
import { ratio } from "../../lib/format";
import { cellState, conflictOf } from "../../lib/status";

/** Where the board's threads are, in CSS pixels from the board's top left. */
export interface BoardGeometry {
  /** each invoice's column: the x of its middle, and the y at which its warp begins (under its tag) */
  cols: ReadonlyArray<{ x: number; top: number }>;
  /** each transfer's row: the y of its middle, and the x at which its weft begins (after its head) */
  rows: ReadonlyArray<{ y: number; from: number }>;
  /** where the wefts end and the warps end (before the fringe) */
  right: number;
  bottom: number;
  /** the fringe's length */
  fringe: number;
}

/** A moment the board animates from: a patch that has just been accepted, or a pairing just refused. */
export interface BoardFlash {
  invoiceKey: string;
  eventKey: string;
  kind: "accept" | "reject";
  at: number;
}

export interface BoardCell {
  state: Crossing["state"];
  ink?: Ink;
  /** how much of the invoice this crossing covers, 0 to 1 */
  fill?: number;
}

/** What each crossing of the board shows, by row (transfer) and column (invoice). Hints are never evidence. */
export function boardCells(view: LedgerView, rejected: { invoiceKey: string; eventKey: string } | null): BoardCell[][] {
  return view.events.map((ev) =>
    view.invoices.map((inv): BoardCell => {
      if (rejected && rejected.invoiceKey === inv.invoiceKey && rejected.eventKey === ev.eventKey) return { state: "reject" };
      const cs = cellState(inv, ev);
      // A signature that counts for nothing: struck out by a reference, or drawn over its cap. The first one decides.
      if (cs.kind === "displaced") return { state: conflictOf(cs.displaced[0] ?? {}) === "over_cap" ? "overcap" : "displaced" };
      if (cs.kind === "allocated") {
        // A signer's word is periwinkle even when the chain also vouches for part of the same crossing.
        return { state: "lit", ink: cs.labels.includes("SIGNER") ? "peri" : "jade", fill: Math.max(0.12, ratio(cs.amount, inv.amount)) };
      }
      if (cs.kind === "hint") return { state: "hint" };
      return { state: "plain" };
    }),
  );
}

/** Thread and patch sizes for the board, in CSS pixels. */
export const BOARD_THREAD = 20;
export const BOARD_PATCH = 74;

export function boardModel(geometry: BoardGeometry, cell: number, view: LedgerView, cells: BoardCell[][], flash: BoardFlash | null, t: number): WeaveModel {
  const px = (v: number) => Math.round(v / cell);
  const half = Math.max(2, Math.round(BOARD_THREAD / cell / 2));
  const patch = Math.max(5, Math.round(BOARD_PATCH / cell / 2));
  const crossings: Crossing[] = [];
  cells.forEach((row, r) =>
    row.forEach((c, col) => {
      const ev = view.events[r];
      const inv = view.invoices[col];
      const fresh = flash && ev && inv && flash.eventKey === ev.eventKey && flash.invoiceKey === inv.invoiceKey ? Math.max(0, t - flash.at) : null;
      if (c.state === "lit") {
        const grow = fresh !== null && flash?.kind === "accept" ? easeOut(fresh / 0.7) : 1;
        crossings.push({ warp: col, weft: r, state: "lit", ink: c.ink ?? "jade", fill: (c.fill ?? 1) * grow, glow: fresh !== null && flash?.kind === "accept" ? Math.max(0, 1 - fresh / 1.6) : 0, top: "weft" });
      } else if (c.state === "reject") {
        crossings.push({ warp: col, weft: r, state: "reject", glow: fresh !== null ? Math.max(0.3, 1 - fresh / 1.4) : 0.3, top: "weft" });
      } else if (c.state === "hint") {
        crossings.push({ warp: col, weft: r, state: "hint", top: "weft" });
      } else if (c.state === "displaced" || c.state === "overcap") {
        crossings.push({ warp: col, weft: r, state: c.state, top: "weft" });
      }
    }),
  );
  return {
    warps: geometry.cols.map((c) => ({ at: px(c.x), half, from: px(c.top), to: px(geometry.bottom), fringe: px(geometry.fringe) })),
    wefts: geometry.rows.map((r) => ({ at: px(r.y), half, from: px(r.from), to: px(geometry.right) })),
    crossings,
    patch,
  };
}

// ---- A board with many invoices and transfers ------------------------------------------------------
//
// A real ledger has more threads than fit across a page. Three things answer that, in this order:
// the columns tighten (a compact density) before anything scrolls; then the board scrolls sideways,
// with its transfer heads held at the left and a cue at the edge; and past a size where even that
// is a lot to read, what is settled is folded away so that what still needs attention leads.

/** How the board is drawn: with room (full tags), compact (short tags), or as on a phone. */
export type BoardDensity = "roomy" | "compact" | "phone";

/** Column, transfer head, gap, side padding and end spacer of each density, in CSS pixels (16px to the rem). */
export const BOARD_SIZES: Record<BoardDensity, { col: number; head: number; gap: number; pad: number; end: number }> = {
  roomy: { col: 192, head: 212, gap: 16, pad: 20, end: 12 },
  compact: { col: 132, head: 164, gap: 10, pad: 16, end: 8 },
  phone: { col: 97.6, head: 100, gap: 6, pad: 12, end: 0 },
};

/** The width the board needs for `cols` invoices at a density, before it has to scroll. */
export function boardWidth(density: BoardDensity, cols: number): number {
  const z = BOARD_SIZES[density];
  const n = Math.max(cols, 1);
  return z.head + n * z.col + (n + 1) * z.gap + z.end + 2 * z.pad;
}

/** A phone is always the phone's board. Wider, the columns stay roomy while they fit and tighten when they do not. */
export function boardDensity(width: number, cols: number): BoardDensity {
  if (width > 0 && width < 560) return "phone";
  return width <= 0 || boardWidth("roomy", cols) <= width ? "roomy" : "compact";
}

/** Past this many invoices or transfers, what is settled is folded away unless the person asks for all of it. */
export const FOLD_PAST = { invoices: 6, transfers: 8 } as const;

export interface BoardFocus {
  /** the ledger to draw: all of it, or only what still needs attention */
  view: LedgerView;
  /** whether a fold is offered at all: the ledger is large, and part of it is settled */
  foldable: boolean;
  folded: { invoices: number; transfers: number };
  total: { invoices: number; transfers: number };
}

/**
 * What the board shows. An invoice needs attention while it is not settled, or while a signature on
 * it counts for nothing. A transfer needs attention while it is not fully assigned, or it crosses
 * such a signature. Anything just refused or just changed is kept in view whatever its state, so
 * that nothing a person is looking at disappears under them.
 */
export function boardFocus(view: LedgerView, showAll: boolean, keep: { invoiceKeys?: readonly string[]; eventKeys?: readonly string[] } = {}): BoardFocus {
  const total = { invoices: view.invoices.length, transfers: view.events.length };
  const large = total.invoices > FOLD_PAST.invoices || total.transfers > FOLD_PAST.transfers;
  const uncounted = (i: LedgerView["invoices"][number]) => i.allocations.filter((a) => a.conflict !== undefined && a.conflict !== null);
  const openInvoices = view.invoices.filter((i) => i.status !== "settled" || uncounted(i).length > 0 || keep.invoiceKeys?.includes(i.invoiceKey));
  const flagged = new Set(view.invoices.flatMap((i) => uncounted(i).map((a) => a.eventKey)));
  const openEvents = view.events.filter((e) => e.status !== "fully_allocated" || flagged.has(e.eventKey) || keep.eventKeys?.includes(e.eventKey));
  const folded = { invoices: total.invoices - openInvoices.length, transfers: total.transfers - openEvents.length };
  const foldable = large && folded.invoices + folded.transfers > 0;
  if (!foldable || showAll) return { view, foldable, folded: foldable ? folded : { invoices: 0, transfers: 0 }, total };
  return { view: { ...view, invoices: openInvoices, events: openEvents }, foldable, folded, total };
}
