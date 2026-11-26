import { describe, expect, it } from "vitest";
import { QUSDC, TRANSFER_TOPIC0, buildTransferCalldata, type Address, type Hex, type Hex16 } from "@remitweft/core";
import {
  ChainError, createChainReader, fixtureReader, syntheticFixture, syntheticTx, syntheticTxHash, transferLog,
  type ChainFixture, type ChainReader, type FixtureTx, type ReadTransferResult,
} from "../src/index.js";
import { RPC_A, RPC_B, fastOptions, mockNetwork, nodeFromFixture } from "./helpers.js";

const PAYER = ("0x" + "11".repeat(20)) as Address;
const PAYEE = ("0x" + "22".repeat(20)) as Address;
const OTHER = ("0x" + "33".repeat(20)) as Address;
const OTHER_TOKEN = ("0x" + "44".repeat(20)) as Address;
const UETR = ("0x" + "0123456789abcdef".repeat(2)) as Hex16;
const HEAD = 1000;
const BLOCK = 990;
const VALUE = 1_500_000n;

const th = (s: string) => syntheticTxHash(s);
const fixtureOf = (txs: FixtureTx[], head = HEAD): ChainFixture => syntheticFixture({ headBlock: head, transactions: txs });
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
const base = (txHash: ReturnType<typeof th>, over: Partial<Parameters<typeof syntheticTx>[0]> = {}) =>
  syntheticTx({ txHash, from: PAYER, to: PAYEE, value: VALUE, blockNumber: BLOCK, ...over });

/** The same scenario through the fixture reader, a live reader on one mocked RPC, and a live reader cross-checking two. */
function readersFor(f: ChainFixture, minConfirmations?: number): [string, ChainReader][] {
  const one = mockNetwork({ [RPC_A]: nodeFromFixture(f) });
  const two = mockNetwork({ [RPC_A]: nodeFromFixture(f), [RPC_B]: nodeFromFixture(f) });
  return [
    ["fixtureReader", fixtureReader(f, { minConfirmations })],
    ["live x1 RPC", createChainReader({ rpcUrls: [RPC_A], fetch: one.fetch, minConfirmations, ...fastOptions() })],
    ["live x2 RPC", createChainReader({ rpcUrls: [RPC_A, RPC_B], fetch: two.fetch, minConfirmations, ...fastOptions() })],
  ];
}

function failure(r: ReadTransferResult) {
  if (r.ok) throw new Error(`expected a failure, got ok: ${JSON.stringify(r.event)}`);
  return r;
}
function success(r: ReadTransferResult) {
  if (!r.ok) throw new Error(`expected ok, got ${r.code}: ${r.detail}`);
  return r;
}

