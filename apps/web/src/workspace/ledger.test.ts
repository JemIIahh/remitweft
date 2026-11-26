import { stateFromReport } from "../engine/report-state";
import { beforeEach, describe, expect, it } from "vitest";
import { decodeFunctionData } from "viem";
import { QUSDC, hashReport, parseReport, type Address, type Hex32 } from "@remitweft/core";
import { SUPPLIER, SUPPLIER2, accounts, usdc } from "@remitweft/core/testkit";
import { ANCHOR_WRITE_ABI } from "../wallet/chain";
import { injectedSigner } from "../wallet/signer";
import { FakeQie } from "./fake-qie";
import { buildLiveSample } from "./sample";
import { ANCHOR_OFF, DRAFT_KEY, LedgerWorkspace, parseAddressList, parseTxInput, type StorageLike, type WorkspaceDeps } from "./ledger";

const VERIFIER = "0x00000000000000000000000000000000000000ee" as Address;
const NOW = new Date("2026-11-26T12:00:00.000Z");

class MemStorage implements StorageLike {
  readonly m = new Map<string, string>();
  getItem = (k: string) => this.m.get(k) ?? null;
  setItem = (k: string, v: string) => void this.m.set(k, v);
  removeItem = (k: string) => void this.m.delete(k);
}

/** a counter-driven "random" so every run makes the same salts and nonces */
function counter() {
  let n = 0;
  return (bytes: number) => {
    n += 1;
    return Uint8Array.from({ length: bytes }, (_, i) => (n * 31 + i * 7 + 1) & 0xff);
  };
}

interface Rig {
  qie: FakeQie;
  storage: MemStorage;
  ws: LedgerWorkspace;
  deps: WorkspaceDeps;
}

function rig(o: { anchorAddress?: string | undefined; storage?: MemStorage; qie?: FakeQie; deployed?: boolean; wait?: WorkspaceDeps["wait"] } = {}): Rig {
  const qie = o.qie ?? new FakeQie();
  const storage = o.storage ?? new MemStorage();
  const anchorAddress = "anchorAddress" in o ? o.anchorAddress : VERIFIER;
  if (o.deployed !== false && anchorAddress) qie.deployAnchor(anchorAddress as Address);
  const deps: WorkspaceDeps = {
    provider: () => qie.provider,
    chain: { port: async () => qie.port(), rpc: () => ({ configured: 2, reachable: 1, blocked: ["evm-rpc.qie.digital"] }) },
    storage,
    trustedAnchor: anchorAddress ? { address: anchorAddress as Address, trust: "configured" } : { address: null, trust: "none" },
    random: counter(),
    now: () => NOW,
    sleep: async () => {},
    wait: o.wait ?? { intervalMs: 0, sleep: async () => {}, timeoutMs: 1000 },
  };
  return { qie, storage, ws: new LedgerWorkspace(deps), deps };
}

const SAMPLE = (debtor: Address, lines = [{ id: "INV-2041", amount: "25" }, { id: "INV-2042", amount: "40.50" }]) => {
  const r = buildLiveSample({ supplierName: "Kestrel Textiles Ltd", supplierWallet: SUPPLIER, debtorWallet: debtor, lines, now: NOW, uuid: (() => { let i = 0; return () => `00000000-0000-4000-8000-${String(++i).padStart(12, "0")}`; })() });
  if (!r.ok) throw new Error(r.plain);
  return r.xml;
};

/** connected wallet + a created ledger with the sample imported */
async function ready(o: Parameters<typeof rig>[0] & { bind?: boolean } = {}) {
  const r = rig(o);
  const c = await r.ws.connect();
  expect(c.ok).toBe(true);
  const made = r.ws.create({ payers: [r.qie.address], signers: [r.qie.address] });
  expect(made.ok).toBe(true);
  const s = r.ws.session!;
  // the paying wallet has bound itself to this ledger (a real wallet does this once, with bindPayer)
  if (r.ws.anchoringOn() && o.bind !== false) r.qie.bind(s.info().verifier, r.qie.address, s.info().ledgerId);
  const imp = await s.importXml(SAMPLE(r.qie.address), { source: "sample" });
  expect(imp.ok).toBe(true);
  return { ...r, s };
}

const invoice = (s: { view(): { invoices: Array<{ endToEndId: string; invoiceKey: string; status: string; allocations: Array<{ label: string }>; remaining: string }> } }, id: string) => {
  const i = s.view().invoices.find((x) => x.endToEndId === id);
  if (!i) throw new Error(`no invoice ${id}`);
  return i;
};

describe("input parsing", () => {
  it("address lists accept commas, spaces and new lines, lowercase and de-duplicate", () => {
    const a = "0x" + "AB".repeat(20);
    const r = parseAddressList(`${a}, ${a.toLowerCase()}\n0x${"cd".repeat(20)}`, "payer");
    expect(r).toEqual({ ok: true, list: ["0x" + "ab".repeat(20), "0x" + "cd".repeat(20)] });
    expect(parseAddressList("", "payer")).toEqual({ ok: false, code: "no_address", plain: "Add at least one payer address." });
    const bad = parseAddressList("0x1234", "signer");
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.plain).toContain("isn't an address");
  });

  it("transaction input: bare hash, hash:logIndex, and an explorer link", () => {
    const h = "0x" + "ab".repeat(32);
    expect(parseTxInput(h)).toEqual({ ok: true, txHash: h, logIndex: null });
    expect(parseTxInput(` ${h.toUpperCase().replace("0X", "0x")}:3 `)).toEqual({ ok: true, txHash: h, logIndex: 3 });
    expect(parseTxInput(`https://mainnet.qie.digital/tx/${h}`)).toEqual({ ok: true, txHash: h, logIndex: null });
    for (const junk of ["", "hello", "0x1234", `not-a-url ${h}`]) {
      const r = parseTxInput(junk);
      expect(r.ok, junk).toBe(false);
    }
  });
});

