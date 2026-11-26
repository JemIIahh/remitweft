/**
 * review2 PoCs (functional layer, web), INVERTED. The review's tests passed while asserting the WRONG behaviour; each one now
 * asserts the fixed behaviour (the original expectation is named in the test).
 *
 *   F1 a typed-in registry is labelled as such           F2 the confirm sheet is bound to the wallet that is sent from
 *   F3 anchoring needs a built, quoted report            F4 a saved draft is not trusted: transfers, registry, anchor records
 */
import { describe, expect, it } from "vitest";
import { decodeFunctionData } from "viem";
import { ChainError } from "@remitweft/chain";
import { QUSDC, addEvents, encodeRefSuffix, eventKey, fromReport, parseReport, toReport, type Address, type Hex32, type Report } from "@remitweft/core";
import { SUPPLIER } from "@remitweft/core/testkit";
import { ANCHOR_WRITE_ABI } from "../wallet/chain";
import { FakeQie } from "./fake-qie";
import { confirming } from "./confirming";
import { createWorkspace, type ControllerDeps } from "./controller";
import { DRAFT_KEY, type StorageLike } from "./ledger";

const VERIFIER = "0x00000000000000000000000000000000000000ee" as Address;
const ATTACKER = "0x000000000000000000000000000000000000a77c" as Address;
const SECOND_PAYER = ("0x" + "55".repeat(20)) as Address;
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

function rig(o: { trusted?: "configured" | "none"; qie?: FakeQie; storage?: MemStorage } = {}) {
  const qie = o.qie ?? new FakeQie();
  const storage = o.storage ?? new MemStorage();
  const trusted = (o.trusted ?? "configured") === "configured";
  if (trusted) qie.deployAnchor(VERIFIER);
  const net = { down: false };
  const deps: ControllerDeps = {
    provider: () => qie.provider,
    chain: {
      port: async () => {
        if (net.down) throw new ChainError("rpc_unavailable", "QIE is down in this test");
        return qie.port();
      },
      rpc: () => ({ configured: 2, reachable: 1, blocked: [] }),
    },
    storage,
    trustedAnchor: trusted ? { address: VERIFIER, trust: "configured" } : { address: null, trust: "none" },
    random: counter(),
    now: () => NOW,
    sleep: async () => {},
    wait: { intervalMs: 0, sleep: async () => {}, timeoutMs: 1000 },
    download: () => undefined,
    providerName: () => "Test wallet",
  };
  const c = createWorkspace(deps);
  /** the plain actions: the confirm step is the real one */
  const raw = () => c.getSnapshot().actions;
  /** the actions with the confirm step filled in, for setup */
  const setup = () => confirming(c);
  return { c, qie, storage, net, state: () => c.getSnapshot().state, raw, setup };
}
type Rig = ReturnType<typeof rig>;

const SAMPLE = { supplierName: "Kestrel Textiles Ltd", supplierWallet: SUPPLIER, lines: [{ id: "INV-2041", amount: "25" }, { id: "INV-2042", amount: "40.50" }] };
const keyOf = (r: Rig, id: string) => r.state().view!.invoices.find((i) => i.endToEndId === id)!.invoiceKey;
const switchAccount = async (r: Rig, to: Address) => {
  r.qie.switchAccount(to, { emit: false });
  await r.c.ledger.refreshWallet(); // what the "accountsChanged" listener does
};
const settle = () => new Promise((res) => setTimeout(res, 20));

/** a connected ledger with two payers (the connected wallet and a second one) and the sample invoices */
async function twoPayers(): Promise<{ r: Rig; A: Address }> {
  const r = rig();
  expect((await r.raw().connect()).ok).toBe(true);
  const A = r.qie.address;
  expect(r.raw().createLedger({ payers: [A, SECOND_PAYER], signers: [A] }).ok).toBe(true);
  expect((await r.raw().useSample(SAMPLE)).ok).toBe(true);
  return { r, A };
}

/** a connected, bound, single-payer ledger with the sample invoices */
async function ready(o: Parameters<typeof rig>[0] = {}): Promise<Rig> {
  const r = rig(o);
  expect((await r.raw().connect()).ok).toBe(true);
  expect(r.raw().createLedger().ok).toBe(true);
  const cfg = r.state().ledger!;
  if (cfg.verifier) r.qie.bind(cfg.verifier, r.qie.address, cfg.ledgerId);
  expect((await r.raw().useSample(SAMPLE)).ok).toBe(true);
  return r;
}

