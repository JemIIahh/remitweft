import { describe, expect, it } from "vitest";
import type { Address, AllocationView, EventView, InvoiceView, LedgerView } from "@remitweft/core";
import { BOARD_SIZES, FOLD_PAST, boardDensity, boardFocus, boardWidth } from "./boardModel";

const WALLET = "0x2f90c4d7a1e8b36f5d02c9a47be1038d6f5a2c71" as Address;
const hex = (n: number, len: number) => `0x${n.toString(16).padStart(len, "0")}` as `0x${string}`;

const invoice = (n: number, status: InvoiceView["status"], allocations: AllocationView[] = []): InvoiceView => ({
  invoiceKey: hex(n, 64),
  msgId: "M",
  endToEndId: `INV-${n}`,
  creditorName: "Kestrel Textiles Ltd",
  creditorWallet: WALLET,
  uetr: hex(n, 32),
  source: "sample",
  amount: "25000000",
  allocated: status === "settled" ? "25000000" : "0",
  remaining: status === "settled" ? "0" : "25000000",
  status,
  allocations,
  candidateEvents: [],
});
const transfer = (n: number, status: EventView["status"]): EventView => ({
  eventKey: `1990:t:${n}:0`,
  txHash: hex(n, 64),
  logIndex: 0,
  blockNumber: n,
  from: WALLET,
  to: WALLET,
  value: "25000000",
  allocated: status === "fully_allocated" ? "25000000" : "0",
  remaining: status === "fully_allocated" ? "0" : "25000000",
  status,
  candidateInvoices: [],
  ambiguous: false,
});
const ledger = (invoices: InvoiceView[], events: EventView[]): LedgerView => ({ invoices, events, totals: { due: "0", allocated: "0", outstanding: "0", transferred: "0", unallocatedOnChain: "0" }, issues: [] });
const many = (settled: number, open: number, assigned: number, loose: number) =>
  ledger(
    [...Array.from({ length: settled }, (_, i) => invoice(i + 1, "settled")), ...Array.from({ length: open }, (_, i) => invoice(100 + i, "outstanding"))],
    [...Array.from({ length: assigned }, (_, i) => transfer(i + 1, "fully_allocated")), ...Array.from({ length: loose }, (_, i) => transfer(100 + i, "unallocated"))],
  );

describe("the board's density", () => {
  it("is the phone's on a phone, whatever the count", () => {
    expect(boardDensity(343, 2)).toBe("phone");
    expect(boardDensity(343, 12)).toBe("phone");
  });
  it("keeps roomy columns while they fit, and tightens them before anything is cut off", () => {
    expect(boardWidth("roomy", 2)).toBeLessThanOrEqual(750);
    expect(boardDensity(750, 2)).toBe("roomy");
    // three roomy columns do not fit beside the next card at 1440: they tighten, and then they do
    expect(boardWidth("roomy", 3)).toBeGreaterThan(750);
    expect(boardDensity(750, 3)).toBe("compact");
    expect(boardWidth("compact", 3)).toBeLessThanOrEqual(750);
    expect(boardDensity(1100, 3)).toBe("roomy");
    expect(boardDensity(750, 12)).toBe("compact");
    expect(boardDensity(0, 3)).toBe("roomy"); // before it has been measured
  });
  it("gives every density a column wide enough for a crossing's patch", () => {
    for (const size of Object.values(BOARD_SIZES)) expect(size.col).toBeGreaterThanOrEqual(74 + 14);
  });
});

describe("what a large board shows", () => {
  it("shows everything while the ledger is small, and offers no fold", () => {
    const small = many(3, 3, 4, 2);
    expect(small.invoices.length).toBeLessThanOrEqual(FOLD_PAST.invoices);
    const f = boardFocus(small, false);
    expect(f.foldable).toBe(false);
    expect(f.view).toBe(small);
    expect(f.folded).toEqual({ invoices: 0, transfers: 0 });
  });

  it("opens a large ledger on what still needs attention, and says what it folded away", () => {
    const large = many(7, 5, 5, 3);
    const f = boardFocus(large, false);
    expect(f.foldable).toBe(true);
    expect(f.total).toEqual({ invoices: 12, transfers: 8 });
    expect(f.folded).toEqual({ invoices: 7, transfers: 5 });
    expect(f.view.invoices.map((i) => i.status)).toEqual(Array(5).fill("outstanding"));
    expect(f.view.events.map((e) => e.status)).toEqual(Array(3).fill("unallocated"));
    // all of it on request, with the same counts
    const all = boardFocus(large, true);
    expect(all.view).toBe(large);
    expect(all.folded).toEqual({ invoices: 7, transfers: 5 });
  });

  it("is large by its transfers too", () => {
    const f = boardFocus(many(2, 2, 7, 2), false);
    expect(f.foldable).toBe(true);
    expect(f.view.events).toHaveLength(2);
    expect(f.view.invoices).toHaveLength(2);
  });

  it("offers no fold where nothing is settled: there is nothing to fold away", () => {
    const f = boardFocus(many(0, 12, 0, 9), false);
    expect(f.foldable).toBe(false);
    expect(f.view.invoices).toHaveLength(12);
  });

  it("never folds away a signature that counts for nothing, nor the transfer it is on", () => {
    const stuck: AllocationView = { kind: "treasury-decision", label: "SIGNER", invoiceKey: hex(1, 64), eventKey: "1990:t:1:0", amount: "25000000", conflict: "reference_displaced" };
    const base = many(7, 2, 5, 1);
    const withStuck = ledger([invoice(1, "settled", [stuck]), ...base.invoices.slice(1)], base.events);
    const f = boardFocus(withStuck, false);
    expect(f.view.invoices.map((i) => i.endToEndId)).toContain("INV-1");
    expect(f.view.events.map((e) => e.eventKey)).toContain("1990:t:1:0");
    expect(f.folded).toEqual({ invoices: 6, transfers: 4 });
  });

  it("keeps in view whatever was just refused or just changed, settled or not", () => {
    const large = many(7, 2, 5, 1);
    const f = boardFocus(large, false, { invoiceKeys: [hex(3, 64)], eventKeys: ["1990:t:2:0"] });
    expect(f.view.invoices.map((i) => i.endToEndId)).toContain("INV-3");
    expect(f.view.events.map((e) => e.eventKey)).toContain("1990:t:2:0");
  });

  it("says so when everything is settled, by drawing no invoices", () => {
    const f = boardFocus(many(9, 0, 9, 0), false);
    expect(f.foldable).toBe(true);
    expect(f.view.invoices).toEqual([]);
    expect(f.folded.invoices).toBe(9);
  });
});