describe("wallet and ledger creation", () => {
  it("says so when there is no wallet", async () => {
    const r = rig();
    const ws = new LedgerWorkspace({ ...r.deps, provider: () => null });
    const c = await ws.connect();
    expect(c).toMatchObject({ ok: false, code: "no_wallet" });
    expect(ws.getSnapshot().wallet.status).toBe("none");
    expect(ws.getSnapshot().wallet.message).toContain("No wallet was found");
  });

  it("a declined connection is plain and leaves nothing connected", async () => {
    const r = rig();
    r.qie.decline = "connect";
    const c = await r.ws.connect();
    expect(c).toMatchObject({ ok: false, plain: "Connection request declined in your wallet." });
    expect(r.ws.getSnapshot().wallet.account).toBeNull();
  });

  it("switches a wallet on another network to chain 1990 while connecting", async () => {
    const r = rig();
    r.qie.chainIdHex = "0x1";
    const c = await r.ws.connect();
    expect(c.ok).toBe(true);
    expect(r.qie.chainIdHex).toBe("0x7c6");
    expect(r.ws.getSnapshot().wallet.status).toBe("connected");
  });

  it("refreshWallet reports a wrong network without prompting", async () => {
    const r = rig();
    r.qie.connected = true;
    r.qie.chainIdHex = "0x1";
    const w = await r.ws.refreshWallet();
    expect(w.status).toBe("wrong_network");
    expect(w.message).toContain("chain 1");
    expect(r.qie.requests).not.toContain("eth_requestAccounts");
  });

  it("the connected account owns the ledger and is the default payer and signer; the verifier comes from the env", async () => {
    const { ws, qie } = rig();
    expect(ws.create({ payers: [qie.address], signers: [qie.address] })).toMatchObject({ ok: false, code: "no_wallet" });
    await ws.connect();
    expect(ws.create({ payers: [qie.address], signers: [qie.address] }).ok).toBe(true);
    const info = ws.session!.info();
    expect(info.mode).toBe("mainnet");
    expect(info.owner).toBe(qie.address);
    expect(info.payers).toEqual([qie.address]);
    expect(info.authorizedSigners).toEqual([qie.address]);
    expect(info.verifier).toBe(VERIFIER);
    expect(ws.anchoringOn()).toBe(true);
    expect(ws.trusted()).toEqual({ address: VERIFIER, trust: "configured" });
    expect(ws.getSnapshot().anchorTrust).toBe("configured");
  });

  it("without VITE_ANCHOR_ADDRESS anchoring is off, with the plain reason", async () => {
    const { ws, qie } = rig({ anchorAddress: undefined });
    await ws.connect();
    expect(ws.create({ payers: [qie.address], signers: [qie.address] }).ok).toBe(true);
    expect(ws.anchoringOn()).toBe(false);
    expect(ws.trusted().address).toBeNull();
    expect(ws.getSnapshot().anchorTrust).toBe("none");
    const a = await ws.anchor();
    expect(a).toMatchObject({ ok: false, plain: ANCHOR_OFF });
    expect(ANCHOR_OFF).toContain("ReportAnchor is not deployed yet: anchoring is off");
  });

  it("a manual ReportAnchor address can be set before anything is signed, and only then", async () => {
    const { ws, qie, s } = await ready({ anchorAddress: undefined });
    expect(ws.setVerifier("nope")).toMatchObject({ ok: false });
    expect(ws.setVerifier(VERIFIER).ok).toBe(true);
    expect(s.info().verifier).toBe(VERIFIER);
    expect(ws.anchoringOn()).toBe(true);
    // sign something: the address is now bound into a signature
    const ev = "0x" + "11".repeat(32);
    qie.addTransfer({ txHash: ev as Hex32, from: qie.address, to: SUPPLIER, value: usdc(25) });
    expect((await ws.addTransfer(ev)).ok).toBe(true);
    const inv = invoice(s, "INV-2041");
    const key = s.view().events[0]!.eventKey;
    const signed = await s.allocateWith(injectedSigner(qie.provider), inv.invoiceKey as Hex32, key, usdc(25).toString());
    expect(signed.ok).toBe(true);
    const again = ws.setVerifier("0x" + "dd".repeat(20));
    expect(again).toMatchObject({ ok: false });
    expect(!again.ok && again.plain).toContain("bound to the current ReportAnchor");
  });

  it("rejects bad payer and signer lists and keeps no half-made ledger", async () => {
    const { ws } = rig();
    await ws.connect();
    expect(ws.create({ payers: ["0x12"], signers: [] }).ok).toBe(false);
    expect(ws.create({ payers: [], signers: [] }).ok).toBe(false);
    expect(ws.session).toBeNull();
  });
});

