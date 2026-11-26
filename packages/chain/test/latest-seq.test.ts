import { describe, expect, it } from "vitest";
import type { Address, Hex32 } from "@remitweft/core";
import {
  ChainError, createChainReader, encodeAnchorOf, encodeLatestSeq, encodeLedgerOfPayer, fixtureReader, syntheticFixture, type ChainReader,
} from "../src/index.js";
import { RPC_A, RPC_B, fastOptions, json, mockNetwork, type MockNode } from "./helpers.js";

const VERIFIER = ("0x" + "aa".repeat(20)) as Address;
const LEDGER = ("0x" + "b1".repeat(32)) as Hex32;
const OTHER_LEDGER = ("0x" + "b2".repeat(32)) as Hex32;
const word = (n: bigint) => "0x" + n.toString(16).padStart(64, "0");
const alwaysThrow = () => new TypeError("fetch failed: connect ECONNREFUSED");
const key = (data: string) => `${VERIFIER}:${data}`;

const node = (latest: bigint, over: Partial<MockNode> = {}): MockNode => ({
  head: 100,
  code: { [VERIFIER]: "0x6080" },
  calls: { [key(encodeLatestSeq(LEDGER))]: word(latest) },
  ...over,
});
const make = (nodes: Record<string, MockNode>, extra: Parameters<typeof createChainReader>[0] = {}) => {
  const net = mockNetwork(nodes);
  return { net, rd: createChainReader({ rpcUrls: Object.keys(nodes), fetch: net.fetch, retries: 1, ...fastOptions(), ...extra }) };
};
const blockTags = (net: ReturnType<typeof mockNetwork>) =>
  net.calls.filter((c) => c.method === "eth_getCode" || c.method === "eth_call").map((c) => c.params[1]);
const refusesBlock = (n: MockNode): MockNode => ({
  ...n,
  intercept: (m) => (m === "eth_getCode" ? json({ jsonrpc: "2.0", id: 1, error: { code: -32000, message: "header not found" } }) : undefined),
});

describe("ChainReader.kind", () => {
  it("createChainReader is 'live', fixtureReader is 'fixture'", () => {
    expect(createChainReader({ fetch: mockNetwork({}).fetch, ...fastOptions() }).kind).toBe("live");
    expect(fixtureReader(syntheticFixture({ headBlock: 1, transactions: [] })).kind).toBe("fixture");
  });

  it("is a readonly discriminator the verifier can switch on", () => {
    const refuseFixtureForMainnet = (r: ChainReader, mode: "mainnet" | "local-fixture") => mode === "mainnet" && r.kind === "fixture";
    expect(refuseFixtureForMainnet(fixtureReader(syntheticFixture({ headBlock: 1, transactions: [] })), "mainnet")).toBe(true);
    expect(refuseFixtureForMainnet(createChainReader({ fetch: mockNetwork({}).fetch }), "mainnet")).toBe(false);
    // compile-time only (never called): assigning to `kind` must not typecheck
    const _readonly = (r: ChainReader) => {
      // @ts-expect-error kind is readonly
      r.kind = "live";
    };
    void _readonly;
  });
});

