import { QUSDC, RPC_URLS, type Address } from "@remitweft/core";
import { checksum } from "./format.js";
import { UsageError } from "./context.js";

/**
 * Printed `cast` commands. RemitWeft never sends a transaction and never touches a key: every command that moves
 * funds or writes to a chain is only PRINTED, for the operator to run with their own signer.
 */
export interface CastEnv {
  rpcUrl: string;
  /** the signer flags, verbatim: default `--account <keystore>`; the operator replaces the placeholder */
  signer: string;
  legacy: boolean;
}

export const DEFAULT_SIGNER_FLAGS = "--account <keystore>";

/** Quote one shell word only when it needs it (the anchor signature has parentheses). */
export function word(w: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(w) ? w : `"${w.replace(/(["\\$`])/g, "\\$1")}"`;
}

const base = (e: CastEnv) => `--rpc-url ${word(e.rpcUrl)} ${e.signer}${e.legacy ? " --legacy" : ""}`;

/** cast send <to> <0xRAW CALLDATA> ... (a hex word in place of a signature is sent as raw calldata). */
export function castSendRaw(to: Address, calldata: string, e: CastEnv): string {
  return `cast send ${checksum(to)} ${calldata} ${base(e)}`;
}

export function castSendCall(to: Address, signature: string, args: string[], e: CastEnv): string {
  return `cast send ${checksum(to)} ${word(signature)} ${args.map(word).join(" ")} ${base(e)}`;
}

export function castSignTypedData(file: string, signer: string): string {
  return `cast wallet sign --data --from-file ${word(file)} ${signer}`;
}

export function castCall(to: Address, signature: string, args: string[], rpcUrl: string): string {
  return `cast call ${checksum(to)} ${word(signature)} ${args.map(word).join(" ")} --rpc-url ${word(rpcUrl)}`;
}

export const QUSDC_ADDRESS: Address = QUSDC;

/** `--cast-signer "<flags>"` wins; `--account NAME` is shorthand for `--account NAME`; default is the placeholder. */
export function signerFlags(opts: { castSigner?: string | undefined; account?: string | undefined }): string {
  if (opts.castSigner !== undefined && opts.account !== undefined) throw new UsageError("use either --cast-signer or --account, not both");
  if (opts.castSigner !== undefined) {
    if (opts.castSigner.trim() === "") throw new UsageError("--cast-signer is empty");
    return opts.castSigner.trim();
  }
  if (opts.account !== undefined) {
    if (!/^[A-Za-z0-9_.-]+$/.test(opts.account)) throw new UsageError("--account must be a keystore name such as qie-treasury");
    return `--account ${opts.account}`;
  }
  return DEFAULT_SIGNER_FLAGS;
}

export function printedRpc(rpc: string[] | undefined): string {
  return rpc && rpc.length > 0 ? (rpc[0] as string) : RPC_URLS[0];
}