describe("pay with reference: a real transfer that settles by itself", () => {
  it("quotes the exact calldata, sends one value-0 transaction to QUSDC, waits, re-reads, and settles by CHAIN", async () => {
    const { ws, qie, s } = await ready();
    qie.hideForPolls = 2;
    const inv = invoice(s, "INV-2041");
    expect(inv.status).toBe("outstanding");

    const q = ws.quotePayment(inv.invoiceKey, usdc(25), true);
    expect(q.ok).toBe(true);
    if (!q.ok) return;
    expect(q.to).toBe(SUPPLIER);
    expect(q.token).toBe(QUSDC);
    expect(q.reference).not.toBeNull();
    expect((q.data.length - 2) / 2).toBe(88); // transfer(address,uint256) + the 20-byte reference suffix
    expect(ws.quotePayment(inv.invoiceKey, usdc(25), false).ok && (ws.quotePayment(inv.invoiceKey, usdc(25), false) as { data: string }).data.length).toBe(2 + 68 * 2);

    const stages: string[] = [];
    const r = await ws.pay({ invoiceKey: inv.invoiceKey, amount: usdc(25), withReference: true }, (st) => stages.push(st.stage));
    expect(r.ok).toBe(true);
    expect(qie.sent).toHaveLength(1);
    expect(qie.sent[0]).toMatchObject({ from: qie.address, to: QUSDC, value: "0x0", data: q.data });
    expect(stages[0]).toBe("wallet");
    expect(stages).toContain("confirming");
    expect(stages[stages.length - 1]).toBe("reading");

    const after = invoice(s, "INV-2041");
    expect(after.status).toBe("settled");
    expect(after.allocations.map((a) => a.label)).toEqual(["CHAIN"]);
    expect(s.state().signed).toHaveLength(0); // no signature was needed
    expect(r.ok && r.settledByReference).toBe(true);
    expect(invoice(s, "INV-2042").status).toBe("outstanding");
  });

  it("two partial payments with reference settle the invoice", async () => {
    const { ws, s } = await ready();
    const inv = invoice(s, "INV-2042"); // 40.50
    expect((await ws.pay({ invoiceKey: inv.invoiceKey, amount: usdc(20), withReference: true })).ok).toBe(true);
    expect(invoice(s, "INV-2042").status).toBe("partial");
    expect((await ws.pay({ invoiceKey: inv.invoiceKey, amount: usdc("20.5"), withReference: true })).ok).toBe(true);
    expect(invoice(s, "INV-2042").status).toBe("settled");
  });

  it("an over-payment with a reference settles only what is owed", async () => {
    const { ws, s } = await ready();
    const inv = invoice(s, "INV-2041"); // 25
    expect((await ws.pay({ invoiceKey: inv.invoiceKey, amount: usdc(30), withReference: true })).ok).toBe(true);
    const v = s.view();
    expect(v.invoices.find((i) => i.endToEndId === "INV-2041")!.status).toBe("settled");
    expect(v.events[0]!.value).toBe(usdc(30).toString());
  });
});

describe("pay without reference: the refusal", () => {
  it("a plain transfer is recorded but does not settle anything", async () => {
    const { ws, s } = await ready();
    const inv = invoice(s, "INV-2041");
    const q = ws.quotePayment(inv.invoiceKey, usdc(25), false);
    expect(q.ok && q.reference).toBeNull();
    const r = await ws.pay({ invoiceKey: inv.invoiceKey, amount: usdc(25), withReference: false });
    expect(r.ok && r.settledByReference).toBe(false);
    const after = invoice(s, "INV-2041");
    expect(after.status).toBe("unresolved");
    expect(after.allocations).toEqual([]);
    expect(s.view().events).toHaveLength(1);
    expect(s.view().events[0]!.status).not.toBe("allocated");
  });

  it("then a signature settles it (SIGNER), and the signed amount is capped by the transfer", async () => {
    const { ws, qie, s } = await ready();
    const inv = invoice(s, "INV-2041");
    await ws.pay({ invoiceKey: inv.invoiceKey, amount: usdc(25), withReference: false });
    const eventKey = s.view().events[0]!.eventKey;
    const over = await s.allocateWith(injectedSigner(qie.provider), inv.invoiceKey as Hex32, eventKey, usdc(30).toString());
    expect(over.ok).toBe(false);
    const ok = await s.allocateWith(injectedSigner(qie.provider), inv.invoiceKey as Hex32, eventKey, usdc(25).toString());
    expect(ok.ok).toBe(true);
    const after = invoice(s, "INV-2041");
    expect(after.status).toBe("settled");
    expect(after.allocations.map((a) => a.label)).toEqual(["SIGNER"]);
  });
});