describe.each([0, 1, 2])("decoding rules (reader variant %#)", (variant) => {
  const reader = (f: ChainFixture, min?: number) => readersFor(f, min)[variant]![1];

  it("decodes a plain direct transfer: lowercase addresses, decimal value, receipt blockHash, no refSuffix", async () => {
    const t = base(th("plain"));
    const r = success(await reader(fixtureOf([t])).readTransferEvent(t.txHash, 0));
    expect(r.callKind).toBe("direct-transfer");
    expect(r.confirmations).toBe(HEAD - BLOCK + 1);
    expect(r.event).toEqual({
      chainId: 1990, token: QUSDC, txHash: t.txHash, logIndex: 0, blockNumber: BLOCK, blockHash: t.receipt.blockHash,
      from: PAYER, to: PAYEE, value: "1500000",
    });
    expect("refSuffix" in r.event).toBe(false);
    expect(r.sources).toBe(variant === 2 ? 2 : 1);
  });

  it("sets refSuffix for a direct transfer with a valid 20-byte RWFT suffix", async () => {
    const t = base(th("ref"), { uetr: UETR });
    const r = success(await reader(fixtureOf([t])).readTransferEvent(t.txHash, 0));
    expect(r.callKind).toBe("direct-transfer");
    expect(r.event.refSuffix).toBe("0x52574654" + "0123456789abcdef".repeat(2));
  });

  it("accepts an upper-case tx hash argument", async () => {
    const t = base(th("upper"), { uetr: UETR });
    const r = success(await reader(fixtureOf([t])).readTransferEvent(("0x" + t.txHash.slice(2).toUpperCase()) as Hex, 0));
    expect(r.event.txHash).toBe(t.txHash);
  });

  describe("refSuffix is withheld when the reference could be wrong", () => {
    const refless = async (t: FixtureTx, logIndex = 0) => {
      const r = success(await reader(fixtureOf([t])).readTransferEvent(t.txHash, logIndex));
      expect(r.event.refSuffix).toBeUndefined();
      return r;
    };
    const good = buildTransferCalldata(PAYEE, VALUE, UETR);

    it("wrong tag", async () => {
      await refless(base(th("tag"), { input: good.replace("52574654", "52574655") as Hex }));
    });
    it("suffix too long (21 bytes) or too short (19 bytes)", async () => {
      await refless(base(th("long"), { input: (good + "ff") as Hex }));
      await refless(base(th("short"), { input: good.slice(0, -2) as Hex }));
    });
    it("calldata recipient differs from the event", async () => {
      await refless(base(th("to"), { input: buildTransferCalldata(OTHER, VALUE, UETR) }));
    });
    it("calldata amount differs from the event", async () => {
      await refless(base(th("amt"), { input: buildTransferCalldata(PAYEE, VALUE + 1n, UETR) }));
    });
    it("calldata is not transfer(address,uint256) (wrong selector)", async () => {
      await refless(base(th("sel"), { input: good.replace("0xa9059cbb", "0x23b872dd") as Hex }));
    });
    it("tx.to is not QUSDC, even when the input looks perfectly valid -> contract-call", async () => {
      const r = await refless(base(th("wrapper"), { callTo: OTHER, input: good }));
      expect(r.callKind).toBe("contract-call");
    });
    it("the tx has two QUSDC Transfer logs (either log)", async () => {
      const t = base(th("two"), {
        uetr: UETR,
        extraLogs: [transferLog({ from: PAYER, to: OTHER, value: 5n, logIndex: 1 })],
      });
      await refless(t, 0);
      const second = await refless(t, 1);
      expect(second.event.to).toBe(OTHER);
      expect(second.event.value).toBe("5");
    });
    it("a non-QUSDC log in the same tx does NOT block the reference", async () => {
      const t = base(th("other-token"), {
        uetr: UETR,
        extraLogs: [transferLog({ token: OTHER_TOKEN, from: PAYER, to: OTHER, value: 5n, logIndex: 1 })],
      });
      const r = success(await reader(fixtureOf([t])).readTransferEvent(t.txHash, 0));
      expect(r.event.refSuffix).toBeDefined();
    });
  });

  describe("failure codes", () => {
    it("tx_not_found: unknown hash", async () => {
      const r = failure(await reader(fixtureOf([])).readTransferEvent(th("nope"), 0));
      expect(r.code).toBe("tx_not_found");
    });
    it("tx_not_found: not even a hash", async () => {
      const r = failure(await reader(fixtureOf([])).readTransferEvent("0x1234" as Hex, 0));
      expect(r.code).toBe("tx_not_found");
    });
    it("tx_failed: receipt status 0", async () => {
      const t = base(th("failed"), { failed: true });
      expect(failure(await reader(fixtureOf([t])).readTransferEvent(t.txHash, 0)).code).toBe("tx_failed");
    });
    it("not_enough_confirmations: 1 confirmation < 2; exactly 2 passes", async () => {
      const t = base(th("fresh"));
      const r1 = failure(await reader(fixtureOf([t], BLOCK)).readTransferEvent(t.txHash, 0));
      expect(r1.code).toBe("not_enough_confirmations");
      expect(r1.detail).toContain("1 confirmation");
      const r2 = success(await reader(fixtureOf([t], BLOCK + 1)).readTransferEvent(t.txHash, 0));
      expect(r2.confirmations).toBe(2);
    });
    it("not_enough_confirmations: respects a custom minConfirmations; head behind the block counts as 0", async () => {
      const t = base(th("custom"));
      expect(failure(await reader(fixtureOf([t], BLOCK + 4), 6).readTransferEvent(t.txHash, 0)).code).toBe("not_enough_confirmations");
      expect(success(await reader(fixtureOf([t], BLOCK + 5), 6).readTransferEvent(t.txHash, 0)).confirmations).toBe(6);
      expect(failure(await reader(fixtureOf([t], BLOCK - 3)).readTransferEvent(t.txHash, 0)).code).toBe("not_enough_confirmations");
    });
    it("log_not_found: no such logIndex, negative, fractional", async () => {
      const t = base(th("nolog"));
      const rd = reader(fixtureOf([t]));
      expect(failure(await rd.readTransferEvent(t.txHash, 7)).code).toBe("log_not_found");
      expect(failure(await rd.readTransferEvent(t.txHash, -1)).code).toBe("log_not_found");
      expect(failure(await rd.readTransferEvent(t.txHash, 0.5)).code).toBe("log_not_found");
    });
    it("not_qusdc_transfer: a Transfer from another token contract", async () => {
      const t = base(th("tok"), { logIndex: 0 });
      t.receipt.logs[0]!.address = OTHER_TOKEN;
      expect(failure(await reader(fixtureOf([t])).readTransferEvent(t.txHash, 0)).code).toBe("not_qusdc_transfer");
    });
    it("not_qusdc_transfer: a QUSDC log that is not a Transfer (Approval)", async () => {
      const t = base(th("approval"));
      t.receipt.logs[0]!.topics[0] = "0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925";
      expect(failure(await reader(fixtureOf([t])).readTransferEvent(t.txHash, 0)).code).toBe("not_qusdc_transfer");
    });

    describe("malformed_log", () => {
      const cases: [string, (t: FixtureTx) => void][] = [
        ["4 topics (ERC-721 shape)", (t) => void t.receipt.logs[0]!.topics.push("0x" + "00".repeat(32))],
        ["2 topics", (t) => void t.receipt.logs[0]!.topics.pop()],
        ["data is 31 bytes", (t) => void (t.receipt.logs[0]!.data = "0x" + "00".repeat(31))],
        ["data is 64 bytes", (t) => void (t.receipt.logs[0]!.data = "0x" + "00".repeat(64))],
        ["empty data", (t) => void (t.receipt.logs[0]!.data = "0x")],
        ["from topic not zero-padded", (t) => void (t.receipt.logs[0]!.topics[1] = "0x" + "ab".repeat(32))],
        ["to topic is 20 bytes", (t) => void (t.receipt.logs[0]!.topics[2] = "0x" + "22".repeat(20))],
      ];
      it.each(cases)("%s", async (_name, mutate) => {
        const t = clone(base(th("mal-" + _name)));
        mutate(t);
        // an unsized topic would make the *envelope* unusable only if it is not hex; sizes are judged per log
        const r = failure(await reader(fixtureOf([t])).readTransferEvent(t.txHash, 0));
        expect(r.code).toBe("malformed_log");
      });
    });

    it("wrong_chain", async () => {
      const t = base(th("chain"));
      const f = { ...fixtureOf([t]), chainId: 1 };
      expect(failure(await reader(f).readTransferEvent(t.txHash, 0)).code).toBe("wrong_chain");
      await expect(reader(f).chainId()).rejects.toMatchObject({ code: "wrong_chain" });
    });

    it("rpc_unavailable: receipt names a different transaction than the one asked for", async () => {
      const t = base(th("swap"));
      t.receipt.transactionHash = th("someone-else");
      expect(failure(await reader(fixtureOf([t])).readTransferEvent(t.txHash, 0)).code).toBe("rpc_unavailable");
    });
    it("rpc_unavailable: malformed receipt shape (bad status)", async () => {
      const t = base(th("shape"));
      t.receipt.status = "success";
      const r = failure(await reader(fixtureOf([t])).readTransferEvent(t.txHash, 0));
      expect(r.code).toBe("rpc_unavailable");
      expect(r.detail).toMatch(/status/);
    });
  });
});

it("chainId() and headBlock() return the fixture's values", async () => {
  const rd = fixtureReader(fixtureOf([]));
  expect(await rd.chainId()).toBe(1990);
  expect(await rd.headBlock()).toBe(HEAD);
});

it("ChainError carries the stable code and detail", () => {
  const e = new ChainError("wrong_chain", "x");
  expect(e.code).toBe("wrong_chain");
  expect(e.detail).toBe("x");
  expect(e).toBeInstanceOf(Error);
});

it("TRANSFER_TOPIC0 is what the synthetic logs use", () => {
  expect(transferLog({ from: PAYER, to: PAYEE, value: 1n, logIndex: 0 }).topics[0]).toBe(TRANSFER_TOPIC0);
});
