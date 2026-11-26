import { hashTypedData, recoverTypedDataAddress, type LocalAccount } from "viem";
import { BASIS_TREASURY_DECISION, CHAIN_ID } from "./constants.js";
import type { Address, Hex, Hex32 } from "./types.js";

export const allocationTypes = {
  Allocation: [
    { name: "ledgerId", type: "bytes32" },
    { name: "invoiceKey", type: "bytes32" },
    { name: "instructionHash", type: "bytes32" },
    { name: "token", type: "address" },
    { name: "txHash", type: "bytes32" },
    { name: "logIndex", type: "uint32" },
    { name: "amount", type: "uint256" },
    { name: "basis", type: "uint8" },
  ],
} as const;

export interface AllocationMessage {
  ledgerId: Hex32;
  invoiceKey: Hex32;
  instructionHash: Hex32;
  token: Address;
  txHash: Hex32;
  logIndex: number;
  amount: bigint;
  basis: number;
}

export const domainFor = (verifyingContract: Address) =>
  ({ name: "RemitWeft", version: "1", chainId: CHAIN_ID, verifyingContract }) as const;

export function allocationMessage(m: Omit<AllocationMessage, "basis"> & { basis?: number }): AllocationMessage {
  return { ...m, basis: m.basis ?? BASIS_TREASURY_DECISION };
}

const args = (verifier: Address, message: AllocationMessage) => ({
  domain: domainFor(verifier),
  types: allocationTypes,
  primaryType: "Allocation" as const,
  message,
});

export function allocationDigest(verifier: Address, message: AllocationMessage): Hex32 {
  return hashTypedData(args(verifier, message));
}

export async function recoverAllocationSigner(verifier: Address, message: AllocationMessage, signature: Hex): Promise<Address> {
  const a = await recoverTypedDataAddress({ ...args(verifier, message), signature });
  return a.toLowerCase() as Address;
}

/** Signing with a local key (tests, CLI). The web app signs through an EIP-1193 wallet instead. */
export function signAllocation(account: LocalAccount, verifier: Address, message: AllocationMessage): Promise<Hex> {
  return account.signTypedData(args(verifier, message));
}