describe("pay failures", () => {
  it("a declined transaction sends nothing and records nothing", async () => {
    const { ws, qie, s } = await ready();
    qie.decline = "send";
    const r = await ws.pay({ invoiceKey: invoice(s, "INV-2041").invoiceKey, amount: usdc(25), withReference: true });
    expect(r).toMatchObject({ ok: false, code: "wallet_rejected" });
    expect(!r.ok && r.plain).toBe("You declined the transaction in your wallet. Nothing was sent.");
    expect(qie.sent).toHaveLength(0);
    expect(s.view().events).toHaveLength(0);
  });

  it("a transaction that never confirms keeps its hash so it can be added later", async () => {
    // a zero-length wait: the first poll finds nothing and the wait gives up at once
    const { ws, qie, s } = await ready({ wait: { intervalMs: 0, sleep: async () => {}, timeoutMs: -1 } });
    qie.neverMine = true;
    const r = await ws.pay({ invoiceKey: invoice(s, "INV-2041").invoiceKey, amount: usdc(25), withReference: true });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.retryable).toBe(true);
    expect(!r.ok && r.txHash).toBe(qie.sent[0]!.hash);
    expect(!r.ok && r.plain).toContain("Add it by that hash once it's confirmed.");
    expect(s.view().events).toHaveLength(0);
  });

  it("refuses an amount of zero and an unknown invoice before asking the wallet", async () => {
    const { ws, qie, s } = await ready();
    expect(ws.quotePayment(invoice(s, "INV-2041").invoiceKey, 0n, true)).toMatchObject({ ok: false });
    expect(ws.quotePayment("0x" + "00".repeat(32), usdc(1), true)).toMatchObject({ ok: false, plain: "That invoice isn't on this ledger." });
    expect(qie.sent).toHaveLength(0);
  });

  it("a locked wallet is a plain error, not a crash", async () => {
    const { ws, qie, s } = await ready();
    qie.broken = true;
    const r = await ws.pay({ invoiceKey: invoice(s, "INV-2041").invoiceKey, amount: usdc(25), withReference: true });
    expect(r.ok).toBe(false);
  });
});

describe("add a transfer by transaction hash", () => {
  const H = ("0x" + "a1".repeat(32)) as Hex32;

  it("reads the transfer from the chain and records it (by bare hash, hash:log, or explorer link)", async () => {
    for (const input of [H, `${H}:0`, `https://mainnet.qie.digital/tx/${H}`]) {
      const { ws, qie, s } = await ready();
      qie.addTransfer({ txHash: H, from: qie.address, to: SUPPLIER, value: usdc(25) });
      const r = await ws.addTransfer(input);
      expect(r.ok, input).toBe(true);
      expect(r.ok && r.added).toBe(true);
      expect(s.view().events).toHaveLength(1);
      // the same transfer again changes nothing
      const again = await ws.addTransfer(input);
      expect(again.ok && again.added).toBe(false);
      expect(s.view().events).toHaveLength(1);
    }
  });

  it("a transfer from outside the ledger's payers is added but never settles an invoice", async () => {
    const { ws, qie, s } = await ready();
    qie.addTransfer({ txHash: H, from: accounts.outsider.address.toLowerCase() as Address, to: SUPPLIER, value: usdc(25) });
    expect((await ws.addTransfer(H)).ok).toBe(true);
    expect(invoice(s, "INV-2041").status).not.toBe("settled");
  });

  it("explains each way it can fail", async () => {
    const { ws, qie } = await ready();
    const bad = await ws.addTransfer("hello");
    expect(bad).toMatchObject({ ok: false });
    expect(!bad.ok && bad.plain).toContain("Paste a transaction hash");

    const missing = await ws.addTransfer("0x" + "01".repeat(32));
    expect(missing).toMatchObject({ ok: false, code: "tx_not_found" });
    expect(!missing.ok && missing.plain).toContain("doesn't know that transaction");

    const other = ("0x" + "02".repeat(32)) as Hex32;
    qie.addNonTransfer(other, "0x" + "99".repeat(20) as Address);
    const notQusdc = await ws.addTransfer(other);
    expect(notQusdc).toMatchObject({ ok: false, code: "not_qusdc_transfer" });

    const fresh = ("0x" + "03".repeat(32)) as Hex32;
    qie.addTransfer({ txHash: fresh, from: qie.address, to: SUPPLIER, value: usdc(5), blockNumber: qie.head }); // 1 confirmation
    const young = await ws.addTransfer(fresh);
    expect(young).toMatchObject({ ok: false, code: "not_enough_confirmations", retryable: true });
    expect(!young.ok && young.plain).toContain("Try again");
  });

  it("not_enough_confirmations can be retried and then works", async () => {
    const { ws, qie, s } = await ready();
    const fresh = ("0x" + "04".repeat(32)) as Hex32;
    qie.addTransfer({ txHash: fresh, from: qie.address, to: SUPPLIER, value: usdc(5), blockNumber: qie.head });
    expect((await ws.addTransfer(fresh)).ok).toBe(false);
    qie.head += 2;
    expect((await ws.addTransfer(fresh)).ok).toBe(true);
    expect(s.view().events).toHaveLength(1);
  });

  it("asks which transfer when one transaction moved QUSDC twice, and takes hash:log", async () => {
    const { ws, qie, s } = await ready();
    const multi = ("0x" + "05".repeat(32)) as Hex32;
    const extra = {
      address: QUSDC,
      topics: [
        "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
        "0x" + qie.address.slice(2).padStart(64, "0"),
        "0x" + SUPPLIER2.slice(2).padStart(64, "0"),
      ],
      data: "0x" + usdc(7).toString(16).padStart(64, "0"),
      logIndex: "0x1",
    };
    qie.addTransfer({ txHash: multi, from: qie.address, to: SUPPLIER, value: usdc(25), extraLogs: [extra] });
    const ask = await ws.addTransfer(multi);
    expect(ask).toMatchObject({ ok: false, code: "ambiguous_log" });
    expect(!ask.ok && ask.plain).toContain("moved QUSDC 2 times");
    expect((await ws.addTransfer(`${multi}:1`)).ok).toBe(true);
    expect(s.view().events[0]!.value).toBe(usdc(7).toString());
    expect((await ws.addTransfer(`${multi}:9`)).ok).toBe(false);
  });

  it("an unreachable chain is a retryable plain error", async () => {
    const { ws, deps, s } = await ready();
    void s;
    const down = new LedgerWorkspace({ ...deps, chain: { port: async () => { throw new Error("offline"); }, rpc: () => undefined } });
    await down.connect();
    down.create({ payers: [down.getSnapshot().wallet.account!], signers: [down.getSnapshot().wallet.account!] });
    const r = await down.addTransfer("0x" + "06".repeat(32));
    expect(r).toMatchObject({ ok: false, code: "rpc_unavailable", retryable: true });
    void ws;
  });
});