describe("readLatestSeq (live reader, mocked network)", () => {
  it("returns latestSeq with one eth_call carrying the exact latestSeq(bytes32) calldata, at the pinned block", async () => {
    const { net, rd } = make({ [RPC_A]: node(7n) });
    expect(await rd.readLatestSeq(VERIFIER, LEDGER)).toEqual({ hasCode: true, latestSeq: 7, sources: 1, atBlock: 99 });
    const calls = net.calls.filter((c) => c.method === "eth_call");
    expect(calls).toHaveLength(1);
    expect((calls[0]!.params[0] as { data: string; to: string }).data).toBe(encodeLatestSeq(LEDGER));
    expect((calls[0]!.params[0] as { to: string }).to).toBe(VERIFIER);
    expect(blockTags(net)).toEqual(["0x63", "0x63"]);
  });

  it("a ledger with no anchors -> latestSeq 0 (hasCode true)", async () => {
    const { rd } = make({ [RPC_A]: node(0n) });
    expect(await rd.readLatestSeq(VERIFIER, LEDGER)).toEqual({ hasCode: true, latestSeq: 0, sources: 1, atBlock: 99 });
  });

  it("no code at the verifier -> hasCode false, latestSeq 0, no eth_call made", async () => {
    const { net, rd } = make({ [RPC_A]: { head: 100 } });
    expect(await rd.readLatestSeq(VERIFIER, LEDGER)).toEqual({ hasCode: false, latestSeq: 0, sources: 1, atBlock: 99 });
    expect(net.count("eth_call")).toBe(0);
  });

  it("the contract reverts (not a ReportAnchor) -> bad_anchor_response", async () => {
    const { rd } = make({ [RPC_A]: { head: 100, code: { [VERIFIER]: "0x6080" } } });
    await expect(rd.readLatestSeq(VERIFIER, LEDGER)).rejects.toMatchObject({ code: "bad_anchor_response" });
  });

  it.each([["empty return", "0x"], ["short return", "0x1234"], ["non-hex", "nope"], ["above uint64", word(1n << 64n)]])(
    "garbage latestSeq result (%s) -> bad_anchor_response",
    async (_n, result) => {
      const { rd } = make({ [RPC_A]: node(0n, { calls: { [key(encodeLatestSeq(LEDGER))]: result } }) });
      await expect(rd.readLatestSeq(VERIFIER, LEDGER)).rejects.toMatchObject({ code: "bad_anchor_response" });
    },
  );

  it("both RPCs agree -> sources 2 and atBlock = min head - 1; every call carries the explicit block tag, never 'latest'", async () => {
    const { net, rd } = make({ [RPC_A]: node(7n), [RPC_B]: node(7n, { head: 105 }) });
    expect(await rd.readLatestSeq(VERIFIER, LEDGER)).toEqual({ hasCode: true, latestSeq: 7, sources: 2, atBlock: 99 });
    const tags = blockTags(net);
    expect(tags).toHaveLength(4);
    expect(tags.every((x) => x === "0x63")).toBe(true);
    expect(tags).not.toContain("latest");
  });

  it("the pinned block follows minConfirmations and the MINIMUM head", async () => {
    const { net, rd } = make({ [RPC_A]: node(7n, { head: 5000 }), [RPC_B]: node(7n, { head: 100 }) }, { minConfirmations: 5 });
    expect((await rd.readLatestSeq(VERIFIER, LEDGER)).atBlock).toBe(96);
    expect(new Set(blockTags(net))).toEqual(new Set(["0x60"]));
  });

  it.each([
    ["latestSeq", node(7n), node(8n)],
    ["hasCode", node(7n), { head: 100 } as MockNode],
  ])("RPCs differ on %s -> rpc_unavailable 'sources disagree', naming the field and the block", async (field, a, b) => {
    const { rd } = make({ [RPC_A]: a, [RPC_B]: b });
    const err = await rd.readLatestSeq(VERIFIER, LEDGER).then(() => null, (e: unknown) => e as ChainError);
    expect(err).toBeInstanceOf(ChainError);
    expect(err!.code).toBe("rpc_unavailable");
    expect(err!.detail).toContain("sources disagree");
    expect(err!.detail).toContain(field);
    expect(err!.detail).toContain("block 99");
  });

  it("one RPC down -> answers from the other with sources 1", async () => {
    const { rd } = make({ [RPC_A]: node(7n), [RPC_B]: { head: 100, intercept: alwaysThrow } });
    expect(await rd.readLatestSeq(VERIFIER, LEDGER)).toEqual({ hasCode: true, latestSeq: 7, sources: 1, atBlock: 99 });
  });

  it("a node that refuses the pinned block is counted out; if nobody can answer its exact message is reported", async () => {
    expect(await make({ [RPC_A]: node(7n), [RPC_B]: refusesBlock(node(7n)) }).rd.readLatestSeq(VERIFIER, LEDGER)).toMatchObject({ sources: 1, latestSeq: 7 });
    const err = await make({ [RPC_A]: refusesBlock(node(7n)) }).rd.readLatestSeq(VERIFIER, LEDGER).then(() => null, (e: unknown) => e as ChainError);
    expect(err!.code).toBe("rpc_unavailable");
    expect(err!.detail).toContain("header not found");
  });

  it("wrong chain -> wrong_chain; all RPCs down -> rpc_unavailable; bad arguments -> RangeError", async () => {
    await expect(make({ [RPC_A]: { chainId: 1 } }).rd.readLatestSeq(VERIFIER, LEDGER)).rejects.toMatchObject({ code: "wrong_chain" });
    await expect(make({ [RPC_A]: { intercept: alwaysThrow } }).rd.readLatestSeq(VERIFIER, LEDGER)).rejects.toMatchObject({ code: "rpc_unavailable" });
    const { rd } = make({ [RPC_A]: node(7n) });
    await expect(rd.readLatestSeq("0x12" as Address, LEDGER)).rejects.toBeInstanceOf(RangeError);
    await expect(rd.readLatestSeq(VERIFIER, "0x12" as Hex32)).rejects.toBeInstanceOf(RangeError);
  });

  it("agrees with readAnchor's latestSeq, and all three contract reads share one pinned block while the head cache is fresh", async () => {
    const n: MockNode = {
      head: 100,
      code: { [VERIFIER]: "0x6080" },
      calls: {
        [key(encodeAnchorOf(LEDGER, 1))]: ("0x" + "cd".repeat(32)) as Hex32,
        [key(encodeLatestSeq(LEDGER))]: word(1n),
        [key(encodeLedgerOfPayer(("0x" + "11".repeat(20)) as Address))]: LEDGER,
      },
    };
    const net = mockNetwork({ [RPC_A]: n });
    const rd = createChainReader({ rpcUrls: [RPC_A], fetch: net.fetch, now: () => 0, ...fastOptions() });
    const seq = await rd.readLatestSeq(VERIFIER, LEDGER);
    n.head = 110; // the chain moves between reads
    const anchor = await rd.readAnchor(VERIFIER, LEDGER, 1);
    const payer = await rd.readPayerLedger(VERIFIER, ("0x" + "11".repeat(20)) as Address);
    expect(anchor.latestSeq).toBe(seq.latestSeq);
    expect([seq.atBlock, anchor.atBlock, payer.atBlock]).toEqual([99, 99, 99]);
    expect(net.count("eth_blockNumber")).toBe(1);
  });
});

