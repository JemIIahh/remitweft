import { describe, expect, it } from "vitest";
import { RPC_URLS } from "@remitweft/core";
import { configuredRpcUrls, createLiveChain, describeRpc, probeRpc } from "./rpc";
import { FakeQie } from "../workspace/fake-qie";

const A = "https://rpc-a.example";
const B = "https://rpc-b.example";

/** a fetch that answers eth_chainId per host: a hex string, "cors" (what a browser reports when the preflight is refused) or "http500" */
const fetchFor = (hosts: Record<string, string>): typeof fetch =>
  (async (url: string) => {
    const how = hosts[String(url)];
    if (how === "cors") throw new TypeError("Failed to fetch");
    if (how === "http500") return new Response("nope", { status: 500 });
    if (how === "garbage") return new Response(JSON.stringify({ error: { message: "x" } }), { status: 200 });
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: how }), { status: 200 });
  }) as unknown as typeof fetch;

describe("rpc configuration", () => {
  it("defaults to the two pinned QIE RPCs", () => {
    expect(configuredRpcUrls("")).toEqual([...RPC_URLS]);
    expect(configuredRpcUrls(undefined)).toEqual([...RPC_URLS]);
  });
  it("VITE_RPC_URLS replaces them, ignores junk and de-duplicates", () => {
    expect(configuredRpcUrls(` ${A}, ${B},${A}, javascript:alert(1), ftp://x `)).toEqual([A, B]);
    expect(configuredRpcUrls("nonsense")).toEqual([...RPC_URLS]);
  });
});

describe("probing an RPC from the browser", () => {
  it("accepts a host that answers with chain 1990", async () => {
    expect(await probeRpc(A, fetchFor({ [A]: "0x7c6" }))).toEqual({ url: A, ok: true });
  });
  it("a refused preflight (a network error to the page) is 'unreachable'", async () => {
    expect(await probeRpc(A, fetchFor({ [A]: "cors" }))).toEqual({ url: A, ok: false, reason: "unreachable" });
  });
  it("another chain, an HTTP error and a non-answer are each refused", async () => {
    expect(await probeRpc(A, fetchFor({ [A]: "0x1" }))).toMatchObject({ ok: false, reason: "wrong_chain" });
    expect(await probeRpc(A, fetchFor({ [A]: "http500" }))).toMatchObject({ ok: false, reason: "bad_answer" });
    expect(await probeRpc(A, fetchFor({ [A]: "garbage" }))).toMatchObject({ ok: false, reason: "bad_answer" });
  });
  it("gives up on a host that never answers", async () => {
    const hang: typeof fetch = ((_u: string, init?: RequestInit) => new Promise((_r, rej) => init?.signal?.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError"))))) as never;
    expect(await probeRpc(A, hang, 20)).toMatchObject({ ok: false, reason: "unreachable" });
  });
});

describe("the live chain", () => {
  it("counts the sources honestly: one of two reachable", async () => {
    const chain = createLiveChain({ urls: [A, B], fetch: fetchFor({ [A]: "0x7c6", [B]: "cors" }) });
    expect(chain.rpc()).toBeUndefined();
    await chain.port();
    expect(chain.rpc()).toEqual({ configured: 2, reachable: 1, blocked: [B] });
    expect(describeRpc(chain.rpc())).toBe("1 of 2 QIE RPCs reachable from this browser. Not usable here: rpc-b.example.");
  });
  it("probes once, and again after retry()", async () => {
    let calls = 0;
    const f = fetchFor({ [A]: "0x7c6" });
    const chain = createLiveChain({ urls: [A], fetch: ((...a: Parameters<typeof fetch>) => (calls++, f(...a))) as typeof fetch });
    await chain.port();
    await chain.port();
    expect(calls).toBe(1);
    chain.retry();
    expect(chain.rpc()).toBeUndefined();
    await chain.port();
    expect(calls).toBe(2);
  });
  it("with nothing reachable the reader is still returned, so a read fails as rpc_unavailable instead of silently", async () => {
    const chain = createLiveChain({ urls: [A, B], fetch: fetchFor({ [A]: "cors", [B]: "cors" }) });
    const port = await chain.port();
    expect(chain.rpc()).toEqual({ configured: 2, reachable: 0, blocked: [A, B] });
    expect(describeRpc(chain.rpc())).toContain("0 of 2");
    expect(port).toBeDefined();
  });
  it("an injected reader is used as is, with no network", async () => {
    const qie = new FakeQie();
    const chain = createLiveChain({ urls: [A], reader: qie.port() });
    expect((await chain.port()).fetchRaw).toBeDefined();
    expect(chain.rpc()).toEqual({ configured: 1, reachable: 1, blocked: [] });
  });
  it("says so before anything was tried", () => {
    expect(describeRpc(undefined)).toBe("The QIE RPCs haven't been tried yet.");
  });
});
