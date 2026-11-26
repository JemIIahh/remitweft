import { describe, expect, it } from "vitest";
import type { Address, AllocationView, EventView, Hex16, Hex32, InvoiceView, LedgerView } from "@remitweft/core";
import { buildPain001 } from "../../engine/sample-pain001";
import { boardCells } from "../board/boardModel";
import { CONFLICT_WORD, cellState, conflictOf, invoiceEvidenceLabel } from "../../lib/status";
import { HEADLINE_ATTACKS, failedCodes } from "../../lib/verify";
import type { Workspace, WorkspaceState } from "../../workspace/api";
import { createWorkspace } from "../../workspace/controller";
import { FakeQie } from "../../workspace/fake-qie";
import { sheetChanged, sheetWallet, walletKey } from "./useSheet";
import { bindingSummary, nextStep } from "./nextStep";
import { transactionStep } from "./OperationDock";

const VERIFIER = "0x00000000000000000000000000000000000000ee" as Address;
const SUPPLIER = "0x2f90c4d7a1e8b36f5d02c9a47be1038d6f5a2c71";
const SAMPLE = { supplierName: "Kestrel Textiles Ltd", supplierWallet: SUPPLIER, lines: [{ id: "INV-2041", amount: "25" }, { id: "INV-2042", amount: "40.50" }] };

/** A browser's storage, in memory: a draft saved by one workspace is there for the next one. */
class MemStorage {
  private m = new Map<string, string>();
  getItem = (k: string) => this.m.get(k) ?? null;
  setItem = (k: string, v: string) => void this.m.set(k, v);
  removeItem = (k: string) => void this.m.delete(k);
}

/** The real workspace on the functional layer's fake wallet and chain: no network, no key, no funds. */
function rig(o: { trusted?: boolean; storage?: MemStorage; qie?: FakeQie } = {}) {
  const qie = o.qie ?? new FakeQie();
  const trusted = o.trusted ?? true;
  qie.deployAnchor(VERIFIER);
  const net = { down: false };
  const c = createWorkspace({
    provider: () => qie.provider,
    chain: {
      port: async () => {
        if (net.down) throw new Error("QIE cannot be read in this test");
        return qie.port();
      },
      rpc: () => ({ configured: 2, reachable: 1, blocked: ["evm-rpc.qie.digital"] }),
    },
    storage: o.storage ?? null,
    trustedAnchor: trusted ? { address: VERIFIER, trust: "configured" } : { address: null, trust: "none" },
    sleep: async () => {},
    wait: { intervalMs: 0, sleep: async () => {}, timeoutMs: 1000 },
    download: () => {},
    providerName: () => "Test wallet",
  });
  const ws = (): Workspace => c.getSnapshot();
  return { qie, net, c, state: () => ws().state, actions: () => ws().actions };
}
type Rig = ReturnType<typeof rig>;

const key = (state: WorkspaceState, id: string) => state.view!.invoices.find((i) => i.endToEndId === id)!.invoiceKey;

// What the confirm sheets do: ask for the quote, show it, and hand that same quote back with the confirmation.
const bindAsShown = async (r: Rig) => {
  const q = r.actions().quoteBindPayer();
  return q.ok ? r.actions().bindPayer({ confirmed: true, quote: q.quote }) : q;
};
const payAsShown = async (r: Rig, invoiceKey: string, opts: { withReference: boolean; amount?: string }) => {
  const q = r.actions().quotePay(invoiceKey, opts);
  if (!q.ok) return q;
  return q.quote.withReference ? r.actions().payWithReference(invoiceKey, { confirmed: true, amount: q.quote.amount, quote: q.quote }) : r.actions().payPlain(invoiceKey, q.quote.amount, { confirmed: true, quote: q.quote });
};
const anchorAsShown = async (r: Rig) => {
  const q = r.actions().quoteAnchor();
  return q.ok ? r.actions().anchor({ confirmed: true, quote: q.quote }) : q;
};

