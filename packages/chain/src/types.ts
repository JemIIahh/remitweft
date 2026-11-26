import type { Address, Hex, Hex32, TransferEvent } from "@remitweft/core";
import type { ChainFailureCode } from "./errors.js";

/** "direct-transfer": tx.to is QUSDC itself. "contract-call": the tx went through some other contract (multicall, smart wallet, ...). */
export type CallKind = "direct-transfer" | "contract-call";

export type ReadTransferResult =
  | { ok: true; event: TransferEvent; callKind: CallKind; confirmations: number; sources: number }
  | { ok: false; code: ChainFailureCode; detail: string };

export interface AnchorRead {
  /** false when there is no contract code at the verifier address */
  hasCode: boolean;
  /** anchorOf(ledgerId, seq); null when nothing is anchored there (all-zero bytes32) */
  hash: Hex32 | null;
  /** latestSeq(ledgerId); 0 when the ledger has no anchors */
  latestSeq: number;
  /** how many RPCs returned this identical answer (1 = no cross-check was possible) */
  sources: number;
  /**
   * The pinned block the contract was read at: conservative head - (minConfirmations - 1).
   * An anchor is therefore visible only after it has minConfirmations confirmations.
   */
  atBlock: number;
}

export interface PayerLedgerRead {
  /** false when there is no contract code at the verifier address */
  hasCode: boolean;
  /** ledgerOfPayer(payer): the ledger this wallet bound itself to; null when unbound (all-zero bytes32) or no code */
  ledgerId: Hex32 | null;
  /**
   * Does the payer address itself have contract code at the pinned block? A binding is written by msg.sender, so for a
   * contract payer it is only as strong as that contract's call policy (anyone can bind a contract that relays arbitrary
   * calls). Read independently of the verifier's own code, at the same block, and cross-checked like everything else.
   */
  payerHasCode: boolean;
  /** how many RPCs returned this identical answer (1 = no cross-check was possible) */
  sources: number;
  /** the pinned block the contract was read at (same rule as AnchorRead.atBlock) */
  atBlock: number;
}

export interface LatestSeqRead {
  /** false when there is no contract code at the verifier address */
  hasCode: boolean;
  /** latestSeq(ledgerId); 0 when the ledger has no anchors (or no code) */
  latestSeq: number;
  /** how many RPCs returned this identical answer (1 = no cross-check was possible) */
  sources: number;
  /** the pinned block the contract was read at (same rule as AnchorRead.atBlock) */
  atBlock: number;
}

export interface ChainReader {
  /**
   * Where the answers come from: "live" = QIE RPCs, "fixture" = recorded/synthetic data. A verifier uses this to refuse
   * checking a mode:"mainnet" report against recorded data.
   */
  readonly kind: "live" | "fixture";
  /**
   * The registry this recorded/simulated chain treats as the pinned ReportAnchor (lowercase), or null. Only a fixture can
   * declare one; a live chain never tells you whom to trust, so the live reader is always null. Fixture-declared trust is
   * therefore only ever available from a fixture reader.
   */
  readonly trustedAnchor: Address | null;
  /** The chain id the RPC(s) report. Throws ChainError `wrong_chain` unless it is 1990, `rpc_unavailable` when nobody answers. */
  chainId(): Promise<number>;
  /** The conservative head: the minimum block number across all healthy RPCs. */
  headBlock(): Promise<number>;
  /** Re-read one QUSDC Transfer log by transaction hash (never a log scan). */
  readTransferEvent(txHash: Hex32, logIndex: number): Promise<ReadTransferResult>;
  /**
   * Read the ReportAnchor contract at one pinned, confirmed block, on every healthy RPC, and require agreement:
   * code present? anchorOf(ledgerId, seq), latestSeq(ledgerId). Disagreement throws ChainError `rpc_unavailable`.
   */
  readAnchor(verifier: Address, ledgerId: Hex32, seq: number): Promise<AnchorRead>;
  /**
   * latestSeq(ledgerId) alone, under the same trust model as readAnchor (every healthy RPC, one pinned confirmed block,
   * identical answers required). Saves callers from probing with anchorOf just to learn the latest sequence number.
   */
  readLatestSeq(verifier: Address, ledgerId: Hex32): Promise<LatestSeqRead>;
  /**
   * Which ledger has `payer` bound itself to on the ReportAnchor (`ledgerOfPayer`)? Exactly the readAnchor trust model:
   * every healthy RPC, one pinned confirmed block, identical answers required (else ChainError `rpc_unavailable`
   * "sources disagree"). A malformed or reverting answer throws `bad_anchor_response`.
   */
  readPayerLedger(verifier: Address, payer: Address): Promise<PayerLedgerRead>;
}

/** A receipt log as served by eth_getTransactionReceipt, hex strings lowercased, logIndex numeric. */
export interface NormLog {
  address: Address;
  topics: Hex32[];
  data: Hex;
  logIndex: number;
}

export interface NormReceipt {
  txHash: Hex32;
  blockHash: Hex32;
  blockNumber: number;
  /** true iff receipt.status == 0x1 */
  success: boolean;
  to: Address | null;
  logs: NormLog[];
}

export interface NormTx {
  hash: Hex32;
  blockHash: Hex32;
  blockNumber: number;
  to: Address | null;
  input: Hex;
}

/** Raw JSON-RPC shapes, trimmed to the fields we read. Used inside fixtures so they stay diffable against the node's output. */
export interface RpcLog {
  address: string;
  topics: string[];
  data: string;
  logIndex: string;
  blockNumber?: string;
  blockHash?: string;
  transactionHash?: string;
}
export interface RpcReceipt {
  transactionHash: string;
  blockHash: string;
  blockNumber: string;
  status: string;
  from?: string;
  to: string | null;
  logs: RpcLog[];
}
export interface RpcTx {
  hash: string;
  blockHash: string | null;
  blockNumber: string | null;
  from?: string;
  to: string | null;
  input: string;
}

/** What one fully cross-checked read of a transaction yields, before the decoding rules run. */
export interface RawTransaction {
  receipt: NormReceipt;
  tx: NormTx;
  head: number;
  /** weakest link: how many RPCs served identical receipt + tx AND a head block */
  sources: number;
}

export type RawFetchResult = ({ ok: true } & RawTransaction) | { ok: false; code: ChainFailureCode; detail: string };
