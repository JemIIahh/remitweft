import { QUSDC, RPC_URLS, type Address } from "@remitweft/core";
import { getAddress } from "viem";
import { UsageError } from "./context.js";
import { hex, hexData, rpcArg, shq, sig, uint } from "./shell.js";

/**
 * Printed `cast` commands. RemitWeft never sends a transaction and never touches a key: every command that moves
 * funds or writes to a chain is only PRINTED, for the operator to run with their own signer. Every value in them is
 * either quoted by `shell.ts` or checked for its exact shape there (see that file for why).
 */
export interface CastEnv {
  rpcUrl: string;
  /**
   * The ONE address that must send this transaction (the paying wallet, or the ledger owner). Printed as `--from <address>`
   * on every `cast send`: cast refuses to send when the keystore/ledger/key behind the signer flags is a different account
   * ("The specified sender via CLI/env vars does not match the sender configured via ..."), so a wrong keystore cannot
   * send the payment, make the permanent binding, or write the anchor from the wrong wallet.
   */
  from: Address;
  /** the signer flags, verbatim: default `--account <keystore>`; the operator replaces the placeholder */
  signer: string;
  legacy: boolean;
}

export const DEFAULT_SIGNER_FLAGS = "--account <keystore>";

/** A 20-byte address, checked, shown EIP-55 checksummed. */
export function addressArg(a: string): string {
  hex(a, 20, "an address");
  return getAddress(a.toLowerCase());
}

const base = (e: CastEnv) => `--rpc-url ${rpcArg(e.rpcUrl)} --from ${addressArg(e.from)} ${e.signer}${e.legacy ? " --legacy" : ""}`;

/** An argument of a contract call: a 32-byte hash, a 20-byte address, or an integer, and nothing else. */
function callArg(v: string): string {
  if (/^0x[0-9a-fA-F]{40}$/.test(v)) return addressArg(v);
  if (/^0x[0-9a-fA-F]{64}$/.test(v)) return hex(v, 32);
  return uint(v);
}

/** cast send <to> <0xRAW CALLDATA> ... (a hex word in place of a signature is sent as raw calldata). */
export function castSendRaw(to: Address, calldata: string, e: CastEnv): string {
  return `cast send ${addressArg(to)} ${hexData(calldata)} ${base(e)}`;
}

export function castSendCall(to: Address, signature: string, args: string[], e: CastEnv): string {
  return `cast send ${addressArg(to)} ${sig(signature)} ${args.map(callArg).join(" ")} ${base(e)}`;
}

/**
 * `cast wallet sign --data '<typed data JSON>' <signer flags>`: the typed data is passed INLINE, so what is signed is
 * exactly the text printed here and nothing that can be swapped in a file between the printout and the signing.
 * (`cast wallet sign --from` does not check the account, so no `--from` is printed: `allocate add` refuses a signature
 * from anyone who is not an authorized signer of the ledger.)
 */
export function castSignTypedData(typedDataJson: string, signer: string): string {
  return `cast wallet sign --data ${shq(typedDataJson)} ${signer}`;
}

export function castCall(to: Address, signature: string, args: string[], rpcUrl: string): string {
  return `cast call ${addressArg(to)} ${sig(signature)} ${args.map(callArg).join(" ")} --rpc-url ${rpcArg(rpcUrl)}`;
}

export const QUSDC_ADDRESS: Address = QUSDC;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u{0}-\u{1f}\u{7f}-\u{9f}\u{2028}\u{2029}]/u;

/**
 * `--cast-signer "<flags>"` wins; `--account NAME` is shorthand for `--account NAME`; default is the placeholder.
 * `--cast-signer` is the operator's OWN text and is printed verbatim (it may need `$VAR` expansion, as in the rehearsal),
 * so it must be one line. `--account` is a keystore name and is validated: it cannot start with a dash.
 */
export function signerFlags(opts: { castSigner?: string | undefined; account?: string | undefined }): string {
  if (opts.castSigner !== undefined && opts.account !== undefined) throw new UsageError("use either --cast-signer or --account, not both");
  if (opts.castSigner !== undefined) {
    if (opts.castSigner.trim() === "") throw new UsageError("--cast-signer is empty");
    if (CONTROL.test(opts.castSigner)) throw new UsageError("--cast-signer must be a single line of plain text");
    return opts.castSigner.trim();
  }
  if (opts.account !== undefined) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(opts.account)) throw new UsageError("--account must be a keystore name such as qie-treasury (letters, digits, _ . -, not starting with a dash)");
    return `--account ${opts.account}`;
  }
  return DEFAULT_SIGNER_FLAGS;
}

export function printedRpc(rpc: string[] | undefined): string {
  return rpc && rpc.length > 0 ? (rpc[0] as string) : RPC_URLS[0];
}