describe("nextStep, on the real workspace", () => {
  it("walks a ledger from empty to verified, one step at a time", async () => {
    const r = rig();
    expect((await r.actions().connect()).ok).toBe(true);
    expect(r.actions().createLedger().ok).toBe(true);
    expect(nextStep(r.state())).toMatchObject({ id: "import", action: { kind: "import" } });

    expect((await r.actions().useSample(SAMPLE)).ok).toBe(true);
    await r.actions().refreshPayerBindings();
    r.actions().dismissOperation();
    expect(bindingSummary(r.state())).toBe("unbound");
    const bind = nextStep(r.state());
    expect(bind).toMatchObject({ id: "bind", action: { kind: "bind" }, tone: "hint" });
    expect(bind.body).toContain("permanently");

    expect((await bindAsShown(r)).ok).toBe(true);
    r.actions().dismissOperation();
    expect(bindingSummary(r.state())).toBe("bound-here");
    expect(nextStep(r.state())).toMatchObject({ id: "pay", head: "65.50 owed. Nothing paid.", action: { kind: "pay" } });

    expect((await payAsShown(r, key(r.state(), "INV-2041"), { withReference: true })).ok).toBe(true);
    r.actions().dismissOperation();
    expect(nextStep(r.state())).toMatchObject({ id: "build", head: "25.00 settled. 40.50 still owed." });

    expect((await payAsShown(r, key(r.state(), "INV-2042"), { withReference: false, amount: "40500000" })).ok).toBe(true);
    r.actions().dismissOperation();
    const hint = nextStep(r.state());
    expect(hint).toMatchObject({ id: "allocate", head: "40.50 received. Which invoice?", tone: "hint" });
    expect(hint.body).toContain("INV-2042");

    const ev = r.state().view!.events.find((e) => !e.refUetr)!;
    expect((await r.actions().allocate(key(r.state(), "INV-2042"), ev.eventKey, "40500000")).ok).toBe(true);
    r.actions().dismissOperation();
    expect(nextStep(r.state())).toMatchObject({ id: "build", head: "65.50 settled by evidence.", tone: "ok" });

    // anchoring writes a built report's hash: until one is built there is nothing to quote, and the gate says so
    expect(r.state().gates.anchor).toMatchObject({ ok: false, code: "not_built" });
    expect(r.actions().quoteAnchor()).toMatchObject({ ok: false, code: "not_built" });

    expect((await r.actions().buildReport()).ok).toBe(true);
    r.actions().dismissOperation();
    expect(nextStep(r.state())).toMatchObject({ id: "anchor", action: { kind: "anchor" } });
    expect(r.state().gates.anchor.ok).toBe(true);

    expect((await anchorAsShown(r)).ok).toBe(true);
    r.actions().dismissOperation();
    const end = nextStep(r.state());
    expect(end).toMatchObject({ id: "verified", head: "Valid, not pinned", tone: "hint" });
  });

  it("sends only what a sheet showed: no quote, or a wallet that changed since, sends nothing", async () => {
    const r = rig();
    const second = "0x8a2c50c08d5e69a37fe905f605563a409500faaa" as Address;
    await r.actions().connect();
    r.actions().createLedger({ payers: [r.qie.address, second] });
    await r.actions().useSample(SAMPLE);
    await r.actions().refreshPayerBindings();
    r.actions().dismissOperation();

    // a confirmation with no quote is not a confirmation of anything
    expect(await r.actions().bindPayer({ confirmed: true })).toMatchObject({ ok: false, code: "quote_required" });
    expect(r.qie.sent).toHaveLength(0);

    // the sheet is quoted for the first account; the wallet moves to another one and tells nobody
    const shown = r.actions().quoteBindPayer();
    if (!shown.ok) throw new Error(shown.plain);
    const first = shown.quote.account;
    r.qie.switchAccount(second, { emit: false });
    const stale = await r.actions().bindPayer({ confirmed: true, quote: shown.quote });
    expect(stale).toMatchObject({ ok: false, code: "quote_stale" });
    expect(r.qie.sent).toHaveLength(0);
    // The workspace found out when it read the wallet, right before asking it: the operation never reached the wallet.
    // That is the moment a sheet is still open, so the sheet says it and the page's panel is cleared.
    expect(r.state().operation?.phase).toMatchObject({ phase: "failed", code: "quote_stale" });
    r.actions().dismissOperation();
    expect(r.state().operation).toBeNull();

    // the workspace read the wallet again before refusing, so it knows where the wallet is now: the sheet's
    // answer, a fresh quote, names the account that would sign
    expect(r.state().wallet).toMatchObject({ status: "connected", account: second });
    const again = r.actions().quoteBindPayer();
    if (!again.ok) throw new Error(again.plain);
    expect(again.quote.account).toBe(second);
    expect(again.quote.account).not.toBe(first);
    expect((await r.actions().bindPayer({ confirmed: true, quote: again.quote })).ok).toBe(true);
    expect(r.qie.sent).toHaveLength(1);
    expect(r.qie.sent[0]!.from).toBe(second);
    // and a quote works once
    r.actions().dismissOperation();
    expect(await r.actions().bindPayer({ confirmed: true, quote: again.quote })).toMatchObject({ ok: false });
    expect(r.qie.sent).toHaveLength(1);
  });

  it("stops at a wallet that is bound to another ledger, and offers nothing to press", async () => {
    const r = rig();
    r.qie.bind(VERIFIER, r.qie.address, ("0x" + "5c".repeat(32)) as `0x${string}`);
    await r.actions().connect();
    r.actions().createLedger();
    await r.actions().useSample(SAMPLE);
    await r.actions().refreshPayerBindings();
    expect(bindingSummary(r.state())).toBe("bound-elsewhere");
    expect(nextStep(r.state())).toMatchObject({ id: "bound-elsewhere", action: null, tone: "bad", code: "payer_not_bound" });
  });

  it("with no registry, skips binding and ends at the download", async () => {
    const r = rig({ trusted: false });
    await r.actions().connect();
    r.actions().createLedger();
    await r.actions().useSample(SAMPLE);
    expect(nextStep(r.state()).id).toBe("pay");
    expect(r.state().anchoring.status).toBe("off");
  });

  it("reaches a displaced signature for real: signed first, then the invoice the payment names is imported", async () => {
    const r = rig();
    const UETR = "7c1d9e52-3a4b-4f60-9d21-5e8a0b6c4f13";
    const TX = ("0x" + "b2".repeat(32)) as Hex32;
    // a payment that carries a reference to an invoice this ledger does not hold yet
    r.qie.addTransfer({ txHash: TX, from: r.qie.address, to: SUPPLIER as Address, value: 25_000_000n, uetr: `0x${UETR.replace(/-/g, "")}` as Hex16 });
    await r.actions().connect();
    r.actions().createLedger();
    await r.actions().useSample({ ...SAMPLE, lines: [{ id: "INV-2041", amount: "25" }] });
    expect((await r.actions().addTransfer(TX)).ok).toBe(true);
    r.actions().dismissOperation();
    const ev = r.state().view!.events[0]!;
    expect((await r.actions().allocate(key(r.state(), "INV-2041"), ev.eventKey, "25000000")).ok).toBe(true);
    r.actions().dismissOperation();
    expect(r.state().displaced).toEqual([]);
    expect(cellState(r.state().view!.invoices[0]!, ev)).toMatchObject({ kind: "allocated", labels: ["SIGNER"] });

    const xml = buildPain001({
      msgId: "RW-REFERENCED",
      debtorName: "Your treasury",
      debtorWallet: r.qie.address,
      createdAt: "2026-11-26T10:00:00Z",
      groups: [{ pmtInfId: "PMT-R", rows: [{ pmtInfId: "PMT-R", endToEndId: "INV-2050", uetr: UETR, creditorName: "Kestrel Textiles Ltd", creditorWallet: SUPPLIER, amount: 25_000_000n }] }],
    });
    expect((await r.actions().importXml(xml)).ok).toBe(true);
    r.actions().dismissOperation();

    const s = r.state();
    expect(s.displaced).toHaveLength(1);
    expect(s.displaced[0]).toMatchObject({ reason: "reference_displaced", invoiceKey: key(s, "INV-2041"), amount: "25000000" });
    expect(s.displaced[0]!.plain).toContain("INV-2041");
    // the next card puts it before everything else and gives the rule; the notice says which signature, in the workspace's sentence
    const step = nextStep(s);
    expect(step).toMatchObject({ id: "displaced", head: "A signature no longer counts.", code: "reference_displaced", action: { kind: "withdraw" }, tone: "bad" });
    expect(step.body).toContain("wins over a signer's word");
    // on the board the payment's own invoice holds the crossing, and the signature's crossing is struck out
    const seen = s.view!.events[0]!;
    const cell = (id: string) => cellState(s.view!.invoices.find((i) => i.endToEndId === id)!, seen);
    expect(cell("INV-2050")).toMatchObject({ kind: "allocated", amount: 25000000n, labels: ["CHAIN"] });
    expect(cell("INV-2041")).toMatchObject({ kind: "displaced", amount: 0n, labels: [] });
    expect(conflictOf(cell("INV-2041").displaced[0]!)).toBe("reference_displaced");
    expect(s.gates.buildReport).toMatchObject({ ok: false, code: "allocation_displaced" });

    expect(r.actions().withdrawAllocation(s.displaced[0]!.digest).ok).toBe(true);
    expect(r.state().displaced).toEqual([]);
    expect(cell("INV-2041").kind).toBe("displaced"); // the old view, untouched
    expect(cellState(r.state().view!.invoices.find((i) => i.endToEndId === "INV-2041")!, seen).kind).toBe("empty");
    expect(nextStep(r.state()).id).not.toBe("displaced");
    expect(r.state().gates.buildReport).not.toMatchObject({ code: "allocation_displaced" });
  });

  it("says why a signature stopped counting when the page never offered a way to make it: over a cap", async () => {
    const r = rig();
    await r.actions().connect();
    r.actions().createLedger();
    await r.actions().useSample(SAMPLE);
    const one = { digest: ("0x" + "d1".repeat(32)) as Hex32, invoiceKey: key(r.state(), "INV-2041"), eventKey: "1990:0x:0x:0", amount: "25000000" };
    const over: WorkspaceState = { ...r.state(), displaced: [{ ...one, reason: "over_cap", plain: "It does not fit." }] };
    const step = nextStep(over);
    expect(step).toMatchObject({ id: "displaced", head: "A signature no longer counts.", code: "over_cap", action: { kind: "withdraw" }, tone: "bad" });
    expect(step.body).toContain("No payment reference is involved");
    expect(step.body).not.toContain("wins over");
    // an older workspace that names no reason is read as a reference's doing, as before
    expect(nextStep({ ...r.state(), displaced: [{ ...one, plain: "It no longer counts." }] })).toMatchObject({ id: "displaced", code: "reference_displaced" });
    expect(nextStep({ ...over, displaced: [...over.displaced, { ...one, digest: ("0x" + "d2".repeat(32)) as Hex32, plain: "x" }] }).head).toBe("2 signatures no longer count.");
  });
});

