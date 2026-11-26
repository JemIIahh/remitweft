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
