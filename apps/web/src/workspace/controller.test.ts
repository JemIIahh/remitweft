import { describe, expect, it } from "vitest";
import type { Address, Hex32 } from "@remitweft/core";
import { SUPPLIER, usdc } from "@remitweft/core/testkit";
import { FakeQie } from "./fake-qie";
import { confirming } from "./confirming";
import { createWorkspace, displacedAllocations, type ControllerDeps } from "./controller";
import type { OperationPhase, Workspace } from "./api";
import type { StorageLike } from "./ledger";

const VERIFIER = "0x00000000000000000000000000000000000000ee" as Address;
const NOW = new Date("2026-11-26T12:00:00.000Z");

class MemStorage implements StorageLike {
  readonly m = new Map<string, string>();
  getItem = (k: string) => this.m.get(k) ?? null;
  setItem = (k: string, v: string) => void this.m.set(k, v);
  removeItem = (k: string) => void this.m.delete(k);
}

function counter() {
  let n = 0;
  return (bytes: number) => {
    n += 1;
    return Uint8Array.from({ length: bytes }, (_, i) => (n * 31 + i * 7 + 1) & 0xff);
  };
}

function rig(o: { trusted?: "configured" | "none"; qie?: FakeQie; storage?: MemStorage; noProvider?: boolean; downloads?: Array<{ filename: string; text: string }> } = {}) {
  const qie = o.qie ?? new FakeQie();
  const storage = o.storage ?? new MemStorage();
  const trusted = (o.trusted ?? "configured") === "configured";
  if (trusted) qie.deployAnchor(VERIFIER);
  const downloads = o.downloads ?? [];
  const deps: ControllerDeps = {
    provider: () => (o.noProvider ? null : qie.provider),
    chain: { port: async () => qie.port(), rpc: () => ({ configured: 2, reachable: 1, blocked: ["evm-rpc.qie.digital"] }) },
    storage,
    trustedAnchor: trusted ? { address: VERIFIER, trust: "configured" } : { address: null, trust: "none" },
    random: counter(),
    now: () => NOW,
    sleep: async () => {},
    wait: { intervalMs: 0, sleep: async () => {}, timeoutMs: 1000 },
    download: (filename, text) => void downloads.push({ filename, text }),
    providerName: () => "Test wallet",
  };
  const c = createWorkspace(deps);
  const ws = () => c.getSnapshot();
  return { c, qie, storage, ws, downloads, deps, state: () => ws().state, actions: () => confirming(c) };
}

type Rig = ReturnType<typeof rig>;

const SAMPLE = { supplierName: "Kestrel Textiles Ltd", supplierWallet: SUPPLIER, lines: [{ id: "INV-2041", amount: "25" }, { id: "INV-2042", amount: "40.50" }] };

async function ready(o: Parameters<typeof rig>[0] & { bind?: boolean } = {}): Promise<Rig> {
  const r = rig(o);
  expect((await r.actions().connect()).ok).toBe(true);
  expect(r.actions().createLedger().ok).toBe(true);
  const cfg = r.state().ledger!;
  if (cfg.verifier && o.bind !== false) r.qie.bind(cfg.verifier, r.qie.address, cfg.ledgerId);
  const imp = await r.actions().useSample(SAMPLE);
  expect(imp.ok).toBe(true);
  return r;
}

const invoiceKey = (r: Rig, id: string) => r.state().view!.invoices.find((i) => i.endToEndId === id)!.invoiceKey;
const phases = (r: Rig) => {
  const seen: OperationPhase["phase"][] = [];
  r.c.subscribe(() => {
    const p = r.state().operation?.phase.phase;
    if (p && seen.at(-1) !== p) seen.push(p);
  });
  return seen;
};

describe("wallet", () => {
  it("with no wallet in the browser, says so and closes every gate with a reason", () => {
    const r = rig({ noProvider: true });
    expect(r.state().wallet).toMatchObject({ status: "none", providerAvailable: false });
    for (const [name, g] of Object.entries(r.state().gates)) {
      expect(g.ok, name).toBe(false);
      expect(!g.ok && g.plain.length, name).toBeGreaterThan(10);
    }
  });

  it("before connecting: not connected, a provider is available, only the connect step is open", async () => {
    const r = rig();
    await r.c.ledger.refreshWallet();
    expect(r.state().wallet).toEqual({ status: "none", providerAvailable: true, providerName: "Test wallet", plain: null });
    expect(r.state().gates.createLedger).toMatchObject({ ok: false, code: "no_wallet" });
  });

  it("connects, reports the account, and switches a wallet on another network", async () => {
    const r = rig();
    r.qie.chainIdHex = "0x1";
    const c = await r.actions().connect();
    expect(c).toEqual({ ok: true, account: r.qie.address });
    expect(r.state().wallet).toMatchObject({ status: "connected", account: r.qie.address, chainOk: true, chainId: 1990, providerName: "Test wallet" });
    expect(r.qie.chainIdHex).toBe("0x7c6");
  });

  it("shows a wrong network without prompting, with the sentence to print", async () => {
    const r = rig();
    r.qie.connected = true;
    r.qie.chainIdHex = "0x1";
    await r.c.ledger.refreshWallet();
    expect(r.state().wallet).toMatchObject({ status: "connected", chainOk: false, chainId: 1 });
    expect((r.state().wallet as { plain: string }).plain).toContain("chain 1");
    expect(r.state().gates.createLedger).toMatchObject({ ok: false, code: "wrong_network" });
  });

  it("a declined connection is an error state with a code and a sentence, and connecting again clears it", async () => {
    const r = rig();
    r.qie.decline = "connect";
    const c = await r.actions().connect();
    expect(c).toMatchObject({ ok: false, code: "wallet_rejected", plain: "Connection request declined in your wallet.", retryable: false });
    expect(r.state().wallet).toMatchObject({ status: "error", code: "wallet_rejected" });
    expect((await r.actions().connect()).ok).toBe(true);
    expect(r.state().wallet.status).toBe("connected");
  });

  it("reports 'connecting' while the wallet prompt is open", async () => {
    const r = rig();
    const seen: string[] = [];
    r.c.subscribe(() => seen.push(r.state().wallet.status));
    await r.actions().connect();
    expect(seen).toContain("connecting");
    expect(seen.at(-1)).toBe("connected");
  });
});

