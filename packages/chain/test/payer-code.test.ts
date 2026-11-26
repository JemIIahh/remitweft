import { describe, expect, it } from "vitest";
import type { Address, Hex32 } from "@remitweft/core";
import { ChainError, createChainReader, encodeLedgerOfPayer, fixtureReader, parseChainFixture, syntheticFixture } from "../src/index.js";
import { RPC_A, RPC_B, fastOptions, json, mockNetwork, type MockNode } from "./helpers.js";

/** N1 (review): a payer that is a contract can be bound by anyone if it relays arbitrary calls, so the verifier needs to know. */
const VERIFIER = ("0x" + "aa".repeat(20)) as Address;
const PAYER = ("0x" + "11".repeat(20)) as Address;
const L1 = ("0x" + "b1".repeat(32)) as Hex32;
const ZERO = ("0x" + "00".repeat(32)) as Hex32;
const alwaysThrow = () => new TypeError("fetch failed: connect ECONNREFUSED");
const key = (data: string) => `${VERIFIER}:${data}`;

const node = (bound: Hex32, payerCode: "0x" | string, over: Partial<MockNode> = {}): MockNode => ({
  head: 100,
  code: { [VERIFIER]: "0x6080", ...(payerCode === "0x" ? {} : { [PAYER]: payerCode }) },
  calls: { [key(encodeLedgerOfPayer(PAYER))]: bound },
  ...over,
});
const make = (nodes: Record<string, MockNode>, extra: Parameters<typeof createChainReader>[0] = {}) => {
  const net = mockNetwork(nodes);
  return { net, rd: createChainReader({ rpcUrls: Object.keys(nodes), fetch: net.fetch, retries: 1, ...fastOptions(), ...extra }) };
};
const codeReads = (net: ReturnType<typeof mockNetwork>, address: Address) =>
  net.calls.filter((c) => c.method === "eth_getCode" && String(c.params[0]).toLowerCase() === address);

