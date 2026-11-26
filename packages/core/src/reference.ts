import { bytesToHex, concat, hexToBytes, isHex, sha256, size, slice, toBytes, type Hex as VHex } from "viem";
import { REFERENCED_CALLDATA_BYTES, REF_TAG, TRANSFER_CALLDATA_BYTES, TRANSFER_SELECTOR } from "./constants.js";
import type { Address, Hex, Hex16 } from "./types.js";

const strip = (h: string) => (h.startsWith("0x") ? h.slice(2) : h);
const pad32 = (h: string) => strip(h).toLowerCase().padStart(64, "0");

/** "RWFT" tag + 16-byte UETR = the 20 bytes appended to transfer calldata. */
export function encodeRefSuffix(uetr: Hex16): Hex {
  if (!isHex(uetr) || size(uetr as VHex) !== 16) throw new Error("uetr must be 16 bytes");
  return (REF_TAG + strip(uetr).toLowerCase()) as Hex;
}

export function decodeRefSuffix(suffix: string): Hex16 | null {
  if (!isHex(suffix) || size(suffix as VHex) !== 20) return null;
  const s = suffix.toLowerCase();
  if (s.slice(0, 10) !== REF_TAG) return null;
  return ("0x" + s.slice(10)) as Hex16;
}

export function buildTransferCalldata(to: Address, amount: bigint, uetr?: Hex16): Hex {
  const base = TRANSFER_SELECTOR + pad32(to) + amount.toString(16).padStart(64, "0");
  return (uetr ? base + strip(encodeRefSuffix(uetr)) : base) as Hex;
}

export interface ParsedTransferCalldata {
  to: Address;
  amount: bigint;
  /** the raw 20 trailing bytes if present (not validated here) */
  suffix?: Hex;
}

/** Strict: exactly `transfer(address,uint256)` (68 bytes) or with a 20-byte suffix (88 bytes). */
export function parseTransferCalldata(input: string): ParsedTransferCalldata | null {
  if (!isHex(input)) return null;
  const n = size(input as VHex);
  if (n !== TRANSFER_CALLDATA_BYTES && n !== REFERENCED_CALLDATA_BYTES) return null;
  const lower = input.toLowerCase() as VHex;
  if (slice(lower, 0, 4) !== TRANSFER_SELECTOR) return null;
  const word = slice(lower, 4, 36);
  if (!/^0x0{24}[0-9a-f]{40}$/.test(word)) return null; // address word must be zero-padded
  const to = ("0x" + word.slice(26)) as Address;
  const amount = BigInt(slice(lower, 36, 68));
  return n === REFERENCED_CALLDATA_BYTES ? { to, amount, suffix: slice(lower, 68, 88) as Hex } : { to, amount };
}

/**
 * Gateway-compatible UETR derivation: SHA-256("qie:{chainId}:{instructionId}") first 16 bytes with
 * RFC 4122 version (5) and variant bits set. Compatibility only; it does not involve the gateway.
 */
export function deriveUetr(chainId: number, instructionId: string): Hex16 {
  const h = hexToBytes(sha256(toBytes(`qie:${chainId}:${instructionId}`))).slice(0, 16);
  h[6] = ((h[6] ?? 0) & 0x0f) | 0x50;
  h[8] = ((h[8] ?? 0) & 0x3f) | 0x80;
  return bytesToHex(h);
}

export function uuidToHex16(uuid: string): Hex16 | null {
  const h = uuid.replace(/-/g, "").toLowerCase();
  return /^[0-9a-f]{32}$/.test(h) && uuid.length === 36 ? (("0x" + h) as Hex16) : null;
}

export function hex16ToUuid(h: Hex16): string {
  const s = strip(h).toLowerCase();
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
}

export { concat };
