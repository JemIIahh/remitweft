import { CHAIN_ID, EXPLORER_URL, MIN_CONFIRMATIONS, RPC_URLS, type Address, type Hex, type Hex32 } from "@remitweft/core";
import { decodeAnchorOf, decodeLatestSeq, decodeLedgerOfPayer, encodeAnchorOf, encodeLatestSeq, encodeLedgerOfPayer } from "./anchor.js";
import { evaluateTransfer, normalizeReceipt, normalizeTx, parseQuantity } from "./decode.js";
import { ChainError } from "./errors.js";
import { RpcTransport, type TransportStats } from "./rpc.js";
import type { AnchorRead, ChainReader, NormReceipt, NormTx, LatestSeqRead, PayerLedgerRead, RawFetchResult, ReadTransferResult } from "./types.js";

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
/** JSON-RPC messages that mean "the contract executed and rejected the call" (as opposed to "the node cannot serve this block"). */
const REVERT_MESSAGE = /revert|vm execution error|invalid opcode/i;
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
  let headCache: { value: number; sources: number; at: number } | null = null;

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

  /**
   * The CONSERVATIVE head: eth_blockNumber from every candidate, minimum taken. A node that lies high or is far
   * ahead cannot inflate confirmations; a node that lies low only makes us stricter. Only the minimum is cached.
   * `sources` = how many RPCs answered; `urls` = which ones.
   */
  async function getHead(candidates: string[], fresh: boolean): Promise<{ value: number; sources: number; urls: string[]; cached: boolean }> {
    if (!fresh && headCache && now() - headCache.at < headCacheMs) {
      return { value: headCache.value, sources: Math.min(headCache.sources, candidates.length), urls: candidates, cached: true };
    }
    const settled = await Promise.allSettled(candidates.map(async (url) => parseQuantity(await transport.call(url, "eth_blockNumber", []), "eth_blockNumber")));
    const heads: number[] = [];
    const urls: string[] = [];
    const errors: string[] = [];
    settled.forEach((r, i) => {
      if (r.status === "fulfilled") {
        heads.push(r.value);
        urls.push(candidates[i]!);
      } else errors.push(errMsg(r.reason));
    });
    if (heads.length === 0) throw new ChainError("rpc_unavailable", `head block unavailable: ${errors.join("; ")}`);
    const value = Math.min(...heads);
    headCache = { value, sources: heads.length, at: now() };
    return { value, sources: heads.length, urls, cached: false };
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
      // `sources` is the weakest link: receipts/tx bodies AND the head must each have been seen by that many RPCs
      return { ok: true, receipt: first.receipt, tx: first.tx, head: head.value, sources: Math.min(good.length, head.sources) };
    } catch (e) {
      return { ok: false, code: "rpc_unavailable", detail: errMsg(e) };
    }
  }

  /**
   * ONE trust model for every read of the ReportAnchor contract (anchorOf/latestSeq, ledgerOfPayer):
   * the same call set is issued on EVERY healthy RPC at ONE pinned, already-confirmed block
   *   atBlock = conservativeHead - (minConfirmations - 1)       (conservativeHead = min eth_blockNumber, see getHead)
   * and the answers must be identical, field by field. Pinning (instead of "latest") means a node that is a block
   * behind cannot cause a false disagreement, and no single RPC can decide an answer on its own. Consequence: a state
   * change (an anchor, a payer binding) becomes visible to this reader only once it has `minConfirmations`
   * confirmations. One reachable RPC -> its answer with `sources: 1`. A node that refuses the pinned block is counted
   * out and its exact message reported, never silently answered from "latest".
   *
   * The head comes from the shared head cache (not a fresh call), so reads made back to back (e.g. readAnchor then
   * readPayerLedger) land on the SAME atBlock for as long as the cache is fresh (`headCacheMs`).
   */
  async function readPinned(spec: {
    contract: Address;
    /** what to call it in error messages */
    abiName: string;
    /** field values when there is no code at the contract */
    absent: Record<string, unknown>;
    /** eth_calls to make (in order) when there is code; each fills one field */
    calls: { field: string; data: Hex; decode: (raw: unknown) => unknown }[];
    /** other addresses whose "has code" is read at the SAME pinned block, on every RPC, and must agree (field = boolean) */
    codeChecks?: { field: string; address: Address }[];
  }): Promise<{ read: Record<string, unknown> & { hasCode: boolean }; sources: number; atBlock: number }> {
    const candidates = await requireChain();
    const head = await getHead(candidates, false);
    const atBlock = Math.max(head.value - (minConfirmations - 1), 0);
    const tag = "0x" + atBlock.toString(16);

    type Read = Record<string, unknown> & { hasCode: boolean };
    type Outcome =
      | { kind: "ok"; url: string; read: Read }
      | { kind: "bad"; url: string; err: ChainError }
      | { kind: "fail"; url: string; err: ChainError };
    const codeAt = async (url: string, address: Address): Promise<string> => {
      const code = await transport.call(url, "eth_getCode", [address, tag]);
      if (typeof code !== "string" || !/^0x([0-9a-fA-F]{2})*$/.test(code)) throw new ChainError("rpc_unavailable", "malformed eth_getCode response");
      return code;
    };
    const readFrom = async (url: string): Promise<Outcome> => {
      try {
        const contractCode = await codeAt(url, spec.contract);
        // other addresses' code, read at the same block; independent of whether the contract itself has code
        const extras: Record<string, boolean> = {};
        for (const c of spec.codeChecks ?? []) extras[c.field] = (await codeAt(url, c.address)) !== "0x";
        if (contractCode === "0x") return { kind: "ok", url, read: { hasCode: false, ...spec.absent, ...extras } };
        const read: Read = { hasCode: true, ...extras };
        for (const c of spec.calls) read[c.field] = c.decode(await transport.call(url, "eth_call", [{ to: spec.contract, data: c.data }, tag]));
        return { kind: "ok", url, read };
      } catch (e) {
        if (!(e instanceof ChainError)) throw e;
        if (e.code === "bad_anchor_response") return { kind: "bad", url, err: e };
        if (e.rpc) {
          // the contract rejected the call: it is not a ReportAnchor. Anything else (e.g. "header not found") is the
          // node refusing the pinned block: that source is out, and we say what it said.
          if (REVERT_MESSAGE.test(e.rpc.message)) return { kind: "bad", url, err: new ChainError("bad_anchor_response", `node rejected the ${spec.abiName} call: ${e.rpc.message}`, e.rpc) };
          return { kind: "fail", url, err: new ChainError("rpc_unavailable", `${url} cannot answer at block ${atBlock} (${tag}): rpc error ${e.rpc.code}: ${e.rpc.message}`, e.rpc) };
        }
        return { kind: "fail", url, err: e };
      }
    };

    const outcomes = await Promise.all(head.urls.map(readFrom));
    const oks = outcomes.filter((o): o is Extract<Outcome, { kind: "ok" }> => o.kind === "ok");
    const bads = outcomes.filter((o): o is Extract<Outcome, { kind: "bad" }> => o.kind === "bad");
    const fails = outcomes.filter((o): o is Extract<Outcome, { kind: "fail" }> => o.kind === "fail");

    if (oks.length === 0 && bads.length > 0) throw bads[0]!.err; // a reachable node says: not a ReportAnchor
    if (oks.length > 0 && bads.length > 0) {
      throw new ChainError("rpc_unavailable", `sources disagree on whether ${spec.contract} answers the ${spec.abiName} ABI at block ${atBlock} (${bads[0]!.url}: ${bads[0]!.err.detail})`);
    }
    if (oks.length === 0) throw new ChainError("rpc_unavailable", fails.map((f) => f.err.detail).join("; ") || "no RPC answered");

    const differing = ["hasCode", ...(spec.codeChecks ?? []).map((c) => c.field), ...spec.calls.map((c) => c.field)].filter((f) => new Set(oks.map((o) => JSON.stringify(o.read[f]))).size > 1);
    if (differing.length > 0) {
      const shown = oks.map((o) => `${o.url}: ${differing.map((f) => `${f}=${JSON.stringify(o.read[f])}`).join(" ")}`).join("; ");
      throw new ChainError("rpc_unavailable", `sources disagree on ${differing.join(", ")} at block ${atBlock} (${shown})`);
    }
    return { read: oks[0]!.read, sources: oks.length, atBlock };
  }

  return {
    kind: "live",
    trustedAnchor: null, // a live chain never tells you whom to trust

    async chainId() {
      await requireChain();
      return CHAIN_ID;
    },

    /** The conservative head: the minimum eth_blockNumber across all healthy RPCs (always fresh). */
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

    /** anchorOf/latestSeq on the ReportAnchor, under the shared pinned-block, every-RPC trust model (see readPinned). */
    async readAnchor(verifier: Address, ledgerId: Hex32, seq: number): Promise<AnchorRead> {
      if (!ADDRESS.test(verifier)) throw new RangeError("verifier must be a 20-byte hex address");
      if (!HASH32.test(ledgerId)) throw new RangeError("ledgerId must be 32 bytes");
      const anchorData = encodeAnchorOf(ledgerId, seq); // validates seq
      const latestData = encodeLatestSeq(ledgerId);
      const { read, sources, atBlock } = await readPinned({
        contract: verifier,
        abiName: "ReportAnchor",
        absent: { hash: null, latestSeq: 0 },
        calls: [
          { field: "hash", data: anchorData, decode: decodeAnchorOf },
          { field: "latestSeq", data: latestData, decode: decodeLatestSeq },
        ],
      });
      return { hasCode: read.hasCode, hash: read.hash as Hex32 | null, latestSeq: read.latestSeq as number, sources, atBlock };
    },

    /** latestSeq alone, under the same pinned-block, every-RPC trust model (see readPinned). */
    async readLatestSeq(verifier: Address, ledgerId: Hex32): Promise<LatestSeqRead> {
      if (!ADDRESS.test(verifier)) throw new RangeError("verifier must be a 20-byte hex address");
      if (!HASH32.test(ledgerId)) throw new RangeError("ledgerId must be 32 bytes");
      const { read, sources, atBlock } = await readPinned({
        contract: verifier,
        abiName: "ReportAnchor",
        absent: { latestSeq: 0 },
        calls: [{ field: "latestSeq", data: encodeLatestSeq(ledgerId), decode: decodeLatestSeq }],
      });
      return { hasCode: read.hasCode, latestSeq: read.latestSeq as number, sources, atBlock };
    },

    /** ledgerOfPayer on the ReportAnchor plus "does the payer have code", under the same trust model as readAnchor (see readPinned). */
    async readPayerLedger(verifier: Address, payer: Address): Promise<PayerLedgerRead> {
      if (!ADDRESS.test(verifier)) throw new RangeError("verifier must be a 20-byte hex address");
      if (!ADDRESS.test(payer)) throw new RangeError("payer must be a 20-byte hex address");
      const { read, sources, atBlock } = await readPinned({
        contract: verifier,
        abiName: "ReportAnchor",
        absent: { ledgerId: null },
        calls: [{ field: "ledgerId", data: encodeLedgerOfPayer(payer), decode: decodeLedgerOfPayer }],
        codeChecks: [{ field: "payerHasCode", address: payer.toLowerCase() as Address }],
      });
      return { hasCode: read.hasCode, ledgerId: read.ledgerId as Hex32 | null, payerHasCode: read.payerHasCode as boolean, sources, atBlock };
    },
  };
}
