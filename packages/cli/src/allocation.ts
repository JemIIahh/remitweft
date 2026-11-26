import { getAddress, getTypesForEIP712Domain } from "viem";
import {
  BASIS_TREASURY_DECISION, CHAIN_ID, QUSDC, allocationDigest, allocationMessage, allocationTypes, domainFor,
  type Address, type AllocationMessage, type Hex, type Hex32, type Instruction, type LedgerState, type SignedAllocation,
} from "@remitweft/core";
import * as core from "@remitweft/core";
import { CliError } from "./context.js";

/** What `eth_signTypedData_v4` and `cast wallet sign --data` take: the EIP712Domain type is spelled out. */
export interface AllocationTypedData {
  types: { EIP712Domain: readonly { name: string; type: string }[]; Allocation: readonly { name: string; type: string }[] };
  primaryType: "Allocation";
  domain: { name: string; version: string; chainId: number; verifyingContract: string };
  message: {
    ledgerId: string;
    invoiceKey: string;
    instructionHash: string;
    token: string;
    txHash: string;
    logIndex: number;
    /** decimal string: a uint256 does not fit a JSON number */
    amount: string;
    basis: number;
  };
}

export function allocationMessageFor(state: LedgerState, ins: Instruction, ev: { txHash: Hex32; logIndex: number }, amount: bigint): AllocationMessage {
  return allocationMessage({
    ledgerId: state.cfg.ledger.id,
    invoiceKey: ins.invoiceKey,
    instructionHash: ins.instructionHash,
    token: QUSDC,
    txHash: ev.txHash,
    logIndex: ev.logIndex,
    amount,
    basis: BASIS_TREASURY_DECISION,
  });
}

export function typedDataFor(verifier: Address, m: AllocationMessage): AllocationTypedData {
  const domain = domainFor(getAddress(verifier) as Address);
  return {
    types: { EIP712Domain: getTypesForEIP712Domain({ domain }), Allocation: allocationTypes.Allocation },
    primaryType: "Allocation",
    domain: { name: domain.name, version: domain.version, chainId: domain.chainId, verifyingContract: domain.verifyingContract },
    message: {
      ledgerId: m.ledgerId,
      invoiceKey: m.invoiceKey,
      instructionHash: m.instructionHash,
      token: getAddress(m.token),
      txHash: m.txHash,
      logIndex: m.logIndex,
      amount: m.amount.toString(),
      basis: m.basis,
    },
  };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const HEX32 = /^0x[0-9a-fA-F]{64}$/;

/**
 * Read a request file back into the exact message that was meant to be signed, refusing anything that is not
 * precisely what `allocate request` writes for THIS ledger (right domain, right types, right ledger, QUSDC, basis 1).
 */
export function parseAllocationRequest(json: unknown, state: LedgerState): AllocationMessage {
  const bad = (why: string): never => {
    throw new CliError(`the request file is not a valid allocation request for this ledger: ${why}`, { code: "bad_request" });
  };
  if (!isObj(json)) return bad("not a JSON object");
  if (json.primaryType !== "Allocation") bad('primaryType must be "Allocation"');
  const types = json.types;
  if (!isObj(types) || !sameJson(types.Allocation, allocationTypes.Allocation)) bad("the Allocation type definition differs from RemitWeft's");
  const domain = json.domain;
  const expectedDomain = domainFor(state.cfg.verifier);
  if (!isObj(domain)) return bad("missing domain");
  if (
    domain.name !== expectedDomain.name || domain.version !== expectedDomain.version || domain.chainId !== CHAIN_ID ||
    typeof domain.verifyingContract !== "string" || domain.verifyingContract.toLowerCase() !== state.cfg.verifier.toLowerCase() ||
    Object.keys(domain).length !== 4
  ) {
    bad(`the signing domain is not RemitWeft v1 on chain ${CHAIN_ID} with this ledger's verifier ${state.cfg.verifier}`);
  }
  const m = json.message;
  if (!isObj(m)) return bad("missing message");
  const keys = allocationTypes.Allocation.map((f) => f.name).sort().join(",");
  if (Object.keys(m).sort().join(",") !== keys) bad(`message must have exactly the fields ${keys}`);
  for (const k of ["ledgerId", "invoiceKey", "instructionHash", "txHash"] as const) if (typeof m[k] !== "string" || !HEX32.test(m[k] as string)) bad(`${k} must be 32 bytes of hex`);
  if (typeof m.amount !== "string" || !/^[1-9]\d{0,77}$/.test(m.amount)) bad("amount must be a positive integer string in base units");
  if (!Number.isInteger(m.logIndex) || (m.logIndex as number) < 0 || (m.logIndex as number) > 0xffffffff) bad("logIndex must be a uint32");
  if (typeof m.token !== "string" || m.token.toLowerCase() !== QUSDC) bad("token must be the QUSDC contract");
  if (m.basis !== BASIS_TREASURY_DECISION) bad(`basis must be ${BASIS_TREASURY_DECISION} (treasury decision)`);
  if ((m.ledgerId as string).toLowerCase() !== state.cfg.ledger.id) bad("it was made for a different ledger");
  return allocationMessage({
    ledgerId: (m.ledgerId as string).toLowerCase() as Hex32,
    invoiceKey: (m.invoiceKey as string).toLowerCase() as Hex32,
    instructionHash: (m.instructionHash as string).toLowerCase() as Hex32,
    token: QUSDC,
    txHash: (m.txHash as string).toLowerCase() as Hex32,
    logIndex: m.logIndex as number,
    amount: BigInt(m.amount as string),
    basis: BASIS_TREASURY_DECISION,
  });
}

export function signedAllocationFrom(state: LedgerState, m: AllocationMessage, signature: Hex, signer: Address): SignedAllocation {
  return {
    invoiceKey: m.invoiceKey,
    instructionHash: m.instructionHash,
    txHash: m.txHash,
    logIndex: m.logIndex,
    amount: m.amount.toString(),
    basis: "treasury-decision",
    signer: signer.toLowerCase() as Address,
    signature,
    digest: allocationDigest(state.cfg.verifier, m),
  };
}

/**
 * `removeSignedAllocation(state, digest) -> { state, removed }` is the engine's way to withdraw a signed allocation
 * (SPEC §6.2). It is read off the namespace so a build whose @remitweft/core predates it still compiles and says so
 * plainly instead of crashing; it is a plain named import once every lane is merged.
 */
export type RemoveSignedAllocation = (state: LedgerState, digest: Hex32) => { state: LedgerState; removed: boolean };
export const engineRemoveSignedAllocation = (): RemoveSignedAllocation => {
  const fn = (core as unknown as { removeSignedAllocation?: RemoveSignedAllocation }).removeSignedAllocation;
  if (typeof fn !== "function") throw new CliError("this build's engine (@remitweft/core) has no removeSignedAllocation yet, so a signed allocation cannot be withdrawn here.", { code: "engine_too_old" });
  return fn;
};