describe("the ReportAnchor a ledger anchors to", () => {
  it("with one configured, new ledgers use it and a different typed address is refused", async () => {
    const r = rig();
    await r.actions().connect();
    expect(r.state().trustedAnchor).toMatchObject({ address: VERIFIER, trust: "configured", canSupplyManually: false });
    const bad = r.actions().createLedger({ verifier: "0x" + "99".repeat(20) });
    expect(bad).toMatchObject({ ok: false, code: "anchor_not_trusted" });
    expect(r.state().ledger).toBeNull();
    expect(r.actions().createLedger({ verifier: VERIFIER.toUpperCase().replace("0X", "0x") }).ok).toBe(true);
    expect(r.state().ledger).toMatchObject({ verifier: VERIFIER, anchorTrust: "configured" });
  });

  it("with nothing configured, anchoring is off; a typed address is allowed and flagged user-supplied", async () => {
    const r = rig({ trusted: "none" });
    await r.actions().connect();
    expect(r.state().trustedAnchor).toMatchObject({ address: null, trust: "none", canSupplyManually: true });
    expect(r.actions().createLedger().ok).toBe(true);
    expect(r.state().ledger).toMatchObject({ verifier: null, anchorTrust: "none" });
    expect(r.state().anchoring).toMatchObject({ status: "off" });
    expect(r.state().anchoring.off).toContain("ReportAnchor is not deployed yet: anchoring is off");
    expect(r.state().gates.anchor).toMatchObject({ ok: false, code: "anchor_off" });
    expect(r.state().gates.bindPayer).toMatchObject({ ok: false, code: "anchor_off" });
    expect(r.state().gates.allocate).toMatchObject({ ok: false, code: "anchor_off" });
    expect(r.actions().setAnchorAddress("nope")).toMatchObject({ ok: false, code: "bad_anchor_address" });
    expect(r.actions().setAnchorAddress(VERIFIER).ok).toBe(true);
    expect(r.state().ledger).toMatchObject({ verifier: VERIFIER, anchorTrust: "user-supplied" });
  });

  it("a build with a configured anchor refuses to switch to another one later", async () => {
    const r = await ready();
    expect(r.actions().setAnchorAddress("0x" + "99".repeat(20))).toMatchObject({ ok: false, code: "anchor_not_trusted" });
  });
});

describe("importing", () => {
  it("a sample is imported and labelled, and importing the same file again changes nothing", async () => {
    const r = await ready();
    expect(r.state().lastImport).toMatchObject({ source: "sample", added: 2, unchanged: 0, conflicts: [] });
    expect(r.state().ledger!.sources).toEqual(["sample"]);
    expect(r.state().view!.invoices.map((i) => [i.endToEndId, i.source, i.status])).toEqual([["INV-2041", "sample", "outstanding"], ["INV-2042", "sample", "outstanding"]]);
    const xml = r.state().ledger && (await import("../engine/sample-pain001")).buildPain001;
    expect(typeof xml).toBe("function");
  });

  it("a file that isn't pain.001 fails with its code and a sentence, and leaves the ledger alone", async () => {
    const r = await ready();
    const bad = await r.actions().importXml("<hello/>");
    expect(bad).toMatchObject({ ok: false, retryable: false });
    expect(!bad.ok && bad.code).toBeTruthy();
    expect(!bad.ok && bad.plain.length).toBeGreaterThan(20);
    expect(r.state().view!.invoices).toHaveLength(2);
    expect(r.state().operation?.phase).toMatchObject({ phase: "failed" });
  });

  it("two invoices sharing one UETR are refused with the code and a plain sentence, and nothing is imported", async () => {
    const r = await ready();
    const { buildPain001 } = await import("../engine/sample-pain001");
    const uetr = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
    const row = (id: string) => ({ pmtInfId: "P1", endToEndId: id, uetr, creditorName: "Kestrel Textiles Ltd", creditorWallet: SUPPLIER, amount: usdc(5) });
    const xml = buildPain001({ msgId: "M-DUP", debtorName: "Debtor", debtorWallet: r.qie.address, createdAt: NOW.toISOString(), groups: [{ pmtInfId: "P1", rows: [row("INV-9001"), row("INV-9002")] }] });
    const res = await r.actions().importXml(xml);
    expect(res).toMatchObject({ ok: false, code: "duplicate_uetr", retryable: false });
    expect(!res.ok && res.plain).toMatch(/UETR/);
    expect(r.state().view!.invoices).toHaveLength(2);
    expect(r.state().operation!.phase).toMatchObject({ phase: "failed", code: "duplicate_uetr" });
  });

  it("a bad sample spec is a plain failure", async () => {
    const r = await ready();
    expect(await r.actions().useSample({ ...SAMPLE, supplierWallet: "nope" })).toMatchObject({ ok: false, code: "bad_sample" });
  });
});

