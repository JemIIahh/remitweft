/**
 * Sending transactions through the viewer's wallet, and waiting for them to be confirmed.
 *
 * The app only ever builds calldata and asks the wallet to send it. The wallet shows the transaction and the person
 * approves it there; nothing here has a key.
 */
import { encodeFunctionData, type Address, type Hex } from "viem";
import { CHAIN_ID, MIN_CONFIRMATIONS, QUSDC, TRANSFER_TOPIC0, type Hex32 } from "@remitweft/core";
import type { NormReceipt } from "@remitweft/chain";
import type { ChainPort } from "../engine/chain";
import { chainPlain } from "../engine/messages";
import { QIE_CHAIN_HEX, WalletError, readWalletNow, type Eip1193Provider } from "./signer";

/** `ReportAnchor.anchor(bytes32 ledgerSalt, bytes32 reportHash, uint64 expectedSeq)` (docs/SPEC.md §7) */
export const ANCHOR_WRITE_ABI = [
  {
    type: "function",
    name: "anchor",
    stateMutability: "nonpayable",
    inputs: [
      { name: "ledgerSalt", type: "bytes32" },
      { name: "reportHash", type: "bytes32" },
      { name: "expectedSeq", type: "uint64" },
    ],
    outputs: [],
  },
] as const;

/** `ReportAnchor.bindPayer(bytes32 ledgerId)`: the PAYING wallet binds itself to one ledger, exclusively and permanently (docs/SPEC.md section 7) */
export const BIND_PAYER_ABI = [
  {
    type: "function",
    name: "bindPayer",
    stateMutability: "nonpayable",
    inputs: [{ name: "ledgerId", type: "bytes32" }],
    outputs: [],
  },
] as const;

export function bindPayerCalldata(ledgerId: Hex32): Hex {
  return encodeFunctionData({ abi: BIND_PAYER_ABI, functionName: "bindPayer", args: [ledgerId] });
}

export function anchorCalldata(salt: Hex32, reportHash: Hex32, seq: number): Hex {
  return encodeFunctionData({ abi: ANCHOR_WRITE_ABI, functionName: "anchor", args: [salt, reportHash, BigInt(seq)] });
}

const isUserRejection = (e: unknown) => {
  const x = e as { code?: number; message?: string } | null;
  return x?.code === 4001 || x?.code === -32003 || /user (rejected|denied)|rejected the request|denied transaction/i.test(x?.message ?? "");
};

/**
 * `eth_sendTransaction` with value 0. Resolves to the transaction hash.
 *
 * The wallet is asked, just before the request, which account and network it is on RIGHT NOW: a person can switch either between
 * a confirm sheet and this call, and nothing may be sent from a different account or chain than the one that was shown. The
 * request itself pins `chainId` 1990, so an EIP-1193 wallet that moved in the meantime refuses it instead of sending elsewhere.
 */
export async function sendTransaction(provider: Eip1193Provider, tx: { from: Address; to: Address; data: Hex }): Promise<Hex32> {
  const live = await readWalletNow(provider);
  if (live.chainId !== CHAIN_ID) {
    throw new WalletError("wrong-network", `Your wallet is ${live.chainId === null ? "not answering" : `on chain ${live.chainId}`}, not QIE mainnet (chain ${CHAIN_ID}). Nothing was sent.`);
  }
  if (live.account !== tx.from.toLowerCase()) {
    throw new WalletError("account-changed", "Your wallet is on a different account than the one this transaction was prepared for. Nothing was sent.");
  }
  let hash: unknown;
  try {
    hash = await provider.request({ method: "eth_sendTransaction", params: [{ from: tx.from, to: tx.to, data: tx.data, value: "0x0", chainId: QIE_CHAIN_HEX }] });
  } catch (e) {
    if (isUserRejection(e)) throw new WalletError("rejected", "You declined the transaction in your wallet. Nothing was sent.");
    const msg = (e as { message?: string } | null)?.message ?? "";
    if (/insufficient funds|gas required exceeds|exceeds balance/i.test(msg)) {
      throw new WalletError("unknown", "Your wallet can't cover this transaction. Check that it holds enough QIE for gas and, for a payment, enough QUSDC.");
    }
    throw new WalletError("unknown", "Your wallet couldn't send the transaction. Nothing was sent.");
  }
  if (typeof hash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(hash)) throw new WalletError("unknown", "Your wallet didn't return a transaction hash. Check its activity before trying again.");
  return hash.toLowerCase() as Hex32;
}

/** the log positions in a receipt that are QUSDC Transfer events */
export const qusdcTransferLogs = (r: NormReceipt): number[] => r.logs.filter((l) => l.address === QUSDC && l.topics[0] === TRANSFER_TOPIC0).map((l) => l.logIndex);

export type WaitResult =
  | { ok: true; confirmations: number; receipt: NormReceipt; head: number }
  | { ok: false; code: "tx_failed" | "timeout" | "rpc_unavailable" | "wrong_chain"; plain: string };

export interface WaitOptions {
  minConfirmations?: number;
  /** default 3 minutes */
  timeoutMs?: number;
  /** default 2.5 s */
  intervalMs?: number;
  sleep?(ms: number): Promise<void>;
  now?(): number;
  /** called on every poll: confirmations so far (null while the transaction is not mined yet) */
  onTick?(t: { confirmations: number | null; blockNumber?: number }): void;
}

/** Polls the receipt until it has `minConfirmations` (default 2). A reverted transaction ends the wait at once. */
export async function waitForConfirmed(port: ChainPort, txHash: Hex32, o: WaitOptions = {}): Promise<WaitResult> {
  const min = o.minConfirmations ?? MIN_CONFIRMATIONS;
  const timeoutMs = o.timeoutMs ?? 180_000;
  const interval = o.intervalMs ?? 2500;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = o.now ?? (() => Date.now());
  const started = now();
  if (!port.fetchRaw) return { ok: false, code: "rpc_unavailable", plain: "This chain connection can't read receipts." };
  let lastTransient = "";
  for (;;) {
    const r = await port.fetchRaw(txHash);
    if (r.ok) {
      if (!r.receipt.success) return { ok: false, code: "tx_failed", plain: chainPlain("tx_failed") };
      const confirmations = r.head - r.receipt.blockNumber + 1;
      o.onTick?.({ confirmations, blockNumber: r.receipt.blockNumber });
      if (confirmations >= min) return { ok: true, confirmations, receipt: r.receipt, head: r.head };
    } else if (r.code === "wrong_chain") {
      return { ok: false, code: "wrong_chain", plain: chainPlain("wrong_chain") };
    } else {
      o.onTick?.({ confirmations: null });
      if (r.code === "rpc_unavailable") lastTransient = r.detail;
    }
    if (now() - started > timeoutMs) {
      return {
        ok: false,
        code: lastTransient ? "rpc_unavailable" : "timeout",
        plain: lastTransient
          ? "QIE couldn't be reached while waiting for confirmations. The transaction may still go through."
          : `Still waiting after ${Math.round(timeoutMs / 60000)} minutes. The transaction may still be confirmed later.`,
      };
    }
    await sleep(interval);
  }
}
