import { describe, expect, it } from "vitest";
import { demoSigner } from "../wallet/signer";
import type { Session } from "./api";
import { mockEngine } from "./mock";
import { SAMPLE_PAIN001 } from "./sample-pain001";

const open = (id: Parameters<typeof mockEngine.open>[0]) => mockEngine.open(id);
const A = (s: Session) => s.view().invoices.find((i) => i.endToEndId === "INV-A")!;
const B = (s: Session) => s.view().invoices.find((i) => i.endToEndId === "INV-B")!;

describe("S1: two invoices, one plain payment", () => {
  it("leaves both unresolved and the transfer ambiguous", async () => {
    const s = await open("S1");
    const v = s.view();
    expect(v.invoices.map((i) => i.status)).toEqual(["unresolved", "unresolved"]);
    expect(v.events[0]!.ambiguous).toBe(true);
    expect(v.events[0]!.candidateInvoices).toHaveLength(2);
    expect(v.totals).toMatchObject({ due: "100000000", allocated: "0", outstanding: "100000000", transferred: "50000000", unallocatedOnChain: "50000000" });
  });
});

describe("S2/S3: signing and the event cap", () => {
  it("settles A when a signer assigns the transfer; B becomes outstanding", async () => {
    const s = await open("S3");
    const r = await s.allocateWith(demoSigner(), A(s).invoiceKey, s.view().events[0]!.eventKey, "50000000");
    expect(r.ok).toBe(true);
    expect(A(s).status).toBe("settled");
    expect(A(s).allocations[0]).toMatchObject({ label: "SIGNER", kind: "treasury-decision" });
    expect(B(s).status).toBe("outstanding");
    expect(s.view().events[0]!.status).toBe("fully_allocated");
  });

  it("rejects the second full assignment with event_overallocated and a plain sentence", async () => {
    const s = await open("S2");
    const ek = s.view().events[0]!.eventKey;
    expect((await s.allocateWith(demoSigner(), A(s).invoiceKey, ek, "50000000")).ok).toBe(true);
    const r = await s.tryAllocate(B(s).invoiceKey, ek, "50000000");
    expect(r).toMatchObject({ ok: false, code: "event_overallocated" });
    expect((r as { plain: string }).plain).toBe("This transfer is only 50.00 QUSDC; 50.00 is already assigned to INV-A.");
    expect(B(s).allocated).toBe("0");
  });

  it("tryAllocate never mutates", async () => {
    const s = await open("S1");
    const before = JSON.stringify(s.view());
    await s.tryAllocate(A(s).invoiceKey, s.view().events[0]!.eventKey, "20000000");
    expect(JSON.stringify(s.view())).toBe(before);
  });

  it("enforces the invoice cap and zero amounts", async () => {
    const s = await open("S1");
    const ek = s.view().events[0]!.eventKey;
    expect(await s.tryAllocate(A(s).invoiceKey, ek, "0")).toMatchObject({ ok: false, code: "zero_amount" });
    // transfer cap fires first when both would be exceeded; use a 30 + 30 split to hit the event cap partially
    await s.allocateWith(demoSigner(), A(s).invoiceKey, ek, "30000000");
    expect(await s.tryAllocate(B(s).invoiceKey, ek, "30000000")).toMatchObject({ ok: false, code: "event_overallocated" });
    expect(((await s.tryAllocate(B(s).invoiceKey, ek, "30000000")) as { plain: string }).plain).toContain("20.00 QUSDC left");
  });

  it("rejects an unauthorized signer", async () => {
    const s = await open("S1");
    const stranger = { ...demoSigner(), signAllocation: async () => ({ signer: "0x000000000000000000000000000000000000dead" as const, signature: "0x" as const }) };
    const r = await s.allocateWith(stranger, A(s).invoiceKey, s.view().events[0]!.eventKey, "50000000");
    expect(r).toMatchObject({ ok: false });
  });
});

