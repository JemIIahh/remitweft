import { describe, expect, it } from "vitest";
import { ChainError, type ChainReader } from "@remitweft/chain";
import { checkReportRules, hashReport, parseReport, summarize, type Report } from "@remitweft/core";
import { OUTSIDER, accounts, scenario, usdc } from "@remitweft/core/testkit";
import { signAllocation } from "@remitweft/core";
import { demoSigner, type AllocationSigner } from "../wallet/signer";
import type { ScenarioId, Session, TamperKind } from "./api";
import { FIXTURE_META } from "./fixtures";
import { openScenario } from "./real";
import { SAMPLE_PAIN001, buildPain001 } from "./sample-pain001";
import { createLedgerSession } from "./session";
import { DEBTOR_NAME, PAYER, SEEDS, s1 } from "./fixtures";

const open = (id: ScenarioId) => openScenario(id);
const inv = (s: Session, name: string) => s.view().invoices.find((i) => i.endToEndId === name)!;
const ev0 = (s: Session) => s.view().events[0]!;

const outsider: AllocationSigner = {
  kind: "demo",
  label: "Outsider",
  address: OUTSIDER,
  connect: async () => OUTSIDER,
  signAllocation: async ({ verifier, message }) => ({ signer: OUTSIDER, signature: await signAllocation(accounts.outsider, verifier, message) }),
};

describe("S1: two invoices, one plain payment", () => {
  it("leaves both unresolved and the transfer ambiguous", async () => {
    const s = await open("S1");
    const v = s.view();
    expect(v.invoices.map((i) => i.status)).toEqual(["unresolved", "unresolved"]);
    expect(v.events[0]!.ambiguous).toBe(true);
    expect(v.events[0]!.candidateInvoices).toHaveLength(2);
    expect(v.totals).toMatchObject({ due: "100000000", allocated: "0", outstanding: "100000000", transferred: "50000000", unallocatedOnChain: "50000000" });
  });

  it("is a local fixture, and says so", async () => {
    const s = await open("S1");
    expect(s.mode).toBe("local-fixture");
    expect(s.info()).toMatchObject({ mode: "local-fixture", chainId: 1990, sources: ["sample"], seq: 1 });
    expect((s.report() as Report).mode).toBe("local-fixture");
  });

  it("is the same position as the engine testkit's S1", async () => {
    const mine = summarize(s1().state);
    const theirs = summarize((await scenario.S1()).state);
    expect(mine.invoices.map((i) => i.status)).toEqual(theirs.invoices.map((i) => i.status));
    expect(mine.events.map((e) => e.status)).toEqual(theirs.events.map((e) => e.status));
    expect(mine.totals).toEqual(theirs.totals);
  });
});

