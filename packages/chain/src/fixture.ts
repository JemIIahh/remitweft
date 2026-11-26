import { CHAIN_ID, MIN_CONFIRMATIONS, type Address, type Hex32, type TransferEvent } from "@remitweft/core";
import { evaluateTransfer, normalizeReceipt, normalizeTx } from "./decode.js";
import { ChainError } from "./errors.js";
import type { AnchorRead, CallKind, ChainReader, NormReceipt, LatestSeqRead, NormTx, PayerLedgerRead, ReadTransferResult, RpcReceipt, RpcTx } from "./types.js";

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

/** A payer wallet that bound itself to a ledger on the ReportAnchor (`ledgerOfPayer`). Absent = nobody is bound. */
export interface FixturePayerBinding {
  verifier: Address;
  payer: Address;
  ledgerId: Hex32;
  /** the payer address is a contract (not an EOA). default false */
  payerHasCode?: boolean;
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
  payerBindings?: FixturePayerBinding[];
  /**
   * The registry this recorded/simulated chain treats as the pinned ReportAnchor (lowercase 20-byte hex). Lets a fixture
   * declare its own simulated pin, so a report that names a different registry fails by default in fixture mode.
   */
  trustedAnchor?: Address;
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
  const hex = (v: unknown, bytes: number) => typeof v === "string" && new RegExp(`^0x[0-9a-fA-F]{${bytes * 2}}$`).test(v);
  const ZERO = "0x" + "00".repeat(32);
  if (json.trustedAnchor !== undefined && (typeof json.trustedAnchor !== "string" || !/^0x[0-9a-f]{40}$/.test(json.trustedAnchor))) {
    throw new Error("fixture.trustedAnchor must be a lowercase 20-byte hex address");
  }
  if (json.anchors !== undefined) {
    if (!Array.isArray(json.anchors)) throw new Error("fixture.anchors must be an array");
    for (const a of json.anchors) {
      if (!isObj(a) || !hex(a.verifier, 20) || !hex(a.ledgerId, 32) || !isObj(a.hashes) || !Number.isSafeInteger(a.latestSeq) || (a.latestSeq as number) < 0) {
        throw new Error("fixture anchor needs verifier (20 bytes), ledgerId (32 bytes), hashes and latestSeq");
      }
      for (const h of Object.values(a.hashes)) if (!hex(h, 32)) throw new Error("fixture anchor hashes must be 32-byte hex");
    }
  }
  if (json.payerBindings !== undefined) {
    if (!Array.isArray(json.payerBindings)) throw new Error("fixture.payerBindings must be an array");
    const seen = new Set<string>();
    for (const b of json.payerBindings) {
      if (!isObj(b) || !hex(b.verifier, 20) || !hex(b.payer, 20) || !hex(b.ledgerId, 32)) {
        throw new Error("fixture payer binding needs verifier (20 bytes), payer (20 bytes) and ledgerId (32 bytes)");
      }
      if (b.payerHasCode !== undefined && typeof b.payerHasCode !== "boolean") throw new Error("fixture payer binding: payerHasCode must be a boolean");
      if ((b.ledgerId as string).toLowerCase() === ZERO) throw new Error("fixture payer binding: ledgerId must not be zero (bindPayer rejects it)");
      const k = `${(b.verifier as string).toLowerCase()}:${(b.payer as string).toLowerCase()}`;
      if (seen.has(k)) throw new Error("fixture payer binding: a payer binds exactly once per verifier (binding is permanent)");
      seen.add(k);
    }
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

  const verifierExists = (verifier: Address) =>
    (fixture.anchors ?? []).some((x) => x.verifier.toLowerCase() === verifier.toLowerCase()) ||
    (fixture.payerBindings ?? []).some((x) => x.verifier.toLowerCase() === verifier.toLowerCase());

  return {
    kind: "fixture",
    trustedAnchor: fixture.trustedAnchor ? (fixture.trustedAnchor.toLowerCase() as Address) : null,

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
      // an anchor or binding entry for the same verifier means the contract exists, the ledger is just empty
      return { hasCode: verifierExists(verifier), hash: null, latestSeq: 0, sources: 1, atBlock };
    },
    async readLatestSeq(verifier: Address, ledgerId: Hex32): Promise<LatestSeqRead> {
      requireChain();
      const atBlock = Math.max(fixture.headBlock - (minConfirmations - 1), 0);
      const a = fixture.anchors?.find((x) => x.verifier.toLowerCase() === verifier.toLowerCase() && x.ledgerId.toLowerCase() === ledgerId.toLowerCase());
      return { hasCode: verifierExists(verifier), latestSeq: a ? a.latestSeq : 0, sources: 1, atBlock };
    },
    async readPayerLedger(verifier: Address, payer: Address): Promise<PayerLedgerRead> {
      requireChain();
      const atBlock = Math.max(fixture.headBlock - (minConfirmations - 1), 0);
      const b = fixture.payerBindings?.find((x) => x.verifier.toLowerCase() === verifier.toLowerCase() && x.payer.toLowerCase() === payer.toLowerCase());
      return { hasCode: verifierExists(verifier), ledgerId: b ? (b.ledgerId.toLowerCase() as Hex32) : null, payerHasCode: b?.payerHasCode ?? false, sources: 1, atBlock };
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
