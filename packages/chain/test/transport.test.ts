import { describe, expect, it } from "vitest";
import { type Address, type Hex32 } from "@remitweft/core";
import {
  ChainError, createChainReader, encodeAnchorOf, encodeLatestSeq, explorerTxUrl, syntheticFixture, syntheticTx, syntheticTxHash,
  type ChainFixture,
} from "../src/index.js";
import { RPC_A, RPC_B, fastOptions, json, mockNetwork, nodeFromFixture, type MockNode } from "./helpers.js";

const PAYER = ("0x" + "11".repeat(20)) as Address;
const PAYEE = ("0x" + "22".repeat(20)) as Address;
const HEAD = 1000;
const BLOCK = 990;
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));

const tx = (seed: string, blockNumber = BLOCK) => syntheticTx({ txHash: syntheticTxHash(seed), from: PAYER, to: PAYEE, value: 1_000_000n, blockNumber });
const fixtureOf = (...txs: ReturnType<typeof tx>[]): ChainFixture => syntheticFixture({ headBlock: HEAD, transactions: txs });

const alwaysThrow = () => new TypeError("fetch failed: connect ECONNREFUSED");

describe("retry and backoff", () => {
  it("retries network errors, HTTP 429 and rate-limit RPC errors with doubling backoff, then succeeds", async () => {
    const t = tx("retry");
    const f = fixtureOf(t);
    const sleeps: number[] = [];
    const net = mockNetwork({
      [RPC_A]: nodeFromFixture(f, {
        intercept: (_m, n) => (n === 0 ? new TypeError("fetch failed") : n === 1 ? json({}, 429) : n === 2 ? json({ jsonrpc: "2.0", id: 1, error: { code: -32005, message: "limit exceeded" } }) : undefined),
      }),
    });
    const rd = createChainReader({ rpcUrls: [RPC_A], fetch: net.fetch, ...fastOptions(sleeps) });
    const r = await rd.readTransferEvent(t.txHash, 0);
    expect(r.ok).toBe(true);
    expect(sleeps).toEqual([400, 800, 1600]);
    expect(rd.stats().retries).toBe(3);
  });

  it("gives up after `retries` and reports rpc_unavailable (HTTP 500 every time)", async () => {
    const sleeps: number[] = [];
    const net = mockNetwork({ [RPC_A]: { intercept: () => json({}, 500) } });
    const rd = createChainReader({ rpcUrls: [RPC_A], fetch: net.fetch, retries: 3, ...fastOptions(sleeps) });
    const r = await rd.readTransferEvent(syntheticTxHash("x"), 0);
    expect(r).toMatchObject({ ok: false, code: "rpc_unavailable" });
    expect(net.count()).toBe(4);
    expect(sleeps).toEqual([400, 800, 1600]);
  });

  it("does not retry a definite RPC error (method not found)", async () => {
    const net = mockNetwork({ [RPC_A]: { intercept: () => json({ jsonrpc: "2.0", id: 1, error: { code: -32601, message: "no such method" } }) } });
    const rd = createChainReader({ rpcUrls: [RPC_A], fetch: net.fetch, ...fastOptions() });
    expect(await rd.readTransferEvent(syntheticTxHash("x"), 0)).toMatchObject({ ok: false, code: "rpc_unavailable" });
    expect(net.count()).toBe(1);
  });

  it("treats a non-JSON body as transient", async () => {
    const t = tx("garbage");
    const net = mockNetwork({ [RPC_A]: nodeFromFixture(fixtureOf(t), { intercept: (_m, n) => (n === 0 ? new Response("<html>bad gateway</html>") : undefined) }) });
    const rd = createChainReader({ rpcUrls: [RPC_A], fetch: net.fetch, ...fastOptions() });
    expect((await rd.readTransferEvent(t.txHash, 0)).ok).toBe(true);
  });

  it("caps the backoff at 5 s", async () => {
    const sleeps: number[] = [];
    const net = mockNetwork({ [RPC_A]: { intercept: alwaysThrow } });
    const rd = createChainReader({ rpcUrls: [RPC_A], fetch: net.fetch, retries: 6, ...fastOptions(sleeps) });
    await rd.readTransferEvent(syntheticTxHash("x"), 0);
    expect(sleeps).toEqual([400, 800, 1600, 3200, 5000, 5000]);
  });
});