describe("S2/S3: signing and the caps", () => {
  it("settles A when a signer assigns the transfer; B becomes outstanding", async () => {
    const s = await open("S3");
    const r = await s.allocateWith(demoSigner(), inv(s, "INV-A").invoiceKey, ev0(s).eventKey, "50000000");
    expect(r.ok).toBe(true);
    expect(inv(s, "INV-A").status).toBe("settled");
    expect(inv(s, "INV-A").allocations[0]).toMatchObject({ label: "SIGNER", kind: "treasury-decision" });
    expect(inv(s, "INV-B").status).toBe("outstanding");
    expect(ev0(s).status).toBe("fully_allocated");
    // and it matches what the engine's own S3 produces
    const theirs = summarize((await scenario.S3()).state);
    expect(s.view().invoices.map((i) => i.status)).toEqual(theirs.invoices.map((i) => i.status));
  });

  it("rejects the second full assignment with event_overallocated, naming where the money already is", async () => {
    const s = await open("S2");
    const ek = ev0(s).eventKey;
    expect((await s.allocateWith(demoSigner(), inv(s, "INV-A").invoiceKey, ek, "50000000")).ok).toBe(true);
    const r = await s.tryAllocate(inv(s, "INV-B").invoiceKey, ek, "50000000");
    expect(r).toMatchObject({ ok: false, code: "event_overallocated" });
    expect((r as { plain: string }).plain).toBe(
      "This transfer moved 50.00 QUSDC and 50.00 QUSDC of it is already assigned to INV-A. Assigning 50.00 QUSDC more would count 100.00 QUSDC. A payment can only be counted once.",
    );
    expect(inv(s, "INV-B").allocated).toBe("0");
  });

  it("tryAllocate never mutates", async () => {
    const s = await open("S1");
    const before = JSON.stringify(s.view());
    const hash = s.info().reportHash;
    const r = await s.tryAllocate(inv(s, "INV-A").invoiceKey, ev0(s).eventKey, "20000000");
    expect(r.ok).toBe(true);
    expect(JSON.stringify(s.view())).toBe(before);
    expect(s.info().reportHash).toBe(hash);
  });

  it("the hypothetical view of an accepted pre-check shows the invoice partly paid", async () => {
    const s = await open("S1");
    const r = await s.tryAllocate(inv(s, "INV-A").invoiceKey, ev0(s).eventKey, "20000000");
    if (!r.ok) throw new Error("expected ok");
    const a = r.view.invoices.find((i) => i.endToEndId === "INV-A")!;
    expect(a).toMatchObject({ status: "partial", allocated: "20000000", remaining: "30000000" });
  });

  it("zero amounts, partial overlaps and unknown ids come back as plain sentences", async () => {
    const s = await open("S1");
    const ek = ev0(s).eventKey;
    expect(await s.tryAllocate(inv(s, "INV-A").invoiceKey, ek, "0")).toMatchObject({ ok: false, code: "zero_amount", plain: "Enter an amount above zero." });
    expect((await s.allocateWith(demoSigner(), inv(s, "INV-A").invoiceKey, ek, "30000000")).ok).toBe(true);
    const r = await s.tryAllocate(inv(s, "INV-B").invoiceKey, ek, "30000000");
    expect(r).toMatchObject({ ok: false, code: "event_overallocated" });
    expect((r as { plain: string }).plain).toContain("30.00 QUSDC of it is already assigned to INV-A");
    expect(await s.tryAllocate(("0x" + "ab".repeat(32)) as `0x${string}`, ek, "1")).toMatchObject({ ok: false, code: "unknown_invoice" });
    expect(await s.tryAllocate(inv(s, "INV-A").invoiceKey, "1990:0x3f43da82ec9a4f5285f10faf1f26eca7319e5da5:0x" + "cd".repeat(32) + ":0", "1")).toMatchObject({ ok: false, code: "unknown_event" });
  });

  it("rejects an unauthorized signer, in words, and records nothing", async () => {
    const s = await open("S1");
    const r = await s.allocateWith(outsider, inv(s, "INV-A").invoiceKey, ev0(s).eventKey, "50000000");
    expect(r).toMatchObject({ ok: false, code: "unauthorized_signer" });
    expect((r as { plain: string }).plain).toContain("isn't an authorized signer for this ledger");
    expect((r as { plain: string }).plain).toContain("Use the demo signer.");
    expect(inv(s, "INV-A").allocated).toBe("0");
  });

  it("surfaces a wallet that refuses to sign as wallet_error", async () => {
    const s = await open("S1");
    const refuses: AllocationSigner = { ...demoSigner(), signAllocation: async () => { throw new Error("User rejected the request."); } };
    expect(await s.allocateWith(refuses, inv(s, "INV-A").invoiceKey, ev0(s).eventKey, "50000000")).toMatchObject({ ok: false, code: "wallet_error" });
    expect(inv(s, "INV-A").allocated).toBe("0");
  });
});

describe("S4: references settle without a signature", () => {
  it("settles INV-P from two 25.00 transfers that carry its reference; INV-Q stays outstanding", async () => {
    const s = await open("S4");
    const p = inv(s, "INV-P");
    expect(p.status).toBe("settled");
    expect(p.allocations).toHaveLength(2);
    expect(p.allocations.every((a) => a.label === "CHAIN" && a.kind === "chain-reference")).toBe(true);
    expect(inv(s, "INV-Q").status).toBe("outstanding");
    expect((s.report() as Report).allocations).toHaveLength(0);
    expect((s.report() as Report).references).toHaveLength(2);
    const theirs = summarize((await scenario.S4()).state);
    expect(theirs.invoices[0]!.status).toBe("settled");
  });
});

describe("S5: replays", () => {
  it("an identical replay is ignored; a different amount for the pair is duplicate_pair_conflict", async () => {
    const s = await open("S5");
    const a = inv(s, "INV-A");
    expect(a.status).toBe("settled");
    const again = await s.allocateWith(demoSigner(), a.invoiceKey, ev0(s).eventKey, "50000000");
    expect(again).toMatchObject({ ok: true, note: "duplicate_ignored" });
    expect(inv(s, "INV-A").allocations).toHaveLength(1);
    const conflict = await s.allocateWith(demoSigner(), a.invoiceKey, ev0(s).eventKey, "40000000");
    expect(conflict).toMatchObject({ ok: false, code: "duplicate_pair_conflict" });
    expect((conflict as { plain: string }).plain).toContain("(50.00 QUSDC) is already signed");
  });
});

