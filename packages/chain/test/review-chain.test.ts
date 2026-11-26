/**
 * Chain-side regression tests that came out of the independent review (REVIEW.md, R1 and R6).
 * They document behaviour that must stay true, and why callers rely on it.
 */
import { describe, expect, it } from "vitest";
import { type Address, type Hex32 } from "@remitweft/core";
import {
  createChainReader, encodeAnchorOf, encodeLatestSeq, evaluateTransfer, fixtureReader, normalizeReceipt, normalizeTx, syntheticFixture,
  syntheticTx, syntheticTxHash,
} from "../src/index.js";
import { RPC_A, RPC_B, fastOptions, mockNetwork, nodeFromFixture, type MockNode } from "./helpers.js";

const word = (n: bigint) => "0x" + n.toString(16).padStart(64, "0");

describe("readAnchor answers for ANY contract that speaks the ReportAnchor ABI", () => {
  it("a contract whose code is not ReportAnchor (here 0xdeadbeef) returns a forged hash, cross-checked by both RPCs", async () => {
    const fake = ("0x" + "ff".repeat(20)) as Address;
    const treasuryLedgerId = ("0x" + "bb".repeat(32)) as Hex32; // public: it is in every report the treasury disclosed
    const forgedReportHash = ("0x" + "cd".repeat(32)) as Hex32;
    const node: MockNode = {
      head: 100,
      code: { [fake]: "0xdeadbeef" },
      calls: {
        [`${fake}:${encodeAnchorOf(treasuryLedgerId, 1)}`]: forgedReportHash,
        [`${fake}:${encodeLatestSeq(treasuryLedgerId)}`]: word(1n),
      },
    };
    const net = mockNetwork({ [RPC_A]: node, [RPC_B]: node });
    const rd = createChainReader({ rpcUrls: [RPC_A, RPC_B], fetch: net.fetch, retries: 1, ...fastOptions() });
    const read = await rd.readAnchor(fake, treasuryLedgerId, 1);
    // By design the reader's only identity check on the contract is "has code" and "answers the ABI". It cannot know
    // which address is the real ReportAnchor. That is exactly why the VERIFIER pins the address (REPORT_ANCHOR in
    // @remitweft/core, `wrong_verifier` when a report names another one) before it ever calls readAnchor.
    expect(read).toEqual({ hasCode: true, hash: forgedReportHash, latestSeq: 1, sources: 2, atBlock: 99 });
  });
});

describe("a log index is a number or it selects nothing (never coerced)", () => {
  const PAYER = ("0x" + "11".repeat(20)) as Address;
  const PAYEE = ("0x" + "22".repeat(20)) as Address;
  const t = syntheticTx({ txHash: syntheticTxHash("r6"), from: PAYER, to: PAYEE, value: 25_000_000n, blockNumber: 90 });
  const fx = syntheticFixture({ headBlock: 100, transactions: [t] });
  const bogus: [string, unknown][] = [
    ['"0"', "0"],
    ['"00"', "00"],
    ['"0x0"', "0x0"],
    ['" 0"', " 0"],
    ["0n (bigint)", 0n],
    ["null", null],
    ["undefined", undefined],
    ["NaN", NaN],
    ["-0", -0],
    ["true", true],
    ["[0]", [0]],
  ];

  const readers = (): [string, (idx: unknown) => ReturnType<ReturnType<typeof fixtureReader>["readTransferEvent"]>][] => {
    const net = mockNetwork({ [RPC_A]: nodeFromFixture(fx) });
    const live = createChainReader({ rpcUrls: [RPC_A], fetch: net.fetch, ...fastOptions() });
    const fixture = fixtureReader(fx);
    return [
      ["fixtureReader", (i) => fixture.readTransferEvent(t.txHash, i as number)],
      ["live reader", (i) => live.readTransferEvent(t.txHash, i as number)],
      [
        "evaluateTransfer",
        async (i) =>
          evaluateTransfer({ txHash: t.txHash, logIndex: i as number, receipt: normalizeReceipt(t.receipt), tx: normalizeTx(t.tx), head: 100, minConfirmations: 2, sources: 1 }),
      ],
    ];
  };

  it.each(bogus)("%s does not select log 0 on any reader", async (_name, value) => {
    for (const [name, read] of readers()) {
      const r = await read(value);
      expect(r.ok, `${name} accepted ${_name}`).toBe(false);
      if (!r.ok) expect(r.code).toBe("log_not_found");
    }
  });

  it("the genuine number 0 does", async () => {
    for (const [name, read] of readers()) expect((await read(0)).ok, name).toBe(true);
  });

  it("a caller that normalises with Number() first re-opens the hole: the guard is the caller passing the report's value as-is", async () => {
    const [, read] = readers()[0]!;
    expect((await read("00")).ok).toBe(false);
    expect((await read(Number("00"))).ok).toBe(true);
  });
});