describe("two RPCs: cross-check and failover", () => {
  it("both agree -> sources 2", async () => {
    const t = tx("agree");
    const f = fixtureOf(t);
    const net = mockNetwork({ [RPC_A]: nodeFromFixture(f), [RPC_B]: nodeFromFixture(f) });
    const r = await createChainReader({ rpcUrls: [RPC_A, RPC_B], fetch: net.fetch, ...fastOptions() }).readTransferEvent(t.txHash, 0);
    expect(r).toMatchObject({ ok: true, sources: 2 });
  });

  it.each<[string, (t: ReturnType<typeof tx>) => void]>([
    ["blockHash", (t) => void (t.receipt.blockHash = "0x" + "ee".repeat(32))],
    ["status", (t) => void (t.receipt.status = "0x0")],
    ["log value", (t) => void (t.receipt.logs[0]!.data = "0x" + "00".repeat(31) + "01")],
    ["an extra log", (t) => void t.receipt.logs.push({ ...t.receipt.logs[0]!, logIndex: "0x1" })],
    ["tx input", (t) => void (t.tx.input = t.tx.input + "00")],
  ])("RPCs disagree on %s -> rpc_unavailable 'sources disagree'", async (_what, mutate) => {
    const t = tx("disagree-" + _what);
    const other = clone(t);
    mutate(other);
    // keep the per-source tx/receipt block hashes consistent so only the cross-RPC difference is visible
    if (_what === "blockHash") other.tx.blockHash = other.receipt.blockHash;
    const net = mockNetwork({ [RPC_A]: nodeFromFixture(fixtureOf(t)), [RPC_B]: nodeFromFixture(fixtureOf(other)) });
    const r = await createChainReader({ rpcUrls: [RPC_A, RPC_B], fetch: net.fetch, ...fastOptions() }).readTransferEvent(t.txHash, 0);
    expect(r).toEqual({ ok: false, code: "rpc_unavailable", detail: "sources disagree" });
  });

  it("one RPC has the receipt, the other does not -> sources disagree", async () => {
    const t = tx("lag");
    const net = mockNetwork({ [RPC_A]: nodeFromFixture(fixtureOf(t)), [RPC_B]: nodeFromFixture(fixtureOf()) });
    const r = await createChainReader({ rpcUrls: [RPC_A, RPC_B], fetch: net.fetch, ...fastOptions() }).readTransferEvent(t.txHash, 0);
    expect(r).toEqual({ ok: false, code: "rpc_unavailable", detail: "sources disagree" });
  });

  it("neither RPC knows the tx -> tx_not_found, and no tx body / head request is wasted", async () => {
    const net = mockNetwork({ [RPC_A]: nodeFromFixture(fixtureOf()), [RPC_B]: nodeFromFixture(fixtureOf()) });
    const r = await createChainReader({ rpcUrls: [RPC_A, RPC_B], fetch: net.fetch, ...fastOptions() }).readTransferEvent(syntheticTxHash("none"), 0);
    expect(r).toMatchObject({ ok: false, code: "tx_not_found" });
    expect(net.count("eth_getTransactionByHash")).toBe(0);
    expect(net.count("eth_blockNumber")).toBe(0);
  });

  it("one RPC down -> proceeds with the other, sources 1", async () => {
    const t = tx("one-down");
    const net = mockNetwork({ [RPC_A]: nodeFromFixture(fixtureOf(t)), [RPC_B]: { intercept: alwaysThrow } });
    const r = await createChainReader({ rpcUrls: [RPC_A, RPC_B], fetch: net.fetch, retries: 1, ...fastOptions() }).readTransferEvent(t.txHash, 0);
    expect(r).toMatchObject({ ok: true, sources: 1 });
  });

  it("the first RPC down -> the second serves (failover order does not matter)", async () => {
    const t = tx("first-down");
    const net = mockNetwork({ [RPC_A]: { intercept: alwaysThrow }, [RPC_B]: nodeFromFixture(fixtureOf(t)) });
    const r = await createChainReader({ rpcUrls: [RPC_A, RPC_B], fetch: net.fetch, retries: 1, ...fastOptions() }).readTransferEvent(t.txHash, 0);
    expect(r).toMatchObject({ ok: true, sources: 1 });
  });

  it("both RPCs down -> rpc_unavailable naming the failures", async () => {
    const net = mockNetwork({ [RPC_A]: { intercept: alwaysThrow }, [RPC_B]: { intercept: alwaysThrow } });
    const r = await createChainReader({ rpcUrls: [RPC_A, RPC_B], fetch: net.fetch, retries: 1, ...fastOptions() }).readTransferEvent(syntheticTxHash("x"), 0);
    expect(r).toMatchObject({ ok: false, code: "rpc_unavailable" });
    if (!r.ok) expect(r.detail).toContain("ECONNREFUSED");
  });

  it("an RPC that reports another chain id fails the read with wrong_chain, even if the other RPC is fine", async () => {
    const t = tx("mixed-chain");
    const net = mockNetwork({ [RPC_A]: nodeFromFixture(fixtureOf(t)), [RPC_B]: nodeFromFixture(fixtureOf(t), { chainId: 1 }) });
    const rd = createChainReader({ rpcUrls: [RPC_A, RPC_B], fetch: net.fetch, ...fastOptions() });
    expect(await rd.readTransferEvent(t.txHash, 0)).toMatchObject({ ok: false, code: "wrong_chain" });
    await expect(rd.chainId()).rejects.toMatchObject({ code: "wrong_chain" });
  });

  it("an RPC whose receipt and tx body name different blocks is dropped as a source", async () => {
    const t = tx("split");
    const broken = clone(t);
    broken.tx.blockHash = "0x" + "ab".repeat(32);
    const net = mockNetwork({ [RPC_A]: nodeFromFixture(fixtureOf(t)), [RPC_B]: nodeFromFixture(fixtureOf(broken)) });
    const r = await createChainReader({ rpcUrls: [RPC_A, RPC_B], fetch: net.fetch, ...fastOptions() }).readTransferEvent(t.txHash, 0);
    expect(r).toMatchObject({ ok: true, sources: 1 });
  });
});