describe("allocate with the wallet", () => {
  it("only an authorized signer can sign, and the pre-check runs against the real rules", async () => {
    const { ws, qie, s } = await ready();
    const h = ("0x" + "b1".repeat(32)) as Hex32;
    qie.addTransfer({ txHash: h, from: qie.address, to: SUPPLIER, value: usdc(25) });
    await ws.addTransfer(h);
    const inv = invoice(s, "INV-2041");
    const key = s.view().events[0]!.eventKey;

    const dry = await s.tryAllocate(inv.invoiceKey as Hex32, key, usdc(30).toString());
    expect(dry).toMatchObject({ ok: false, code: "event_overallocated" });
    expect(s.state().signed).toHaveLength(0);

    // a ledger whose only signer is somebody else
    const other = rig();
    await other.ws.connect();
    other.ws.create({ payers: [other.qie.address], signers: ["0x" + "ee".repeat(20)] });
    const os = other.ws.session!;
    await os.importXml(SAMPLE(other.qie.address), { source: "sample" });
    other.qie.addTransfer({ txHash: h, from: other.qie.address, to: SUPPLIER, value: usdc(25) });
    await other.ws.addTransfer(h);
    const refused = await os.allocateWith(injectedSigner(other.qie.provider), invoice(os, "INV-2041").invoiceKey as Hex32, os.view().events[0]!.eventKey, usdc(25).toString());
    expect(refused).toMatchObject({ ok: false, code: "unauthorized_signer" });
    expect(os.state().signed).toHaveLength(0);

    const mine = await s.allocateWith(injectedSigner(qie.provider), inv.invoiceKey as Hex32, key, usdc(25).toString());
    expect(mine.ok).toBe(true);
  });

  it("a declined signature records nothing", async () => {
    const { ws, qie, s } = await ready();
    const h = ("0x" + "b2".repeat(32)) as Hex32;
    qie.addTransfer({ txHash: h, from: qie.address, to: SUPPLIER, value: usdc(25) });
    await ws.addTransfer(h);
    qie.decline = "sign";
    const r = await s.allocateWith(injectedSigner(qie.provider), invoice(s, "INV-2041").invoiceKey as Hex32, s.view().events[0]!.eventKey, usdc(25).toString());
    expect(r).toMatchObject({ ok: false, code: "wallet_error" });
    expect(!r.ok && r.plain).toBe("Signature declined in your wallet. Nothing was recorded.");
    expect(s.state().signed).toHaveLength(0);
  });

  it("signing is off while there is no ReportAnchor address", async () => {
    const { ws, qie, s } = await ready({ anchorAddress: undefined });
    const h = ("0x" + "b3".repeat(32)) as Hex32;
    qie.addTransfer({ txHash: h, from: qie.address, to: SUPPLIER, value: usdc(25) });
    await ws.addTransfer(h);
    const r = await s.allocateWith(injectedSigner(qie.provider), invoice(s, "INV-2041").invoiceKey as Hex32, s.view().events[0]!.eventKey, usdc(25).toString());
    expect(r).toMatchObject({ ok: false });
    expect(!r.ok && r.plain).toContain("Signing is off until this ledger has a ReportAnchor address");
  });
});

