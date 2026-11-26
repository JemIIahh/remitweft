import { describe, expect, it } from "vitest";
import type { Address, Hex32 } from "@remitweft/core";
import {
  ChainError, createChainReader, encodeAnchorOf, encodeLatestSeq, encodeLedgerOfPayer, fixtureReader, parseChainFixture, syntheticFixture,
  type ChainReader,
} from "../src/index.js";
import { RPC_A, RPC_B, fastOptions, json, mockNetwork, type MockNode } from "./helpers.js";

const VERIFIER = ("0x" + "aa".repeat(20)) as Address;
const PAYER = ("0x" + "11".repeat(20)) as Address;
const OTHER_PAYER = ("0x" + "12".repeat(20)) as Address;
const L1 = ("0x" + "b1".repeat(32)) as Hex32;
const L2 = ("0x" + "b2".repeat(32)) as Hex32;
const ZERO = ("0x" + "00".repeat(32)) as Hex32;
const alwaysThrow = () => new TypeError("fetch failed: connect ECONNREFUSED");
const key = (data: string) => `${VERIFIER}:${data}`;

/** A ReportAnchor-like node where `PAYER` is bound to `bound` (ZERO = unbound). */
const node = (bound: Hex32, over: Partial<MockNode> = {}): MockNode => ({
  head: 100,
  code: { [VERIFIER]: "0x6080" },
  calls: { [key(encodeLedgerOfPayer(PAYER))]: bound },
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

describe("readPayerLedger (live reader, mocked network)", () => {
  it("bound: returns the ledger id (lower-case), one eth_call with the exact ledgerOfPayer calldata, at the pinned block", async () => {
    const { net, rd } = make({ [RPC_A]: node(L1.toUpperCase().replace("0X", "0x") as Hex32) });
    expect(await rd.readPayerLedger(VERIFIER, PAYER)).toEqual({ hasCode: true, ledgerId: L1, payerHasCode: false, sources: 1, atBlock: 99 });
    const calls = net.calls.filter((c) => c.method === "eth_call");
    expect(calls).toHaveLength(1);
    expect((calls[0]!.params[0] as { to: string; data: string }).data).toBe(encodeLedgerOfPayer(PAYER));
    expect((calls[0]!.params[0] as { to: string }).to).toBe(VERIFIER);
  });

  it("unbound: 32 zero bytes -> null", async () => {
    const { rd } = make({ [RPC_A]: node(ZERO) });
    expect(await rd.readPayerLedger(VERIFIER, PAYER)).toEqual({ hasCode: true, ledgerId: null, payerHasCode: false, sources: 1, atBlock: 99 });
  });

  it("no code at the verifier -> hasCode false, ledgerId null, no eth_call made", async () => {
    const { net, rd } = make({ [RPC_A]: { head: 100 } });
    expect(await rd.readPayerLedger(VERIFIER, PAYER)).toEqual({ hasCode: false, ledgerId: null, payerHasCode: false, sources: 1, atBlock: 99 });
    expect(net.count("eth_call")).toBe(0);
  });

  it("a payer is looked up by its own calldata: a different payer is a different answer", async () => {
    const n = node(L1, { calls: { [key(encodeLedgerOfPayer(PAYER))]: L1, [key(encodeLedgerOfPayer(OTHER_PAYER))]: ZERO } });
    const { rd } = make({ [RPC_A]: n });
    expect((await rd.readPayerLedger(VERIFIER, PAYER)).ledgerId).toBe(L1);
    expect((await rd.readPayerLedger(VERIFIER, OTHER_PAYER)).ledgerId).toBeNull();
  });

  it("an upper-case / mixed-case payer address is accepted (normalised before encoding)", async () => {
    const { rd } = make({ [RPC_A]: node(L1) });
    expect((await rd.readPayerLedger(VERIFIER, ("0x" + "11".repeat(20)).toUpperCase().replace("0X", "0x") as Address)).ledgerId).toBe(L1);
  });

  it("the contract reverts (not a ReportAnchor) -> bad_anchor_response", async () => {
    const { rd } = make({ [RPC_A]: { head: 100, code: { [VERIFIER]: "0x6080" } } });
    await expect(rd.readPayerLedger(VERIFIER, PAYER)).rejects.toMatchObject({ code: "bad_anchor_response" });
  });

  it.each([["empty return", "0x"], ["short return", "0x1234"], ["33 bytes", "0x" + "00".repeat(33)], ["non-hex", "nope"]])(
    "garbage ledgerOfPayer result (%s) -> bad_anchor_response",
    async (_n, result) => {
      const { rd } = make({ [RPC_A]: node(L1, { calls: { [key(encodeLedgerOfPayer(PAYER))]: result } }) });
      await expect(rd.readPayerLedger(VERIFIER, PAYER)).rejects.toMatchObject({ code: "bad_anchor_response" });
    },
  );

  it("both RPCs agree -> sources 2 and atBlock = min head - 1; every call carries the explicit block tag, never 'latest'", async () => {
    const { net, rd } = make({ [RPC_A]: node(L1), [RPC_B]: node(L1, { head: 105 }) });
    expect(await rd.readPayerLedger(VERIFIER, PAYER)).toEqual({ hasCode: true, ledgerId: L1, payerHasCode: false, sources: 2, atBlock: 99 });
    const tags = blockTags(net);
    expect(tags).toHaveLength(6); // (getCode verifier + getCode payer + eth_call) x 2 RPCs
    expect(tags.every((x) => x === "0x63")).toBe(true);
    expect(tags).not.toContain("latest");
  });

  it("the pinned block follows minConfirmations and the MINIMUM head", async () => {
    const { net, rd } = make({ [RPC_A]: node(L1, { head: 5000 }), [RPC_B]: node(L1, { head: 100 }) }, { minConfirmations: 5 });
    expect((await rd.readPayerLedger(VERIFIER, PAYER)).atBlock).toBe(96);
    expect(new Set(blockTags(net))).toEqual(new Set(["0x60"]));
  });

  it.each([
    ["ledgerId", node(L1), node(L2)],
    ["ledgerId", node(L1), node(ZERO)],
    ["hasCode", node(L1), { head: 100 } as MockNode],
  ])("RPCs differ on %s -> rpc_unavailable 'sources disagree', naming the field and the block", async (field, a, b) => {
    const { rd } = make({ [RPC_A]: a, [RPC_B]: b });
    const err = await rd.readPayerLedger(VERIFIER, PAYER).then(() => null, (e: unknown) => e as ChainError);
    expect(err).toBeInstanceOf(ChainError);
    expect(err!.code).toBe("rpc_unavailable");
    expect(err!.detail).toContain("sources disagree");
    expect(err!.detail).toContain(field);
    expect(err!.detail).toContain("block 99");
  });

  it("one RPC down -> answers from the other with sources 1", async () => {
    const { rd } = make({ [RPC_A]: node(L1), [RPC_B]: { head: 100, intercept: alwaysThrow } });
    expect(await rd.readPayerLedger(VERIFIER, PAYER)).toEqual({ hasCode: true, ledgerId: L1, payerHasCode: false, sources: 1, atBlock: 99 });
  });

  it("one RPC reverts, the other answers -> 'sources disagree'; one reverts, the other is down -> bad_anchor_response", async () => {
    const reverting: MockNode = { head: 100, code: { [VERIFIER]: "0x6080" } };
    await expect(make({ [RPC_A]: node(L1), [RPC_B]: reverting }).rd.readPayerLedger(VERIFIER, PAYER)).rejects.toMatchObject({
      code: "rpc_unavailable", detail: expect.stringContaining("sources disagree"),
    });
    await expect(make({ [RPC_A]: reverting, [RPC_B]: { head: 100, intercept: alwaysThrow } }).rd.readPayerLedger(VERIFIER, PAYER)).rejects.toMatchObject({
      code: "bad_anchor_response",
    });
  });

  it("a node that refuses the pinned block is counted out; if nobody can answer its exact message is reported", async () => {
    expect(await make({ [RPC_A]: node(L1), [RPC_B]: refusesBlock(node(L1)) }).rd.readPayerLedger(VERIFIER, PAYER)).toMatchObject({ sources: 1, ledgerId: L1 });
    const err = await make({ [RPC_A]: refusesBlock(node(L1)) }).rd.readPayerLedger(VERIFIER, PAYER).then(() => null, (e: unknown) => e as ChainError);
    expect(err!.code).toBe("rpc_unavailable");
    expect(err!.detail).toContain("header not found");
    expect(err!.detail).toContain("cannot answer at block 99");
  });

  it("wrong chain -> wrong_chain; all RPCs down -> rpc_unavailable", async () => {
    await expect(make({ [RPC_A]: { chainId: 1 } }).rd.readPayerLedger(VERIFIER, PAYER)).rejects.toMatchObject({ code: "wrong_chain" });
    await expect(make({ [RPC_A]: { intercept: alwaysThrow } }).rd.readPayerLedger(VERIFIER, PAYER)).rejects.toMatchObject({ code: "rpc_unavailable" });
  });

  it("rejects bad arguments with RangeError", async () => {
    const { rd } = make({ [RPC_A]: node(L1) });
    await expect(rd.readPayerLedger("0x12" as Address, PAYER)).rejects.toBeInstanceOf(RangeError);
    await expect(rd.readPayerLedger(VERIFIER, "0x12" as Address)).rejects.toBeInstanceOf(RangeError);
  });

  it("answers for ANY contract that speaks the ABI: pinning the verifier address is the caller's job (same as readAnchor)", async () => {
    const fake = ("0x" + "ff".repeat(20)) as Address;
    const forged: MockNode = {
      head: 100,
      code: { [fake]: "0xdeadbeef" },
      calls: { [`${fake}:${encodeLedgerOfPayer(PAYER)}`]: L2 },
    };
    const { rd } = make({ [RPC_A]: forged, [RPC_B]: forged });
    // two RPCs agree and the contract "has code": nothing here can tell it from the real ReportAnchor
    expect(await rd.readPayerLedger(fake, PAYER)).toEqual({ hasCode: true, ledgerId: L2, payerHasCode: false, sources: 2, atBlock: 99 });
  });
});

describe("readAnchor and readPayerLedger share the pinned block", () => {
  const anchorNode = (head: number): MockNode => ({
    head,
    code: { [VERIFIER]: "0x6080" },
    calls: {
      [key(encodeAnchorOf(L1, 1))]: ("0x" + "cd".repeat(32)) as Hex32,
      [key(encodeLatestSeq(L1))]: "0x" + "1".padStart(64, "0"),
      [key(encodeLedgerOfPayer(PAYER))]: L1,
    },
  });

  it("back to back, while the head cache is fresh, they land on the same atBlock even if the chain moved in between", async () => {
    const n = anchorNode(100);
    const net = mockNetwork({ [RPC_A]: n, [RPC_B]: { ...n } });
    const rd = createChainReader({ rpcUrls: [RPC_A, RPC_B], fetch: net.fetch, now: () => 0, ...fastOptions() });
    const anchor = await rd.readAnchor(VERIFIER, L1, 1);
    n.head = 110; // a block arrives between the two reads
    const payer = await rd.readPayerLedger(VERIFIER, PAYER);
    expect(anchor.atBlock).toBe(99);
    expect(payer.atBlock).toBe(99);
    expect(net.count("eth_blockNumber", RPC_A)).toBe(1); // one head lookup served both reads
  });

  it("once the head cache has expired the next read pins the newer block", async () => {
    const n = anchorNode(100);
    const net = mockNetwork({ [RPC_A]: n });
    let clock = 0;
    const rd = createChainReader({ rpcUrls: [RPC_A], fetch: net.fetch, now: () => clock, headCacheMs: 3000, ...fastOptions() });
    expect((await rd.readAnchor(VERIFIER, L1, 1)).atBlock).toBe(99);
    n.head = 110;
    clock = 3001;
    expect((await rd.readPayerLedger(VERIFIER, PAYER)).atBlock).toBe(109);
  });
});

describe("fixture parity and schema (payerBindings)", () => {
  const fx = syntheticFixture({
    headBlock: 100,
    transactions: [],
    anchors: [{ verifier: VERIFIER, ledgerId: L1, hashes: {}, latestSeq: 0 }],
    payerBindings: [{ verifier: VERIFIER, payer: PAYER, ledgerId: L1 }],
  });
  const fixtureAndLive = (f: typeof fx): [string, ChainReader][] => {
    const n: MockNode = { head: f.headBlock, code: { [VERIFIER]: "0x6080" }, calls: Object.fromEntries((f.payerBindings ?? []).map((b) => [key(encodeLedgerOfPayer(b.payer)), b.ledgerId])) };
    const net = mockNetwork({ [RPC_A]: n });
    return [["fixture", fixtureReader(f)], ["live", createChainReader({ rpcUrls: [RPC_A], fetch: net.fetch, ...fastOptions() })]];
  };

  it.each(["fixture", "live"])("%s: bound payer -> its ledger; unbound payer -> null; same shape, same atBlock", async (which) => {
    const rd = fixtureAndLive(fx).find(([n]) => n === which)![1];
    expect(await rd.readPayerLedger(VERIFIER, PAYER)).toEqual({ hasCode: true, ledgerId: L1, payerHasCode: false, sources: 1, atBlock: 99 });
    // an unbound payer: the live mock reverts for unknown calldata, so only assert it on the fixture (it models the contract's 0)
    if (which === "fixture") expect(await rd.readPayerLedger(VERIFIER, OTHER_PAYER)).toEqual({ hasCode: true, ledgerId: null, payerHasCode: false, sources: 1, atBlock: 99 });
  });

  it("absent payerBindings = nobody is bound; an unknown verifier has no code; a verifier known only from bindings has code", async () => {
    const none = fixtureReader(syntheticFixture({ headBlock: 100, transactions: [] }));
    expect(await none.readPayerLedger(VERIFIER, PAYER)).toEqual({ hasCode: false, ledgerId: null, payerHasCode: false, sources: 1, atBlock: 99 });
    const onlyBinding = fixtureReader(syntheticFixture({ headBlock: 100, transactions: [], payerBindings: [{ verifier: VERIFIER, payer: PAYER, ledgerId: L1 }] }));
    expect(await onlyBinding.readPayerLedger(VERIFIER, OTHER_PAYER)).toEqual({ hasCode: true, ledgerId: null, payerHasCode: false, sources: 1, atBlock: 99 });
    expect(await onlyBinding.readPayerLedger(("0x" + "dd".repeat(20)) as Address, PAYER)).toMatchObject({ hasCode: false, ledgerId: null });
  });

  it("matches addresses case-insensitively and honours minConfirmations", async () => {
    const rd = fixtureReader(fx, { minConfirmations: 6 });
    const up = (a: string) => a.toUpperCase().replace("0X", "0x") as Address;
    expect(await rd.readPayerLedger(up(VERIFIER), up(PAYER))).toMatchObject({ ledgerId: L1, atBlock: 95 });
  });

  it("wrong-chain fixture throws wrong_chain", async () => {
    await expect(fixtureReader({ ...fx, chainId: 1 }).readPayerLedger(VERIFIER, PAYER)).rejects.toMatchObject({ code: "wrong_chain" });
  });

  const base = { schema: "remitweft.chain-fixture/v1", chainId: 1990, headBlock: 1, transactions: [] };
  const good = { verifier: VERIFIER, payer: PAYER, ledgerId: L1 };
  it("parseChainFixture accepts a well-formed payerBindings list", () => {
    expect(parseChainFixture({ ...base, payerBindings: [good] }).payerBindings).toEqual([good]);
    expect(parseChainFixture(base).payerBindings).toBeUndefined();
  });
  it.each([
    ["not an array", { ...good }],
    ["short payer", [{ ...good, payer: "0x12" }]],
    ["missing ledgerId", [{ verifier: VERIFIER, payer: PAYER }]],
    ["non-hex ledgerId", [{ ...good, ledgerId: "0x" + "zz".repeat(32) }]],
    ["zero ledgerId (bindPayer rejects it)", [{ ...good, ledgerId: ZERO }]],
    ["the same payer bound twice (binding is permanent)", [good, { ...good, ledgerId: L2 }]],
    ["the same payer bound twice, other case", [good, { ...good, payer: PAYER.toUpperCase().replace("0X", "0x") }]],
    ["not an object", ["x"]],
  ])("parseChainFixture rejects payerBindings: %s", (_n, payerBindings) => {
    expect(() => parseChainFixture({ ...base, payerBindings })).toThrow();
  });
  it("parseChainFixture also validates anchors", () => {
    expect(() => parseChainFixture({ ...base, anchors: [{ verifier: "0x12", ledgerId: L1, hashes: {}, latestSeq: 0 }] })).toThrow();
    expect(() => parseChainFixture({ ...base, anchors: [{ verifier: VERIFIER, ledgerId: L1, hashes: { "1": "0x12" }, latestSeq: 1 }] })).toThrow();
    expect(parseChainFixture({ ...base, anchors: [{ verifier: VERIFIER, ledgerId: L1, hashes: { "1": L2 }, latestSeq: 1 }] }).anchors).toHaveLength(1);
  });
});