describe("rate-limit hygiene", () => {
  it("keeps requests per event small: 8 for the first event on two RPCs, 4 for each further one", async () => {
    const a = tx("budget-a");
    const b = tx("budget-b");
    const f = fixtureOf(a, b);
    const net = mockNetwork({ [RPC_A]: nodeFromFixture(f), [RPC_B]: nodeFromFixture(f) });
    const rd = createChainReader({ rpcUrls: [RPC_A, RPC_B], fetch: net.fetch, now: () => 0, ...fastOptions() });
    await rd.readTransferEvent(a.txHash, 0);
    expect(net.count()).toBe(8); // 2 chainId + 2 receipt + 2 tx + 2 head (min across RPCs)
    await rd.readTransferEvent(b.txHash, 0);
    expect(net.count()).toBe(12); // chain ids and the cached minimum head are remembered
    expect(net.count("eth_blockNumber")).toBe(2);
    expect(net.count("eth_chainId")).toBe(2);
  });

  it("refreshes a cached head block when it is too old to show enough confirmations", async () => {
    const old = tx("old", BLOCK);
    const fresh = tx("fresh", 1001);
    const node: MockNode = nodeFromFixture(fixtureOf(old, fresh));
    const net = mockNetwork({ [RPC_A]: node });
    const rd = createChainReader({ rpcUrls: [RPC_A], fetch: net.fetch, now: () => 0, ...fastOptions() });
    expect((await rd.readTransferEvent(old.txHash, 0)).ok).toBe(true);
    node.head = 1005;
    const r = await rd.readTransferEvent(fresh.txHash, 0);
    expect(r).toMatchObject({ ok: true, confirmations: 5 });
    expect(net.count("eth_blockNumber")).toBe(2);
  });

  it("a cached head never makes confirmations look higher than a fresh one would", async () => {
    const t = tx("never-higher", 1000);
    const net = mockNetwork({ [RPC_A]: nodeFromFixture(fixtureOf(t)) });
    const rd = createChainReader({ rpcUrls: [RPC_A], fetch: net.fetch, now: () => 0, ...fastOptions() });
    expect(await rd.readTransferEvent(t.txHash, 0)).toMatchObject({ ok: false, code: "not_enough_confirmations" });
  });

  it("skips an RPC that exhausted its retries for the cooldown, then tries it again", async () => {
    const t = tx("breaker");
    let clock = 0;
    const net = mockNetwork({ [RPC_A]: nodeFromFixture(fixtureOf(t)), [RPC_B]: { intercept: alwaysThrow } });
    const rd = createChainReader({ rpcUrls: [RPC_A, RPC_B], fetch: net.fetch, retries: 1, cooldownMs: 20_000, now: () => clock, ...fastOptions() });
    await rd.readTransferEvent(t.txHash, 0);
    expect(net.count(undefined, RPC_B)).toBe(2); // first attempt + 1 retry
    await rd.readTransferEvent(t.txHash, 0);
    expect(net.count(undefined, RPC_B)).toBe(2); // skipped while cooling down
    clock = 21_000;
    await rd.readTransferEvent(t.txHash, 0);
    expect(net.count(undefined, RPC_B)).toBe(4); // tried again
  });

  it("spaces requests to one host by minIntervalMs", async () => {
    const t = tx("spacing");
    let clock = 0;
    const waits: number[] = [];
    const net = mockNetwork({ [RPC_A]: nodeFromFixture(fixtureOf(t)) });
    const rd = createChainReader({
      rpcUrls: [RPC_A], fetch: net.fetch, minIntervalMs: 150, now: () => clock,
      sleep: async (ms) => { waits.push(ms); clock += ms; },
    });
    await rd.readTransferEvent(t.txHash, 0);
    expect(net.count()).toBe(4); // chainId, receipt, tx, head
    expect(waits).toEqual([150, 150, 150]);
  });
});