describe("readPayerLedger: payerHasCode (live reader, mocked network)", () => {
  it("an EOA payer -> false; a contract payer -> true; both leave the binding answer untouched", async () => {
    expect(await make({ [RPC_A]: node(L1, "0x") }).rd.readPayerLedger(VERIFIER, PAYER)).toEqual({ hasCode: true, ledgerId: L1, payerHasCode: false, sources: 1, atBlock: 99 });
    expect(await make({ [RPC_A]: node(L1, "0x6080") }).rd.readPayerLedger(VERIFIER, PAYER)).toEqual({ hasCode: true, ledgerId: L1, payerHasCode: true, sources: 1, atBlock: 99 });
  });

  it("an unbound contract payer: ledgerId null, payerHasCode true", async () => {
    expect(await make({ [RPC_A]: node(ZERO, "0x6080") }).rd.readPayerLedger(VERIFIER, PAYER)).toMatchObject({ ledgerId: null, payerHasCode: true });
  });

  it("is read even when the verifier itself has no code (it does not depend on the registry)", async () => {
    const { net, rd } = make({ [RPC_A]: { head: 100, code: { [PAYER]: "0x6080" } } });
    expect(await rd.readPayerLedger(VERIFIER, PAYER)).toEqual({ hasCode: false, ledgerId: null, payerHasCode: true, sources: 1, atBlock: 99 });
    expect(net.count("eth_call")).toBe(0);
  });

  it("a payer given in upper/mixed case is looked up in lower case", async () => {
    const up = ("0x" + "11".repeat(20)).toUpperCase().replace("0X", "0x") as Address;
    expect((await make({ [RPC_A]: node(L1, "0x6080") }).rd.readPayerLedger(VERIFIER, up)).payerHasCode).toBe(true);
  });

  it("the payer's code is read on EVERY RPC at the SAME explicit block as the binding, never at 'latest'", async () => {
    const { net, rd } = make({ [RPC_A]: node(L1, "0x6080"), [RPC_B]: node(L1, "0x6080", { head: 105 }) });
    expect(await rd.readPayerLedger(VERIFIER, PAYER)).toMatchObject({ payerHasCode: true, sources: 2, atBlock: 99 });
    for (const url of [RPC_A, RPC_B]) {
      const reads = codeReads(net, PAYER).filter((c) => c.url === url);
      expect(reads).toHaveLength(1);
      expect(reads[0]!.params[1]).toBe("0x63");
    }
    const all = net.calls.filter((c) => c.method === "eth_getCode" || c.method === "eth_call").map((c) => c.params[1]);
    expect(all).toHaveLength(6);
    expect(all.every((x) => x === "0x63")).toBe(true);
    expect(all).not.toContain("latest");
  });

  it("the payer block follows minConfirmations and the MINIMUM head, like the binding read", async () => {
    const { net, rd } = make({ [RPC_A]: node(L1, "0x6080", { head: 5000 }), [RPC_B]: node(L1, "0x6080", { head: 100 }) }, { minConfirmations: 5 });
    expect((await rd.readPayerLedger(VERIFIER, PAYER)).atBlock).toBe(96);
    expect(codeReads(net, PAYER).map((c) => c.params[1])).toEqual(["0x60", "0x60"]);
  });

  it("RPCs disagree on whether the payer is a contract -> rpc_unavailable 'sources disagree' naming payerHasCode", async () => {
    const { rd } = make({ [RPC_A]: node(L1, "0x6080"), [RPC_B]: node(L1, "0x") });
    const err = await rd.readPayerLedger(VERIFIER, PAYER).then(() => null, (e: unknown) => e as ChainError);
    expect(err).toBeInstanceOf(ChainError);
    expect(err!.code).toBe("rpc_unavailable");
    expect(err!.detail).toContain("sources disagree");
    expect(err!.detail).toContain("payerHasCode");
    expect(err!.detail).toContain("block 99");
  });

  it("when they disagree on the payer's code and on the binding, both fields are named", async () => {
    const { rd } = make({ [RPC_A]: node(L1, "0x6080"), [RPC_B]: node(ZERO, "0x") });
    const err = await rd.readPayerLedger(VERIFIER, PAYER).then(() => null, (e: unknown) => e as ChainError);
    expect(err!.detail).toContain("payerHasCode");
    expect(err!.detail).toContain("ledgerId");
  });

  it("one RPC down -> the other's answer with sources 1", async () => {
    const { rd } = make({ [RPC_A]: node(L1, "0x6080"), [RPC_B]: { head: 100, intercept: alwaysThrow } });
    expect(await rd.readPayerLedger(VERIFIER, PAYER)).toEqual({ hasCode: true, ledgerId: L1, payerHasCode: true, sources: 1, atBlock: 99 });
  });

  it("a node that refuses the pinned block for the payer's code is counted out (exact message kept when nobody can answer)", async () => {
    const refusesPayerCode = (n: MockNode): MockNode => ({
      ...n,
      intercept: (m, _i, params) =>
        m === "eth_getCode" && String(params[0]).toLowerCase() === PAYER ? json({ jsonrpc: "2.0", id: 1, error: { code: -32000, message: "header not found" } }) : undefined,
    });
    expect(await make({ [RPC_A]: node(L1, "0x6080"), [RPC_B]: refusesPayerCode(node(L1, "0x6080")) }).rd.readPayerLedger(VERIFIER, PAYER)).toMatchObject({ sources: 1, payerHasCode: true });
    const err = await make({ [RPC_A]: refusesPayerCode(node(L1, "0x6080")) }).rd.readPayerLedger(VERIFIER, PAYER).then(() => null, (e: unknown) => e as ChainError);
    expect(err!.code).toBe("rpc_unavailable");
    expect(err!.detail).toContain("header not found");
  });

  it("a malformed eth_getCode answer for the payer drops that source", async () => {
    const garbage = (n: MockNode): MockNode => ({
      ...n,
      intercept: (m, _i, params) => (m === "eth_getCode" && String(params[0]).toLowerCase() === PAYER ? json({ jsonrpc: "2.0", id: 1, result: "not-hex" }) : undefined),
    });
    expect(await make({ [RPC_A]: node(L1, "0x6080"), [RPC_B]: garbage(node(L1, "0x6080")) }).rd.readPayerLedger(VERIFIER, PAYER)).toMatchObject({ sources: 1 });
  });

  it("costs 3 requests per RPC (verifier code, payer code, ledgerOfPayer)", async () => {
    const { net, rd } = make({ [RPC_A]: node(L1, "0x6080") }, { now: () => 0 });
    await rd.readPayerLedger(VERIFIER, PAYER);
    expect(net.count("eth_getCode") + net.count("eth_call")).toBe(3);
  });
});

