import { decodeAbiParameters, encodeFunctionData } from "viem";
import { ChainError } from "./errors.js";

/** Minimal ReportAnchor ABI (docs/SPEC.md §7): the views the verifier needs. */
export const ANCHOR_ABI = [
  {
    type: "function",
    name: "anchorOf",
    stateMutability: "view",
    inputs: [{ name: "ledgerId", type: "bytes32" }, { name: "seq", type: "uint64" }],
    outputs: [{ name: "", type: "bytes32" }],
  },
  {
    type: "function",
    name: "latestSeq",
    stateMutability: "view",
    inputs: [{ name: "ledgerId", type: "bytes32" }],
    outputs: [{ name: "", type: "uint64" }],
  },
  {
    type: "function",
    name: "ledgerOfPayer",
    stateMutability: "view",
    inputs: [{ name: "payer", type: "address" }],
    outputs: [{ name: "", type: "bytes32" }],
  },
] as const;

export const ZERO_HASH = ("0x" + "00".repeat(32)) as `0x${string}`;
const MAX_UINT64 = (1n << 64n) - 1n;

export function encodeAnchorOf(ledgerId: `0x${string}`, seq: number): `0x${string}` {
  if (!Number.isSafeInteger(seq) || seq < 1 || BigInt(seq) > MAX_UINT64) throw new RangeError(`seq must be a positive uint64, got ${seq}`);
  return encodeFunctionData({ abi: ANCHOR_ABI, functionName: "anchorOf", args: [ledgerId, BigInt(seq)] });
}

export function encodeLatestSeq(ledgerId: `0x${string}`): `0x${string}` {
  return encodeFunctionData({ abi: ANCHOR_ABI, functionName: "latestSeq", args: [ledgerId] });
}

export function encodeLedgerOfPayer(payer: `0x${string}`): `0x${string}` {
  return encodeFunctionData({ abi: ANCHOR_ABI, functionName: "ledgerOfPayer", args: [payer.toLowerCase() as `0x${string}`] });
}

function decodeBytes32(fn: "anchorOf" | "ledgerOfPayer", data: unknown): `0x${string}` | null {
  if (typeof data !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(data)) {
    throw new ChainError("bad_anchor_response", `${fn} returned ${typeof data === "string" ? `${(data.length - 2) / 2} bytes` : typeof data}, expected a bytes32`);
  }
  // both views return a single bytes32
  const [word] = decodeAbiParameters([{ type: "bytes32" }], data as `0x${string}`);
  const hash = word.toLowerCase() as `0x${string}`;
  return hash === ZERO_HASH ? null : hash;
}

/** bytes32 result of anchorOf: all-zero means "nothing anchored" -> null. */
export function decodeAnchorOf(data: unknown): `0x${string}` | null {
  return decodeBytes32("anchorOf", data);
}

/** bytes32 result of ledgerOfPayer: all-zero means "this wallet is not bound to any ledger" -> null. */
export function decodeLedgerOfPayer(data: unknown): `0x${string}` | null {
  return decodeBytes32("ledgerOfPayer", data);
}

/** uint64 result of latestSeq. */
export function decodeLatestSeq(data: unknown): number {
  if (typeof data !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(data)) {
    throw new ChainError("bad_anchor_response", `latestSeq returned ${typeof data === "string" ? `${(data.length - 2) / 2} bytes` : typeof data}, expected a uint64 word`);
  }
  const n = BigInt(data);
  if (n > MAX_UINT64 || n > BigInt(Number.MAX_SAFE_INTEGER)) throw new ChainError("bad_anchor_response", "latestSeq does not fit a uint64");
  return Number(n);
}