describe("chainId() and headBlock()", () => {
  it("chainId() returns 1990 and caches the check", async () => {
    const net = mockNetwork({ [RPC_A]: { head: 7 } });
    const rd = createChainReader({ rpcUrls: [RPC_A], fetch: net.fetch, ...fastOptions() });
    expect(await rd.chainId()).toBe(1990);
    expect(await rd.chainId()).toBe(1990);
    expect(net.count("eth_chainId")).toBe(1);
  });
  it("chainId() throws wrong_chain / rpc_unavailable", async () => {
    const wrong = createChainReader({ rpcUrls: [RPC_A], fetch: mockNetwork({ [RPC_A]: { chainId: 1 } }).fetch, ...fastOptions() });
    await expect(wrong.chainId()).rejects.toMatchObject({ code: "wrong_chain" });
    const down = createChainReader({ rpcUrls: [RPC_A], fetch: mockNetwork({ [RPC_A]: { intercept: alwaysThrow } }).fetch, retries: 0, ...fastOptions() });
    await expect(down.chainId()).rejects.toMatchObject({ code: "rpc_unavailable" });
    await expect(down.chainId()).rejects.toBeInstanceOf(ChainError);
  });
  it("headBlock() is always fresh", async () => {
    const node: MockNode = { head: 100 };
    const rd = createChainReader({ rpcUrls: [RPC_A], fetch: mockNetwork({ [RPC_A]: node }).fetch, now: () => 0, ...fastOptions() });
    expect(await rd.headBlock()).toBe(100);
    node.head = 105;
    expect(await rd.headBlock()).toBe(105);
  });
  it("minConfirmations must be a positive integer", () => {
    expect(() => createChainReader({ minConfirmations: 0 })).toThrow(RangeError);
  });
  it("explorerTxUrl", () => {
    expect(explorerTxUrl("0xAB")).toBe("https://mainnet.qie.digital/tx/0xab");
  });
});

