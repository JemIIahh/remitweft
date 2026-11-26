import {
  CHAIN_ID, QUSDC, TRANSFER_TOPIC0, decodeRefSuffix, parseTransferCalldata,
  type Address, type Hex, type Hex32, type TransferEvent,
} from "@remitweft/core";
import { ChainError } from "./errors.js";
import type { CallKind, NormLog, NormReceipt, NormTx, ReadTransferResult } from "./types.js";

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Node output is untrusted: every shape problem becomes `rpc_unavailable` (the source is unusable), never a crash. */
const bad = (what: string): never => {
  throw new ChainError("rpc_unavailable", `malformed response: ${what}`);
};

export function parseQuantity(v: unknown, what: string): number {
  if (typeof v !== "string" || !/^0x[0-9a-fA-F]+$/.test(v)) return bad(`${what} is not a hex quantity`);
  const n = BigInt(v);
  if (n > BigInt(Number.MAX_SAFE_INTEGER)) return bad(`${what} is out of range`);
  return Number(n);
}

function hexBytes(v: unknown, bytes: number | null, what: string): Hex {
  if (typeof v !== "string" || !/^0x([0-9a-fA-F]{2})*$/.test(v)) return bad(`${what} is not hex bytes`);
  if (bytes !== null && v.length !== 2 + bytes * 2) return bad(`${what} is not ${bytes} bytes`);
  return v.toLowerCase() as Hex;
}

/** Lowercase, validate and flatten a raw receipt (live or from a fixture). Throws ChainError `rpc_unavailable` on bad shape. */
export function normalizeReceipt(raw: unknown): NormReceipt {
  if (!isObj(raw)) return bad("receipt is not an object");
  if (!Array.isArray(raw.logs)) return bad("receipt.logs is not an array");
  const seen = new Set<number>();
  const logs: NormLog[] = raw.logs.map((l: unknown, i: number) => {
    if (!isObj(l)) return bad(`log ${i} is not an object`);
    if (!Array.isArray(l.topics)) return bad(`log ${i} has no topics array`);
    const logIndex = parseQuantity(l.logIndex, `log ${i} logIndex`);
    if (seen.has(logIndex)) bad(`duplicate logIndex ${logIndex}`);
    seen.add(logIndex);
    if (typeof l.data !== "string" || !/^0x([0-9a-fA-F]{2})*$/.test(l.data)) return bad(`log ${i} data is not hex`);
    return {
      address: hexBytes(l.address, 20, `log ${i} address`) as Address,
      // topic/data *sizes* are judged later, per log, as `malformed_log`; here they only need to be hex strings
      topics: l.topics.map((t: unknown) => {
        if (typeof t !== "string" || !/^0x[0-9a-fA-F]*$/.test(t)) return bad(`log ${i} topic is not hex`);
        return t.toLowerCase() as Hex32;
      }),
      data: l.data.toLowerCase() as Hex,
      logIndex,
    };
  });
  const status = raw.status;
  if (status !== "0x1" && status !== "0x0") return bad("receipt.status is not 0x0/0x1");
  return {
    txHash: hexBytes(raw.transactionHash, 32, "receipt.transactionHash"),
    blockHash: hexBytes(raw.blockHash, 32, "receipt.blockHash"),
    blockNumber: parseQuantity(raw.blockNumber, "receipt.blockNumber"),
    success: status === "0x1",
    to: raw.to === null || raw.to === undefined ? null : (hexBytes(raw.to, 20, "receipt.to") as Address),
    logs,
  };
}

export function normalizeTx(raw: unknown): NormTx {
  if (!isObj(raw)) return bad("transaction is not an object");
  return {
    hash: hexBytes(raw.hash, 32, "tx.hash"),
    blockHash: hexBytes(raw.blockHash, 32, "tx.blockHash (pending?)"),
    blockNumber: parseQuantity(raw.blockNumber, "tx.blockNumber"),
    to: raw.to === null || raw.to === undefined ? null : (hexBytes(raw.to, 20, "tx.to") as Address),
    input: hexBytes(raw.input, null, "tx.input"),
  };
}

const isQusdcTransfer = (l: NormLog) => l.address === QUSDC && l.topics[0] === TRANSFER_TOPIC0;
const ADDR_WORD = /^0x0{24}[0-9a-f]{40}$/;

