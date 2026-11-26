import { CHAIN_ID, EXPLORER_URL, MIN_CONFIRMATIONS, RPC_URLS, type Address, type Hex32 } from "@remitweft/core";
import { decodeAnchorOf, decodeLatestSeq, encodeAnchorOf, encodeLatestSeq } from "./anchor.js";
import { evaluateTransfer, normalizeReceipt, normalizeTx, parseQuantity } from "./decode.js";
import { ChainError } from "./errors.js";
import { RpcTransport, type TransportStats } from "./rpc.js";
import type { AnchorRead, ChainReader, NormReceipt, NormTx, RawFetchResult, ReadTransferResult } from "./types.js";

export interface ChainReaderOptions {
  /** default: the two pinned QIE mainnet RPCs. Cross-checked when more than one is configured. */
  rpcUrls?: string[];
  /** injectable so tests can mock the network. default: globalThis.fetch */
  fetch?: typeof fetch;
  /** default 2 (SPEC §1) */
  minConfirmations?: number;
  /** retries after the first attempt, per RPC call. default 3 */
  retries?: number;
  /** base backoff, doubled per retry, capped at 5 s. default 400 ms */
  retryDelayMs?: number;
  /** minimum spacing between two requests to the same RPC (the QIE RPCs reject bursts). default 150 ms */
  minIntervalMs?: number;
  /** per HTTP request. default 10 s */
  timeoutMs?: number;
  /** how long a fetched head block may be reused. Only ever makes confirmations look lower, never higher. default 3 s */
  headCacheMs?: number;
  /** after an RPC exhausts its retries it is skipped for this long (unless all are down). default 20 s */
  cooldownMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface RemoteChainReader extends ChainReader {
  /** Receipt + tx body + head, cross-checked across RPCs, before any decoding rules (used by the fixture recorder). */
  fetchRaw(txHash: Hex32): Promise<RawFetchResult>;
  /** request / retry / failure counters, to see how the RPCs are behaving */
  stats(): TransportStats;
}

export function explorerTxUrl(txHash: string): string {
  return `${EXPLORER_URL}/tx/${txHash.toLowerCase()}`;
}

const HASH32 = /^0x[0-9a-fA-F]{64}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const errMsg = (e: unknown) => (e instanceof ChainError ? e.detail : e instanceof Error ? e.message : String(e));

export function createChainReader(opts: ChainReaderOptions = {}): RemoteChainReader {
  const urls = [...new Set(opts.rpcUrls && opts.rpcUrls.length > 0 ? opts.rpcUrls : RPC_URLS)];
  const minConfirmations = opts.minConfirmations ?? MIN_CONFIRMATIONS;
  if (!Number.isInteger(minConfirmations) || minConfirmations < 1) throw new RangeError("minConfirmations must be an integer >= 1");
  const now = opts.now ?? (() => Date.now());
  const headCacheMs = opts.headCacheMs ?? 3000;
  const transport = new RpcTransport(urls, {
    fetch: opts.fetch ?? globalThis.fetch.bind(globalThis),
    retries: opts.retries ?? 3,
    retryDelayMs: opts.retryDelayMs ?? 400,
    minIntervalMs: opts.minIntervalMs ?? 150,
    timeoutMs: opts.timeoutMs ?? 10_000,
    cooldownMs: opts.cooldownMs ?? 20_000,
    sleep: opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
    now,
  });

  /** chain id each URL reported (remembered; a URL is only asked once) */
  const chainByUrl = new Map<string, number>();
  let headCache: { value: number; at: number } | null = null;

  async function verifyChains(candidates: string[]) {
    const reported = new Map<string, number>();
    const errors: string[] = [];
    await Promise.all(
      candidates.map(async (url) => {
        try {
          let id = chainByUrl.get(url);
          if (id === undefined) {
            id = parseQuantity(await transport.call(url, "eth_chainId", []), "eth_chainId");
            chainByUrl.set(url, id);
          }
          reported.set(url, id);
        } catch (e) {
          errors.push(errMsg(e));
        }
      }),
    );
    const ok = candidates.filter((u) => reported.get(u) === CHAIN_ID);
    const wrong = candidates.filter((u) => reported.has(u) && reported.get(u) !== CHAIN_ID).map((url) => ({ url, id: reported.get(url)! }));
    return { ok, wrong, errors };
  }

  /** URLs verified to be chain 1990; throws wrong_chain / rpc_unavailable otherwise. */
  async function requireChain(): Promise<string[]> {
    const { ok, wrong, errors } = await verifyChains(transport.activeUrls());
    const w = wrong[0];
    if (w) throw new ChainError("wrong_chain", `${w.url} reports chain id ${w.id}, expected ${CHAIN_ID}`);
    if (ok.length === 0) throw new ChainError("rpc_unavailable", errors.join("; ") || "no RPC answered");
    return ok;
  }

  async function getHead(candidates: string[], fresh: boolean): Promise<{ value: number; cached: boolean }> {
    if (!fresh && headCache && now() - headCache.at < headCacheMs) return { value: headCache.value, cached: true };
    const errors: string[] = [];
    for (const url of candidates) {
      try {
        const value = parseQuantity(await transport.call(url, "eth_blockNumber", []), "eth_blockNumber");
        headCache = { value, at: now() };
        return { value, cached: false };
      } catch (e) {
        errors.push(errMsg(e));
      }
    }
    throw new ChainError("rpc_unavailable", `head block unavailable: ${errors.join("; ")}`);
  }

  async function fetchFromUrl(url: string, txHash: Hex32): Promise<{ receipt: NormReceipt | null; tx: NormTx | null }> {
    const rawReceipt = await transport.call(url, "eth_getTransactionReceipt", [txHash]);
    if (rawReceipt === null) return { receipt: null, tx: null };
    const receipt = normalizeReceipt(rawReceipt);
    const rawTx = await transport.call(url, "eth_getTransactionByHash", [txHash]);
    if (rawTx === null) throw new ChainError("rpc_unavailable", "served a receipt but no transaction body");
    const tx = normalizeTx(rawTx);
    if (tx.blockHash !== receipt.blockHash) throw new ChainError("rpc_unavailable", "transaction and receipt name different blocks");
    return { receipt, tx };
  }

  async function fetchRaw(txHash: Hex32): Promise<RawFetchResult> {
    if (!HASH32.test(txHash)) return { ok: false, code: "tx_not_found", detail: "not a 32-byte transaction hash" };
    const hash = txHash.toLowerCase() as Hex32;

    const chains = await verifyChains(transport.activeUrls());
    const w = chains.wrong[0];
    if (w) return { ok: false, code: "wrong_chain", detail: `${w.url} reports chain id ${w.id}, expected ${CHAIN_ID}` };
    if (chains.ok.length === 0) return { ok: false, code: "rpc_unavailable", detail: chains.errors.join("; ") || "no RPC answered" };

    // Receipt + tx from every healthy RPC, in parallel across hosts (each host is throttled on its own).
    const settled = await Promise.allSettled(chains.ok.map(async (url) => ({ url, ...(await fetchFromUrl(url, hash)) })));
    const good: { url: string; receipt: NormReceipt | null; tx: NormTx | null }[] = [];
    const errors: string[] = [];
    settled.forEach((s, i) => {
      if (s.status === "fulfilled") good.push(s.value);
      else errors.push(`${chains.ok[i]}: ${errMsg(s.reason)}`);
    });
    if (good.length === 0) return { ok: false, code: "rpc_unavailable", detail: errors.join("; ") };

    if (new Set(good.map((g) => JSON.stringify({ r: g.receipt, t: g.tx }))).size > 1) {
      return { ok: false, code: "rpc_unavailable", detail: "sources disagree" };
    }
    const first = good[0]!;
    if (!first.receipt || !first.tx) return { ok: false, code: "tx_not_found", detail: `no receipt for ${hash} (unknown, pending or dropped)` };

    const healthy = good.map((g) => g.url);
    try {
      let head = await getHead(healthy, false);
      if (head.cached && head.value - first.receipt.blockNumber + 1 < minConfirmations) head = await getHead(healthy, true);
      return { ok: true, receipt: first.receipt, tx: first.tx, head: head.value, sources: good.length };
    } catch (e) {
      return { ok: false, code: "rpc_unavailable", detail: errMsg(e) };
    }
  }

  return {
    async chainId() {
      await requireChain();
      return CHAIN_ID;
    },

    async headBlock() {
      const ok = await requireChain();
      return (await getHead(ok, true)).value;
    },

    fetchRaw,

    stats: () => ({ ...transport.stats }),

    async readTransferEvent(txHash: Hex32, logIndex: number): Promise<ReadTransferResult> {
      const raw = await fetchRaw(txHash);
      if (!raw.ok) return raw;
      return evaluateTransfer({
        txHash: txHash.toLowerCase() as Hex32,
        logIndex,
        receipt: raw.receipt,
        tx: raw.tx,
        head: raw.head,
        minConfirmations,
        sources: raw.sources,
      });
    },

    async readAnchor(verifier: Address, ledgerId: Hex32, seq: number): Promise<AnchorRead> {
      if (!ADDRESS.test(verifier)) throw new RangeError("verifier must be a 20-byte hex address");
      if (!HASH32.test(ledgerId)) throw new RangeError("ledgerId must be 32 bytes");
      const anchorData = encodeAnchorOf(ledgerId, seq); // validates seq
      const latestData = encodeLatestSeq(ledgerId);
      const candidates = await requireChain();

      let last: ChainError | undefined;
      for (const url of candidates) {
        try {
          const code = await transport.call(url, "eth_getCode", [verifier, "latest"]);
          if (typeof code !== "string" || !/^0x([0-9a-fA-F]{2})*$/.test(code)) throw new ChainError("rpc_unavailable", "malformed eth_getCode response");
          if (code === "0x") return { hasCode: false, hash: null, latestSeq: 0 };
          const hash = decodeAnchorOf(await transport.call(url, "eth_call", [{ to: verifier, data: anchorData }, "latest"]));
          const latestSeq = decodeLatestSeq(await transport.call(url, "eth_call", [{ to: verifier, data: latestData }, "latest"]));
          return { hasCode: true, hash, latestSeq };
        } catch (e) {
          if (!(e instanceof ChainError)) throw e;
          // a node answered "execution reverted": the contract at this address is not a ReportAnchor. Not a reason to fail over.
          if (e.rpc) throw new ChainError("bad_anchor_response", `node rejected the ReportAnchor call: ${e.rpc.message}`, e.rpc);
          if (e.code === "bad_anchor_response") throw e;
          last = e;
        }
      }
      throw last ?? new ChainError("rpc_unavailable", "no RPC answered");
    },
  };
}