describe("nextStep, for a ledger put back from this browser's storage", () => {
  const PLAIN = ("0x" + "a1".repeat(32)) as Hex32;
  const settle = () => new Promise((r) => setTimeout(r, 40));

  /** A ledger saved with two transfers: one that every chain here has, and one only the first chain ever saw. */
  async function saved(o: { trusted?: boolean; verifier?: string } = {}) {
    const storage = new MemStorage();
    const first = rig({ storage, ...(o.trusted !== undefined ? { trusted: o.trusted } : {}) });
    first.qie.addTransfer({ txHash: PLAIN, from: first.qie.address, to: SUPPLIER as Address, value: 25_000_000n });
    await first.actions().connect();
    first.actions().createLedger(o.verifier ? { verifier: o.verifier } : {});
    await first.actions().useSample(SAMPLE);
    if (first.state().ledger?.verifier) {
      first.qie.bind(first.state().ledger!.verifier!, first.qie.address, first.state().ledger!.ledgerId);
      await first.actions().refreshPayerBindings();
    }
    expect((await first.actions().addTransfer(PLAIN)).ok).toBe(true);
    expect((await payAsShown(first, key(first.state(), "INV-2042"), { withReference: true })).ok).toBe(true);
    first.actions().dismissOperation();
    expect(first.state().view!.events).toHaveLength(2);
    return { storage, first };
  }
  /** The next page load: a new workspace on the same storage, and a chain that has only the first of the two. */
  function reopened(storage: MemStorage, o: { trusted?: boolean } = {}) {
    const qie = new FakeQie();
    qie.addTransfer({ txHash: PLAIN, from: qie.address, to: SUPPLIER as Address, value: 25_000_000n });
    return rig({ storage, qie, ...(o.trusted !== undefined ? { trusted: o.trusted } : {}) });
  }

  it("counts a saved transfer only once the chain shows it again, and never the one the chain does not know", async () => {
    const { storage } = await saved();
    const r = reopened(storage);
    r.c.init();
    await settle();
    // the one the chain has is back on the ledger; the one it does not know is listed and counts for nothing
    expect(r.state().view!.events.map((e) => e.txHash)).toEqual([PLAIN]);
    expect((r.state().unverifiedTransfers ?? []).map((t) => t.status)).toEqual(["not_found"]);
    const unpaid = r.state().view!.invoices.find((i) => i.endToEndId === "INV-2042")!;
    expect(unpaid.status).not.toBe("settled");
    expect(unpaid.allocations).toEqual([]);
    expect(unpaid.allocated).toBe("0");
    // nothing can be pressed about a transfer the chain does not know: the card goes on to what can be done
    expect(nextStep(r.state()).id).not.toMatch(/^saved-/);
  });

  it("where the chain cannot be read, says so and offers to read again; then goes on", async () => {
    const { storage } = await saved();
    const r = reopened(storage);
    r.net.down = true;
    r.c.init();
    await settle();
    expect((r.state().unverifiedTransfers ?? []).map((t) => t.status)).toEqual(["unreachable", "unreachable"]);
    expect(r.state().view!.events).toEqual([]);
    const step = nextStep(r.state());
    expect(step).toMatchObject({ id: "saved-unreachable", head: "QIE could not be read.", code: "transfers_unverified", action: { kind: "recheck", label: "Read them again" }, tone: "hint" });
    expect(step.body).toContain("2 saved transfers are not counted yet");

    r.net.down = false;
    expect(await r.actions().recheckSavedTransfers()).toMatchObject({ ok: true, confirmed: 1, stillUnverified: 1 });
    r.actions().dismissOperation();
    expect(r.state().view!.events).toHaveLength(1);
    expect(nextStep(r.state()).id).not.toMatch(/^saved-/);
  });

  it("puts an unconfirmed registry before everything else, until its address is entered again", async () => {
    const typed = VERIFIER;
    const { storage } = await saved({ trusted: false, verifier: typed });
    const r = reopened(storage, { trusted: false });
    r.c.init();
    await settle();
    expect(r.state().ledger).toMatchObject({ verifier: typed, anchorTrust: "user-supplied", anchorConfirmed: false });
    expect(nextStep(r.state())).toMatchObject({ id: "confirm-registry", code: "anchor_unconfirmed", action: { kind: "confirm-registry" }, tone: "hint" });
    expect(r.state().gates.bindPayer).toMatchObject({ ok: false });
    // entering the saved address again is the confirmation (the page's card accepts nothing else)
    expect(r.actions().setAnchorAddress(typed).ok).toBe(true);
    expect(r.state().ledger).toMatchObject({ anchorConfirmed: true });
    expect(nextStep(r.state()).id).not.toBe("confirm-registry");
  });
});