export interface EvaluateArgs {
  txHash: Hex32;
  logIndex: number;
  receipt: NormReceipt;
  tx: NormTx;
  head: number;
  minConfirmations: number;
  sources: number;
}

/**
 * The decoding rules of docs/SPEC.md §3 and §8, as a pure function. Both the live reader and the fixture reader
 * call this, so they cannot drift apart.
 */
export function evaluateTransfer(a: EvaluateArgs): ReadTransferResult {
  const { receipt, tx } = a;
  const fail = (code: Extract<ReadTransferResult, { ok: false }>["code"], detail: string): ReadTransferResult => ({ ok: false, code, detail });

  if (receipt.txHash !== a.txHash || tx.hash !== a.txHash) {
    return fail("rpc_unavailable", `RPC answered for a different transaction than ${a.txHash}`);
  }
  if (!receipt.success) return fail("tx_failed", `receipt status is 0 (transaction reverted) in block ${receipt.blockNumber}`);

  const confirmations = a.head - receipt.blockNumber + 1;
  if (confirmations < a.minConfirmations) {
    return fail("not_enough_confirmations", `${Math.max(confirmations, 0)} confirmation(s), need ${a.minConfirmations} (block ${receipt.blockNumber}, head ${a.head})`);
  }

  // never coerce: only a genuine non-negative integer NUMBER can select a log ("0", "00", 0n, -0 are all refused)
  if (typeof a.logIndex !== "number" || !Number.isInteger(a.logIndex) || a.logIndex < 0 || Object.is(a.logIndex, -0)) {
    return fail("log_not_found", `invalid logIndex ${String(a.logIndex)} (${typeof a.logIndex}): must be a non-negative integer number`);
  }
  const log = receipt.logs.find((l) => l.logIndex === a.logIndex);
  if (!log) return fail("log_not_found", `no log with index ${a.logIndex} in ${a.txHash} (${receipt.logs.length} log(s))`);

  if (log.address !== QUSDC) return fail("not_qusdc_transfer", `log ${a.logIndex} was emitted by ${log.address}, not QUSDC ${QUSDC}`);
  if (log.topics[0] !== TRANSFER_TOPIC0) return fail("not_qusdc_transfer", `log ${a.logIndex} is not a Transfer event (topic0 ${log.topics[0] ?? "missing"})`);
  if (log.topics.length !== 3) return fail("malformed_log", `Transfer log has ${log.topics.length} topics, expected 3 (indexed from, to)`);
  if (log.data.length !== 2 + 64) return fail("malformed_log", `Transfer log data is ${(log.data.length - 2) / 2} bytes, expected 32`);
  const fromWord = log.topics[1] ?? "";
  const toWord = log.topics[2] ?? "";
  if (!ADDR_WORD.test(fromWord) || !ADDR_WORD.test(toWord)) return fail("malformed_log", "indexed from/to topic is not a zero-padded 20-byte address");

  const from = ("0x" + fromWord.slice(26)) as Address;
  const to = ("0x" + toWord.slice(26)) as Address;
  const value = BigInt(log.data);

  const event: TransferEvent = {
    chainId: CHAIN_ID,
    token: QUSDC,
    txHash: a.txHash,
    logIndex: a.logIndex,
    blockNumber: receipt.blockNumber,
    blockHash: receipt.blockHash,
    from,
    to,
    value: value.toString(),
  };

  // SPEC §3: the calldata reference counts only when it cannot be ambiguous or forged by a wrapper contract.
  const callKind: CallKind = tx.to === QUSDC ? "direct-transfer" : "contract-call";
  if (callKind === "direct-transfer") {
    const parsed = parseTransferCalldata(tx.input);
    const onlyOneQusdcTransfer = receipt.logs.filter(isQusdcTransfer).length === 1;
    if (
      parsed?.suffix &&
      parsed.to === to &&
      parsed.amount === value &&
      decodeRefSuffix(parsed.suffix) !== null &&
      onlyOneQusdcTransfer
    ) {
      event.refSuffix = parsed.suffix.toLowerCase() as Hex;
    }
  }

  return { ok: true, event, callKind, confirmations, sources: a.sources };
}