describe("build the report, anchor it, verify it live", () => {
  it("anchors position 1, waits for confirmations and verifies against the chain", async () => {
    const { ws, qie, s } = await ready();
    const inv = invoice(s, "INV-2041");
    await ws.pay({ invoiceKey: inv.invoiceKey, amount: usdc(25), withReference: true });
    const sentBefore = qie.sent.length;

    const built = await ws.build();
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.report.seq).toBe(1);
    expect(built.report.prevReportHash).toBeNull();
    expect(built.hash).toBe(hashReport(built.report));
    expect(ws.getSnapshot().built?.hash).toBe(built.hash);
    expect((await ws.build()).ok && (await ws.build() as { hash: Hex32 }).hash).toBe(built.hash); // building again changes nothing

    const progress: Array<{ done: number; total: number }> = [];
    const stages: string[] = [];
    const a = await ws.anchor((st) => stages.push(st.stage), (p) => progress.push(p));
    expect(a.ok).toBe(true);
    if (!a.ok) return;
    expect(qie.sent).toHaveLength(sentBefore + 1);
    const tx = qie.sent[sentBefore]!;
    expect(tx.to).toBe(VERIFIER);
    expect(tx.value).toBe("0x0");
    const call = decodeFunctionData({ abi: ANCHOR_WRITE_ABI, data: tx.data as `0x${string}` });
    expect(call.functionName).toBe("anchor");
    expect(call.args).toEqual([s.state().cfg.ledger.salt, built.hash, 1n]);
    expect(stages[0]).toBe("wallet");
    expect(stages.at(-1)).toBe("verifying");
    expect(a.record).toMatchObject({ seq: 1, reportHash: built.hash, txHash: tx.hash });
    expect(ws.getSnapshot().anchors).toHaveLength(1);

    expect(a.verify.verdict).toBe("valid");
    expect(a.verify.checks.map((c) => [c.id, c.status])).toEqual([
      ["schema", "pass"], ["ledger", "pass"], ["payers", "pass"], ["events", "pass"], ["references", "pass"], ["signatures", "pass"], ["accounting", "pass"], ["anchor", "pass"], ["result", "pass"],
    ]);
    expect(a.verify.rpc).toEqual({ configured: 2, reachable: 1, blocked: ["evm-rpc.qie.digital"] });
    expect(progress.at(-1)).toEqual({ done: 1, total: 1 });
    expect(a.verify.statuses.find((x) => x.invoice === "INV-2041")).toMatchObject({ status: "settled", label: "CHAIN" });
  });

  it("the second report chains to the first: next position, previous hash", async () => {
    const { ws, s } = await ready();
    await ws.pay({ invoiceKey: invoice(s, "INV-2041").invoiceKey, amount: usdc(25), withReference: true });
    await ws.build();
    const first = await ws.anchor();
    expect(first.ok).toBe(true);
    // a change makes the anchored report stale
    expect(ws.getSnapshot().built).not.toBeNull();
    await ws.pay({ invoiceKey: invoice(s, "INV-2042").invoiceKey, amount: usdc("40.5"), withReference: true });
    expect(ws.getSnapshot().built).toBeNull();
    const second = await ws.build();
    expect(second.ok).toBe(true);
    if (!second.ok || !first.ok) return;
    expect(second.report.seq).toBe(2);
    expect(second.report.prevReportHash).toBe(first.record.reportHash);
    const a2 = await ws.anchor();
    expect(a2.ok && a2.verify.verdict).toBe("valid");
    expect(ws.getSnapshot().anchors.map((x) => x.seq)).toEqual([1, 2]);
  });

  it("verification after anchoring says which check failed when the report is changed afterwards", async () => {
    const { ws, s } = await ready();
    await ws.pay({ invoiceKey: invoice(s, "INV-2041").invoiceKey, amount: usdc(25), withReference: true });
    await ws.build();
    const a = await ws.anchor();
    expect(a.ok).toBe(true);
    const t = await s.tamper("amount");
    expect(t.verdict).toBe("invalid");
    expect(t.checks.find((c) => c.status === "fail")!.id).toBe("events");
  });

  it("only the owner's account can anchor", async () => {
    const { ws, qie, s } = await ready();
    void s;
    await ws.build();
    // the wallet switches account
    (qie as unknown as { wallet: unknown }).wallet = accounts.payer;
    await ws.refreshWallet();
    const sent = qie.sent.length;
    const r = await ws.anchor();
    expect(r).toMatchObject({ ok: false, code: "not_owner" });
    expect(!r.ok && r.plain).toContain("Only the ledger's owner");
    expect(qie.sent).toHaveLength(sent);
  });

  it("a declined anchor sends nothing and keeps the built report", async () => {
    const { ws, qie } = await ready();
    await ws.build();
    qie.decline = "send";
    const r = await ws.anchor();
    expect(r).toMatchObject({ ok: false, code: "wallet_rejected" });
    expect(qie.sent).toHaveLength(0);
    expect(ws.getSnapshot().built).not.toBeNull();
    expect(ws.getSnapshot().anchors).toHaveLength(0);
  });

  it("a taken position makes the anchor revert: the report is cleared and rebuilding picks the next position", async () => {
    const { ws, qie, s } = await ready();
    const b = await ws.build();
    expect(b.ok).toBe(true);
    // somebody (another tab) anchors position 1 for this ledger first
    qie.anchors.set(s.info().ledgerId, { verifier: VERIFIER, hashes: { "1": ("0x" + "12".repeat(32)) as Hex32 }, latestSeq: 1 });
    const r = await ws.anchor();
    expect(r).toMatchObject({ ok: false, code: "tx_failed" });
    expect(ws.getSnapshot().built).toBeNull();
    const again = await ws.build();
    expect(again.ok && again.report.seq).toBe(2);
    expect(again.ok && again.report.prevReportHash).toBe("0x" + "12".repeat(32));
  });

  it("no contract at the address is a plain error", async () => {
    const { ws } = await ready({ deployed: false, bind: false });
    const b = await ws.build();
    expect(b).toMatchObject({ ok: false, code: "no_contract" });
  });

  it("a report can be built and downloaded without a ReportAnchor address", async () => {
    const { ws } = await ready({ anchorAddress: undefined });
    const b = await ws.build();
    expect(b.ok).toBe(true);
    expect(b.ok && b.report.verifier).toBe("0x" + "00".repeat(20));
    expect(b.ok && b.report.seq).toBe(1);
  });

  it("without a ReportAnchor a mainnet report cannot be verified: undetermined, with the reason, never valid", async () => {
    const { ws, qie, s } = await ready({ anchorAddress: undefined });
    await ws.pay({ invoiceKey: invoice(s, "INV-2041").invoiceKey, amount: usdc(25), withReference: true });
    void qie;
    const v = await s.verify();
    expect(v.verdict).toBe("undetermined");
    expect(v.ok).toBe(false);
    expect(v.statuses).toEqual([]);
    expect(v.checks.some((c) => c.status === "unknown" && /trusted ReportAnchor|registry named in/i.test(c.plain))).toBe(true);
    expect(v.checks.find((c) => c.id === "events")!.plain).toMatch(/transfer was re-read by transaction hash from chain 1990/);
    expect(v.checks.find((c) => c.id === "result")!.status).toBe("skip");
  });

  it("cannot build an empty ledger", async () => {
    const r = rig();
    await r.ws.connect();
    r.ws.create({ payers: [r.qie.address], signers: [r.qie.address] });
    expect(await r.ws.build()).toMatchObject({ ok: false, plain: "Import some invoices before building a report." });
  });
});

