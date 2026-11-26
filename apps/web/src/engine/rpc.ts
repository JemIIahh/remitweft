/**
 * The live chain connection for "Your ledger" and "Mainnet evidence".
 *
 * Measured from a real browser (Chromium, 2026-11-26): rpc1mainnet.qie.digital answers JSON-RPC calls; evm-rpc.qie.digital
 * answers the CORS preflight without an Access-Control-Allow-Origin header, so the browser refuses every call to it.
 * Rather than let the reader burn retries on a host the browser can't use, each RPC gets one cheap `eth_chainId` probe
 * (the same kind of request the reader sends, so it meets the same preflight). Usable hosts go to the reader; the rest are
 * named in the verify panel, so "n of 2 RPC sources" is the number actually used.
 */
import { CHAIN_ID, RPC_URLS } from "@remitweft/core";
import { createChainReader } from "@remitweft/chain";
import type { VerifyReport } from "./api";
import type { ChainPort } from "./chain";

export type RpcStatus = NonNullable<VerifyReport["rpc"]>;

/**
 * `VITE_RPC_URLS` (comma separated) replaces the pinned QIE RPCs. It exists for tests; a deployment doesn't set it.
 * The value is read at build time, so nobody can change it from the page.
 */
export function configuredRpcUrls(override: string | undefined = import.meta.env.VITE_RPC_URLS): string[] {
  const list = (override ?? "")
    .split(",")
    .map((u) => u.trim())
    .filter((u) => /^https?:\/\//i.test(u));
  return list.length > 0 ? [...new Set(list)] : [...RPC_URLS];
}

export interface Probe {
  url: string;
  ok: boolean;
  /** why it can't be used from this browser */
  reason?: "unreachable" | "wrong_chain" | "bad_answer";
}

/** One `eth_chainId` call. A CORS refusal and a dead host look the same to a page (a network error), so both are "unreachable". */
export async function probeRpc(url: string, fetchFn: typeof fetch = fetch, timeoutMs = 7000): Promise<Probe> {
  const ctl = typeof AbortController === "undefined" ? null : new AbortController();
  const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : null;
  try {
    const res = await fetchFn(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
      ...(ctl ? { signal: ctl.signal } : {}),
    });
    if (!res.ok) return { url, ok: false, reason: "bad_answer" };
    const body = (await res.json()) as { result?: unknown };
    if (typeof body.result !== "string") return { url, ok: false, reason: "bad_answer" };
    return Number(BigInt(body.result)) === CHAIN_ID ? { url, ok: true } : { url, ok: false, reason: "wrong_chain" };
  } catch {
    return { url, ok: false, reason: "unreachable" };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface LiveChain {
  /** the reader to use: probes once, then reads through the usable RPCs only */
  port(): Promise<ChainPort>;
  /** null until the probe has run */
  rpc(): RpcStatus | undefined;
  /** forget the probe (the next `port()` asks again) */
  retry(): void;
}

export interface LiveChainOptions {
  urls?: string[];
  fetch?: typeof fetch;
  /** tests: use this reader as is, with no probing */
  reader?: ChainPort;
}

export function createLiveChain(opts: LiveChainOptions = {}): LiveChain {
  const urls = opts.urls ?? configuredRpcUrls();
  const local = urls.map((url) => {
    try {
      return ["127.0.0.1", "[::1]", "localhost"].includes(new URL(url).hostname);
    } catch {
      return false;
    }
  });
  const localChain = local.includes(true);
  if (localChain && local.includes(false)) throw new Error("Use either local or remote RPC endpoints for a verification run.");
  let ready: Promise<{ port: ChainPort; status: RpcStatus }> | null = null;
  let status: RpcStatus | undefined;

  const start = async () => {
    if (opts.reader) {
      status = { ...(localChain ? { localChain } : {}), configured: urls.length, reachable: urls.length, blocked: [] };
      return { port: opts.reader, status };
    }
    const fetchFn = opts.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
    const probes = await Promise.all(urls.map((u) => probeRpc(u, fetchFn)));
    const usable = probes.filter((p) => p.ok).map((p) => p.url);
    status = { ...(localChain ? { localChain } : {}), configured: urls.length, reachable: usable.length, blocked: probes.filter((p) => !p.ok).map((p) => p.url) };
    // Nothing usable: hand the reader the full list anyway, so a failed read says "rpc_unavailable" the honest way.
    const port = createChainReader({ rpcUrls: usable.length > 0 ? usable : urls, fetch: fetchFn }) as ChainPort;
    return { port, status };
  };

  return {
    async port() {
      ready ??= start().catch((e) => {
        ready = null;
        throw e;
      });
      return (await ready).port;
    },
    rpc: () => status,
    retry() {
      ready = null;
      status = undefined;
    },
  };
}

let shared: LiveChain | null = null;
/** One chain connection for the whole page: the probe runs once and every part of the app shares it. */
export const sharedLiveChain = (): LiveChain => (shared ??= createLiveChain());

/** "1 of 2 QIE RPCs reachable from this browser" */
export function describeRpc(s: RpcStatus | undefined): string {
  if (!s) return "The QIE RPCs haven't been tried yet.";
  const host = (u: string) => u.replace(/^https?:\/\//, "");
  const base = `${s.reachable} of ${s.configured} QIE RPC${s.configured === 1 ? "" : "s"} reachable from this browser`;
  return s.blocked.length > 0 ? `${base}. Not usable here: ${s.blocked.map(host).join(", ")}.` : `${base}.`;
}