describe("head height: minimum across sources (finding 1)", () => {
  const nodesWithHeads = (t: ReturnType<typeof tx>, headA: number, headB: number) => ({
    [RPC_A]: nodeFromFixture(fixtureOf(t), { head: headA }),
    [RPC_B]: nodeFromFixture(fixtureOf(t), { head: headB }),
  });

  it.each([[1000, 994], [994, 1000]])("heads %i / %i: an event with 7 confirmations on the high head but 1 on the low head fails", async (headA, headB) => {
    const t = tx("heads", 994);
    const net = mockNetwork(nodesWithHeads(t, headA, headB));
    const r = await createChainReader({ rpcUrls: [RPC_A, RPC_B], fetch: net.fetch, ...fastOptions() }).readTransferEvent(t.txHash, 0);
    expect(r).toMatchObject({ ok: false, code: "not_enough_confirmations" });
    if (!r.ok) expect(r.detail).toContain("head 994");
  });

  it("a far-ahead node cannot inflate confirmations: the minimum head is what counts", async () => {
    const t = tx("far-ahead", BLOCK);
    const net = mockNetwork(nodesWithHeads(t, 9_000_000, 1000));
    const r = await createChainReader({ rpcUrls: [RPC_A, RPC_B], fetch: net.fetch, ...fastOptions() }).readTransferEvent(t.txHash, 0);
    expect(r).toMatchObject({ ok: true, confirmations: 1000 - BLOCK + 1, sources: 2 });
  });

  it("every healthy source is asked for its head", async () => {
    const t = tx("ask-all");
    const net = mockNetwork(nodesWithHeads(t, 1000, 1000));
    await createChainReader({ rpcUrls: [RPC_A, RPC_B], fetch: net.fetch, ...fastOptions() }).readTransferEvent(t.txHash, 0);
    expect(net.count("eth_blockNumber", RPC_A)).toBe(1);
    expect(net.count("eth_blockNumber", RPC_B)).toBe(1);
  });

  it("only the minimum is cached: headBlock() returns it, and a later event is judged against it", async () => {
    const t = tx("cached-min", 996);
    const net = mockNetwork(nodesWithHeads(t, 1000, 996));
    const rd = createChainReader({ rpcUrls: [RPC_A, RPC_B], fetch: net.fetch, now: () => 0, ...fastOptions() });
    expect(await rd.headBlock()).toBe(996);
    expect(await rd.readTransferEvent(t.txHash, 0)).toMatchObject({ ok: false, code: "not_enough_confirmations" }); // 1 confirmation on the min head
  });

  it("head seen by only one source: proceeds, but sources is 1 even though both RPCs served the receipt", async () => {
    const t = tx("one-head");
    const net = mockNetwork({
      [RPC_A]: nodeFromFixture(fixtureOf(t)),
      [RPC_B]: nodeFromFixture(fixtureOf(t), { intercept: (m) => (m === "eth_blockNumber" ? alwaysThrow() : undefined) }),
    });
    const r = await createChainReader({ rpcUrls: [RPC_A, RPC_B], fetch: net.fetch, retries: 0, ...fastOptions() }).readTransferEvent(t.txHash, 0);
    expect(r).toMatchObject({ ok: true, sources: 1 });
  });

  it("no source can supply a head -> rpc_unavailable", async () => {
    const t = tx("no-head");
    const net = mockNetwork({ [RPC_A]: nodeFromFixture(fixtureOf(t), { intercept: (m) => (m === "eth_blockNumber" ? alwaysThrow() : undefined) }) });
    const r = await createChainReader({ rpcUrls: [RPC_A], fetch: net.fetch, retries: 0, ...fastOptions() }).readTransferEvent(t.txHash, 0);
    expect(r).toMatchObject({ ok: false, code: "rpc_unavailable" });
  });
});

