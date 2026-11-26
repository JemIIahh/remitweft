import { describe, expect, it } from "vitest";
import { QUSDC, type Address, type Hex32 } from "@remitweft/core";
import {
  createChainReader, fixtureReader, normalizeReceipt, normalizeTx, parseChainFixture, receiptToRpc, syntheticFixture, syntheticTx,
  syntheticTxHash, txToRpc, type ChainFixture,
} from "../src/index.js";
import { RPC_A, RPC_B, fastOptions, loadRecorded, mockNetwork, nodeFromFixture } from "./helpers.js";

const PROVENANCE = "third-party mainnet transfer used only to test chain decoding";
const A = "0x13d3f44e91fbb3b85e42317e1f56b4018341ef7e0fcdd7f3b7a9c7161f2d8f9e" as Hex32;
const B = "0x9d97b7f9a0ac03bd5af597f7182e536afdc44326f9e3dcd20a14e4e6c47ab3da" as Hex32;
const C = "0x4f6368b5d4c86878752742419c5a8506956afd724f3d713c570cb3f6146f8d70" as Hex32;
const D = "0x5346fd1986303059cfa143854eb57c27b60679575d2b497b0937ba8f23eba67d" as Hex32;

describe("recorded third-party mainnet fixture", () => {
  const fx = loadRecorded();

  it("is labeled as third-party chain-decoding data, not RemitWeft payments", () => {
    expect(fx.provenance).toBe(PROVENANCE);
    expect(fx.chainId).toBe(1990);
    expect(fx.transactions.map((t) => t.txHash)).toEqual([A, B, C, D]);
    for (const t of fx.transactions) expect(t.provenance).toBe(PROVENANCE);
  });

  it("(a) decodes to the transfer described in the brief: plain direct transfer, no suffix", async () => {
    const r = await fixtureReader(fx).readTransferEvent(A, 0);
    expect(r).toMatchObject({ ok: true, callKind: "direct-transfer", sources: 1 });
    if (!r.ok) return;
    expect(r.event).toEqual({
      chainId: 1990, token: QUSDC, txHash: A, logIndex: 0, blockNumber: 12181304,
      blockHash: "0x8b2eee0f8f4f0bc04ea36e7f0b5e2408e24e1c8095a315be6866df11b7866bf0",
      from: "0x9fe8f5497180976fcefee773dd5778db73e01047", to: "0xef20188f9ab8e4eaf35e0b65c1386981f5ac039c", value: "50000",
    });
    expect(r.event.refSuffix).toBeUndefined();
    expect(fx.transactions[0]!.tx.input.length).toBe(2 + 68 * 2);
  });

  it.each([[B, 12187529, 2], [C, 12187812, 2], [D, 12187846, 2]] as const)("(b-d) %s is contract-mediated with no refSuffix", async (hash, block, logs) => {
    const r = await fixtureReader(fx).readTransferEvent(hash, 0);
    expect(r).toMatchObject({ ok: true, callKind: "contract-call" });
    if (!r.ok) return;
    expect(r.event.blockNumber).toBe(block);
    expect(r.event.refSuffix).toBeUndefined();
    const rec = fx.transactions.find((t) => t.txHash === hash)!;
    expect(rec.tx.to).not.toBe(QUSDC);
    expect(rec.receipt.logs).toHaveLength(logs);
  });

  it("every recorded `decoded` entry equals what the reader returns now", async () => {
    const rd = fixtureReader(fx);
    for (const t of fx.transactions) {
      expect(t.decoded?.length).toBeGreaterThan(0);
      for (const d of t.decoded!) {
        const r = await rd.readTransferEvent(t.txHash, d.logIndex);
        expect(r).toMatchObject({ ok: true, callKind: d.callKind, event: d.event });
      }
    }
  });

  it("the recorder's wire shape is lossless: normalize(toRpc(x)) == x, and toRpc(normalize(raw)) == raw", () => {
    for (const t of fx.transactions) {
      const nr = normalizeReceipt(t.receipt);
      expect(normalizeReceipt(receiptToRpc(nr))).toEqual(nr);
      expect(receiptToRpc(nr)).toEqual(t.receipt);
      const nt = normalizeTx(t.tx);
      expect(normalizeTx(txToRpc(nt))).toEqual(nt);
      expect(txToRpc(nt)).toEqual(t.tx);
    }
  });

  it("a live reader served the recorded data by a mocked node returns identical results to fixtureReader", async () => {
    const net = mockNetwork({ [RPC_A]: nodeFromFixture(fx), [RPC_B]: nodeFromFixture(fx) });
    const live = createChainReader({ rpcUrls: [RPC_A, RPC_B], fetch: net.fetch, ...fastOptions() });
    const fixt = fixtureReader(fx);
    for (const t of fx.transactions) {
      const l = await live.readTransferEvent(t.txHash, 0);
      const f = await fixt.readTransferEvent(t.txHash, 0);
      expect(l.ok && f.ok).toBe(true);
      if (l.ok && f.ok) {
        expect(l.event).toEqual(f.event);
        expect(l.callKind).toBe(f.callKind);
        expect(l.confirmations).toBe(f.confirmations);
        expect(l.sources).toBe(2);
      }
    }
  });

  it("tampering with a recorded receipt changes the outcome (no silent acceptance)", async () => {
    const t = JSON.parse(JSON.stringify(fx)) as ChainFixture;
    t.transactions[0]!.receipt.logs[0]!.address = "0x" + "99".repeat(20);
    expect(await fixtureReader(t).readTransferEvent(A, 0)).toMatchObject({ ok: false, code: "not_qusdc_transfer" });
    const u = JSON.parse(JSON.stringify(fx)) as ChainFixture;
    u.transactions[0]!.receipt.status = "0x0";
    expect(await fixtureReader(u).readTransferEvent(A, 0)).toMatchObject({ ok: false, code: "tx_failed" });
  });
});