describe("a displaced signature on the board", () => {
  const inv = (allocations: AllocationView[]): InvoiceView => ({ invoiceKey: ("0x" + "a".repeat(64)) as `0x${string}`, msgId: "M", endToEndId: "INV-A", creditorName: "K", creditorWallet: SUPPLIER as Address, uetr: ("0x" + "1".repeat(32)) as `0x${string}`, source: "sample", amount: "50000000", allocated: "50000000", remaining: "0", status: "settled", allocations, candidateEvents: [] });
  const ev: EventView = { eventKey: "1990:t:h:0", txHash: ("0x" + "b".repeat(64)) as `0x${string}`, logIndex: 0, blockNumber: 1, from: SUPPLIER as Address, to: SUPPLIER as Address, value: "50000000", allocated: "50000000", remaining: "0", status: "fully_allocated", candidateInvoices: [], ambiguous: false };
  const chain: AllocationView = { kind: "chain-reference", label: "CHAIN", invoiceKey: inv([]).invoiceKey, eventKey: ev.eventKey, amount: "50000000" };
  const signed: AllocationView = { kind: "treasury-decision", label: "SIGNER", invoiceKey: inv([]).invoiceKey, eventKey: ev.eventKey, amount: "50000000", conflict: "reference_displaced" };

  it("counts for nothing: the crossing is the chain's, with the signature set apart", () => {
    const cs = cellState(inv([chain, signed]), ev);
    expect(cs).toMatchObject({ kind: "allocated", amount: 50000000n, labels: ["CHAIN"] });
    expect(cs.displaced).toEqual([signed]);
    expect(invoiceEvidenceLabel(inv([chain, signed]))).toBe("CHAIN");
  });
  it("is its own state where nothing else covers the crossing", () => {
    expect(cellState(inv([signed]), ev)).toMatchObject({ kind: "displaced", amount: 0n, labels: [] });
    expect(conflictOf(signed)).toBe("reference_displaced");
    // A signature that runs over a cap is left out in the same way, under its own word.
    const over = { ...signed, conflict: "over_cap" } as unknown as AllocationView;
    expect(conflictOf(over)).toBe("over_cap");
    expect(CONFLICT_WORD.over_cap).toBe("Over the cap");
    expect(cellState(inv([over]), ev).kind).toBe("displaced");
    expect(conflictOf(chain)).toBeNull();
    expect(invoiceEvidenceLabel(inv([signed]))).toBe("IMPORTED");
    const view: LedgerView = { invoices: [inv([signed])], events: [ev], totals: { due: "0", allocated: "0", outstanding: "0", transferred: "0", unallocatedOnChain: "0" }, issues: [] };
    expect(boardCells(view, null)).toEqual([[{ state: "displaced" }]]);
    // the board draws the two reasons differently: struck out by a reference, or risen past a cap
    expect(boardCells({ ...view, invoices: [inv([over])] }, null)).toEqual([[{ state: "overcap" }]]);
  });
});