describe("saved draft (localStorage)", () => {
  it("round-trips the ledger, its report and its anchors into a new page load", async () => {
    const a = await ready();
    await a.ws.pay({ invoiceKey: invoice(a.s, "INV-2041").invoiceKey, amount: usdc(25), withReference: true });
    await a.ws.build();
    await a.ws.anchor();
    const before = a.s.report() as { seq: number };
    const hashBefore = hashReport(a.s.report() as never);

    const b = rig({ storage: a.storage, qie: a.qie });
    expect(b.ws.session).toBeNull();
    await b.ws.restore();
    expect(b.ws.getSnapshot().restored).toBe(true);
    const s2 = b.ws.session!;
    expect(hashReport(s2.report() as never)).toBe(hashBefore);
    expect((s2.report() as { seq: number }).seq).toBe(before.seq);
    expect(s2.view().invoices.map((i) => [i.endToEndId, i.status])).toEqual(a.s.view().invoices.map((i) => [i.endToEndId, i.status]));
    expect(b.ws.getSnapshot().anchors).toEqual(a.ws.getSnapshot().anchors);
    // and it still works: the next change continues the chain of reports
    await b.ws.connect();
    expect((await b.ws.pay({ invoiceKey: invoice(s2, "INV-2042").invoiceKey, amount: usdc("40.5"), withReference: true })).ok).toBe(true);
    expect((s2.report() as { seq: number; prevReportHash: string }).seq).toBe(2);
    expect((s2.report() as { prevReportHash: string }).prevReportHash).toBe(a.ws.getSnapshot().anchors[0]!.reportHash);
  });

  it("a draft that is corrupt or not ours is never trusted: a plain note and a code, nothing thrown, and it stays until reset", async () => {
    const good = await ready();
    await good.ws.pay({ invoiceKey: invoice(good.s, "INV-2041").invoiceKey, amount: usdc(25), withReference: true });
    const saved = JSON.parse(good.storage.getItem(DRAFT_KEY)!) as { v: number; report: Record<string, unknown> };
    const withExtra = JSON.parse(JSON.stringify(saved));
    withExtra.report.events[0].surprise = 1; // an unknown field: strict loading refuses it
    const upperHex = JSON.parse(JSON.stringify(saved));
    upperHex.report.events[0].txHash = String(upperHex.report.events[0].txHash).toUpperCase().replace("0X", "0x");
    const cases: Array<[string, string, string]> = [
      ["{not json", "unreadable", "isn't readable"],
      ["", "unreadable", ""],
      [JSON.stringify(null), "version", "different version"],
      [JSON.stringify({ v: 2 }), "version", "different version"],
      [JSON.stringify({ v: 1 }), "report_invalid", "well-formed"],
      [JSON.stringify({ v: 1, report: { schema: "something-else" } }), "report_invalid", "well-formed"],
      [JSON.stringify({ v: 1, report: 42 }), "report_invalid", "well-formed"],
      [JSON.stringify(withExtra), "report_invalid", "well-formed"],
      [JSON.stringify(upperHex), "report_invalid", "well-formed"],
    ];
    for (const [raw, code, text] of cases) {
      const storage = new MemStorage();
      if (raw !== "") storage.setItem(DRAFT_KEY, raw);
      const r = rig({ storage });
      await expect(r.ws.restore(), raw).resolves.toBeUndefined();
      expect(r.ws.session, raw).toBeNull();
      if (raw === "") {
        expect(r.ws.getSnapshot().restoreProblem).toBeNull(); // nothing saved is not a problem
        continue;
      }
      const snap = r.ws.getSnapshot();
      expect(snap.restoreProblemCode, raw).toBe(code);
      expect(snap.restoreProblem, raw).toContain(text);
      expect(snap.restoreProblem, raw).toMatch(/Reset it to start a new ledger\./);
      expect(storage.getItem(DRAFT_KEY), "nothing is destroyed without the person asking").toBe(raw);
      // the person can still go on: connect, start a new ledger (it replaces the damaged draft), and the problem is gone
      await r.ws.connect();
      expect(r.ws.create({ payers: [r.qie.address], signers: [r.qie.address] }).ok).toBe(true);
      expect(r.ws.getSnapshot().restoreProblem).toBeNull();
      expect(JSON.parse(storage.getItem(DRAFT_KEY)!).v).toBe(1);
    }
  });

  it("reset removes a draft that couldn't be opened, and clears the note", async () => {
    const storage = new MemStorage();
    storage.setItem(DRAFT_KEY, "{not json");
    const r = rig({ storage });
    await r.ws.restore();
    expect(r.ws.getSnapshot().restoreProblem).not.toBeNull();
    r.ws.reset();
    expect(r.ws.getSnapshot().restoreProblem).toBeNull();
    expect(r.ws.getSnapshot().restoreProblemCode).toBeNull();
    expect(storage.getItem(DRAFT_KEY)).toBeNull();
  });

  it("what the workspace saves is always canonical and reads back to exactly the same report", async () => {
    const a = await ready();
    const key = invoice(a.s, "INV-2041").invoiceKey;
    await a.ws.pay({ invoiceKey: key, amount: usdc(25), withReference: true });
    await a.ws.pay({ invoiceKey: invoice(a.s, "INV-2042").invoiceKey, amount: usdc(40), withReference: false });
    const readSaved = () => (JSON.parse(a.storage.getItem(DRAFT_KEY)!) as { v: number; report: unknown }).report;
    for (const step of ["after payments", "after a withdraw"]) {
      const saved = readSaved();
      const loaded = stateFromReport(parseReport(JSON.stringify(saved)));
      expect(loaded.ok, step).toBe(true);
      if (!loaded.ok) return;
      // a second workspace restores it and reports the very same bytes
      const again = rig({ storage: a.storage, qie: a.qie });
      await again.ws.restore();
      expect(again.ws.getSnapshot().restoreProblem, step).toBeNull();
      expect(JSON.stringify(again.ws.session!.report()), step).toBe(JSON.stringify(saved));
      expect(JSON.stringify(saved), "lowercase hex only").not.toMatch(/0x[0-9a-f]*[A-F]/);
      const sig = a.ws.session!.state().signed[0]?.digest;
      if (sig) a.ws.session!.withdraw(sig);
    }
  });

  it("a draft whose report breaks the accounting rules is refused", async () => {
    const a = await ready();
    await a.ws.pay({ invoiceKey: invoice(a.s, "INV-2041").invoiceKey, amount: usdc(25), withReference: true });
    const saved = JSON.parse(a.storage.getItem(DRAFT_KEY)!) as { report: { events: Array<{ value: string }> } };
    saved.report.events[0]!.value = "1"; // the stored report no longer agrees with its own references
    const storage = new MemStorage();
    storage.setItem(DRAFT_KEY, JSON.stringify(saved));
    const r = rig({ storage });
    await r.ws.restore();
    expect(r.ws.getSnapshot().restoreProblem).not.toBeNull();
  });

  it("works with storage that throws (private window)", async () => {
    const boom: StorageLike = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); }, removeItem: () => { throw new Error("blocked"); } };
    const r = rig();
    const ws = new LedgerWorkspace({ ...r.deps, storage: boom });
    await ws.restore();
    await ws.connect();
    expect(ws.create({ payers: [r.qie.address], signers: [r.qie.address] }).ok).toBe(true);
    expect((await ws.session!.importXml(SAMPLE(r.qie.address))).ok).toBe(true);
    ws.reset();
    expect(ws.session).toBeNull();
  });

  it("reset forgets the ledger and its draft", async () => {
    const a = await ready();
    expect(a.storage.getItem(DRAFT_KEY)).not.toBeNull();
    a.ws.reset();
    expect(a.ws.session).toBeNull();
    expect(a.storage.getItem(DRAFT_KEY)).toBeNull();
    expect(a.ws.getSnapshot().anchors).toEqual([]);
  });

  it("subscribers hear about every change", async () => {
    const r = rig();
    let n = 0;
    const off = r.ws.subscribe(() => n++);
    const v0 = r.ws.getSnapshot().version;
    await r.ws.connect();
    expect(n).toBeGreaterThan(0);
    expect(r.ws.getSnapshot().version).toBeGreaterThan(v0);
    off();
    const frozen = n;
    r.ws.reset();
    expect(n).toBe(frozen);
  });
});

