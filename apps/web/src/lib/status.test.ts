import { describe, expect, it } from "vitest";
import type { EventView, InvoiceView } from "@remitweft/core";
import { cellState, eventStatusInfo, invoiceEvidenceLabel, invoiceStatusInfo, unresolvedNote } from "./status";
import { formatQusdc } from "./format";

const inv = (over: Partial<InvoiceView>): InvoiceView =>
  ({ invoiceKey: "0xa", endToEndId: "INV-A", amount: "50000000", allocated: "0", remaining: "50000000", status: "unresolved", allocations: [], candidateEvents: [], ...over }) as InvoiceView;
const ev = (over: Partial<EventView>): EventView =>
  ({ eventKey: "k1", value: "50000000", allocated: "0", remaining: "50000000", status: "unallocated", candidateInvoices: [], ambiguous: false, ...over }) as EventView;

describe("status mapping", () => {
  it("names every invoice status and tone", () => {
    expect(invoiceStatusInfo("settled").tone).toBe("settled");
    expect(invoiceStatusInfo("partial").label).toBe("Partly paid");
    expect(invoiceStatusInfo("unresolved").label).toBe("Unresolved");
    expect(invoiceStatusInfo("outstanding").tone).toBe("outstanding");
  });
  it("describes transfers, calling out ambiguity", () => {
    expect(eventStatusInfo(ev({ status: "fully_allocated" })).label).toBe("Fully assigned");
    expect(eventStatusInfo(ev({ status: "partially_allocated" })).label).toBe("Partly assigned");
    expect(eventStatusInfo(ev({ ambiguous: true, candidateInvoices: ["0xa", "0xb"] }))).toEqual({ label: "Fits 2 invoices", tone: "ambiguous" });
    expect(eventStatusInfo(ev({})).label).toBe("Unassigned");
  });
});

describe("cellState", () => {
  it("is allocated when an allocation links the pair, summing partials and collecting labels", () => {
    const i = inv({
      allocations: [
        { kind: "chain-reference", label: "CHAIN", invoiceKey: "0xa", eventKey: "k1", amount: "20000000" },
        { kind: "treasury-decision", label: "SIGNER", invoiceKey: "0xa", eventKey: "k1", amount: "10000000", signer: "0x1" },
        { kind: "chain-reference", label: "CHAIN", invoiceKey: "0xa", eventKey: "k2", amount: "5000000" },
      ],
    });
    const c = cellState(i, ev({ eventKey: "k1" }));
    expect(c.kind).toBe("allocated");
    expect(c.amount).toBe(30_000_000n);
    expect(c.labels).toEqual(["CHAIN", "SIGNER"]);
  });
  it("is a hint (never evidence) when the event is only a candidate", () => {
    const c = cellState(inv({ candidateEvents: ["k1"] }), ev({ eventKey: "k1" }));
    expect(c.kind).toBe("hint");
    expect(c.amount).toBe(0n);
  });
  it("is empty otherwise", () => {
    expect(cellState(inv({}), ev({})).kind).toBe("empty");
  });
});

describe("evidence label and unresolved note", () => {
  it("labels by the strongest way an invoice was covered", () => {
    expect(invoiceEvidenceLabel({ allocations: [] })).toBe("IMPORTED");
    expect(invoiceEvidenceLabel({ allocations: [{ label: "CHAIN" } as never] })).toBe("CHAIN");
    expect(invoiceEvidenceLabel({ allocations: [{ label: "CHAIN" } as never, { label: "SIGNER" } as never] })).toBe("SIGNER");
  });
  it("writes the honest S1 sentence", () => {
    const note = unresolvedNote(
      { invoices: [{ status: "unresolved", endToEndId: "INV-A" }, { status: "unresolved", endToEndId: "INV-B" }], events: [{ ambiguous: true, remaining: "50000000", candidateInvoices: ["0xa", "0xb"] }], totals: { outstanding: "100000000", unallocatedOnChain: "50000000" } },
      formatQusdc,
    );
    expect(note).toBe("Unresolved: 50.00 received, 50.00 still owed. The payment fits 2 invoices and nothing proves which one it was for.");
  });
  it("says nothing when nothing is unresolved", () => {
    expect(unresolvedNote({ invoices: [{ status: "settled", endToEndId: "A" }], events: [], totals: { outstanding: "0", unallocatedOnChain: "0" } }, formatQusdc)).toBeNull();
  });
});