describe("import", () => {
  it("is idempotent: the sample adds INV-C and leaves INV-A and INV-B untouched", async () => {
    const s = await open("S1");
    const first = await s.importXml(SAMPLE_PAIN001, { source: "sample" });
    expect(first).toMatchObject({ ok: true, summary: { added: 1, unchanged: 2, conflicts: [] } });
    expect(s.view().invoices.map((i) => i.endToEndId)).toEqual(["INV-A", "INV-B", "INV-C"]);
    const hash = s.info().reportHash;
    const second = await s.importXml(SAMPLE_PAIN001, { source: "sample" });
    expect(second).toMatchObject({ ok: true, summary: { added: 0, unchanged: 3, conflicts: [] } });
    expect(s.info().reportHash).toBe(hash);
  });

  it("labels what it imported: sample vs uploaded", async () => {
    const s = await open("S1");
    await s.importXml(SAMPLE_PAIN001.replace("RW-2026-11-001", "RW-2026-11-777"), { source: "uploaded" });
    expect(s.info().sources.sort()).toEqual(["sample", "uploaded"]);
  });

  it("refuses a conflicting instruction with a plain sentence and changes nothing", async () => {
    const s = await open("S1");
    const conflicting = buildPain001({
      msgId: "RW-2026-11-001", debtorName: DEBTOR_NAME, debtorWallet: PAYER, createdAt: "2026-11-26T09:00:00Z",
      groups: [{ pmtInfId: "PMT-1-KESTREL", rows: [{ ...SEEDS.A, amount: usdc(45) }] }],
    });
    const r = await s.importXml(conflicting);
    expect(r.ok).toBe(false);
    expect((r as { error: string }).error).toContain("INV-A was not imported: it is already on this ledger with different content");
    expect(s.view().invoices).toHaveLength(2);
    expect(inv(s, "INV-A").amount).toBe("50000000");
  });

  it("in a mixed import the conflicting invoice's sentence says IT was not imported, never 'nothing was imported' beside '1 added'", async () => {
    const s = await open("S1");
    const mixed = buildPain001({
      msgId: "RW-2026-11-001", debtorName: DEBTOR_NAME, debtorWallet: PAYER, createdAt: "2026-11-26T09:00:00Z",
      groups: [{ pmtInfId: "PMT-1-KESTREL", rows: [{ ...SEEDS.A, amount: usdc(45) }, { ...SEEDS.C, amount: usdc(10) }] }],
    });
    const r = await s.importXml(mixed);
    expect(r).toMatchObject({ ok: true, summary: { added: 1, conflicts: ["INV-A"] } });
    const plain = (r as { summary: { conflictDetails: Array<{ code: string; plain: string }> } }).summary.conflictDetails[0]!.plain;
    expect(plain).toBe("INV-A was not imported: it is already on this ledger with different content. Change its id to import a corrected invoice.");
    expect(plain).not.toMatch(/nothing was imported/i);
    // when NOTHING could be added the whole error still names every invoice that wasn't
    const none = await s.importXml(buildPain001({
      msgId: "RW-2026-11-001", debtorName: DEBTOR_NAME, debtorWallet: PAYER, createdAt: "2026-11-26T09:00:00Z",
      groups: [{ pmtInfId: "PMT-1-KESTREL", rows: [{ ...SEEDS.B, amount: usdc(45) }] }],
    }));
    expect(none.ok).toBe(false);
    expect((none as { error: string }).error).toContain("INV-B was not imported: it is already on this ledger with different content");
  });

  it("explains a malformed file instead of throwing", async () => {
    const s = await open("S1");
    const bad = await s.importXml("<not-xml");
    expect(bad.ok).toBe(false);
    expect((bad as { error: string }).error).toMatch(/^That isn't well-formed XML/);
    const wrong = await s.importXml('<?xml version="1.0"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.03"><CstmrCdtTrfInitn/></Document>');
    expect((wrong as { error: string }).error).toMatch(/^Only pain\.001\.001\.09 is supported/);
  });
});

describe("report", () => {
  it("is deterministic per scenario and passes the engine's own rule check", async () => {
    for (const id of ["S1", "S4", "S6"] as const) {
      const a = await open(id);
      const b = await open(id);
      expect(a.info().reportHash).toBe(b.info().reportHash);
      const r = parseReport(JSON.stringify(a.report()));
      expect(await checkReportRules(r)).toMatchObject({ ok: true });
      expect(hashReport(r)).toBe(a.info().reportHash);
    }
  });

  it("uses the fixed fixture metadata and never claims the gateway", async () => {
    const r = (await open("S6")).report() as Report;
    expect(r).toMatchObject({ seq: 1, prevReportHash: null, createdAt: FIXTURE_META.createdAt, mode: "local-fixture" });
    expect(JSON.stringify(r)).not.toMatch(/gateway/i);
    expect(r.batches.every((b) => b.source === "sample")).toBe(true);
  });
});

describe("verify", () => {
  it.each(["S1", "S3", "S4", "S6"] as const)("%s verifies: every check passes, statuses are shown with labels", async (id) => {
    const s = await open(id);
    if (id === "S3") await s.allocateWith(demoSigner(), inv(s, "INV-A").invoiceKey, ev0(s).eventKey, "50000000");
    const v = await s.verify();
    expect(v.verdict).toBe("valid");
    expect(v.ok).toBe(true);
    expect(v.checks.map((c) => c.id)).toEqual(["schema", "ledger", "payers", "events", "references", "signatures", "accounting", "anchor", "result"]);
    expect(v.checks.every((c) => c.status === "pass")).toBe(true);
    expect(v.statuses.length).toBeGreaterThan(0);
    expect(v.limits.cannotProve).toContain("that an IMPORTED invoice is genuine");
    expect(v.reportHash).toBe(s.info().reportHash);
    expect(v.sources).toEqual({ min: 1, max: 1 });
  });

  it("labels each status by its evidence, and says the anchor is simulated", async () => {
    const s4 = await (await open("S4")).verify();
    expect(s4.statuses).toEqual([
      { invoice: "INV-P", status: "settled", label: "CHAIN" },
      { invoice: "INV-Q", status: "outstanding", label: "IMPORTED" },
    ]);
    const s6 = await (await open("S6")).verify();
    expect(s6.statuses[0]).toEqual({ invoice: "INV-A", status: "settled", label: "SIGNER" });
    expect(s6.checks.find((c) => c.id === "anchor")!.plain).toContain("SIMULATED");
    // the judge path binds its payer in the fixture chain, and says that is simulated
    expect(s6.checks.find((c) => c.id === "payers")).toMatchObject({ status: "pass", label: "CHAIN" });
    expect(s6.checks.find((c) => c.id === "payers")!.plain).toContain("SIMULATED");
  });

  it("reports progress for each transfer it re-reads", async () => {
    const s = await open("S4");
    const seen: number[] = [];
    await s.verify({ onProgress: (p) => seen.push(p.done) });
    expect(seen).toEqual([1, 2]);
  });
});

describe("tamper: each kind is caught, by the check that should catch it", () => {
  const cases: Array<[TamperKind, string, string]> = [
    ["amount", "events", "event_mismatch"],
    ["txHash", "events", "tx_not_found"],
    ["signer", "signatures", "bad_signature"],
    ["extra-allocation", "accounting", "event_overallocated"],
    ["invoice-amount", "accounting", "instruction_hash_mismatch"],
  ];
  it.each(cases)("%s fails %s with %s, always also against the anchor", async (kind, checkId, code) => {
    const s = await open("S6");
    const beforeView = JSON.stringify(s.view());
    const beforeHash = s.info().reportHash;
    const v = await s.tamper(kind);
    expect(v.verdict).toBe("invalid");
    expect(v.tampered?.kind).toBe(kind);
    expect(v.tampered?.what.length).toBeGreaterThan(20);
    const c = v.checks.find((x) => x.id === checkId)!;
    expect(c.status).toBe("fail");
    expect(c.codes).toContain(code);
    expect(v.checks.find((x) => x.id === "anchor")!.codes).toContain("report_hash_mismatch");
    expect(v.checks.find((x) => x.id === "result")!.status).toBe("skip");
    expect(v.statuses).toEqual([]);
    // the ledger itself is untouched
    expect(JSON.stringify(s.view())).toBe(beforeView);
    expect(s.info().reportHash).toBe(beforeHash);
    expect((await s.verify()).verdict).toBe("valid");
  });

  it("the double-assignment is explained with the names and amounts a person needs", async () => {
    const s = await open("S6");
    const v = await s.tamper("extra-allocation");
    const c = v.checks.find((x) => x.id === "accounting")!;
    expect(c.plain).toMatch(/^Transfer 0x[0-9a-f]{6}…[0-9a-f]{4} carries 50\.00 QUSDC, but the report assigns 100\.00 QUSDC across INV-A and INV-B\. A payment can only be counted once\.$/);
  });

  it("explains an amount change in QUSDC, not base units", async () => {
    const v = await (await open("S6")).tamper("amount");
    expect(v.checks.find((x) => x.id === "events")!.plain).toMatch(/says 55\.00 QUSDC in the report\. The fixture chain says 50\.00 QUSDC\./);
  });
});

describe("undetermined: a chain that cannot be reached is not a pass and not a fail", () => {
  // A recorded-chain reader (kind "fixture") whose every read fails: the fixture ledger's own registry is its trust root, so the
  // ledger check passes and only the chain reads are unknown. (A LIVE reader can never check a local-fixture report: see below.)
  const down: ChainReader = {
    chainId: async () => { throw new ChainError("rpc_unavailable", "network error"); },
    headBlock: async () => { throw new ChainError("rpc_unavailable", "network error"); },
    readTransferEvent: async () => ({ ok: false, code: "rpc_unavailable", detail: "https://rpc1mainnet.qie.digital eth_getTransactionReceipt: network error (gave up after 4 attempt(s))" }),
    readAnchor: async () => { throw new ChainError("rpc_unavailable", "network error"); },
    kind: "fixture",
    trustedAnchor: s1().state.cfg.verifier,
    readLatestSeq: async () => { throw new ChainError("rpc_unavailable", "network error"); },
    readPayerLedger: async () => { throw new ChainError("rpc_unavailable", "network error"); },
  };

  it("returns undetermined with unknown checks, skips what depends on them, and never shows statuses", async () => {
    const start = s1();
    const s = createLedgerSession({ initial: start.state, meta: FIXTURE_META, chain: { kind: "port", port: () => ({ ...down }), rpc: () => ({ configured: 2, reachable: 0, blocked: [] }) } });
    const v = await s.verify();
    expect(v.verdict).toBe("undetermined");
    expect(v.ok).toBe(false);
    const by = Object.fromEntries(v.checks.map((c) => [c.id, c.status]));
    expect(by).toMatchObject({ schema: "pass", ledger: "pass", events: "unknown", references: "skip", signatures: "pass", anchor: "unknown", result: "skip" });
    expect(v.checks.find((c) => c.id === "events")!.code).toBe("rpc_unavailable");
    expect(v.statuses).toEqual([]);
    expect(v.sources).toBeNull();
    expect(v.rpc).toEqual({ configured: 2, reachable: 0, blocked: [] });
  });

  it("a LIVE reader can't check a local-fixture report: undetermined with reader_not_fixture, and nothing is read from it", async () => {
    const start = s1();
    const live = { ...down, kind: "live" as const, trustedAnchor: null };
    const s = createLedgerSession({ initial: start.state, meta: FIXTURE_META, chain: { kind: "port", port: () => live } });
    const v = await s.verify();
    expect(v.verdict).toBe("undetermined");
    expect(v.checks.find((c) => c.id === "ledger")!.codes).toContain("reader_not_fixture");
    expect(v.checks.find((c) => c.id === "ledger")!.plain).toMatch(/can only be checked against its own recorded chain file, and this chain connection is a live one/);
    expect(v.checks.find((c) => c.id === "events")!.status).toBe("skip");
    expect(v.statuses).toEqual([]);
  });

  it("a reader that throws something unexpected is also undetermined, not a crash", async () => {
    const start = s1();
    const boom: ChainReader = { ...down, readTransferEvent: async () => { throw new Error("kaboom"); }, readAnchor: async () => { throw new Error("kaboom"); } };
    const s = createLedgerSession({ initial: start.state, meta: FIXTURE_META, chain: { kind: "port", port: () => boom } });
    expect((await s.verify()).verdict).toBe("undetermined");
  });

  it("a definite failure still wins over an unknown one", async () => {
    const start = s1();
    const s = createLedgerSession({ initial: start.state, meta: FIXTURE_META, chain: { kind: "port", port: () => ({ ...down, readTransferEvent: async () => ({ ok: false, code: "tx_not_found", detail: "nope" }) }) } });
    expect((await s.verify()).verdict).toBe("invalid");
  });
});