describe("fixtureReader", () => {
  const verifier = ("0x" + "aa".repeat(20)) as Address;
  const ledgerId = ("0x" + "bb".repeat(32)) as Hex32;
  const hash1 = ("0x" + "01".repeat(32)) as Hex32;
  const hash2 = ("0x" + "02".repeat(32)) as Hex32;
  const fx = syntheticFixture({ headBlock: 50, transactions: [], anchors: [{ verifier, ledgerId, hashes: { "1": hash1, "2": hash2 }, latestSeq: 2 }] });

  it("serves anchors: present, missing seq, other ledger on a known verifier, unknown verifier", async () => {
    const rd = fixtureReader(fx);
    expect(await rd.readAnchor(verifier, ledgerId, 2)).toEqual({ hasCode: true, hash: hash2, latestSeq: 2, sources: 1, atBlock: 49 });
    expect(await rd.readAnchor(verifier, ledgerId, 3)).toEqual({ hasCode: true, hash: null, latestSeq: 2, sources: 1, atBlock: 49 });
    expect(await rd.readAnchor(verifier, ("0x" + "cc".repeat(32)) as Hex32, 1)).toEqual({ hasCode: true, hash: null, latestSeq: 0, sources: 1, atBlock: 49 });
    expect(await rd.readAnchor(("0x" + "dd".repeat(20)) as Address, ledgerId, 1)).toEqual({ hasCode: false, hash: null, latestSeq: 0, sources: 1, atBlock: 49 });
  });

  it("anchors are matched case-insensitively", async () => {
    const rd = fixtureReader(fx);
    expect(await rd.readAnchor(verifier.toUpperCase().replace("0X", "0x") as Address, ledgerId, 1)).toMatchObject({ hash: hash1 });
  });

  it("a fixture without anchors says the verifier has no code", async () => {
    expect(await fixtureReader(syntheticFixture({ headBlock: 1, transactions: [] })).readAnchor(verifier, ledgerId, 1)).toEqual({ hasCode: false, hash: null, latestSeq: 0, sources: 1, atBlock: 0 });
  });

  it("readAnchor atBlock follows minConfirmations: head - (min - 1)", async () => {
    expect((await fixtureReader(fx, { minConfirmations: 6 }).readAnchor(verifier, ledgerId, 1)).atBlock).toBe(45);
  });

  it("minConfirmations option is honoured", async () => {
    const t = syntheticTx({ txHash: syntheticTxHash("z"), from: ("0x" + "11".repeat(20)) as Address, to: ("0x" + "22".repeat(20)) as Address, value: 1n, blockNumber: 49 });
    const f = syntheticFixture({ headBlock: 50, transactions: [t] });
    expect((await fixtureReader(f).readTransferEvent(t.txHash, 0)).ok).toBe(true);
    expect(await fixtureReader(f, { minConfirmations: 3 }).readTransferEvent(t.txHash, 0)).toMatchObject({ ok: false, code: "not_enough_confirmations" });
  });
});

describe("parseChainFixture", () => {
  it.each([
    ["not an object", 5],
    ["wrong schema", { schema: "x" }],
    ["no transactions", { schema: "remitweft.chain-fixture/v1", chainId: 1990, headBlock: 1 }],
    ["bad head", { schema: "remitweft.chain-fixture/v1", chainId: 1990, headBlock: "1", transactions: [] }],
    ["bad tx entry", { schema: "remitweft.chain-fixture/v1", chainId: 1990, headBlock: 1, transactions: [{ txHash: "0x" }] }],
  ])("rejects %s", (_n, v) => {
    expect(() => parseChainFixture(v)).toThrow();
  });
});