describe("an operation's steps", () => {
  it("places each phase of a transaction among its four steps", () => {
    const tx = ("0x" + "f".repeat(64)) as `0x${string}`;
    expect(transactionStep({ phase: "working" })).toBe(-1);
    expect(transactionStep({ phase: "confirming-in-wallet" })).toBe(0);
    expect(transactionStep({ phase: "broadcast", txHash: tx })).toBe(1);
    expect(transactionStep({ phase: "waiting-confirmations", txHash: tx, confirmations: 1, needed: 2 })).toBe(2);
    expect(transactionStep({ phase: "reading-chain", txHash: tx })).toBe(3);
    expect(transactionStep({ phase: "done", plain: "ok" })).toBe(4);
  });
});

describe("the headline attacks", () => {
  it("are found by their codes among the failed checks, and nowhere else", () => {
    const check = (status: string, extra: object) => ({ id: "x", title: "t", status: status as "fail", plain: "", ...extra });
    expect(failedCodes({ checks: [check("pass", { code: "wrong_verifier" }), check("fail", { code: "a", codes: ["a", "payer_not_bound"] }), check("unknown", { code: "rpc_unavailable" })] })).toEqual(["a", "payer_not_bound", "rpc_unavailable"]);
    expect(Object.keys(HEADLINE_ATTACKS).sort()).toEqual(["payer_not_bound", "wrong_verifier"]);
  });
});

