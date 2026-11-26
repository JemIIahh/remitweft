import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseChainFixture, type ChainFixture } from "../src/index.js";

const FIXTURE_PATH = resolve(dirname(fileURLToPath(import.meta.url)), "../../../fixtures/mainnet/third-party-transfers.json");
export const loadRecorded = (): ChainFixture => parseChainFixture(JSON.parse(readFileSync(FIXTURE_PATH, "utf8")));

export const RPC_A = "https://rpc-a.test";
export const RPC_B = "https://rpc-b.test";

export interface RecordedCall {
  url: string;
  method: string;
  params: unknown[];
}

export interface MockNode {
  chainId?: number;
  head?: number;
  receipts?: Record<string, unknown>;
  txs?: Record<string, unknown>;
  code?: Record<string, string>;
  /** `${to}:${data}` -> result hex | { error } */
  calls?: Record<string, string | { error: { code: number; message: string } }>;
  /** called before normal handling with the 0-based request number to this node; return a Response/Error to override */
  intercept?: (method: string, n: number, params: unknown[]) => Response | Error | undefined;
}

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A fake network: each URL is a MockNode. Records every request. */
export function mockNetwork(nodes: Record<string, MockNode>) {
  const calls: RecordedCall[] = [];
  const counters: Record<string, number> = {};
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const node = nodes[url];
    if (!node) throw new TypeError(`fetch failed: no such host ${url}`);
    const { id, method, params } = JSON.parse(String(init?.body)) as { id: number; method: string; params: unknown[] };
    calls.push({ url, method, params });
    const n = (counters[url] = (counters[url] ?? -1) + 1);
    const over = node.intercept?.(method, n, params);
    if (over instanceof Error) throw over;
    if (over) return over;
    const ok = (result: unknown) => json({ jsonrpc: "2.0", id, result });
    switch (method) {
      case "eth_chainId":
        return ok("0x" + (node.chainId ?? 1990).toString(16));
      case "eth_blockNumber":
        return ok("0x" + (node.head ?? 0).toString(16));
      case "eth_getTransactionReceipt":
        return ok(node.receipts?.[String(params[0]).toLowerCase()] ?? null);
      case "eth_getTransactionByHash":
        return ok(node.txs?.[String(params[0]).toLowerCase()] ?? null);
      case "eth_getCode":
        return ok(node.code?.[String(params[0]).toLowerCase()] ?? "0x");
      case "eth_call": {
        const { to, data } = params[0] as { to: string; data: string };
        const r = node.calls?.[`${to.toLowerCase()}:${data.toLowerCase()}`];
        if (r === undefined) return json({ jsonrpc: "2.0", id, error: { code: 3, message: "execution reverted" } });
        return typeof r === "string" ? ok(r) : json({ jsonrpc: "2.0", id, ...r });
      }
      default:
        return json({ jsonrpc: "2.0", id, error: { code: -32601, message: `method ${method} not found` } });
    }
  }) as typeof fetch;
  return { fetch: fetchImpl, calls, count: (method?: string, url?: string) => calls.filter((c) => (!method || c.method === method) && (!url || c.url === url)).length };
}

/** A node that serves everything recorded in a fixture. */
export function nodeFromFixture(f: ChainFixture, extra: Partial<MockNode> = {}): MockNode {
  return {
    chainId: f.chainId,
    head: f.headBlock,
    receipts: Object.fromEntries(f.transactions.map((t) => [t.txHash.toLowerCase(), t.receipt])),
    txs: Object.fromEntries(f.transactions.map((t) => [t.txHash.toLowerCase(), t.tx])),
    ...extra,
  };
}

/** Fast, deterministic reader options: no real waiting. */
export function fastOptions(sleeps: number[] = []) {
  return {
    minIntervalMs: 0,
    sleep: async (ms: number) => {
      sleeps.push(ms);
    },
  };
}
