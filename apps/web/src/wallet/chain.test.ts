import { describe, expect, it } from "vitest";
import { QUSDC, type Address, type Hex32 } from "@remitweft/core";
import { usdc } from "@remitweft/core/testkit";
import { FakeQie } from "../workspace/fake-qie";
import { ANCHOR_WRITE_ABI, anchorCalldata, qusdcTransferLogs, sendTransaction, waitForConfirmed } from "./chain";
import { WalletError, type Eip1193Provider } from "./signer";

const H = ("0x" + "c1".repeat(32)) as Hex32;
const noSleep = async () => {};

describe("anchorCalldata", () => {
  it("is anchor(bytes32,bytes32,uint64) with a 4-byte selector and three words", () => {
    const d = anchorCalldata(("0x" + "11".repeat(32)) as Hex32, ("0x" + "22".repeat(32)) as Hex32, 7);
    expect((d.length - 2) / 2).toBe(4 + 96);
    expect(d.endsWith("0".repeat(63) + "7")).toBe(true);
    expect(ANCHOR_WRITE_ABI[0].name).toBe("anchor");
  });
});

describe("sendTransaction", () => {
  /** a connected wallet on QIE mainnet whose eth_sendTransaction answers with `send` */
  const wallet = (send: (params: Array<Record<string, unknown>>) => unknown) => {
    const q = new FakeQie();
    q.connected = true;
    const requests: Array<{ method: string; params?: unknown }> = [];
    const provider: Eip1193Provider = {
      request: async (a) => {
        requests.push(a);
        return a.method === "eth_sendTransaction" ? send(a.params as Array<Record<string, unknown>>) : q.provider.request(a);
      },
    };
    return { q, provider, requests, tx: { from: q.address, to: QUSDC as Address, data: "0x" as `0x${string}` } };
  };
  it("returns the wallet's hash, lowercased", async () => {
    const w = wallet(() => "0x" + "AB".repeat(32));
    expect(await sendTransaction(w.provider, w.tx)).toBe("0x" + "ab".repeat(32));
  });
  it("pins chainId 1990 on the request itself", async () => {
    const w = wallet(() => "0x" + "ab".repeat(32));
    await sendTransaction(w.provider, w.tx);
    const sent = w.requests.find((r) => r.method === "eth_sendTransaction")!;
    expect((sent.params as Array<Record<string, unknown>>)[0]).toMatchObject({ from: w.tx.from, to: QUSDC, value: "0x0", chainId: "0x7c6" });
  });
  it("maps a declined prompt to 'rejected' with nothing-was-sent wording", async () => {
    const w = wallet(() => { throw Object.assign(new Error("User denied transaction signature"), { code: 4001 }); });
    await expect(sendTransaction(w.provider, w.tx)).rejects.toMatchObject({ code: "rejected", plain: "You declined the transaction in your wallet. Nothing was sent." });
  });
  it("explains an unfunded wallet", async () => {
    const w = wallet(() => { throw new Error("insufficient funds for gas * price + value"); });
    await expect(sendTransaction(w.provider, w.tx)).rejects.toThrow(/can't cover this transaction/);
  });
  it("never lets a non-hash answer through", async () => {
    for (const answer of [null, 42, "0x12", { hash: "0x" }]) {
      const w = wallet(() => answer);
      await expect(sendTransaction(w.provider, w.tx)).rejects.toBeInstanceOf(WalletError);
    }
  });
  it("refuses to send from an account the wallet has not selected, and sends nothing", async () => {
    const w = wallet(() => "0x" + "ab".repeat(32));
    w.q.switchAccount(("0x" + "55".repeat(20)) as Address, { emit: false });
    await expect(sendTransaction(w.provider, w.tx)).rejects.toMatchObject({ code: "account-changed" });
    expect(w.requests.some((r) => r.method === "eth_sendTransaction")).toBe(false);
  });
  it("a wallet that doesn't answer is never read as a match", async () => {
    const provider: Eip1193Provider = { request: async () => { throw new Error("locked"); } };
    await expect(sendTransaction(provider, { from: ("0x" + "11".repeat(20)) as Address, to: QUSDC as Address, data: "0x" })).rejects.toBeInstanceOf(WalletError);
  });
});

describe("waitForConfirmed", () => {
  it("waits until the receipt has two confirmations and says how many it had", async () => {
    const q = new FakeQie();
    q.addTransfer({ txHash: H, from: q.address, to: "0x" + "12".repeat(20) as Address, value: usdc(1), blockNumber: q.head - 1 }); // head - 1 => 2 confirmations
    const ticks: Array<number | null> = [];
    const r = await waitForConfirmed(q.port(), H, { sleep: noSleep, intervalMs: 0, onTick: (t) => ticks.push(t.confirmations) });
    expect(r).toMatchObject({ ok: true, confirmations: 2 });
    expect(ticks).toEqual([2]);
  });
  it("keeps polling while the transaction is unseen or too young, then succeeds", async () => {
    const q = new FakeQie();
    q.addTransfer({ txHash: H, from: q.address, to: "0x" + "12".repeat(20) as Address, value: usdc(1), blockNumber: q.head }); // 1 confirmation
    q.hideForPolls = 2;
    let polls = 0;
    const r = await waitForConfirmed(q.port(), H, {
      sleep: async () => { polls++; if (polls === 3) q.head += 1; },
      intervalMs: 0,
      timeoutMs: 60_000,
    });
    expect(r).toMatchObject({ ok: true });
    expect(polls).toBe(3);
  });
  it("a reverted transaction ends the wait at once", async () => {
    const q = new FakeQie();
    q.txs.push({
      txHash: H,
      receipt: { transactionHash: H, blockHash: "0x" + "ab".repeat(32), blockNumber: "0x10", status: "0x0", from: q.address, to: QUSDC, logs: [] },
      tx: { hash: H, blockHash: "0x" + "ab".repeat(32), blockNumber: "0x10", from: q.address, to: QUSDC, input: "0x" },
    });
    const r = await waitForConfirmed(q.port(), H, { sleep: noSleep });
    expect(r).toMatchObject({ ok: false, code: "tx_failed" });
  });
  it("gives up after the timeout with a plain sentence", async () => {
    let t = 0;
    const r = await waitForConfirmed(new FakeQie().port(), H, { sleep: async () => { t += 60_000; }, now: () => t, timeoutMs: 120_000 });
    expect(r).toMatchObject({ ok: false, code: "timeout" });
    expect(!r.ok && r.plain).toContain("Still waiting after 2 minutes");
  });
  it("reports a chain that can't be reached separately from a slow one", async () => {
    let t = 0;
    const port = { chainId: async () => 1990, headBlock: async () => 1, readTransferEvent: async () => { throw new Error("x"); }, readAnchor: async () => { throw new Error("x"); }, kind: "live" as const, trustedAnchor: null, readLatestSeq: async () => { throw new Error("x"); }, readPayerLedger: async () => { throw new Error("x"); }, fetchRaw: async () => ({ ok: false as const, code: "rpc_unavailable" as const, detail: "offline" }) };
    const r = await waitForConfirmed(port, H, { sleep: async () => { t += 100_000; }, now: () => t, timeoutMs: 150_000 });
    expect(r).toMatchObject({ ok: false, code: "rpc_unavailable" });
  });
  it("stops on the wrong chain", async () => {
    const port = { chainId: async () => 1, headBlock: async () => 1, readTransferEvent: async () => { throw new Error("x"); }, readAnchor: async () => { throw new Error("x"); }, kind: "live" as const, trustedAnchor: null, readLatestSeq: async () => { throw new Error("x"); }, readPayerLedger: async () => { throw new Error("x"); }, fetchRaw: async () => ({ ok: false as const, code: "wrong_chain" as const, detail: "chain 1" }) };
    expect(await waitForConfirmed(port, H, { sleep: noSleep })).toMatchObject({ ok: false, code: "wrong_chain" });
  });
});

describe("qusdcTransferLogs", () => {
  it("lists only QUSDC Transfer logs, by their position in the block", async () => {
    const q = new FakeQie();
    q.addTransfer({ txHash: H, from: q.address, to: "0x" + "12".repeat(20) as Address, value: usdc(1), logIndex: 4 });
    const raw = await q.port().fetchRaw!(H);
    expect(raw.ok && qusdcTransferLogs(raw.receipt)).toEqual([4]);
  });
});