describe("review2 F1: a VALID verification against a typed-in (user-supplied) registry says so", () => {
  it("was: basis 'supplied' and 'set in this site's configuration'. Now: basis 'user-supplied' and 'supplied by you'", async () => {
    const r = rig({ trusted: "none" });
    r.qie.deployAnchor(VERIFIER);
    expect((await r.raw().connect()).ok).toBe(true);
    expect(r.raw().createLedger().ok).toBe(true);
    expect(r.raw().setAnchorAddress(VERIFIER).ok).toBe(true); // typed in by the person
    const cfg = r.state().ledger!;
    r.qie.bind(VERIFIER, r.qie.address, cfg.ledgerId);
    expect((await r.raw().useSample(SAMPLE)).ok).toBe(true);
    expect((await r.setup().payWithReference(keyOf(r, "INV-2041"), { confirmed: true })).ok).toBe(true);
    expect((await r.setup().anchor()).ok).toBe(true);
    const result = r.state().verification.result!;
    expect(r.state().ledger!.anchorTrust).toBe("user-supplied");
    expect(result.verdict).toBe("valid");
    expect(result.trust!.basis).toBe("user-supplied");
    expect(result.trust!.plain).toMatch(/supplied by you, not pinned or configured/);
    expect(result.trust!.plain).not.toMatch(/site's configuration/);
  });

  it("a configured registry keeps the basis 'supplied' (set in this site's configuration)", async () => {
    const r = await ready();
    expect((await r.setup().payWithReference(keyOf(r, "INV-2041"), { confirmed: true })).ok).toBe(true);
    expect((await r.setup().anchor()).ok).toBe(true);
    expect(r.state().verification.result!.trust).toMatchObject({ basis: "supplied", plain: expect.stringMatching(/site's configuration/) });
  });
});

describe("review2 F2: the confirm sheet's wallet is the wallet that is sent from", () => {
  it("bindPayer: the sheet names wallet A; after an account switch the binding is REFUSED (quote_stale) and wallet B is not bound", async () => {
    const { r, A } = await twoPayers();
    const q = r.raw().quoteBindPayer();
    expect(q.ok && q.quote.account).toBe(A);
    expect(q.ok && q.quote.lines[0]).toContain(A.slice(0, 8));
    // the BindDialog keeps this quote; the person switches account in the wallet, ticks, clicks
    await switchAccount(r, SECOND_PAYER);
    const res = await r.raw().bindPayer({ confirmed: true, quote: q.ok ? q.quote : undefined });
    expect(res).toMatchObject({ ok: false, code: "quote_stale" });
    expect(r.qie.sent).toHaveLength(0);
    expect(r.qie.bindings.size).toBe(0);
  });

  it("bindPayer: a switch that nobody told the page about (no event, no refresh) is caught by the fresh read right before the wallet is asked", async () => {
    const { r, A } = await twoPayers();
    const q = r.raw().quoteBindPayer();
    expect(q.ok && q.quote.account).toBe(A);
    r.qie.switchAccount(SECOND_PAYER, { emit: false });
    expect(r.c.getSnapshot().state.wallet).toMatchObject({ status: "connected", account: A }); // the page still believes wallet A
    const res = await r.raw().bindPayer({ confirmed: true, quote: q.ok ? q.quote : undefined });
    expect(res).toMatchObject({ ok: false, code: "quote_stale" });
    expect(res.ok === false && res.plain).toMatch(/Nothing was sent/);
    expect(r.qie.sent).toHaveLength(0);
    // the refusal re-read the wallet: the page now shows the account the wallet really has, so the NEXT sheet is for it
    expect(r.c.getSnapshot().state.wallet).toMatchObject({ status: "connected", account: SECOND_PAYER, chainOk: true });
    const next = r.raw().quoteBindPayer();
    expect(next.ok && next.quote.account).toBe(SECOND_PAYER);
    expect(next.ok && next.quote.id).not.toBe(q.ok && q.quote.id);
    expect((await r.raw().bindPayer({ confirmed: true, quote: next.ok ? next.quote : undefined })).ok).toBe(true);
    expect(r.qie.sent.map((t) => t.from)).toEqual([SECOND_PAYER]);
  });

  it("an accountsChanged event expires every outstanding quote, even if the wallet switches straight back", async () => {
    const { r, A } = await twoPayers();
    const stop = r.c.init();
    await settle();
    const q = r.raw().quoteBindPayer();
    expect(q.ok).toBe(true);
    r.qie.switchAccount(SECOND_PAYER); // emits accountsChanged
    r.qie.switchAccount(A); // and back again
    await settle();
    const res = await r.raw().bindPayer({ confirmed: true, quote: q.ok ? q.quote : undefined });
    expect(res).toMatchObject({ ok: false, code: "quote_stale" });
    expect(res.ok === false && res.plain).toMatch(/account or network changed/);
    expect(r.qie.sent).toHaveLength(0);
    // a fresh quote on the same wallet goes through
    const again = r.raw().quoteBindPayer();
    expect((await r.raw().bindPayer({ confirmed: true, quote: again.ok ? again.quote : undefined })).ok).toBe(true);
    expect(r.qie.sent).toHaveLength(1);
    stop();
  });

  it("pay: the sheet says 'from A'; after an account switch the payment is REFUSED (quote_stale), nothing leaves wallet B", async () => {
    const { r, A } = await twoPayers();
    const k = keyOf(r, "INV-2041");
    const q = r.raw().quotePay(k, { withReference: true, amount: "25000000" });
    expect(q.ok && q.quote.from).toBe(A);
    await switchAccount(r, SECOND_PAYER);
    // exactly what PayDialog.send() calls, plus the quote
    const res = await r.raw().payWithReference(k, { confirmed: true, amount: q.ok ? q.quote.amount : "0", quote: q.ok ? q.quote : undefined });
    expect(res).toMatchObject({ ok: false, code: "quote_stale" });
    expect(r.qie.sent).toHaveLength(0);
  });

  it("pay: a network switch nobody announced is refused too (the chain is part of the quote)", async () => {
    const { r } = await twoPayers();
    const k = keyOf(r, "INV-2041");
    const q = r.raw().quotePay(k, { withReference: true });
    expect(q.ok && q.quote.chainId).toBe(1990);
    r.qie.switchChain("0x1", { emit: false });
    const res = await r.raw().payWithReference(k, { confirmed: true, quote: q.ok ? q.quote : undefined });
    expect(res).toMatchObject({ ok: false, code: "quote_stale" });
    expect(r.qie.sent).toHaveLength(0);
    // the refusal re-read the wallet: the page now says the wallet is on another network (so the sheet can say so), not QIE
    expect(r.c.getSnapshot().state.wallet).toMatchObject({ status: "connected", chainId: 1, chainOk: false });
    expect(r.c.getSnapshot().state.gates.pay).toMatchObject({ ok: false, code: "wrong_network" });
  });

  it("pay: a switch nobody announced, refused at the send, leaves the page on the account the wallet really has, and the next quote goes through", async () => {
    const { r } = await twoPayers();
    const k = keyOf(r, "INV-2041");
    const q = r.raw().quotePay(k, { withReference: true, amount: "25000000" });
    r.qie.switchAccount(SECOND_PAYER, { emit: false });
    expect(await r.raw().payWithReference(k, { confirmed: true, amount: "25000000", quote: q.ok ? q.quote : undefined })).toMatchObject({ ok: false, code: "quote_stale" });
    expect(r.qie.sent).toHaveLength(0);
    const next = r.raw().quotePay(k, { withReference: true, amount: "25000000" });
    expect(next.ok && next.quote.from).toBe(SECOND_PAYER);
    const sent = await r.raw().payWithReference(k, { confirmed: true, amount: "25000000", quote: next.ok ? next.quote : undefined });
    expect(sent.ok).toBe(true);
    expect(r.qie.sent.map((t) => t.from)).toEqual([SECOND_PAYER]);
  });

  it("a call without the quote is refused (quote_required); so is a confirmed:false call", async () => {
    const { r } = await twoPayers();
    const k = keyOf(r, "INV-2041");
    expect(await r.raw().payWithReference(k, { confirmed: true })).toMatchObject({ ok: false, code: "quote_required" });
    expect(await r.raw().payPlain(k, "5000000", { confirmed: true })).toMatchObject({ ok: false, code: "quote_required" });
    expect(await r.raw().bindPayer({ confirmed: true })).toMatchObject({ ok: false, code: "quote_required" });
    expect(r.qie.sent).toHaveLength(0);
  });

  it("a quote is checked against everything it showed: an edited amount, another invoice, a different kind of payment, another quote's id", async () => {
    const { r } = await twoPayers();
    const k1 = keyOf(r, "INV-2041");
    const k2 = keyOf(r, "INV-2042");
    const q = r.raw().quotePay(k1, { withReference: true, amount: "25000000" });
    if (!q.ok) throw new Error("no quote");
    expect(await r.raw().payWithReference(k1, { confirmed: true, quote: { ...q.quote, amount: "1" } })).toMatchObject({ ok: false, code: "quote_stale" });
    expect(await r.raw().payWithReference(k1, { confirmed: true, amount: "24999999", quote: q.quote })).toMatchObject({ ok: false, code: "quote_stale" });
    expect(await r.raw().payWithReference(k2, { confirmed: true, quote: q.quote })).toMatchObject({ ok: false, code: "quote_stale" });
    expect(await r.raw().payPlain(k1, "25000000", { confirmed: true, quote: q.quote })).toMatchObject({ ok: false, code: "quote_stale" }); // it was a referenced quote
    expect(await r.raw().payWithReference(k1, { confirmed: true, quote: { ...q.quote, id: "q999-nope" } })).toMatchObject({ ok: false, code: "quote_stale" });
    const bind = r.raw().quoteBindPayer();
    expect(await r.raw().payWithReference(k1, { confirmed: true, quote: bind.ok ? ({ ...q.quote, id: bind.quote.id }) : q.quote })).toMatchObject({ ok: false, code: "quote_stale" }); // a bind quote's id
    expect(r.qie.sent).toHaveLength(0);
    // and the untouched quote still goes through, once
    expect((await r.raw().payWithReference(k1, { confirmed: true, amount: "25000000", quote: q.quote })).ok).toBe(true);
    expect(r.qie.sent).toHaveLength(1);
    expect(await r.raw().payWithReference(k1, { confirmed: true, quote: q.quote })).toMatchObject({ ok: false, code: "quote_stale" });
    expect(r.qie.sent).toHaveLength(1);
  });

  it("every transaction the workspace asks the wallet to send names chain 1990 and the quoted account", async () => {
    const { r, A } = await twoPayers();
    const sentParams: Array<Record<string, unknown>> = [];
    const provider = r.qie.provider;
    const original = provider.request;
    (provider as { request: typeof original }).request = async (a) => {
      if (a.method === "eth_sendTransaction") sentParams.push((a.params as Array<Record<string, unknown>>)[0]!);
      return original(a);
    };
    expect((await r.setup().bindPayer({ confirmed: true })).ok).toBe(true);
    expect((await r.setup().payWithReference(keyOf(r, "INV-2041"), { confirmed: true })).ok).toBe(true);
    expect(sentParams).toHaveLength(2);
    for (const p of sentParams) expect(p).toMatchObject({ chainId: "0x7c6", from: A });
  });
});

describe("review2 F3: anchoring needs a built report and a quote that names its hash", () => {
  it("was: with no report built, anchor() built a fresh one and sent its hash at once. Now: refused (not_built), nothing sent", async () => {
    const r = await ready();
    expect((await r.setup().payWithReference(keyOf(r, "INV-2041"), { confirmed: true })).ok).toBe(true);
    expect(r.state().reportDraft).toBeNull(); // the Report panel shows "No report is built"
    expect(r.state().gates.anchor).toMatchObject({ ok: false, code: "not_built" }); // and the "Anchor on QIE" button is closed
    const sent = r.qie.sent.length;
    expect(await r.raw().anchor({ confirmed: true })).toMatchObject({ ok: false, code: "not_built" });
    expect(r.raw().quoteAnchor()).toMatchObject({ ok: false, code: "not_built" });
    expect(await r.raw().anchor()).toMatchObject({ ok: false, code: "not_confirmed" });
    // the ledger itself says the same
    expect(await r.c.ledger.anchor()).toMatchObject({ ok: false, code: "not_built" });
    expect(r.qie.sent).toHaveLength(sent);
    expect(r.state().reportDraft).toBeNull(); // and it didn't build one on the side
  });

  it("with a built report: the quote names its hash and position; confirming sends exactly that", async () => {
    const r = await ready();
    expect((await r.setup().payWithReference(keyOf(r, "INV-2041"), { confirmed: true })).ok).toBe(true);
    expect((await r.raw().buildReport()).ok).toBe(true);
    const draft = r.state().reportDraft!;
    const q = r.raw().quoteAnchor();
    if (!q.ok) throw new Error(q.plain);
    expect(q.quote).toMatchObject({ reportHash: draft.hash, seq: draft.seq, contract: VERIFIER, account: r.qie.address, chainId: 1990, ledgerId: r.state().ledger!.ledgerId });
    expect(q.quote.lines.join(" ")).toContain(draft.hash.slice(0, 10));
    expect(await r.raw().anchor({ confirmed: true })).toMatchObject({ ok: false, code: "quote_required" });
    const a = await r.raw().anchor({ confirmed: true, quote: q.quote });
    expect(a.ok).toBe(true);
    const sent = r.qie.sent.at(-1)!;
    expect(sent.to).toBe(VERIFIER);
    expect(sent.data).toBe(q.quote.calldata);
    const { args } = decodeFunctionData({ abi: ANCHOR_WRITE_ABI, data: sent.data as `0x${string}` });
    expect(args).toEqual([r.state().ledger!.salt, draft.hash, BigInt(draft.seq)]);
  });

  it("a quote for a report that is gone is refused: the ledger changed and was rebuilt, the old hash is not what gets anchored", async () => {
    const r = await ready();
    expect((await r.setup().payWithReference(keyOf(r, "INV-2041"), { confirmed: true })).ok).toBe(true);
    expect((await r.raw().buildReport()).ok).toBe(true);
    const old = r.raw().quoteAnchor();
    if (!old.ok) throw new Error(old.plain);
    expect((await r.setup().payWithReference(keyOf(r, "INV-2042"), { confirmed: true })).ok).toBe(true); // changes the ledger: the built report is cleared
    expect(await r.raw().anchor({ confirmed: true, quote: old.quote })).toMatchObject({ ok: false, code: "not_built" });
    expect((await r.raw().buildReport()).ok).toBe(true);
    const sent = r.qie.sent.length;
    const res = await r.raw().anchor({ confirmed: true, quote: old.quote });
    expect(res).toMatchObject({ ok: false, code: "quote_stale" });
    expect(r.qie.sent).toHaveLength(sent);
    const fresh = r.raw().quoteAnchor();
    expect((await r.raw().anchor({ confirmed: true, quote: fresh.ok ? fresh.quote : undefined })).ok).toBe(true);
  });

  it("the account is part of the anchor quote: a switched wallet sends nothing", async () => {
    const r = await ready();
    expect((await r.setup().payWithReference(keyOf(r, "INV-2041"), { confirmed: true })).ok).toBe(true);
    expect((await r.raw().buildReport()).ok).toBe(true);
    const q = r.raw().quoteAnchor();
    r.qie.switchAccount(SECOND_PAYER, { emit: false });
    const sent = r.qie.sent.length;
    const res = await r.raw().anchor({ confirmed: true, quote: q.ok ? q.quote : undefined });
    expect(res).toMatchObject({ ok: false, code: "quote_stale" });
    expect(r.qie.sent).toHaveLength(sent);
  });
});

describe("review2 F4: a saved draft is not evidence", () => {
  /** a ledger with one real, referenced payment, saved; then a forged draft in its place */
  async function savedWithForgedTransfer() {
    const storage = new MemStorage();
    const first = await ready({ storage });
    const saved = JSON.parse(storage.getItem(DRAFT_KEY)!) as { v: 1; report: Report; anchors: unknown[] };
    const report = parseReport(JSON.stringify(saved.report));
    const state = fromReport(report);
    const ins = [...state.instructions.values()].find((i) => i.endToEndId === "INV-2041")!;
    const fake = {
      chainId: 1990 as const, token: QUSDC, txHash: ("0x" + "de".repeat(32)) as Hex32, logIndex: 0, blockNumber: 4_299_000,
      blockHash: ("0x" + "be".repeat(32)) as Hex32, from: first.qie.address, to: ins.creditorWallet, value: ins.amount, refSuffix: encodeRefSuffix(ins.uetr),
    };
    const forged = toReport(addEvents(state, [fake]), { seq: report.seq, prevReportHash: report.prevReportHash, nonce: report.nonce, createdAt: report.createdAt });
    storage.setItem(DRAFT_KEY, JSON.stringify({ v: 1, report: forged, anchors: [] }));
    return { storage, first, fake };
  }

  it("a fabricated transfer in the draft is NOT shown as settled by CHAIN: it is listed as unverified, QIE never had it", async () => {
    const { storage, first, fake } = await savedWithForgedTransfer();
    expect((await first.qie.port().readTransferEvent(fake.txHash, 0)).ok).toBe(false);

    const second = rig({ storage, qie: first.qie });
    second.c.init();
    await settle();
    expect(second.state().draft.problem).toBeNull();
    const inv = second.state().view!.invoices.find((i) => i.endToEndId === "INV-2041")!;
    expect(inv.status).not.toBe("settled");
    expect(inv.allocations).toEqual([]);
    expect(second.state().view!.events).toEqual([]);
    expect(second.state().unverifiedTransfers).toHaveLength(1);
    expect(second.state().unverifiedTransfers![0]).toMatchObject({ txHash: fake.txHash, status: "not_found", amount: fake.value });
    // and no report is built on it
    const built = await second.raw().buildReport();
    expect(built.ok).toBe(true);
    expect(second.state().reportDraft!.transfers).toBe(0);
    expect(second.raw().reportText()).not.toContain(fake.txHash);
  });

  it("a saved transfer that QIE shows exactly as saved is confirmed on restore and counts (CHAIN), with the same report as before", async () => {
    const storage = new MemStorage();
    const first = await ready({ storage });
    expect((await first.setup().payWithReference(keyOf(first, "INV-2041"), { confirmed: true })).ok).toBe(true);
    const before = first.raw().reportText();
    const second = rig({ storage, qie: first.qie });
    second.c.init();
    await settle();
    expect(second.state().unverifiedTransfers).toEqual([]);
    const inv = second.state().view!.invoices.find((i) => i.endToEndId === "INV-2041")!;
    expect(inv.status).toBe("settled");
    expect(inv.allocations.every((a) => a.label === "CHAIN")).toBe(true);
    expect(second.raw().reportText()).toBe(before);
  });

  it("two overlapping init() calls (StrictMode mount, unmount, mount; or leaving the page and coming back) restore ONCE: the confirmed transfer is not lost, in the view or in storage", async () => {
    const storage = new MemStorage();
    const first = await ready({ storage });
    const paid = await first.setup().payWithReference(keyOf(first, "INV-2041"), { confirmed: true });
    expect(paid.ok).toBe(true);
    // the saved draft carries the real payment AND a transfer QIE has never seen
    const saved = JSON.parse(storage.getItem(DRAFT_KEY)!) as { v: 1; report: Report; anchors: unknown[] };
    const report = parseReport(JSON.stringify(saved.report));
    const state = fromReport(report);
    const ins = [...state.instructions.values()].find((i) => i.endToEndId === "INV-2042")!;
    const fake = {
      chainId: 1990 as const, token: QUSDC, txHash: ("0x" + "de".repeat(32)) as Hex32, logIndex: 0, blockNumber: 4_299_000,
      blockHash: ("0x" + "be".repeat(32)) as Hex32, from: first.qie.address, to: ins.creditorWallet, value: ins.amount, refSuffix: encodeRefSuffix(ins.uetr),
    };
    storage.setItem(DRAFT_KEY, JSON.stringify({ v: 1, report: toReport(addEvents(state, [fake]), { seq: report.seq, prevReportHash: report.prevReportHash, nonce: report.nonce, createdAt: report.createdAt }), anchors: [] }));
    const hashes = (raw: string) => (JSON.parse(raw) as { report: Report }).report.events.map((e) => e.txHash).sort();
    const savedHashes = hashes(storage.getItem(DRAFT_KEY)!);
    expect(savedHashes).toHaveLength(2);

    const second = rig({ storage, qie: first.qie });
    const stop = second.c.init();
    stop(); // the first mount is torn down while its restore is still re-reading QIE
    const stop2 = second.c.init(); // and the page mounts again
    await settle();
    await settle();
    expect(second.state().view!.events.map((e) => e.txHash)).toEqual([paid.ok ? (paid as { txHash: string }).txHash : ""]);
    expect(second.state().unverifiedTransfers!.map((u) => [u.txHash, u.status])).toEqual([[fake.txHash, "not_found"]]);
    expect(second.state().view!.invoices.find((i) => i.endToEndId === "INV-2041")!.status).toBe("settled");
    // storage still holds BOTH (the unconfirmed one is kept for later; the confirmed one is not dropped)
    expect(hashes(storage.getItem(DRAFT_KEY)!)).toEqual(savedHashes);
    // a third mount later does not re-run the restore over the live ledger either
    stop2();
    second.c.init();
    await settle();
    expect(second.state().view!.events).toHaveLength(1);
    expect(hashes(storage.getItem(DRAFT_KEY)!)).toEqual(savedHashes);
  });

  it("a saved transfer that QIE contradicts (same position, different amount) is DISCARDED, said so, and removed from the saved draft", async () => {
    const storage = new MemStorage();
    const first = await ready({ storage });
    expect((await first.setup().payWithReference(keyOf(first, "INV-2041"), { confirmed: true })).ok).toBe(true);
    const saved = JSON.parse(storage.getItem(DRAFT_KEY)!) as { v: 1; report: Report; anchors: unknown[] };
    const report = parseReport(JSON.stringify(saved.report));
    const state = fromReport(report);
    const [real] = [...state.events.values()];
    const tweaked = { ...real!, value: (BigInt(real!.value) + 1n).toString() };
    const events = new Map([[eventKey(tweaked.chainId, tweaked.token, tweaked.txHash, tweaked.logIndex), tweaked]]);
    const forged = toReport({ ...state, events }, { seq: report.seq, prevReportHash: report.prevReportHash, nonce: report.nonce, createdAt: report.createdAt });
    storage.setItem(DRAFT_KEY, JSON.stringify({ v: 1, report: forged, anchors: [] }));

    const second = rig({ storage, qie: first.qie });
    second.c.init();
    await settle();
    expect(second.state().view!.events).toEqual([]);
    expect(second.state().unverifiedTransfers).toHaveLength(1);
    expect(second.state().unverifiedTransfers![0]).toMatchObject({ status: "differs", plain: expect.stringMatching(/different transfer/) });
    expect(second.state().draft.notes!.join(" ")).toMatch(/contradicted/);
    const after = JSON.parse(storage.getItem(DRAFT_KEY)!) as { report: Report };
    expect(after.report.events).toEqual([]);
  });

  it("while QIE can't be read the saved transfer stays unverified (not counted), a report waits for it, and rechecking confirms it later", async () => {
    const storage = new MemStorage();
    const first = await ready({ storage });
    expect((await first.setup().payWithReference(keyOf(first, "INV-2041"), { confirmed: true })).ok).toBe(true);
    const second = rig({ storage, qie: first.qie });
    second.net.down = true;
    second.c.init();
    await settle();
    expect(second.state().view!.events).toEqual([]);
    expect(second.state().unverifiedTransfers![0]).toMatchObject({ status: "unreachable" });
    expect(second.state().view!.invoices.find((i) => i.endToEndId === "INV-2041")!.status).not.toBe("settled");
    expect(await second.raw().buildReport()).toMatchObject({ ok: false });
    // the draft keeps it for later
    expect(JSON.parse(storage.getItem(DRAFT_KEY)!).report.events).toHaveLength(1);

    second.net.down = false;
    const again = await second.raw().recheckSavedTransfers();
    expect(again).toMatchObject({ ok: true, confirmed: 1, stillUnverified: 0 });
    expect(second.state().unverifiedTransfers).toEqual([]);
    expect(second.state().view!.invoices.find((i) => i.endToEndId === "INV-2041")!.status).toBe("settled");
    expect((await second.raw().buildReport()).ok).toBe(true);
  });

  it("was: with nothing trusted a draft's ReportAnchor became 'user-supplied' and the `to` of bindPayer. Now it comes back UNCONFIRMED and nothing targets it", async () => {
    const storage = new MemStorage();
    const first = rig({ storage, trusted: "none" });
    expect((await first.raw().connect()).ok).toBe(true);
    expect(first.raw().createLedger().ok).toBe(true); // no ReportAnchor typed in: anchoring is off
    expect((await first.raw().useSample(SAMPLE)).ok).toBe(true);
    expect(first.state().ledger!.verifier).toBeNull();
    const saved = JSON.parse(storage.getItem(DRAFT_KEY)!) as { v: 1; report: Report & { verifier: string }; anchors: unknown[] };
    saved.report.verifier = ATTACKER; // no signed allocations yet, so nothing else has to change for the rules to pass
    storage.setItem(DRAFT_KEY, JSON.stringify(saved));

    const qie = first.qie;
    qie.deployAnchor(ATTACKER);
    const second = rig({ storage, qie, trusted: "none" });
    second.c.init();
    await settle();
    expect(second.state().ledger).toMatchObject({ verifier: ATTACKER, anchorTrust: "user-supplied", anchorConfirmed: false });
    expect(second.state().draft.notes!.join(" ")).toMatch(/Confirm it/);
    for (const g of [second.state().gates.bindPayer, second.state().gates.anchor, second.state().gates.allocate]) expect(g).toMatchObject({ ok: false, code: "anchor_unconfirmed" });
    expect(second.raw().quoteBindPayer()).toMatchObject({ ok: false, code: "anchor_unconfirmed" });
    expect(await second.raw().bindPayer({ confirmed: true })).toMatchObject({ ok: false, code: "anchor_unconfirmed" });
    expect(await second.raw().buildReport()).toMatchObject({ ok: false, code: "anchor_unconfirmed" });
    expect(await second.raw().refreshPayerBindings()).toMatchObject({ ok: false, code: "anchor_unconfirmed" });
    expect(qie.sent).toHaveLength(0);
    // a verification doesn't believe it either
    const v = await second.raw().verify();
    expect(v.ok && v.result.verdict).not.toBe("valid");
    expect(v.ok && v.result.trust!.anchor).toBeNull();

    // the person confirms the address by entering it again: only then can a transaction target it
    expect(second.raw().setAnchorAddress(ATTACKER).ok).toBe(true);
    expect(second.state().ledger).toMatchObject({ anchorTrust: "user-supplied", anchorConfirmed: true });
    const q = second.raw().quoteBindPayer();
    expect(q.ok && q.quote.contract).toBe(ATTACKER);
  });

  it("a registry the build pins or configures is not asked about again, and a draft for another registry is still set aside", async () => {
    const storage = new MemStorage();
    const first = await ready({ storage });
    const second = rig({ storage, qie: first.qie });
    second.c.init();
    await settle();
    expect(second.state().ledger).toMatchObject({ anchorTrust: "configured", anchorConfirmed: true });
    expect(second.state().gates.bindPayer).not.toMatchObject({ code: "anchor_unconfirmed" });
  });

  it("every field of a saved anchor record is validated: a record without blockNumber (and other damaged ones) is left out, the page opens", async () => {
    const storage = new MemStorage();
    const first = await ready({ storage });
    const saved = JSON.parse(storage.getItem(DRAFT_KEY)!) as { v: 1; report: Report; anchors: unknown[] };
    const h = (c: string) => "0x" + c.repeat(64);
    const good = { seq: 1, reportHash: h("a"), txHash: h("b"), blockNumber: 12, at: "2026-11-26T12:00:00.000Z" };
    saved.anchors = [
      good,
      { seq: 2, reportHash: h("a"), txHash: h("b"), at: "2026-11-26T12:00:00.000Z" }, // no blockNumber
      { seq: "3", reportHash: h("a"), txHash: h("b"), blockNumber: 1, at: "2026-11-26T12:00:00.000Z" }, // seq is a string
      { seq: 3, reportHash: h("a"), txHash: h("b"), blockNumber: -1, at: "2026-11-26T12:00:00.000Z" },
      { seq: 3, reportHash: h("a"), txHash: h("b"), blockNumber: 1.5, at: "2026-11-26T12:00:00.000Z" },
      { seq: 3, reportHash: h("a"), txHash: h("b"), blockNumber: 1, at: "yesterday" },
      { seq: 3, reportHash: "0x12", txHash: h("b"), blockNumber: 1, at: "2026-11-26T12:00:00.000Z" },
      { seq: 3, reportHash: h("a"), txHash: h("b"), blockNumber: 1, at: { toString: () => "2026-11-26" } },
      { seq: 1, reportHash: h("c"), txHash: h("d"), blockNumber: 99, at: "2026-11-26T13:00:00.000Z" }, // a repeated position
      null,
      "junk",
      [],
    ];
    storage.setItem(DRAFT_KEY, JSON.stringify(saved));
    const second = rig({ storage, qie: first.qie });
    second.c.init();
    await settle();
    expect(second.state().draft.problem).toBeNull();
    const records = second.state().anchoring.records;
    expect(records).toEqual([good]);
    for (const x of records) {
      expect(Number.isSafeInteger(x.blockNumber)).toBe(true);
      expect(x.blockNumber.toLocaleString()).toBeTypeOf("string");
    }
    expect(second.state().anchoring.status).toBe("anchored");
    expect(second.state().draft.notes!.join(" ")).toMatch(/11 saved anchor records were damaged/);
  });
});
