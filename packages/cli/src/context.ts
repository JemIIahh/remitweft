import { randomBytes } from "node:crypto";
import { createChainReader, type ChainReader, type RemoteChainReader } from "@remitweft/chain";
import { REPORT_ANCHOR, type Address, type Hex32 } from "@remitweft/core";

export const VERSION = "0.1.0";

/** Anything the user can fix: printed as `error: <message>` and exit code 1 (2 for a usage mistake). */
export class CliError extends Error {
  readonly exitCode: number;
  readonly code: string;
  constructor(message: string, opts: { exitCode?: number; code?: string } = {}) {
    super(message);
    this.name = "CliError";
    this.exitCode = opts.exitCode ?? 1;
    this.code = opts.code ?? "error";
  }
}

/** Wrong command line (unknown option, missing argument). Exit code 2. */
export class UsageError extends CliError {
  constructor(message: string) {
    super(message, { exitCode: 2, code: "usage" });
    this.name = "UsageError";
  }
}

/** The chain reader the CLI needs. `fetchRaw` (live reader only) lets `event add` find the log index by itself. */
export type CliReader = ChainReader & { fetchRaw?: RemoteChainReader["fetchRaw"] };

/** Everything that touches the outside world, injectable so tests need no network, clock or randomness. */
export interface Deps {
  /** relative paths are resolved against this */
  cwd: string;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  /** `rpcUrls` undefined = the two pinned QIE mainnet RPCs */
  makeReader: (rpcUrls: string[] | undefined) => CliReader;
  now: () => Date;
  randomHex32: () => Hex32;
  /** the ReportAnchor address pinned in @remitweft/core (SPEC §1); null until the contract is deployed */
  reportAnchor: Address | null;
}

export function realDeps(): Deps {
  return {
    cwd: process.cwd(),
    stdout: (t) => void process.stdout.write(t),
    stderr: (t) => void process.stderr.write(t),
    makeReader: (rpcUrls) => createChainReader(rpcUrls && rpcUrls.length > 0 ? { rpcUrls } : {}),
    now: () => new Date(),
    randomHex32: () => ("0x" + randomBytes(32).toString("hex")) as Hex32,
    reportAnchor: REPORT_ANCHOR === null ? null : (REPORT_ANCHOR.toLowerCase() as Address),
  };
}

/** What every command receives. */
export interface Ctx {
  deps: Deps;
  /** absolute path of the ledger workspace file */
  ledgerFile: string;
  json: boolean;
  /**
   * `--local-fixture` was given on THIS invocation: the operator says the workspace is a local rehearsal. It is the only
   * thing that can switch off the registry pin, and it must agree with the mode recorded in the workspace (guard.ts).
   */
  localFixture: boolean;
  /** human output: one line per call, suppressed with --json */
  say: (line?: string) => void;
  /** machine output: the single JSON document printed with --json */
  emit: (value: unknown) => void;
}
