import { CHAIN_ID, QUSDC, TRANSFER_TOPIC0, buildTransferCalldata, type Address, type Hex, type Hex16, type Hex32 } from "@remitweft/core";
import { keccak256, toHex } from "viem";
import { FIXTURE_SCHEMA, type ChainFixture, type FixtureAnchor, type FixturePayerBinding, type FixtureTx } from "./fixture.js";
import type { RpcLog } from "./types.js";

/**
 * Builders for SYNTHETIC chain data: unit tests and local-fixture demos (docs/SPEC.md §9).
 * Nothing here touches a network. Synthetic fixtures must be labeled as such by whoever uses them.
 */

const pad32 = (h: string) => ("0x" + h.replace(/^0x/, "").toLowerCase().padStart(64, "0")) as Hex32;
const qty = (n: number) => "0x" + n.toString(16);

export function syntheticBlockHash(blockNumber: number): Hex32 {
  return keccak256(toHex(`remitweft-synthetic-block:${blockNumber}`));
}

export function syntheticTxHash(seed: string): Hex32 {
  return keccak256(toHex(`remitweft-synthetic-tx:${seed}`));
}

export function transferLog(a: { token?: Address; from: Address; to: Address; value: bigint; logIndex: number }): RpcLog {
  return {
    address: a.token ?? QUSDC,
    topics: [TRANSFER_TOPIC0, pad32(a.from), pad32(a.to)],
    data: pad32(a.value.toString(16)),
    logIndex: qty(a.logIndex),
  };
}

export interface SyntheticTransfer {
  txHash: Hex32;
  from: Address;
  to: Address;
  value: bigint;
  blockNumber: number;
  blockHash?: Hex32;
  /** log index of the main Transfer log. default 0 */
  logIndex?: number;
  /** append the RWFT reference suffix for this UETR to the transfer calldata */
  uetr?: Hex16;
  /** tx.to. default QUSDC (a direct transfer). Anything else models a multicall / contract wallet. */
  callTo?: Address;
  /** override the calldata entirely */
  input?: Hex;
  /** logs emitted besides the main Transfer (e.g. a second QUSDC Transfer) */
  extraLogs?: RpcLog[];
  /** receipt.status = 0 and no logs */
  failed?: boolean;
  label?: string;
}

export function syntheticTx(s: SyntheticTransfer): FixtureTx {
  const blockHash = s.blockHash ?? syntheticBlockHash(s.blockNumber);
  const callTo = s.callTo ?? QUSDC;
  const input =
    s.input ?? (callTo === QUSDC ? buildTransferCalldata(s.to, s.value, s.uetr) : (("0xdeadbeef" + pad32(s.to).slice(2) + pad32(s.value.toString(16)).slice(2)) as Hex));
  const stamp = { blockNumber: qty(s.blockNumber), blockHash, transactionHash: s.txHash };
  const logs: RpcLog[] = s.failed
    ? []
    : [{ ...transferLog({ from: s.from, to: s.to, value: s.value, logIndex: s.logIndex ?? 0 }), ...stamp }, ...(s.extraLogs ?? []).map((l) => ({ ...stamp, ...l }))];
  return {
    txHash: s.txHash,
    ...(s.label ? { label: s.label } : {}),
    provenance: "synthetic: built by @remitweft/chain for tests/local-fixture mode, NOT a mainnet transaction",
    receipt: { transactionHash: s.txHash, blockHash, blockNumber: qty(s.blockNumber), status: s.failed ? "0x0" : "0x1", from: s.from, to: callTo, logs },
    tx: { hash: s.txHash, blockHash, blockNumber: qty(s.blockNumber), from: s.from, to: callTo, input },
  };
}

export function syntheticFixture(a: { headBlock: number; transactions: FixtureTx[]; anchors?: FixtureAnchor[]; payerBindings?: FixturePayerBinding[]; trustedAnchor?: Address; chainId?: number; recordedAt?: string }): ChainFixture {
  return {
    schema: FIXTURE_SCHEMA,
    chainId: a.chainId ?? CHAIN_ID,
    provenance: "synthetic fixture (local-fixture mode): not read from QIE mainnet",
    recordedAt: a.recordedAt ?? "1970-01-01T00:00:00.000Z",
    sources: [],
    headBlock: a.headBlock,
    transactions: a.transactions,
    ...(a.anchors ? { anchors: a.anchors } : {}),
    ...(a.payerBindings ? { payerBindings: a.payerBindings } : {}),
    ...(a.trustedAnchor ? { trustedAnchor: a.trustedAnchor.toLowerCase() as Address } : {}),
  };
}