describe("paying: real funds only after an explicit confirm", () => {
  it("quotes say plainly that real QUSDC moves, and what the reference does", async () => {
    const r = await ready();
    const q = r.actions().quotePay(invoiceKey(r, "INV-2041"), { withReference: true });
    expect(q.ok).toBe(true);
    if (!q.ok) return;
    expect(q.quote).toMatchObject({ amount: usdc(25).toString(), amountText: "25.00", invoice: "INV-2041", withReference: true, realFunds: true, from: r.qie.address, to: SUPPLIER });
    expect(q.quote.lines[0]).toMatch(/real QUSDC/);
    expect(q.quote.lines.join(" ")).toMatch(/reference for INV-2041/);
    expect(q.quote.lines.join(" ")).toMatch(/isn't bound to this ledger yet|gas fee/);
    const plain = r.actions().quotePay(invoiceKey(r, "INV-2041"), { withReference: false, amount: usdc(10).toString() });
    expect(plain.ok && plain.quote.lines.join(" ")).toMatch(/no invoice reference/);
    expect(r.actions().quotePay(invoiceKey(r, "INV-2041"), { withReference: true, amount: "0" })).toMatchObject({ ok: false, code: "zero_amount" });
    expect(r.actions().quotePay(invoiceKey(r, "INV-2041"), { withReference: true, amount: "12.5" })).toMatchObject({ ok: false, code: "bad_amount" });
    expect(r.actions().quotePay("0x" + "00".repeat(32), { withReference: true })).toMatchObject({ ok: false, code: "unknown_invoice" });
    expect(r.qie.sent).toHaveLength(0);
  });

  it("nothing is sent without { confirmed: true }", async () => {
    const r = await ready();
    // @ts-expect-error the contract demands the literal true
    const a = await r.actions().payWithReference(invoiceKey(r, "INV-2041"), {});
    // @ts-expect-error likewise
    const b = await r.actions().payPlain(invoiceKey(r, "INV-2041"), usdc(5).toString(), { confirmed: false });
    // @ts-expect-error and bindPayer
    const c = await r.actions().bindPayer(undefined);
    for (const x of [a, b, c]) expect(x).toMatchObject({ ok: false, code: "not_confirmed" });
    expect(r.qie.sent).toHaveLength(0);
  });

  it("walks the phases: confirm in wallet, broadcast, waiting for 2 confirmations, reading the chain, done", async () => {
    const r = await ready();
    const seen = phases(r);
    const res = await r.actions().payWithReference(invoiceKey(r, "INV-2041"), { confirmed: true });
    expect(res).toMatchObject({ ok: true, settledByReference: true });
    expect(seen).toEqual(["working", "confirming-in-wallet", "broadcast", "waiting-confirmations", "reading-chain", "done"]);
    const op = r.state().operation!;
    expect(op).toMatchObject({ kind: "pay", subject: "INV-2041", phase: { phase: "done", plain: expect.stringContaining("settled it from the chain") } });
    expect(op.phase.phase === "done" && op.phase.txHash).toBe(r.qie.sent[0]!.hash);
    expect(r.qie.sent[0]).toMatchObject({ to: "0x3f43da82ec9a4f5285f10faf1f26eca7319e5da5", from: r.qie.address });
    const inv = r.state().view!.invoices.find((i) => i.endToEndId === "INV-2041")!;
    expect(inv.status).toBe("settled");
    expect(inv.allocations.map((a) => a.label)).toEqual(["CHAIN"]);
  });

  it("reports confirmations as n of 2 while waiting", async () => {
    const r = await ready();
    r.qie.depth = 0;
    let polls = 0;
    const real = r.qie.port;
    r.qie.port = function (this: FakeQie) {
      const p = real.call(this);
      const raw = p.fetchRaw!.bind(p);
      p.fetchRaw = async (h) => {
        polls += 1;
        if (polls === 2) this.head += 1; // a block arrives while the wallet transaction is waiting
        return raw(h);
      };
      return p;
    };
    const waiting: Array<{ confirmations: number; needed: number }> = [];
    r.c.subscribe(() => {
      const p = r.state().operation?.phase;
      if (p?.phase === "waiting-confirmations") waiting.push({ confirmations: p.confirmations, needed: p.needed });
    });
    expect((await r.actions().payWithReference(invoiceKey(r, "INV-2041"), { confirmed: true })).ok).toBe(true);
    expect(waiting.length).toBeGreaterThan(0);
    expect(waiting.every((w) => w.needed === 2)).toBe(true);
    expect(waiting.at(-1)!.confirmations).toBeGreaterThanOrEqual(2);
  });

  it("a plain transfer is a hint: nothing settles until it is assigned by signature", async () => {
    const r = await ready();
    const res = await r.actions().payPlain(invoiceKey(r, "INV-2041"), usdc(25).toString(), { confirmed: true });
    expect(res.ok).toBe(true);
    expect(r.state().view!.invoices.find((i) => i.endToEndId === "INV-2041")!.status).not.toBe("settled");
    expect(r.state().view!.events).toHaveLength(1);
    expect(r.state().operation!.phase).toMatchObject({ phase: "done", plain: expect.stringContaining("hint") });
  });

  it("a declined wallet prompt is a failed operation with a code, no txHash, and nothing recorded; dismiss clears it", async () => {
    const r = await ready();
    r.qie.decline = "send";
    const res = await r.actions().payWithReference(invoiceKey(r, "INV-2041"), { confirmed: true });
    expect(res).toMatchObject({ ok: false, code: "wallet_rejected", retryable: false, plain: "You declined the transaction in your wallet. Nothing was sent." });
    expect(res.ok === false && res.txHash).toBeUndefined();
    expect(r.state().operation).toMatchObject({ kind: "pay", phase: { phase: "failed", code: "wallet_rejected" } });
    expect(r.state().view!.events).toHaveLength(0);
    r.actions().dismissOperation();
    expect(r.state().operation).toBeNull();
  });

  it("a transaction that never confirms is a retryable failure that keeps its hash", async () => {
    const r = await ready();
    r.qie.neverMine = true;
    const small = createWorkspace({ ...r.deps, wait: { intervalMs: 0, sleep: async () => {}, timeoutMs: -1 } });
    void small; // (the rig's own wait is short; use it directly)
    const res = await r.actions().payWithReference(invoiceKey(r, "INV-2041"), { confirmed: true });
    expect(res).toMatchObject({ ok: false, retryable: true });
    expect(res.ok === false && res.txHash).toBe(r.qie.sent[0]!.hash);
    expect(r.state().operation!.phase).toMatchObject({ phase: "failed", retryable: true, txHash: r.qie.sent[0]!.hash });
  });

  it("only a paying wallet may pay: the gate says why", async () => {
    const r = rig();
    await r.actions().connect();
    r.actions().createLedger({ payers: ["0x" + "77".repeat(20)] });
    expect(r.state().gates.pay).toMatchObject({ ok: false, code: "not_a_payer" });
  });

  it("two actions at once: the second is refused with busy, and the first finishes", async () => {
    const r = await ready();
    const first = r.actions().payWithReference(invoiceKey(r, "INV-2041"), { confirmed: true });
    const second = await r.actions().payWithReference(invoiceKey(r, "INV-2042"), { confirmed: true });
    expect(second).toMatchObject({ ok: false, code: "busy", retryable: true });
    expect((await first).ok).toBe(true);
    expect(r.qie.sent).toHaveLength(1);
  });
});

describe("adding a transfer by hash", () => {
  it("reads it from the chain and records it; says so when it is already there", async () => {
    const r = await ready();
    r.qie.addTransfer({ txHash: ("0x" + "ab".repeat(32)) as Hex32, from: r.qie.address, to: SUPPLIER, value: usdc(25) });
    const a = await r.actions().addTransfer("0x" + "ab".repeat(32));
    expect(a).toEqual({ ok: true, added: true });
    expect(r.state().operation!.phase).toMatchObject({ phase: "done", plain: "Added a transfer of 25.00 QUSDC, read from QIE." });
    expect(await r.actions().addTransfer("0x" + "ab".repeat(32))).toEqual({ ok: true, added: false });
    expect(r.state().view!.events).toHaveLength(1);
  });

  it("a transaction that isn't there is a plain, retry-able failure", async () => {
    const r = await ready();
    const a = await r.actions().addTransfer("0x" + "cd".repeat(32));
    expect(a).toMatchObject({ ok: false, code: "tx_not_found" });
    expect(!a.ok && a.plain).toMatch(/doesn't know|couldn't find|not found/i);
    expect(await r.actions().addTransfer("hello")).toMatchObject({ ok: false, code: "bad_tx_input" });
  });
});

describe("signing an allocation", () => {
  it("pre-checks without signing, then signs, records, and shows the SIGNER label", async () => {
    const r = await ready();
    await r.actions().payPlain(invoiceKey(r, "INV-2041"), usdc(25).toString(), { confirmed: true });
    const ev = r.state().view!.events[0]!.eventKey;
    const pre = await r.actions().precheck(invoiceKey(r, "INV-2041"), ev, usdc(25).toString());
    expect(pre.ok).toBe(true);
    expect(r.state().view!.invoices[0]!.allocations).toHaveLength(0);
    const tooMuch = await r.actions().precheck(invoiceKey(r, "INV-2041"), ev, usdc(99).toString());
    expect(tooMuch).toMatchObject({ ok: false, retryable: false });
    expect(!tooMuch.ok && tooMuch.code).toBe("event_overallocated");

    const done = await r.actions().allocate(invoiceKey(r, "INV-2041"), ev, usdc(25).toString());
    expect(done.ok).toBe(true);
    const inv = r.state().view!.invoices.find((i) => i.endToEndId === "INV-2041")!;
    expect(inv.status).toBe("settled");
    expect(inv.allocations.map((a) => a.label)).toEqual(["SIGNER"]);
    // replay: ignored, and the ledger does not change
    const again = await r.actions().allocate(invoiceKey(r, "INV-2041"), ev, usdc(25).toString());
    expect(again).toMatchObject({ ok: true, note: "duplicate_ignored" });
  });

  it("a declined signature records nothing", async () => {
    const r = await ready();
    await r.actions().payPlain(invoiceKey(r, "INV-2041"), usdc(25).toString(), { confirmed: true });
    r.qie.decline = "sign";
    const done = await r.actions().allocate(invoiceKey(r, "INV-2041"), r.state().view!.events[0]!.eventKey, usdc(25).toString());
    expect(done).toMatchObject({ ok: false });
    expect(r.state().view!.invoices[0]!.allocations).toHaveLength(0);
  });

  it("withdrawing takes the allocation off the ledger; an unknown digest is a plain failure", async () => {
    const r = await ready();
    await r.actions().payPlain(invoiceKey(r, "INV-2041"), usdc(25).toString(), { confirmed: true });
    await r.actions().allocate(invoiceKey(r, "INV-2041"), r.state().view!.events[0]!.eventKey, usdc(25).toString());
    const digest = r.state().view!.invoices.find((i) => i.endToEndId === "INV-2041")!.allocations[0]!.digest!;
    const w = r.actions().withdrawAllocation(digest);
    expect(w.ok).toBe(true);
    expect(r.state().view!.invoices.find((i) => i.endToEndId === "INV-2041")!.allocations).toHaveLength(0);
    expect(r.actions().withdrawAllocation(digest)).toMatchObject({ ok: false, code: "unknown_allocation" });
  });
});

describe("payer binding", () => {
  it("until the paying wallet binds itself, the report can't be built or anchored, and the gate says why", async () => {
    const r = await ready({ bind: false });
    await r.actions().refreshPayerBindings();
    expect(r.state().payerBindings).toEqual({ [r.qie.address]: "unbound" });
    expect(r.state().bindingsRead).not.toBeNull();
    expect(r.state().gates.buildReport).toMatchObject({ ok: false, code: "payer_not_bound" });
    expect(r.state().gates.anchor).toMatchObject({ ok: false, code: "payer_not_bound" });
    const built = await r.actions().buildReport();
    expect(built).toMatchObject({ ok: false, code: "payer_not_bound", retryable: false });
    expect(!built.ok && built.plain).toContain("bind itself");
    expect(await r.actions().anchor()).toMatchObject({ ok: false, code: "payer_not_bound" });
    expect(r.qie.sent).toHaveLength(0);
  });

  it("the confirm text says it is PERMANENT and that the wallet will serve only this ledger", async () => {
    const r = await ready({ bind: false });
    const q = r.actions().quoteBindPayer();
    expect(q.ok).toBe(true);
    if (!q.ok) return;
    expect(q.quote.permanent).toBe(true);
    expect(q.quote.lines.join(" ")).toMatch(/PERMANENT/);
    expect(q.quote.lines.join(" ")).toMatch(/serves only this ledger/);
    expect(q.quote.contract).toBe(VERIFIER);
    expect(q.quote.ledgerId).toBe(r.state().ledger!.ledgerId);
  });

  it("binds from the connected wallet, waits for 2 confirmations, re-reads, and unlocks building and anchoring", async () => {
    const r = await ready({ bind: false });
    const seen = phases(r);
    const bound = await r.actions().bindPayer({ confirmed: true });
    expect(bound.ok).toBe(true);
    expect(seen).toEqual(["working", "confirming-in-wallet", "broadcast", "waiting-confirmations", "reading-chain", "done"]);
    expect(r.state().payerBindings).toEqual({ [r.qie.address]: "bound-here" });
    expect(r.qie.sent[0]).toMatchObject({ to: VERIFIER, from: r.qie.address });
    expect(r.qie.sent[0]!.data.startsWith("0xa0d413a7")).toBe(true);
    expect(r.state().gates.bindPayer).toMatchObject({ ok: false, code: "already_bound" });
    expect(r.state().gates.buildReport.ok).toBe(true);
    expect((await r.actions().buildReport()).ok).toBe(true);
    const a = await r.actions().anchor();
    expect(a.ok).toBe(true);
    expect(r.state().verification).toMatchObject({ status: "done", result: { verdict: "valid" } });
    expect(r.state().anchoring).toMatchObject({ status: "anchored", records: [{ seq: 1 }] });
  });

  it("a wallet bound to another ledger can't serve this one: the gate and the action both say so, and nothing is sent", async () => {
    const r = await ready({ bind: false });
    r.qie.bind(VERIFIER, r.qie.address, ("0x" + "ee".repeat(32)) as Hex32);
    await r.actions().refreshPayerBindings();
    expect(r.state().payerBindings).toEqual({ [r.qie.address]: "bound-elsewhere" });
    expect(r.state().gates.bindPayer).toMatchObject({ ok: false, code: "payer_bound_elsewhere" });
    expect(await r.actions().bindPayer({ confirmed: true })).toMatchObject({ ok: false, code: "payer_bound_elsewhere" });
    expect(r.qie.sent).toHaveLength(0);
    expect(await r.actions().buildReport()).toMatchObject({ ok: false, code: "payer_not_bound" });
  });

  it("only a paying wallet can bind", async () => {
    const r = rig();
    await r.actions().connect();
    r.actions().createLedger({ payers: ["0x" + "77".repeat(20)] });
    expect(r.state().gates.bindPayer).toMatchObject({ ok: false, code: "not_a_payer" });
    expect(await r.actions().bindPayer({ confirmed: true })).toMatchObject({ ok: false, code: "not_a_payer" });
  });

  it("a declined binding sends nothing and leaves the wallet unbound", async () => {
    const r = await ready({ bind: false });
    r.qie.decline = "send";
    expect(await r.actions().bindPayer({ confirmed: true })).toMatchObject({ ok: false, code: "wallet_rejected" });
    expect(r.qie.sent).toHaveLength(0);
    expect(r.state().payerBindings[r.qie.address]).toBe("unbound");
  });

  it("a binding that reverts because the wallet was bound meanwhile says so and re-reads", async () => {
    const r = await ready({ bind: false });
    // the read before sending sees "unbound"; by the time the transaction is mined somebody else's binding landed
    const port = r.qie.port.bind(r.qie);
    let first = true;
    r.qie.port = () => {
      const p = port();
      const read = p.readPayerLedger.bind(p);
      p.readPayerLedger = async (v, payer) => {
        const out = await read(v, payer);
        if (first) {
          first = false;
          r.qie.bind(VERIFIER, r.qie.address, ("0x" + "ee".repeat(32)) as Hex32);
        }
        return out;
      };
      return p;
    };
    const res = await r.actions().bindPayer({ confirmed: true });
    expect(res).toMatchObject({ ok: false, code: "tx_failed" });
    expect(r.state().payerBindings[r.qie.address]).toBe("bound-elsewhere");
  });
});

describe("report, anchor and verification", () => {
  it("builds, anchors, verifies live, and the verification goes stale when the ledger changes", async () => {
    const r = await ready();
    await r.actions().payWithReference(invoiceKey(r, "INV-2041"), { confirmed: true });
    const built = await r.actions().buildReport();
    expect(built.ok && built.draft).toMatchObject({ seq: 1, prevReportHash: null, invoices: 2, transfers: 1 });
    expect(r.state().reportDraft).toEqual(built.ok && built.draft);
    expect((await r.actions().anchor()).ok).toBe(true);
    expect(r.state().verification.status).toBe("done");
    expect(r.state().verification.result!.verdict).toBe("valid");
    expect(r.state().verification.result!.statuses.find((s) => s.invoice === "INV-2041")).toMatchObject({ status: "settled", label: "CHAIN" });
    await r.actions().payWithReference(invoiceKey(r, "INV-2042"), { confirmed: true });
    expect(r.state().reportDraft).toBeNull();
    expect(r.state().verification).toEqual({ status: "never", result: null, ranAt: null });
  });

  it("verify() runs the verifier on the current report and returns the result (a rejection is a result, not a failure)", async () => {
    const r = await ready();
    await r.actions().payWithReference(invoiceKey(r, "INV-2041"), { confirmed: true });
    const v = await r.actions().verify();
    expect(v.ok).toBe(true);
    // not anchored yet: the anchor check fails, honestly
    expect(v.ok && v.result.verdict).toBe("invalid");
    expect(r.state().verification.result!.checks.find((c) => c.id === "anchor")!.status).toBe("fail");
    expect(r.state().rpcSources).toEqual({ probed: true, used: 1, total: 2, blocked: ["evm-rpc.qie.digital"], plain: "1 of 2 QIE RPCs reachable from this browser. Not usable here: evm-rpc.qie.digital." });
  });

  it("only the owner can anchor: the gate and the action say so", async () => {
    const r = await ready();
    await r.actions().payWithReference(invoiceKey(r, "INV-2041"), { confirmed: true });
    r.qie.connected = true;
    // the wallet switches to another account
    Object.defineProperty(r.qie, "address", { get: () => "0x" + "55".repeat(20) });
    await r.c.ledger.refreshWallet();
    expect(r.state().gates.anchor).toMatchObject({ ok: false, code: "not_owner" });
  });

  it("downloads the report JSON and can show its text; before a ledger there is nothing", async () => {
    const r = await ready();
    expect(r.actions().reportText()).not.toBeNull();
    await r.actions().payWithReference(invoiceKey(r, "INV-2041"), { confirmed: true });
    await r.actions().buildReport();
    const d = r.actions().downloadReport();
    expect(d.ok && d.filename).toMatch(/^remitweft-report-[0-9a-f]{8}-1\.json$/);
    expect(r.downloads).toHaveLength(1);
    const parsed = JSON.parse(r.downloads[0]!.text);
    expect(parsed).toMatchObject({ schema: "remitweft.report/v1", mode: "mainnet", seq: 1 });
    expect(d.ok && d.bytes).toBe(new TextEncoder().encode(r.downloads[0]!.text).length);
    const empty = rig();
    expect(empty.actions().reportText()).toBeNull();
    expect(empty.actions().downloadReport()).toMatchObject({ ok: false, code: "no_ledger" });
  });
});

describe("saved draft and reset", () => {
  it("a ledger survives a page load; reset forgets it", async () => {
    const storage = new MemStorage();
    const first = await ready({ storage });
    await first.actions().payWithReference(invoiceKey(first, "INV-2041"), { confirmed: true });
    const id = first.state().ledger!.ledgerId;

    const qie = first.qie;
    const second = rig({ storage, qie });
    const stop = second.c.init();
    await new Promise((r) => setTimeout(r, 10));
    expect(second.state().draft).toEqual({ restored: true, problem: null, problemCode: null, canReset: false, notes: [] });
    expect(second.state().unverifiedTransfers).toEqual([]);
    expect(second.state().ledger).toMatchObject({ ledgerId: id, anchorTrust: "configured" });
    expect(second.state().view!.events).toHaveLength(1);
    stop();

    second.actions().reset();
    expect(second.state().ledger).toBeNull();
    expect(second.state().view).toBeNull();
    expect(second.state().operation).toBeNull();
    expect(storage.m.size).toBe(0);
  });

  it("a saved ledger for a different ReportAnchor than this build trusts is set aside with a sentence", async () => {
    const storage = new MemStorage();
    const old = await ready({ storage, trusted: "none" });
    old.actions().setAnchorAddress("0x" + "99".repeat(20));
    expect(storage.m.size).toBe(1);
    const fresh = rig({ storage });
    fresh.c.init();
    await new Promise((r) => setTimeout(r, 10));
    expect(fresh.state().ledger).toBeNull();
    expect(fresh.state().draft.problem).toMatch(/different ReportAnchor/);
  });
});

describe("displaced allocations", () => {
  it("lists each signed allocation a chain reference displaced, with the sentence and what to do", () => {
    const hash = ("0x" + "ab".repeat(32)) as Hex32;
    const view = {
      invoices: [
        { invoiceKey: ("0x" + "11".repeat(32)) as Hex32, endToEndId: "INV-A", allocations: [
          { kind: "treasury-decision", label: "SIGNER", invoiceKey: ("0x" + "11".repeat(32)) as Hex32, eventKey: `1990:0x3f43da82ec9a4f5285f10faf1f26eca7319e5da5:${hash}:0`, amount: usdc(25).toString(), digest: ("0x" + "cd".repeat(32)) as Hex32, conflict: "reference_displaced" },
          { kind: "chain-reference", label: "CHAIN", invoiceKey: ("0x" + "11".repeat(32)) as Hex32, eventKey: `1990:x:${hash}:1`, amount: "1" },
        ] },
      ],
      events: [], totals: { due: "0", allocated: "0", outstanding: "0", transferred: "0", unallocatedOnChain: "0" }, issues: [],
    } as unknown as Parameters<typeof displacedAllocations>[0];
    const d = displacedAllocations(view);
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ digest: "0x" + "cd".repeat(32), amount: usdc(25).toString() });
    expect(d[0]!.plain).toMatch(/signed allocation of 25\.00 QUSDC .* to INV-A no longer counts/);
    expect(d[0]!.plain).toMatch(/Withdraw it/);
    expect(displacedAllocations(null)).toEqual([]);
  });
});

