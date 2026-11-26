/** Stable machine-readable failure codes for chain reads. See docs/SPEC.md §3 and §8. */
export type ChainFailureCode =
  | "rpc_unavailable"
  | "wrong_chain"
  | "tx_not_found"
  | "tx_failed"
  | "not_enough_confirmations"
  | "log_not_found"
  | "not_qusdc_transfer"
  | "malformed_log";

/**
 * `readAnchor` throws {@link ChainError}. On top of the transfer codes it can say
 * `bad_anchor_response`: the address has code but does not answer the ReportAnchor ABI
 * (reverted, or returned something that is not a bytes32 / uint64).
 */
export type ChainErrorCode = ChainFailureCode | "bad_anchor_response";

export class ChainError extends Error {
  readonly code: ChainErrorCode;
  readonly detail: string;
  /** the JSON-RPC error object, when the node answered with one */
  readonly rpc?: { code: number; message: string };
  constructor(code: ChainErrorCode, detail: string, rpc?: { code: number; message: string }) {
    super(`${code}: ${detail}`);
    this.name = "ChainError";
    this.code = code;
    this.detail = detail;
    if (rpc) this.rpc = rpc;
  }
}
