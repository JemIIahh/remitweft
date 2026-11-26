import { encodeAbiParameters, keccak256, toBytes } from "viem";
import { canonicalJson } from "./canonical.js";
import type { Address, Hex32, Instruction, Report } from "./types.js";

export const keccakUtf8 = (s: string): Hex32 => keccak256(toBytes(s));

/** The commitment anchored on chain: keccak256(utf8(canonicalJson(report))). */
export function reportHash(report: Report): Hex32 {
  return keccakUtf8(canonicalJson(report));
}

/** ledgerId = keccak256(abi.encode(owner, salt)); the same derivation ReportAnchor uses. */
export function ledgerIdOf(owner: Address, salt: Hex32): Hex32 {
  return keccak256(encodeAbiParameters([{ type: "address" }, { type: "bytes32" }], [owner, salt]));
}

const INVOICE_KEY_DOMAIN = keccakUtf8("remitweft/invoice/v1");

/**
 * invoiceKey = keccak256(abi.encode(DOMAIN, ledgerId, keccak(msgId), keccak(pmtInfId), keccak(endToEndId))).
 * Fixed-width fields only: ISO 20022 Max35Text may contain any separator character (e.g. "|"), so a joined
 * string would let ("a|b","c") collide with ("a","b|c"). Hashing each identifier first removes that ambiguity.
 */
export function invoiceKeyOf(ledgerId: Hex32, msgId: string, pmtInfId: string, endToEndId: string): Hex32 {
  return keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }],
      [INVOICE_KEY_DOMAIN, ledgerId, keccakUtf8(msgId), keccakUtf8(pmtInfId), keccakUtf8(endToEndId)],
    ),
  );
}

/** Content hash of an instruction (everything except invoiceKey/instructionHash themselves). */
export function instructionHashOf(i: Omit<Instruction, "invoiceKey" | "instructionHash"> | Instruction): Hex32 {
  const { invoiceKey: _k, instructionHash: _h, ...rest } = i as Instruction;
  return keccakUtf8(canonicalJson(rest));
}

export function eventKey(chainId: number, token: Address, txHash: Hex32, logIndex: number): string {
  return `${chainId}:${token.toLowerCase()}:${txHash.toLowerCase()}:${logIndex}`;
}