describe("readAnchor: pinned block on every healthy RPC (finding 2)", () => {
  const verifier = ("0x" + "aa".repeat(20)) as Address;
  const ledgerId = ("0x" + "bb".repeat(32)) as Hex32;
  const word = (n: bigint) => "0x" + n.toString(16).padStart(64, "0");
  const HASH = ("0x" + "cd".repeat(32)) as Hex32;
  const HASH2 = ("0x" + "ef".repeat(32)) as Hex32;
  const key = (data: string) => `${verifier}:${data}`;
  const anchored = (hash: Hex32, latest: bigint, seq = 3): MockNode => ({
    head: 100,
    code: { [verifier]: "0x6080" },
    calls: { [key(encodeAnchorOf(ledgerId, seq))]: hash, [key(encodeLatestSeq(ledgerId))]: word(latest) },
  });
  const make = (nodes: Record<string, MockNode>, extra: Parameters<typeof createChainReader>[0] = {}) => {
    const net = mockNetwork(nodes);
    return { net, rd: createChainReader({ rpcUrls: Object.keys(nodes), fetch: net.fetch, retries: 1, ...fastOptions(), ...extra }) };
  };
  const blockTags = (net: ReturnType<typeof mockNetwork>) =>
    net.calls.filter((c) => c.method === "eth_getCode" || c.method === "eth_call").map((c) => c.params[1]);

  it("no code at the address -> hasCode false at the pinned block, no eth_call made", async () => {
    const { net, rd } = make({ [RPC_A]: { head: 100 } });
    expect(await rd.readAnchor(verifier, ledgerId, 1)).toEqual({ hasCode: false, hash: null, latestSeq: 0, sources: 1, atBlock: 99 });
    expect(net.count("eth_call")).toBe(0);
    expect(blockTags(net)).toEqual(["0x63"]);
  });

  it("empty anchor: zero hash -> null, latestSeq 0", async () => {
    const { rd } = make({ [RPC_A]: anchored(word(0n) as Hex32, 0n, 1) });
    expect(await rd.readAnchor(verifier, ledgerId, 1)).toEqual({ hasCode: true, hash: null, latestSeq: 0, sources: 1, atBlock: 99 });
  });

  it("both RPCs agree -> sources 2 and atBlock = min head - 1; every call carries the explicit block tag, never 'latest'", async () => {
    const a = anchored(HASH, 5n);
    const b = { ...anchored(HASH, 5n), head: 105 };
    const { net, rd } = make({ [RPC_A]: a, [RPC_B]: b });
    expect(await rd.readAnchor(verifier, ledgerId, 3)).toEqual({ hasCode: true, hash: HASH, latestSeq: 5, sources: 2, atBlock: 99 });
    const tags = blockTags(net);
    expect(tags).toHaveLength(6); // (getCode + 2 eth_call) x 2 RPCs
    expect(tags.every((x) => x === "0x63")).toBe(true);
    expect(tags).not.toContain("latest");
    const data = net.calls.filter((c) => c.method === "eth_call").map((c) => (c.params[0] as { data: string }).data);
    expect(data.filter((d) => d.length === 2 + 8 + 64 + 64)).toHaveLength(2); // anchorOf(bytes32,uint64)
    expect(data.filter((d) => d.length === 2 + 8 + 64)).toHaveLength(2); // latestSeq(bytes32)
  });

  it("the pinned block follows minConfirmations: head - (min - 1)", async () => {
    const { net, rd } = make({ [RPC_A]: anchored(HASH, 5n) }, { minConfirmations: 5 });
    expect((await rd.readAnchor(verifier, ledgerId, 3)).atBlock).toBe(96);
    expect(new Set(blockTags(net))).toEqual(new Set(["0x60"]));
  });

  it("the pinned block is derived from the MINIMUM head across RPCs", async () => {
    const { rd } = make({ [RPC_A]: { ...anchored(HASH, 5n), head: 5000 }, [RPC_B]: { ...anchored(HASH, 5n), head: 100 } });
    expect((await rd.readAnchor(verifier, ledgerId, 3)).atBlock).toBe(99);
  });

  it.each([
    ["hash", anchored(HASH, 5n), anchored(HASH2, 5n)],
    ["latestSeq", anchored(HASH, 5n), anchored(HASH, 6n)],
    ["hasCode", anchored(HASH, 5n), { head: 100 } as MockNode],
  ])("RPCs differ on %s -> rpc_unavailable naming the field", async (field, a, b) => {
    const { rd } = make({ [RPC_A]: a, [RPC_B]: b });
    const err = await rd.readAnchor(verifier, ledgerId, 3).then(() => null, (e: unknown) => e as ChainError);
    expect(err).toBeInstanceOf(ChainError);
    expect(err!.code).toBe("rpc_unavailable");
    expect(err!.detail).toContain("sources disagree");
    expect(err!.detail).toContain(field);
    expect(err!.detail).toContain("block 99");
  });

  it("one RPC down -> answers from the other with sources 1", async () => {
    const { rd } = make({ [RPC_A]: anchored(HASH, 5n), [RPC_B]: { head: 100, intercept: alwaysThrow } });
    expect(await rd.readAnchor(verifier, ledgerId, 3)).toEqual({ hasCode: true, hash: HASH, latestSeq: 5, sources: 1, atBlock: 99 });
  });

  it("a node that refuses the pinned block is counted out and its exact message is reported when nobody can answer", async () => {
    const refuses = (n: MockNode): MockNode => ({
      ...n,
      intercept: (m) => (m === "eth_getCode" ? json({ jsonrpc: "2.0", id: 1, error: { code: -32000, message: "header not found" } }) : undefined),
    });
    const one = make({ [RPC_A]: anchored(HASH, 5n), [RPC_B]: refuses(anchored(HASH, 5n)) });
    expect(await one.rd.readAnchor(verifier, ledgerId, 3)).toMatchObject({ sources: 1, hash: HASH });
    const none = make({ [RPC_A]: refuses(anchored(HASH, 5n)) });
    const err = await none.rd.readAnchor(verifier, ledgerId, 3).then(() => null, (e: unknown) => e as ChainError);
    expect(err!.code).toBe("rpc_unavailable");
    expect(err!.detail).toContain("header not found");
    expect(err!.detail).toContain("cannot answer at block 99");
  });

  it("every RPC reverts (not a ReportAnchor) -> bad_anchor_response", async () => {
    const { rd } = make({ [RPC_A]: { head: 100, code: { [verifier]: "0x6080" } }, [RPC_B]: { head: 100, code: { [verifier]: "0x6080" } } });
    await expect(rd.readAnchor(verifier, ledgerId, 1)).rejects.toMatchObject({ code: "bad_anchor_response" });
  });

  it("one RPC reverts, the other answers -> rpc_unavailable 'sources disagree'", async () => {
    const { rd } = make({ [RPC_A]: anchored(HASH, 5n), [RPC_B]: { head: 100, code: { [verifier]: "0x6080" } } });
    await expect(rd.readAnchor(verifier, ledgerId, 3)).rejects.toMatchObject({ code: "rpc_unavailable", detail: expect.stringContaining("sources disagree") });
  });

  it("one RPC reverts, the other is down -> bad_anchor_response from the reachable one", async () => {
    const { rd } = make({ [RPC_A]: { head: 100, code: { [verifier]: "0x6080" } }, [RPC_B]: { head: 100, intercept: alwaysThrow } });
    await expect(rd.readAnchor(verifier, ledgerId, 1)).rejects.toMatchObject({ code: "bad_anchor_response" });
  });

  it.each([["empty return", "0x"], ["short return", "0x1234"], ["non-hex", "nope"]])("garbage anchorOf result (%s) -> bad_anchor_response", async (_n, result) => {
    const { rd } = make({ [RPC_A]: { head: 100, code: { [verifier]: "0x6080" }, calls: { [key(encodeAnchorOf(ledgerId, 1))]: result } } });
    await expect(rd.readAnchor(verifier, ledgerId, 1)).rejects.toMatchObject({ code: "bad_anchor_response" });
  });

  it("latestSeq above 2^64-1 -> bad_anchor_response", async () => {
    const { rd } = make({ [RPC_A]: anchored(word(0n) as Hex32, 1n << 64n, 1) });
    await expect(rd.readAnchor(verifier, ledgerId, 1)).rejects.toMatchObject({ code: "bad_anchor_response" });
  });

  it("wrong chain -> wrong_chain; all RPCs down -> rpc_unavailable", async () => {
    await expect(make({ [RPC_A]: { chainId: 1 } }).rd.readAnchor(verifier, ledgerId, 1)).rejects.toMatchObject({ code: "wrong_chain" });
    await expect(make({ [RPC_A]: { intercept: alwaysThrow } }).rd.readAnchor(verifier, ledgerId, 1)).rejects.toMatchObject({ code: "rpc_unavailable" });
  });

  it("rejects bad arguments with RangeError", async () => {
    const { rd } = make({ [RPC_A]: { head: 100 } });
    await expect(rd.readAnchor(verifier, ledgerId, 0)).rejects.toBeInstanceOf(RangeError);
    await expect(rd.readAnchor(verifier, ledgerId, 1.5)).rejects.toBeInstanceOf(RangeError);
    await expect(rd.readAnchor("0x12" as Address, ledgerId, 1)).rejects.toBeInstanceOf(RangeError);
    await expect(rd.readAnchor(verifier, "0x12" as Hex32, 1)).rejects.toBeInstanceOf(RangeError);
  });
});