describe("payerHasCode: fixture parity and schema", () => {
  const binding = (payerHasCode?: boolean) => ({ verifier: VERIFIER, payer: PAYER, ledgerId: L1, ...(payerHasCode === undefined ? {} : { payerHasCode }) });

  it("defaults to false; true when the binding entry says so", async () => {
    expect(await fixtureReader(syntheticFixture({ headBlock: 100, transactions: [], payerBindings: [binding()] })).readPayerLedger(VERIFIER, PAYER)).toEqual({
      hasCode: true, ledgerId: L1, payerHasCode: false, sources: 1, atBlock: 99,
    });
    expect(await fixtureReader(syntheticFixture({ headBlock: 100, transactions: [], payerBindings: [binding(false)] })).readPayerLedger(VERIFIER, PAYER)).toMatchObject({ payerHasCode: false });
    expect(await fixtureReader(syntheticFixture({ headBlock: 100, transactions: [], payerBindings: [binding(true)] })).readPayerLedger(VERIFIER, PAYER)).toEqual({
      hasCode: true, ledgerId: L1, payerHasCode: true, sources: 1, atBlock: 99,
    });
  });

  it("a payer with no binding entry reads false (a fixture cannot describe an unbound contract payer)", async () => {
    const rd = fixtureReader(syntheticFixture({ headBlock: 100, transactions: [], payerBindings: [binding(true)] }));
    expect(await rd.readPayerLedger(VERIFIER, ("0x" + "12".repeat(20)) as Address)).toMatchObject({ ledgerId: null, payerHasCode: false });
  });

  it("the fixture and a live reader serving the same facts return the same result", async () => {
    const fx = syntheticFixture({ headBlock: 100, transactions: [], payerBindings: [binding(true)] });
    const net = mockNetwork({ [RPC_A]: node(L1, "0x6080") });
    const live = createChainReader({ rpcUrls: [RPC_A], fetch: net.fetch, ...fastOptions() });
    expect(await fixtureReader(fx).readPayerLedger(VERIFIER, PAYER)).toEqual(await live.readPayerLedger(VERIFIER, PAYER));
  });

  it("parseChainFixture accepts a boolean and rejects anything else; JSON round-trips", () => {
    const base = { schema: "remitweft.chain-fixture/v1", chainId: 1990, headBlock: 1, transactions: [] };
    expect(parseChainFixture({ ...base, payerBindings: [binding(true)] }).payerBindings![0]!.payerHasCode).toBe(true);
    expect(parseChainFixture({ ...base, payerBindings: [binding()] }).payerBindings![0]!.payerHasCode).toBeUndefined();
    for (const bad of ["true", 1, null, [], {}]) {
      expect(() => parseChainFixture({ ...base, payerBindings: [{ ...binding(), payerHasCode: bad }] })).toThrow(/payerHasCode/);
    }
    const f = syntheticFixture({ headBlock: 1, transactions: [], payerBindings: [binding(true)] });
    expect(parseChainFixture(JSON.parse(JSON.stringify(f))).payerBindings![0]!.payerHasCode).toBe(true);
  });
});
