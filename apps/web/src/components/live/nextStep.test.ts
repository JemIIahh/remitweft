import { describe, expect, it } from "vitest";
import type { Address, AllocationView, EventView, InvoiceView, LedgerView } from "@remitweft/core";
import { boardCells } from "../board/boardModel";
import { CONFLICT_WORD, cellState, conflictOf, invoiceEvidenceLabel } from "../../lib/status";
import { HEADLINE_ATTACKS, failedCodes } from "../../lib/verify";
import type { Workspace, WorkspaceState } from "../../workspace/api";
import { createWorkspace } from "../../workspace/controller";
import { FakeQie } from "../../workspace/fake-qie";
import { bindingSummary, nextStep } from "./nextStep";
import { transactionStep } from "./OperationDock";

const VERIFIER = "0x00000000000000000000000000000000000000ee" as Address;
const SUPPLIER = "0x2f90c4d7a1e8b36f5d02c9a47be1038d6f5a2c71";
const SAMPLE = { supplierName: "Kestrel Textiles Ltd", supplierWallet: SUPPLIER, lines: [{ id: "INV-2041", amount: "25" }, { id: "INV-2042", amount: "40.50" }] };

/** The real workspace on the functional layer's fake wallet and chain: no network, no key, no funds. */
function rig(o: { trusted?: boolean } = {}) {
  const qie = new FakeQie();
  const trusted = o.trusted ?? true;
  if (trusted) qie.deployAnchor(VERIFIER);
  const c = createWorkspace({
    provider: () => qie.provider,
    chain: { port: async () => qie.port(), rpc: () => ({ configured: 2, reachable: 1, blocked: ["evm-rpc.qie.digital"] }) },
    storage: null,
    trustedAnchor: trusted ? { address: VERIFIER, trust: "configured" } : { address: null, trust: "none" },
    sleep: async () => {},
    wait: { intervalMs: 0, sleep: async () => {}, timeoutMs: 1000 },
    download: () => {},
    providerName: () => "Test wallet",
  });
  const ws = (): Workspace => c.getSnapshot();
  return { qie, state: () => ws().state, actions: () => ws().actions };
}

const key = (state: WorkspaceState, id: string) => state.view!.invoices.find((i) => i.endToEndId === id)!.invoiceKey;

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

    expect((await r.actions().bindPayer({ confirmed: true })).ok).toBe(true);
    r.actions().dismissOperation();
    expect(bindingSummary(r.state())).toBe("bound-here");
    expect(nextStep(r.state())).toMatchObject({ id: "pay", head: "65.50 owed. Nothing paid.", action: { kind: "pay" } });

    expect((await r.actions().payWithReference(key(r.state(), "INV-2041"), { confirmed: true })).ok).toBe(true);
    r.actions().dismissOperation();
    expect(nextStep(r.state())).toMatchObject({ id: "build", head: "25.00 settled. 40.50 still owed." });

    expect((await r.actions().payPlain(key(r.state(), "INV-2042"), "40500000", { confirmed: true })).ok).toBe(true);
    r.actions().dismissOperation();
    const hint = nextStep(r.state());
    expect(hint).toMatchObject({ id: "allocate", head: "40.50 received. Which invoice?", tone: "hint" });
    expect(hint.body).toContain("INV-2042");

    const ev = r.state().view!.events.find((e) => !e.refUetr)!;
    expect((await r.actions().allocate(key(r.state(), "INV-2042"), ev.eventKey, "40500000")).ok).toBe(true);
    r.actions().dismissOperation();
    expect(nextStep(r.state())).toMatchObject({ id: "build", head: "65.50 settled by evidence.", tone: "ok" });

    expect((await r.actions().buildReport()).ok).toBe(true);
    r.actions().dismissOperation();
    expect(nextStep(r.state())).toMatchObject({ id: "anchor", action: { kind: "anchor" } });

    expect((await r.actions().anchor()).ok).toBe(true);
    r.actions().dismissOperation();
    const end = nextStep(r.state());
    expect(end).toMatchObject({ id: "verified", head: "Verified, live.", tone: "ok" });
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

  it("puts a displaced signature before everything else", async () => {
    const r = rig();
    await r.actions().connect();
    r.actions().createLedger();
    await r.actions().useSample(SAMPLE);
    const state: WorkspaceState = { ...r.state(), displaced: [{ digest: ("0x" + "d1".repeat(32)) as `0x${string}`, invoiceKey: key(r.state(), "INV-2041"), eventKey: "1990:0x:0x:0", amount: "25000000", plain: "It no longer counts." }] };
    expect(nextStep(state)).toMatchObject({ id: "displaced", head: "A signature no longer counts.", body: "It no longer counts.", action: { kind: "withdraw" }, tone: "bad" });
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