describe("the sample-file builder", () => {
  const base = { supplierName: "Kestrel", supplierWallet: SUPPLIER, debtorWallet: SUPPLIER2, now: NOW, uuid: () => "00000000-0000-4000-8000-000000000001" };
  it("rejects what the person got wrong, in plain words", () => {
    const cases: Array<[Parameters<typeof buildLiveSample>[0], RegExp]> = [
      [{ ...base, supplierName: " ", lines: [{ id: "A", amount: "1" }] }, /Name the supplier/],
      [{ ...base, supplierWallet: "0x12", lines: [{ id: "A", amount: "1" }] }, /supplier's wallet/],
      [{ ...base, lines: [] }, /at least one invoice/],
      [{ ...base, lines: [{ id: "", amount: "1" }] }, /needs an id/],
      [{ ...base, lines: [{ id: "A", amount: "x" }] }, /^A: /],
      [{ ...base, lines: [{ id: "A", amount: "0" }] }, /above zero/],
      [{ ...base, lines: [{ id: "A", amount: "1" }, { id: "A", amount: "2" }] }, /appears twice/],
      [{ ...base, lines: [{ id: "A".repeat(36), amount: "1" }] }, /too long/],
    ];
    for (const [input, re] of cases) {
      const r = buildLiveSample(input);
      expect(r.ok).toBe(false);
      expect(!r.ok && r.plain).toMatch(re);
    }
  });
});

beforeEach(() => {
  // every test makes its own rig; nothing is shared
});