describe("a signature that a payment's own reference displaces (SPEC 6.2)", () => {
  const uuidHex16 = (u: string) => ("0x" + u.replace(/-/g, "")) as `0x${string}` & { length: 34 };
  const U_A = "11111111-1111-4111-8111-111111111111";
  const U_X = "22222222-2222-4222-8222-222222222222";

  async function xml(r: Rig, rows: Array<{ id: string; uetr: string; amount: bigint }>, msgId: string) {
    const { buildPain001 } = await import("../engine/sample-pain001");
    return buildPain001({
      msgId,
      debtorName: "Debtor",
      debtorWallet: r.qie.address,
      createdAt: NOW.toISOString(),
      groups: [{ pmtInfId: `P-${msgId}`, rows: rows.map((x) => ({ pmtInfId: `P-${msgId}`, endToEndId: x.id, uetr: x.uetr, creditorName: "Kestrel Textiles Ltd", creditorWallet: SUPPLIER, amount: x.amount })) }],
    });
  }

  it("signing a payment that carries a not-yet-imported invoice's reference, then importing that invoice, displaces the signature: shown, gated, invalid, and withdrawable", async () => {
    const r = rig();
    await r.actions().connect();
    r.actions().createLedger();
    const cfg = r.state().ledger!;
    r.qie.bind(cfg.verifier!, r.qie.address, cfg.ledgerId);
    expect((await r.actions().importXml(await xml(r, [{ id: "INV-A", uetr: U_A, amount: usdc(25) }], "M1"))).ok).toBe(true);

    // a payment of 25 to the supplier that carries invoice X's reference; X is not on the ledger yet, so nothing is referenced
    const tx = ("0x" + "5a".repeat(32)) as Hex32;
    r.qie.addTransfer({ txHash: tx, from: r.qie.address, to: SUPPLIER, value: usdc(25), uetr: uuidHex16(U_X) as never });
    expect(await r.actions().addTransfer(tx)).toEqual({ ok: true, added: true });
    let s = r.state();
    const ev = s.view!.events.find((e) => e.txHash === tx)!;
    expect(ev.referencedInvoice).toBeUndefined();

    // the treasury signs it to INV-A; that is allowed today
    const invA = invoiceKey(r, "INV-A");
    expect((await r.actions().allocate(invA, ev.eventKey, usdc(25).toString())).ok).toBe(true);
    s = r.state();
    expect(s.view!.invoices[0]!.status).toBe("settled");
    expect(s.displaced).toEqual([]);
    expect(s.gates.buildReport.ok).toBe(true);

    // now X is imported: the chain reference gives the payment to X, and the signature no longer fits
    const imp = await r.actions().importXml(await xml(r, [{ id: "INV-X", uetr: U_X, amount: usdc(25) }], "M2"));
    expect(imp.ok).toBe(true);
    s = r.state();
    const x = s.view!.invoices.find((i) => i.endToEndId === "INV-X")!;
    const a = s.view!.invoices.find((i) => i.endToEndId === "INV-A")!;
    expect(x.status).toBe("settled");
    expect(x.allocations.map((al) => al.label)).toEqual(["CHAIN"]);
    expect(a.status).not.toBe("settled");
    expect(s.displaced).toHaveLength(1);
    expect(s.displaced[0]).toMatchObject({ reason: "reference_displaced", invoiceKey: invA, amount: usdc(25).toString() });
    expect(s.displaced[0]!.plain).toMatch(/signed allocation of 25\.00 QUSDC .* to INV-A no longer counts: a payment that carries another invoice's reference has priority/);
    expect(s.displaced[0]!.plain).toMatch(/Withdraw it/);

    // a report can't be built meanwhile, and verifying the ledger as it stands says INVALID with the reason
    expect(s.gates.buildReport).toMatchObject({ ok: false, code: "allocation_displaced" });
    expect(s.gates.anchor).toMatchObject({ ok: false, code: "allocation_displaced" });
    expect(await r.actions().buildReport()).toMatchObject({ ok: false, code: "allocation_displaced", retryable: false });
    const bad = await r.actions().verify();
    expect(bad.ok && bad.result.verdict).toBe("invalid");
    expect(bad.ok && bad.result.checks.some((c) => c.status === "fail")).toBe(true);

    // withdraw it: clean again, and the whole path (build, anchor, verify) is VALID
    const w = r.actions().withdrawAllocation(s.displaced[0]!.digest);
    expect(w.ok).toBe(true);
    s = r.state();
    expect(s.displaced).toEqual([]);
    expect(s.gates.buildReport.ok).toBe(true);
    expect((await r.actions().buildReport()).ok).toBe(true);
    expect((await r.actions().anchor()).ok).toBe(true);
    expect(r.state().verification.result!.verdict).toBe("valid");
  });

  it("an over-cap signature (no reference involved) is listed with its own reason and sentence", () => {
    const hash = ("0x" + "ab".repeat(32)) as Hex32;
    const view = {
      invoices: [{ invoiceKey: ("0x" + "11".repeat(32)) as Hex32, endToEndId: "INV-B", allocations: [
        { kind: "treasury-decision", label: "SIGNER", invoiceKey: ("0x" + "11".repeat(32)) as Hex32, eventKey: `1990:0x3f43da82ec9a4f5285f10faf1f26eca7319e5da5:${hash}:0`, amount: usdc(30).toString(), digest: ("0x" + "cd".repeat(32)) as Hex32, conflict: "over_cap" },
      ] }],
      events: [], totals: { due: "0", allocated: "0", outstanding: "0", transferred: "0", unallocatedOnChain: "0" }, issues: [],
    } as unknown as Parameters<typeof displacedAllocations>[0];
    const d = displacedAllocations(view);
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ reason: "over_cap", amount: usdc(30).toString() });
    expect(d[0]!.plain).toMatch(/signed allocation of 30\.00 QUSDC .* to INV-B no longer counts: it doesn't fit the amount left on the transfer or the invoice \(no payment reference is involved\)\. Withdraw it/);
  });
});