describe("S4: references settle with zero signatures", () => {
  it("settles INV-P from two 25.00 chain references", async () => {
    const s = await open("S4");
    const p = s.view().invoices.find((i) => i.endToEndId === "INV-P")!;
    expect(p.status).toBe("settled");
    expect(p.allocations).toHaveLength(2);
    expect(p.allocations.every((a) => a.label === "CHAIN" && a.signer === undefined)).toBe(true);
    expect(s.view().invoices.find((i) => i.endToEndId === "INV-Q")!.status).toBe("outstanding");
    expect((s.report() as { allocations: unknown[] }).allocations).toHaveLength(0);
  });
});

describe("S5: duplicate replay", () => {
  it("ignores an identical replay and rejects a conflicting amount", async () => {
    const s = await open("S5");
    const ek = s.view().events[0]!.eventKey;
    const before = JSON.stringify(s.view().totals);
    const same = await s.allocateWith(demoSigner(), A(s).invoiceKey, ek, "50000000");
    expect(same).toMatchObject({ ok: true, note: "duplicate_ignored" });
    expect(JSON.stringify(s.view().totals)).toBe(before);
    expect(await s.tryAllocate(A(s).invoiceKey, ek, "30000000")).toMatchObject({ ok: false, code: "duplicate_pair_conflict" });
  });
});

describe("S6: verification and tampering", () => {
  it("verifies the untouched report", async () => {
    const s = await open("S6");
    const v = await s.verify();
    expect(v.ok).toBe(true);
    expect(v.checks.filter((c) => c.status === "fail")).toEqual([]);
    expect(v.limits.cannotProve).toContain("that the treasury disclosed every invoice");
  });

  it.each([
    ["amount", "event_mismatch"],
    ["txHash", "tx_not_found"],
    ["signer", "bad_signature"],
    ["invoice-amount", "instruction_hash_mismatch"],
  ] as const)("tamper %s fails the %s check and the anchor", async (kind, code) => {
    const s = await open("S6");
    const v = await s.tamper(kind);
    expect(v.ok).toBe(false);
    const codes = v.checks.filter((c) => c.status === "fail").map((c) => c.code);
    expect(codes).toContain(code);
    expect(codes).toContain("report_hash_mismatch");
  });

  it("an extra allocation on a full transfer fails event_overallocated", async () => {
    const s = await open("S2");
    await s.allocateWith(demoSigner(), A(s).invoiceKey, s.view().events[0]!.eventKey, "50000000");
    const v = await s.tamper("extra-allocation");
    expect(v.checks.find((c) => c.code === "event_overallocated")?.plain).toContain("assigns 100.00 across INV-A and INV-B");
  });

  it("tampering never changes the real ledger", async () => {
    const s = await open("S6");
    await s.tamper("amount");
    expect((await s.verify()).ok).toBe(true);
  });
});

describe("import", () => {
  it("is idempotent for known invoices and adds new ones", async () => {
    const s = await open("S1");
    const r = await s.importXml(SAMPLE_PAIN001);
    expect(r).toMatchObject({ ok: true, summary: { added: 1, unchanged: 2, conflicts: [] } });
    const again = await s.importXml(SAMPLE_PAIN001);
    expect(again).toMatchObject({ ok: true, summary: { added: 0, unchanged: 3 } });
    expect(s.view().invoices).toHaveLength(3);
  });

  it("explains parse errors plainly", async () => {
    const s = await open("S1");
    expect(await s.importXml("")).toMatchObject({ ok: false, error: "The file is empty." });
    expect(await s.importXml("<a><b></a>")).toMatchObject({ ok: false });
    const r = await s.importXml("<Document><Other/></Document>");
    expect(r.ok).toBe(false);
    expect((r as { error: string }).error).toContain("isn't a pain.001 file");
  });

  it("rejects a changed instruction under the same ids", async () => {
    const s = await open("S1");
    const r = await s.importXml(SAMPLE_PAIN001.replace('Ccy="QUSDC">50.00', 'Ccy="QUSDC">55.00'));
    expect(r).toMatchObject({ ok: false });
    expect((r as { error: string }).error).toContain("instruction_conflict");
  });
});
