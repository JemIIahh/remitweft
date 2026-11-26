/**
 * remitweft-verify command line (Node). `runCli` takes its I/O as arguments so tests can drive it in-process;
 * `cli.ts` is the thin entry point the bundle starts from.
 *
 * Exit codes: 0 valid, 1 invalid, 2 undetermined / usage error / unreadable input.
 */
import { readFile, stat } from "node:fs/promises";
import { createChainReader, fixtureReader, parseChainFixture, type ChainReader } from "@remitweft/chain";
import { REPORT_ANCHOR, type Address } from "@remitweft/core";
import { ReportJsonError, peekReportMode } from "./json.js";
import { ANSI_PALETTE, PLAIN_PALETTE, renderHuman } from "./render.js";
import { MESSAGE_MAX, safeJson, sanitize } from "./sanitize.js";
import { verifyReportText } from "./verify.js";

/** injected at build time (scripts/build.mjs, vitest.config.ts) from package.json; the bundle carries no other package metadata */
declare const __VERSION__: string | undefined;
const VERSION = typeof __VERSION__ === "string" ? __VERSION__ : "0.0.0-dev";

export const EXIT = { valid: 0, invalid: 1, undetermined: 2, usage: 2 } as const;

const USAGE = `Usage: remitweft-verify <report.json> [options]

Checks a RemitWeft reconciliation report against QIE mainnet (chain 1990).
Read-only: no wallet, no key, no gas.

Options:
  --rpc <url>        QIE JSON-RPC endpoint to use instead of the two pinned ones (repeatable; mainnet reports only)
  --anchor <address> the ReportAnchor registry you trust, instead of the one pinned in this build. A mainnet report is
                     only ever checked against that contract, never against the address the report itself names
                     (for a local-fixture report it additionally demands that the fixture's registry is this one)
  --fixture <file>   chain fixture to read from (local-fixture reports only; required for them)
  --json             print the full result as JSON
  --no-color         plain output
  -h, --help         show this help
  -v, --version      show the version

Exit codes: 0 valid, 1 invalid, 2 undetermined / usage error / unreadable input.
`;

export interface CliIo {
  stdout: (text: string) => Promise<void> | void;
  stderr: (text: string) => Promise<void> | void;
  env: Record<string, string | undefined>;
  stdoutIsTTY: boolean;
  /** injectable for tests; default: the pinned RPCs (or --rpc) */
  makeLiveReader?: (rpcUrls: string[]) => ChainReader;
}

interface Args {
  file?: string;
  rpc: string[];
  anchor?: string;
  fixture?: string;
  json: boolean;
  noColor: boolean;
  help: boolean;
  version: boolean;
}

class UsageError extends Error {}
/** a usage error whose message is printed exactly as written, without the program-name prefix */
class BareUsageError extends UsageError {}

/** the sentence a build without a pinned registry prints; kept verbatim (docs/SPEC.md section 1) */
export const NO_PINNED_ANCHOR = "This build pins no ReportAnchor address yet. Pass --anchor <address> to name the registry you trust.";

function parseArgs(argv: string[]): Args {
  const a: Args = { rpc: [], json: false, noColor: false, help: false, version: false };
  const value = (flag: string, i: number, inline: string | undefined): [string, number] => {
    if (inline !== undefined) return [inline, i];
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) throw new UsageError(`${flag} needs a value`);
    return [next, i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i] as string;
    const eq = raw.startsWith("--") ? raw.indexOf("=") : -1;
    const flag = eq > 0 ? raw.slice(0, eq) : raw;
    const inline = eq > 0 ? raw.slice(eq + 1) : undefined;
    switch (flag) {
      case "--rpc": {
        const [v, j] = value(flag, i, inline);
        i = j;
        if (!/^https?:\/\/\S+$/i.test(v)) throw new UsageError(`--rpc needs an http(s) URL, got "${v}"`);
        a.rpc.push(v);
        break;
      }
      case "--anchor": {
        const [v, j] = value(flag, i, inline);
        i = j;
        if (!/^0x[0-9a-fA-F]{40}$/.test(v)) throw new UsageError(`--anchor needs a 20-byte 0x address (40 hex digits), got "${v}"`);
        a.anchor = v.toLowerCase();
        break;
      }
      case "--fixture": {
        const [v, j] = value(flag, i, inline);
        i = j;
        a.fixture = v;
        break;
      }
      case "--json": a.json = true; break;
      case "--no-color": a.noColor = true; break;
      case "-h": case "--help": a.help = true; break;
      case "-v": case "--version": a.version = true; break;
      default:
        if (raw.startsWith("-") && raw !== "-") throw new UsageError(`unknown option ${raw}`);
        if (a.file !== undefined) throw new UsageError(`only one report file can be verified at a time (got "${a.file}" and "${raw}")`);
        a.file = raw;
    }
  }
  return a;
}

const MAX_FILE_BYTES = 32 * 1024 * 1024;