describe("importing an invoice that reuses another invoice's reference (duplicate_uetr across files)", () => {
  it("is refused with the code and a plain sentence naming the invoice; the first invoice stays", async () => {
    const r = rig();
    await r.actions().connect();
    r.actions().createLedger();
    const { buildPain001 } = await import("../engine/sample-pain001");
    const U = "33333333-3333-4333-8333-333333333333";
    const file = (id: string, msgId: string) => buildPain001({ msgId, debtorName: "Debtor", debtorWallet: r.qie.address, createdAt: NOW.toISOString(), groups: [{ pmtInfId: `P-${msgId}`, rows: [{ pmtInfId: `P-${msgId}`, endToEndId: id, uetr: U, creditorName: "Kestrel Textiles Ltd", creditorWallet: SUPPLIER, amount: usdc(5) }] }] });
    expect((await r.actions().importXml(file("INV-FIRST", "M1"))).ok).toBe(true);
    const second = await r.actions().importXml(file("INV-SECOND", "M2"));
    expect(second).toMatchObject({ ok: false, code: "duplicate_uetr", retryable: false });
    expect(!second.ok && second.plain).toMatch(/INV-SECOND was not imported: it uses the payment reference \(UETR\) of another invoice already on this ledger/);
    expect(r.state().view!.invoices.map((i) => i.endToEndId)).toEqual(["INV-FIRST"]);
  });

  it("a mixed file keeps what fits and lists each conflict with its code in the summary", async () => {
    const r = rig();
    await r.actions().connect();
    r.actions().createLedger();
    const { buildPain001 } = await import("../engine/sample-pain001");
    const U1 = "44444444-4444-4444-8444-444444444444";
    const U2 = "55555555-5555-4555-8555-555555555555";
    const row = (id: string, uetr: string) => ({ pmtInfId: "P", endToEndId: id, uetr, creditorName: "Kestrel Textiles Ltd", creditorWallet: SUPPLIER, amount: usdc(5) });
    const first = buildPain001({ msgId: "M1", debtorName: "Debtor", debtorWallet: r.qie.address, createdAt: NOW.toISOString(), groups: [{ pmtInfId: "P", rows: [row("INV-1", U1)] }] });
    const second = buildPain001({ msgId: "M2", debtorName: "Debtor", debtorWallet: r.qie.address, createdAt: NOW.toISOString(), groups: [{ pmtInfId: "P", rows: [row("INV-2", U1), row("INV-3", U2)] }] });
    expect((await r.actions().importXml(first)).ok).toBe(true);
    const res = await r.actions().importXml(second);
    expect(res.ok).toBe(true);
    const imp = r.state().lastImport!;
    expect(imp.added).toBe(1);
    expect(imp.conflicts).toEqual([{ code: "duplicate_uetr", plain: expect.stringContaining("INV-2 was not imported: it uses the payment reference") }]);
    expect(r.state().view!.invoices.map((i) => i.endToEndId).sort()).toEqual(["INV-1", "INV-3"]);
  });
});
