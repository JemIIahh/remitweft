import { describe, expect, it } from "vitest";
import { hashReport } from "@remitweft/core";
import { createLiveChain } from "../engine/rpc";
import { evidenceSession, loadMainnetEvidence } from "./evidence";
import { FakeQie } from "./fake-qie";
import { LedgerWorkspace } from "./ledger";
import { SUPPLIER, usdc } from "@remitweft/core/testkit";
import { buildLiveSample } from "./sample";

const res = (body: string, status = 200) => (async () => new Response(body, { status })) as unknown as typeof fetch;

describe("loading the shipped mainnet report", () => {
  it("a missing file is 'absent', not an error: 404, an index.html fallback, or no network at all", async () => {
    expect(await loadMainnetEvidence(res("not found", 404))).toEqual({ state: "absent" });
    expect(await loadMainnetEvidence(res("<!doctype html><html></html>"))).toEqual({ state: "absent" });
    expect(await loadMainnetEvidence((async () => { throw new TypeError("Failed to fetch"); }) as unknown as typeof fetch)).toEqual({ state: "absent" });
  });
  it("a file that isn't a RemitWeft report is 'invalid' with a plain reason", async () => {
    const r = await loadMainnetEvidence(res(JSON.stringify({ hello: "world" })));
    expect(r).toMatchObject({ state: "invalid" });
    const r2 = await loadMainnetEvidence(res("{nope"));
    expect(r2).toMatchObject({ state: "invalid" });
  });
  it("a fixture report is refused: this tab only shows mainnet", async () => {
    const q = new FakeQie();
    const w = new LedgerWorkspace({ provider: () => q.provider, chain: { port: async () => q.port(), rpc: () => undefined }, trustedAnchor: { address: null, trust: "none" } });
    await w.connect();
    w.create({ payers: [q.address], signers: [q.address] });
    const text = JSON.stringify({ ...(w.session!.report() as object), mode: "local-fixture" });
    expect(await loadMainnetEvidence(res(text))).toMatchObject({ state: "invalid", plain: expect.stringContaining("not a mainnet report") });
  });
});

describe("a published report becomes a read-only session that verifies live", () => {
  it("verifies the real report against the (fake) chain, and refuses every change", async () => {
    const q = new FakeQie();
    const VERIFIER = "0x00000000000000000000000000000000000000ee" as const;
    q.deployAnchor(VERIFIER);
    const w = new LedgerWorkspace({ provider: () => q.provider, chain: { port: async () => q.port(), rpc: () => undefined }, trustedAnchor: { address: VERIFIER, trust: "configured" }, sleep: async () => {}, wait: { intervalMs: 0, sleep: async () => {}, timeoutMs: 1000 } });
    await w.connect();
    w.create({ payers: [q.address], signers: [q.address] });
    const xml = buildLiveSample({ supplierName: "Kestrel", supplierWallet: SUPPLIER, debtorWallet: q.address, lines: [{ id: "INV-1", amount: "10" }], now: new Date("2026-11-26T00:00:00Z"), uuid: () => "00000000-0000-4000-8000-000000000001" });
    if (!xml.ok) throw new Error(xml.plain);
    await w.session!.importXml(xml.xml, { source: "sample" });
    const inv = w.session!.view().invoices[0]!;
    q.bind(VERIFIER, q.address, w.session!.info().ledgerId);
    await w.pay({ invoiceKey: inv.invoiceKey, amount: usdc(10), withReference: true });
    expect((await w.build()).ok).toBe(true);
    expect((await w.anchor()).ok).toBe(true);
    const published = JSON.parse(JSON.stringify(w.session!.report()));

    const text = JSON.stringify(published);
    const loaded = await loadMainnetEvidence(res(text));
    expect(loaded.state).toBe("present");
    if (loaded.state !== "present") return;

    const chain = createLiveChain({ urls: ["https://x.example"], reader: q.port() });
    // nothing trusted: a mainnet report is never checked against the address it names
    const open = (trust: Parameters<typeof evidenceSession>[2]) => {
      const r = evidenceSession(loaded.report, chain, trust);
      if (!r.ok) throw new Error(r.plain);
      return r.session;
    };
    const untrusted = await open({ address: null, trust: "none" }).verify();
    expect(untrusted.verdict).toBe("undetermined");
    expect(untrusted.statuses).toEqual([]);
    const s = open({ address: VERIFIER, trust: "configured" });
    expect(s.info().readOnly).toBe(true);
    expect(s.info().reportHash).toBe(hashReport(published));
    const v = await s.verify();
    expect(v.verdict).toBe("valid");
    expect(v.checks.find((c) => c.id === "anchor")!.status).toBe("pass");

    // nothing can be changed on a published report
    expect(await s.importXml(xml.xml)).toMatchObject({ ok: false });
    expect(await s.tryAllocate(inv.invoiceKey, s.view().events[0]!.eventKey, "1")).toMatchObject({ ok: false });
    expect(s.recordEvents([])).toMatchObject({ ok: false });
    // and tampering still works on a COPY
    expect((await s.tamper("amount")).verdict).toBe("invalid");
    expect(hashReport(s.report() as never)).toBe(hashReport(published));
  });

  it("a published report the strict loader refuses is a { ok: false, code, plain } result, never a thrown error", () => {
    const chain = createLiveChain({ urls: ["https://x.example"], reader: new FakeQie().port() });
    const bad = [
      { mode: "mainnet" },
      { mode: "mainnet", ledger: { id: "0x" } },
      JSON.parse(JSON.stringify({ schema: "remitweft.report/v1", mode: "mainnet", batches: [], events: [], allocations: [], extra: true })),
    ];
    for (const b of bad) {
      let r: ReturnType<typeof evidenceSession> | undefined;
      expect(() => (r = evidenceSession(b as never, chain)), JSON.stringify(b)).not.toThrow();
      expect(r).toMatchObject({ ok: false, code: "report_invalid" });
      expect(r!.ok === false && r!.plain).toMatch(/couldn't be opened as a ledger/);
    }
  });
});