describe("readLatestSeq: fixture parity", () => {
  const fx = syntheticFixture({
    headBlock: 100,
    transactions: [],
    anchors: [{ verifier: VERIFIER, ledgerId: LEDGER, hashes: { "1": ("0x" + "01".repeat(32)) as Hex32, "2": ("0x" + "02".repeat(32)) as Hex32 }, latestSeq: 2 }],
  });
  const live = (): ChainReader => {
    const net = mockNetwork({ [RPC_A]: node(2n) });
    return createChainReader({ rpcUrls: [RPC_A], fetch: net.fetch, ...fastOptions() });
  };

  it.each(["fixture", "live"])("%s: known ledger -> its latestSeq, same shape, same atBlock", async (which) => {
    const rd = which === "fixture" ? fixtureReader(fx) : live();
    expect(await rd.readLatestSeq(VERIFIER, LEDGER)).toEqual({ hasCode: true, latestSeq: 2, sources: 1, atBlock: 99 });
  });

  it("fixture: unknown ledger on a known verifier -> 0 with hasCode true; unknown verifier -> hasCode false", async () => {
    const rd = fixtureReader(fx);
    expect(await rd.readLatestSeq(VERIFIER, OTHER_LEDGER)).toEqual({ hasCode: true, latestSeq: 0, sources: 1, atBlock: 99 });
    expect(await rd.readLatestSeq(("0x" + "dd".repeat(20)) as Address, LEDGER)).toEqual({ hasCode: false, latestSeq: 0, sources: 1, atBlock: 99 });
  });

  it("fixture: agrees with its own readAnchor; case-insensitive; honours minConfirmations", async () => {
    const rd = fixtureReader(fx, { minConfirmations: 6 });
    const up = (a: string) => a.toUpperCase().replace("0X", "0x");
    const seq = await rd.readLatestSeq(up(VERIFIER) as Address, up(LEDGER) as Hex32);
    expect(seq).toMatchObject({ latestSeq: 2, atBlock: 95 });
    expect((await rd.readAnchor(VERIFIER, LEDGER, 1)).latestSeq).toBe(seq.latestSeq);
  });

  it("fixture: a verifier known only from payerBindings has code", async () => {
    const f = syntheticFixture({ headBlock: 100, transactions: [], payerBindings: [{ verifier: VERIFIER, payer: ("0x" + "11".repeat(20)) as Address, ledgerId: LEDGER }] });
    expect(await fixtureReader(f).readLatestSeq(VERIFIER, LEDGER)).toMatchObject({ hasCode: true, latestSeq: 0 });
  });

  it("wrong-chain fixture throws wrong_chain", async () => {
    await expect(fixtureReader({ ...fx, chainId: 1 }).readLatestSeq(VERIFIER, LEDGER)).rejects.toMatchObject({ code: "wrong_chain" });
  });
});
