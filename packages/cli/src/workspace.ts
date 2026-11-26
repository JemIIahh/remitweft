import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { clean } from "./shell.js";
import {
  ReportFormatError, createLedger, fromReport, parseReport, toReport,
  type Hex32, type LedgerState, type Report,
} from "@remitweft/core";
import { CliError } from "./context.js";

/**
 * The ledger workspace is one JSON file holding a DRAFT `remitweft.report/v1` (the engine's own format, produced
 * by `toReport` and read by `fromReport`; there is no second format). The draft's seq, nonce and createdAt are
 * fixed placeholders so that re-running a command that changes nothing leaves the file byte-identical;
 * `report build` is what sets the real ones.
 */
export const WORKSPACE_SCHEMA = "remitweft.workspace/v1" as const;
export const DEFAULT_LEDGER_FILE = "remitweft.ledger.json";

const NOTE =
  "Draft working copy. report.seq/prevReportHash/nonce/createdAt are placeholders; run `remitweft report build` to produce the report that gets anchored.";

export const ZERO_HASH = ("0x" + "00".repeat(32)) as Hex32;
const DRAFT_META = { seq: 1, prevReportHash: null, nonce: ZERO_HASH, createdAt: "1970-01-01T00:00:00.000Z" } as const;

export interface WorkspaceFile {
  schema: typeof WORKSPACE_SCHEMA;
  note: string;
  report: Report;
}

export function resolveLedgerFile(cwd: string, flag: string | undefined): string {
  return resolve(cwd, flag ?? DEFAULT_LEDGER_FILE);
}

export function workspaceExists(path: string): boolean {
  return existsSync(path);
}

export function serializeWorkspace(state: LedgerState): string {
  const file: WorkspaceFile = { schema: WORKSPACE_SCHEMA, note: NOTE, report: toReport(state, DRAFT_META) };
  return JSON.stringify(file, null, 2) + "\n";
}

export function readWorkspace(path: string): LedgerState {
  if (!existsSync(path)) {
    throw new CliError(`no ledger workspace at ${clean(path)}. Create one with \`remitweft init\` (or point --ledger-file at it).`, { code: "no_workspace" });
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new CliError(`${clean(path)} is not valid JSON, so it is not a RemitWeft workspace.`, { code: "bad_workspace" });
  }
  if (typeof raw !== "object" || raw === null || (raw as WorkspaceFile).schema !== WORKSPACE_SCHEMA) {
    throw new CliError(`${clean(path)} is not a RemitWeft workspace (expected schema "${WORKSPACE_SCHEMA}"). A finished report.json cannot be used as a workspace.`, { code: "bad_workspace" });
  }
  try {
    const report = parseReport(JSON.stringify((raw as WorkspaceFile).report));
    const state = fromReport(report);
    createLedger(state.cfg); // ledger.id must equal keccak256(owner, salt)
    return state;
  } catch (e) {
    // the engine refuses a malformed or non-canonical report by throwing (LedgerInputError "report_invalid", ReportFormatError):
    // always a plain one-line message with the engine's code, never a stack trace, and with the file's own text neutralised
    const why = e instanceof Error ? e.message : String(e);
    const code = (e as { code?: unknown }).code;
    throw new CliError(`${clean(path)} is damaged: ${clean(why)}${typeof code === "string" ? ` [${clean(code)}]` : ""}`, { code: "bad_workspace" });
  }
}

/** Atomic write (temp file + rename). Returns false, writing nothing, when the content would be identical. */
export function writeWorkspace(path: string, state: LedgerState): boolean {
  const text = serializeWorkspace(state);
  if (existsSync(path) && readFileSync(path, "utf8") === text) return false;
  writeTextAtomic(path, text);
  return true;
}

export function writeTextAtomic(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text, { encoding: "utf8", mode: 0o644 });
  renameSync(tmp, path);
}