async function readText(path: string, what: string): Promise<string> {
  try {
    const s = await stat(path);
    if (!s.isFile()) throw new UsageError(`${what} "${path}" is not a file`);
    if (s.size > MAX_FILE_BYTES) throw new UsageError(`${what} "${path}" is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB`);
    return await readFile(path, "utf8");
  } catch (e) {
    if (e instanceof UsageError) throw e;
    const code = (e as NodeJS.ErrnoException).code;
    const why = code === "ENOENT" ? "no such file" : code === "EACCES" ? "permission denied" : code === "EISDIR" ? "is a directory" : (e as Error).message;
    throw new UsageError(`cannot read ${what} "${path}": ${why}`);
  }
}

/** a reader for reports that never get as far as reading the chain (not well-formed): any use is a bug and is reported as such */
const unusedReader: ChainReader = (() => {
  const unused = () => Promise.reject(new Error("no chain reader is configured for a report without a valid mode"));
  return { kind: "fixture", trustedAnchor: null, chainId: unused, headBlock: unused, readTransferEvent: unused, readAnchor: unused, readLatestSeq: unused, readPayerLedger: unused } as ChainReader;
})();

export async function runCli(argv: string[], io: CliIo): Promise<number> {
  // a file name, a JSON error or an RPC message can carry anything: nothing reaches the terminal unsanitized
  const err = async (msg: string, bare = false) => void (await io.stderr(`${bare ? "" : "remitweft-verify: "}${sanitize(msg, MESSAGE_MAX).text}\n`));
  try {
    const args = parseArgs(argv);
    if (args.help) {
      await io.stdout(USAGE);
      return EXIT.valid;
    }
    if (args.version) {
      await io.stdout(`${VERSION}\n`);
      return EXIT.valid;
    }
    if (args.file === undefined) throw new UsageError("no report file given. Try: remitweft-verify <report.json>");

    const text = await readText(args.file, "report file");
    let mode: unknown;
    try {
      mode = peekReportMode(text); // only to choose a reader: verification below parses the same text again, strictly
    } catch (e) {
      if (e instanceof ReportJsonError) throw new UsageError(`"${args.file}" ${e.message}`);
      throw e;
    }

    let reader: ChainReader;
    let trustedAnchor: Address | undefined;
    let trustSource: "pinned" | "user-supplied" | undefined;
    if (mode === "mainnet") {
      if (args.fixture !== undefined) {
        throw new UsageError("refusing --fixture: a mainnet report is only ever checked against live QIE RPC, never against a recorded file");
      }
      // the registry named inside the report is attacker-controlled: only this address is ever believed
      const anchor = args.anchor ?? REPORT_ANCHOR;
      if (anchor === null) throw new BareUsageError(NO_PINNED_ANCHOR);
      trustedAnchor = anchor.toLowerCase() as Address;
      trustSource = args.anchor !== undefined ? "user-supplied" : "pinned"; // --anchor is the person running this verifier naming it, even if it equals the pinned one
      reader = (io.makeLiveReader ?? ((urls) => createChainReader(urls.length > 0 ? { rpcUrls: urls } : {})))(args.rpc);
    } else if (mode === "local-fixture") {
      if (args.anchor !== undefined) {
        trustedAnchor = args.anchor as Address;
        trustSource = "user-supplied";
      }
      if (args.rpc.length > 0) throw new UsageError("--rpc applies to mainnet reports only; a local-fixture report is read against --fixture");
      if (args.fixture === undefined) throw new UsageError('this report is mode "local-fixture", so it needs --fixture <chain.json> (its chain facts come from that file)');
      const fx = await readText(args.fixture, "fixture file");
      let parsed: unknown;
      try {
        parsed = JSON.parse(fx);
      } catch (e) {
        throw new UsageError(`fixture "${args.fixture}" is not valid JSON: ${(e as Error).message}`);
      }
      try {
        reader = fixtureReader(parseChainFixture(parsed));
      } catch (e) {
        throw new UsageError(`fixture "${args.fixture}" is not a chain fixture: ${(e as Error).message}`);
      }
    } else {
      reader = unusedReader; // not well-formed: the schema check fails and nothing else reads the chain
    }

    const result = await verifyReportText(text, { reader, ...(trustedAnchor !== undefined ? { trustedAnchor, ...(trustSource ? { trustSource } : {}) } : {}) });
    const color = !args.noColor && io.stdoutIsTTY && !io.env.NO_COLOR && io.env.TERM !== "dumb";
    await io.stdout(args.json ? safeJson(result, 2) + "\n" : renderHuman(result, color ? ANSI_PALETTE : PLAIN_PALETTE));
    return result.verdict === "valid" ? EXIT.valid : result.verdict === "invalid" ? EXIT.invalid : EXIT.undetermined;
  } catch (e) {
    if (e instanceof UsageError) {
      await err(e.message, e instanceof BareUsageError);
      return EXIT.usage;
    }
    await err(`unexpected error: ${e instanceof Error ? e.message : String(e)}`);
    return EXIT.usage;
  }
}
