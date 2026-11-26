import type { AllocationView, EventView, EvidenceLabel, InvoiceStatus, InvoiceView } from "@remitweft/core";

export type Tone = "settled" | "partial" | "unresolved" | "outstanding";

export interface StatusInfo {
  label: string;
  tone: Tone;
  /** one plain sentence, safe for tooltips and aria */
  blurb: string;
}

const INVOICE: Record<InvoiceStatus, StatusInfo> = {
  settled: { label: "Settled", tone: "settled", blurb: "Fully covered by evidence: a chain reference or a signed allocation." },
  partial: { label: "Partly paid", tone: "partial", blurb: "Some of it is covered by evidence; the rest is still owed." },
  unresolved: { label: "Unresolved", tone: "unresolved", blurb: "A payment fits, but nothing proves it was for this invoice. Not counted." },
  outstanding: { label: "Outstanding", tone: "outstanding", blurb: "No evidence of payment, and no transfer that could be one." },
};

export const invoiceStatusInfo = (s: InvoiceStatus): StatusInfo => INVOICE[s];

export interface EventStatusInfo {
  label: string;
  tone: "full" | "part" | "none" | "ambiguous";
}

export function eventStatusInfo(e: Pick<EventView, "status" | "ambiguous" | "candidateInvoices">): EventStatusInfo {
  if (e.status === "fully_allocated") return { label: "Fully assigned", tone: "full" };
  if (e.status === "partially_allocated") return { label: "Partly assigned", tone: "part" };
  if (e.ambiguous) return { label: `Fits ${e.candidateInvoices.length} invoices`, tone: "ambiguous" };
  return { label: "Unassigned", tone: "none" };
}

export type CellKind = "empty" | "hint" | "allocated" | "displaced";

/**
 * A signed allocation that no longer counts (SPEC 6.2). Whatever the reason, it is shown, left out
 * of every total, and makes a report invalid until the treasury withdraws it.
 */
export const isDisplaced = (a: Pick<AllocationView, "conflict">) => a.conflict !== undefined && a.conflict !== null;

/** Why it no longer counts: a chain reference won its place, or the signatures together run over a cap. */
export type ConflictKind = "reference_displaced" | "over_cap" | "other";

export function conflictOf(a: Pick<AllocationView, "conflict">): ConflictKind | null {
  const c = a.conflict as string | undefined | null;
  if (c === undefined || c === null) return null;
  return c === "reference_displaced" || c === "over_cap" ? c : "other";
}

export const CONFLICT_WORD: Record<ConflictKind, string> = { reference_displaced: "Displaced", over_cap: "Over the cap", other: "Not counted" };

export const CONFLICT_TEXT: Record<ConflictKind, string> = {
  reference_displaced:
    "This signature no longer counts. A payment that carries a reference in its own calldata names its invoice, and the chain's word wins over a signer's. It is left out of every total, and a report that still holds it is invalid until it is withdrawn.",
  over_cap:
    "This signature does not fit. Together with the others it would assign more than the transfer carries, or more than the invoice is for. It is left out of every total, and a report that still holds it is invalid until it is withdrawn.",
  other: "This signature is not counted. It is left out of every total, and a report that still holds it is invalid until it is withdrawn.",
};

export interface CellState {
  kind: CellKind;
  /** the allocations that count at this crossing */
  allocations: AllocationView[];
  /** sum of the counting allocations' amounts, base units */
  amount: bigint;
  /** which kinds of evidence back this crossing (CHAIN and/or SIGNER) */
  labels: Array<Extract<EvidenceLabel, "CHAIN" | "SIGNER">>;
  /** signed allocations here that a chain reference displaced: shown, counted nowhere, to be withdrawn */
  displaced: AllocationView[];
}

/** What one crossing of the board shows. Hints are never evidence, and a displaced signature counts for nothing. */
export function cellState(invoice: InvoiceView, event: EventView): CellState {
  const here = invoice.allocations.filter((a) => a.eventKey === event.eventKey);
  const displaced = here.filter(isDisplaced);
  const allocations = here.filter((a) => !isDisplaced(a));
  if (allocations.length > 0) {
    const labels = [...new Set(allocations.map((a) => a.label))];
    return { kind: "allocated", allocations, amount: allocations.reduce((s, a) => s + BigInt(a.amount), 0n), labels, displaced };
  }
  if (displaced.length > 0) return { kind: "displaced", allocations: [], amount: 0n, labels: [], displaced };
  if (invoice.candidateEvents.includes(event.eventKey)) return { kind: "hint", allocations: [], amount: 0n, labels: [], displaced };
  return { kind: "empty", allocations: [], amount: 0n, labels: [], displaced };
}

/** The label that describes how an invoice got its status (settled/partial). Unresolved and outstanding only have the IMPORTED claim. */
export function invoiceEvidenceLabel(inv: Pick<InvoiceView, "allocations">): EvidenceLabel {
  const counting = inv.allocations.filter((a) => !isDisplaced(a));
  if (counting.length === 0) return "IMPORTED";
  return counting.some((a) => a.label === "SIGNER") ? "SIGNER" : "CHAIN";
}

export const LABEL_MEANING: Record<EvidenceLabel, { short: string; long: string }> = {
  CHAIN: { short: "Read from QIE", long: "A QUSDC transfer on QIE mainnet. Anyone can re-read it." },
  SIGNER: { short: "A signer's word", long: "A treasury signer signed that this transfer paid this invoice." },
  IMPORTED: { short: "From the file", long: "What the pain.001 file says is owed. Never checked against the chain." },
};

/** The honest "evidence is insufficient" sentence for the board, or null when nothing is unresolved. */
export function unresolvedNote(view: { invoices: Pick<InvoiceView, "status" | "endToEndId">[]; events: Pick<EventView, "ambiguous" | "remaining" | "candidateInvoices">[]; totals: { outstanding: string; unallocatedOnChain: string } }, fmt: (u: string) => string): string | null {
  const unresolved = view.invoices.filter((i) => i.status === "unresolved");
  if (unresolved.length === 0) return null;
  const received = BigInt(view.totals.unallocatedOnChain);
  const owedAfter = BigInt(view.totals.outstanding) - received;
  const fits = Math.max(...view.events.map((e) => e.candidateInvoices.length), 0);
  const why =
    fits >= 2
      ? `The payment fits ${fits} invoices and nothing proves which one it was for.`
      : `The payment fits ${unresolved[0]!.endToEndId}, but nothing ties it to that invoice.`;
  return `Unresolved: ${fmt(received.toString())} received, ${fmt((owedAfter < 0n ? 0n : owedAfter).toString())} still owed. ${why}`;
}

/** a signed allocation that counts toward nothing: displaced by a chain reference, or over a cap (SPEC 6.2). Both are listed in `state.displaced`. */
export const isUncounted = (a: Pick<AllocationView, "conflict">) => a.conflict === "reference_displaced" || a.conflict === "over_cap";