describe("whether a confirm sheet changed under the person", () => {
  const A = "0xbFa1C2675CFE848c33464D76f8F715462eC85620";
  const B = "0x8a2c50c08d5e69a37fe905f605563a409500faaa";
  const on = (account: string | null, chainOk = true) => ({ account, chainId: chainOk ? 1990 : 1, chainOk });

  it("has not, while the sheet is for the account it was read for", () => {
    expect(sheetChanged(null, A, on(A))).toBeNull(); // nothing read yet
    expect(sheetChanged(A, A, on(A))).toBeNull();
    expect(sheetChanged(A, A.toLowerCase(), on(A))).toBeNull();
  });
  it("has, once the sheet is for another account, and says which it was read for", () => {
    expect(sheetChanged(A, B, on(B))).toEqual({ was: A });
    // no quote could be made for the new wallet: the wallet's own account is what the sheet would be for
    expect(sheetChanged(A, null, on(null))).toEqual({ was: A });
  });
  it("has, when the wallet left the network, even on the same account", () => {
    expect(sheetChanged(A, A, on(A, false))).toEqual({ was: A });
  });
  it("says nothing while the wallet is being read", () => {
    expect(sheetChanged(A, null, { account: null, chainId: null, chainOk: false, reading: true })).toBeNull();
  });
  it("comes out the same whatever order the page heard things in: it is worked out from where they stand", () => {
    // refused as stale, then the wallet read; or the wallet read, then the refusal: the same three facts either way
    const facts: [string, string, ReturnType<typeof on>] = [A, B, on(B)];
    expect(sheetChanged(...facts)).toEqual(sheetChanged(...facts));
    expect(sheetChanged(B, B, on(B))).toBeNull(); // and once the person has read and confirmed the new sheet
  });
});

