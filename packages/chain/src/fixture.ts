import { CHAIN_ID, MIN_CONFIRMATIONS, type Address, type Hex32, type TransferEvent } from "@remitweft/core";
import { evaluateTransfer, normalizeReceipt, normalizeTx } from "./decode.js";
import { ChainError } from "./errors.js";
import type { AnchorRead, CallKind, ChainReader, NormReceipt, NormTx, ReadTransferResult, RpcReceipt, RpcTx } from "./types.js";

export const FIXTURE_SCHEMA = "remitweft.chain-fixture/v1" as const;

/** One recorded (or synthetic) transaction: the receipt and tx body exactly as an RPC serves them, trimmed to the fields we read. */
export interface FixtureTx {
  txHash: Hex32;
  label?: string;
  provenance?: string;
  receipt: RpcReceipt;
  tx: RpcTx;
  /** what the reader decoded from this tx when the fixture was written; tests compare against it */
  decoded?: { logIndex: number; callKind: CallKind; event: TransferEvent }[];
}

/** ReportAnchor state to serve from `readAnchor` in local-fixture mode. */
export interface FixtureAnchor {
  verifier: Address;
  ledgerId: Hex32;
  /** seq (decimal string) -> reportHash */
  hashes: Record<string, Hex32>;
  latestSeq: number;
}

export interface ChainFixture {
  schema: typeof FIXTURE_SCHEMA;
  chainId: number;
  provenance: string;
  recordedAt: string;
  /** RPCs the data was recorded from; empty for fully synthetic fixtures */
  sources: string[];
  headBlock: number;
  transactions: FixtureTx[];
  anchors?: FixtureAnchor[];
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Validate untrusted JSON as a ChainFixture (throws on the first problem). Receipts/txs are shape-checked when read. */
export function parseChainFixture(json: unknown): ChainFixture {
  if (!isObj(json) || json.schema !== FIXTURE_SCHEMA) throw new Error(`not a ${FIXTURE_SCHEMA} fixture`);
  if (typeof json.chainId !== "number") throw new Error("fixture.chainId must be a number");
  if (!Number.isSafeInteger(json.headBlock)) throw new Error("fixture.headBlock must be an integer");
  if (!Array.isArray(json.transactions)) throw new Error("fixture.transactions must be an array");
  for (const t of json.transactions) {
    if (!isObj(t) || typeof t.txHash !== "string" || !isObj(t.receipt) || !isObj(t.tx)) throw new Error("fixture transaction needs txHash, receipt and tx");
  }
  return json as unknown as ChainFixture;
}

export interface FixtureReaderOptions {
  minConfirmations?: number;
}

/**
 * Serves recorded data with exactly the semantics of the live reader (same `evaluateTransfer`).
 * `sources` is 1: the fixture file is the single source.
 */
export function fixtureReader(fixture: ChainFixture, opts: FixtureReaderOptions = {}): ChainReader {
  const minConfirmations = opts.minConfirmations ?? MIN_CONFIRMATIONS;
  const byHash = new Map(fixture.transactions.map((t) => [t.txHash.toLowerCase(), t]));
  const requireChain = () => {
    if (fixture.chainId !== CHAIN_ID) throw new ChainError("wrong_chain", `fixture is for chain id ${fixture.chainId}, expected ${CHAIN_ID}`);
  };

  return {
    async chainId() {
      requireChain();
      return fixture.chainId;
    },
    async headBlock() {
      requireChain();
      return fixture.headBlock;
    },
    async readTransferEvent(txHash: Hex32, logIndex: number): Promise<ReadTransferResult> {
      if (fixture.chainId !== CHAIN_ID) return { ok: false, code: "wrong_chain", detail: `fixture is for chain id ${fixture.chainId}, expected ${CHAIN_ID}` };
      const hash = txHash.toLowerCase() as Hex32;
      const rec = byHash.get(hash);
      if (!rec) return { ok: false, code: "tx_not_found", detail: `no recorded receipt for ${hash}` };
      try {
        return evaluateTransfer({
          txHash: hash,
          logIndex,
          receipt: normalizeReceipt(rec.receipt),
          tx: normalizeTx(rec.tx),
          head: fixture.headBlock,
          minConfirmations,
          sources: 1,
        });
      } catch (e) {
        if (e instanceof ChainError) return { ok: false, code: "rpc_unavailable", detail: e.detail }; // malformed recorded data
        throw e;
      }
    },
    async readAnchor(verifier: Address, ledgerId: Hex32, seq: number): Promise<AnchorRead> {
      requireChain();
      const atBlock = Math.max(fixture.headBlock - (minConfirmations - 1), 0);
      const a = fixture.anchors?.find((x) => x.verifier.toLowerCase() === verifier.toLowerCase() && x.ledgerId.toLowerCase() === ledgerId.toLowerCase());
      if (a) {
        const h = a.hashes[String(seq)];
        return { hasCode: true, hash: h ? (h.toLowerCase() as Hex32) : null, latestSeq: a.latestSeq, sources: 1, atBlock };
      }
      // an anchor entry for a different ledger on the same verifier means the contract exists, the ledger is just empty
      const exists = fixture.anchors?.some((x) => x.verifier.toLowerCase() === verifier.toLowerCase());
      return { hasCode: exists ?? false, hash: null, latestSeq: 0, sources: 1, atBlock };
    },
  };
}

const qty = (n: number) => "0x" + n.toString(16);

/** Back to the RPC wire shape (hex quantities), so recorded fixtures stay diffable against a node's own output. */
export function receiptToRpc(r: NormReceipt): RpcReceipt {
  return {
    transactionHash: r.txHash,
    blockHash: r.blockHash,
    blockNumber: qty(r.blockNumber),
    status: r.success ? "0x1" : "0x0",
    to: r.to,
    logs: r.logs.map((l) => ({
      address: l.address, topics: l.topics, data: l.data, logIndex: qty(l.logIndex),
      blockNumber: qty(r.blockNumber), blockHash: r.blockHash, transactionHash: r.txHash,
    })),
  };
}

export function txToRpc(t: NormTx): RpcTx {
  return { hash: t.hash, blockHash: t.blockHash, blockNumber: qty(t.blockNumber), to: t.to, input: t.input };
}
