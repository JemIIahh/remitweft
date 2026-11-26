import { parseArgs } from "node:util";
import { UsageError } from "./context.js";

export type OptionSpec = Record<string, { type: "string" | "boolean"; multiple?: boolean }>;

/** Options every command accepts. */
export const COMMON: OptionSpec = {
  "ledger-file": { type: "string" },
  json: { type: "boolean" },
  help: { type: "boolean" },
  /** the OPERATOR says, on this invocation, that the workspace is a local rehearsal (see guard.ts: the file's own `mode` is never trusted for that) */
  "local-fixture": { type: "boolean" },
};

/** Options for every command that prints a `cast` command. */
export const CAST_OPTIONS: OptionSpec = {
  rpc: { type: "string", multiple: true },
  account: { type: "string" },
  "cast-signer": { type: "string" },
  legacy: { type: "boolean" },
};

export interface Parsed {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  values: Record<string, any>;
  positionals: string[];
}

export function parse(args: string[], extra: OptionSpec, positionals: { min: number; max: number; names: string }): Parsed {
  let result: ReturnType<typeof parseArgs>;
  try {
    result = parseArgs({ args, options: { ...COMMON, ...extra }, allowPositionals: true, strict: true });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const amb = /Option '(--[\w-]+)' argument is ambiguous/.exec(msg);
    throw new UsageError(
      amb
        ? `${amb[1]} needs a value, and a value that starts with a dash must be attached with "=", e.g. ${amb[1]}="--account qie-treasury"`
        : (msg.split(". To specify")[0] ?? msg).split("\n")[0] ?? msg,
    );
  }
  const pos = result.positionals;
  if (!result.values.help && (pos.length < positionals.min || pos.length > positionals.max)) {
    throw new UsageError(
      pos.length < positionals.min ? `missing argument: ${positionals.names}` : `unexpected argument "${pos[positionals.max]}" (expected: ${positionals.names || "no arguments"})`,
    );
  }
  return { values: result.values as Parsed["values"], positionals: pos };
}

/** `--payer a --payer b,c` -> [a, b, c] */
export function listOption(v: unknown): string[] {
  const arr = Array.isArray(v) ? v : typeof v === "string" ? [v] : [];
  return arr.flatMap((s: string) => s.split(",")).map((s) => s.trim()).filter((s) => s !== "");
}