describe("the wallet a confirm sheet shows", () => {
  const A = "0xbFa1C2675CFE848c33464D76f8F715462eC85620" as Address;
  const B = "0x8a2c50c08d5e69a37fe905f605563a409500faaa" as Address;
  const connected = (account: Address, chainOk = true) => sheetWallet({ status: "connected", account, chainId: chainOk ? 1990 : 1, chainOk, providerName: "W", plain: null });

  it("is the account and network the wallet reports, or nothing when it is not connected", () => {
    expect(connected(A)).toEqual({ account: A, chainId: 1990, chainOk: true });
    expect(sheetWallet({ status: "none", providerAvailable: true, providerName: null, plain: null })).toEqual({ account: null, chainId: null, chainOk: false });
    // while the page is asking the wallet where it is, it knows nothing, and that is not a change of wallet
    const reading = sheetWallet({ status: "connecting", providerName: null });
    expect(reading).toMatchObject({ account: null, reading: true });
    expect(walletKey(reading)).toBe("reading");
    expect(walletKey(reading)).not.toBe(walletKey(sheetWallet({ status: "none", providerAvailable: true, providerName: null, plain: null })));
  });

  it("has a key that changes when the account or the network changes, and not with the address's case", () => {
    expect(walletKey(connected(A))).toBe(walletKey(connected(A.toLowerCase() as Address)));
    expect(walletKey(connected(A))).not.toBe(walletKey(connected(B)));
    expect(walletKey(connected(A))).not.toBe(walletKey(connected(A, false)));
    expect(walletKey(connected(A))).not.toBe(walletKey(sheetWallet({ status: "none", providerAvailable: true, providerName: null, plain: null })));
  });
});
