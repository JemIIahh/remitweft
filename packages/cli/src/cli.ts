import { CliError, UsageError, VERSION, type Ctx, type Deps } from "./context.js";
import { LOCAL_FIXTURE_BANNER } from "./guard.js";
import { resolveLedgerFile } from "./workspace.js";
import { clean, cleanOutput } from "./shell.js";
import { init, INIT_USAGE } from "./commands/init.js";
import { importCmd, IMPORT_USAGE } from "./commands/import.js";
import { pay, PAY_USAGE } from "./commands/pay.js";
import { event, EVENT_USAGE } from "./commands/event.js";
import { status, STATUS_USAGE } from "./commands/status.js";
import { allocate, ALLOCATE_USAGE } from "./commands/allocate.js";
import { report, REPORT_USAGE } from "./commands/report.js";
import { payer, PAYER_USAGE } from "./commands/payer.js";

export const HELP = `remitweft ${VERSION}: reconcile pain.001 payment instructions against QUSDC transfers on QIE mainnet.
It never sends a transaction and never holds a key: every command that spends funds or writes to a chain is
PRINTED (a \`cast ...\` line) for you to run with your own signer.

Usage: remitweft <command> [options]

Commands:
  init       create the ledger workspace (owner, payers, signers, ReportAnchor address)
  payer      bind the paying wallet(s) to this ledger on the ReportAnchor (permanent), and check the bindings
  import     import a pain.001.001.09 file (--source sample|uploaded)
  pay        print the calldata + \`cast send\` for paying an invoice (with its on-chain reference)
  event add  read a QUSDC transfer from QIE by tx hash and record it
  status     invoices, transfers, totals, issues
  allocate   request / add / remove a signed allocation (a signer decides which invoice a plain transfer settles)
  report     build the report and print the anchor command

Every command takes --ledger-file <path> (default ./remitweft.ledger.json), --json and --help.
A local rehearsal workspace (init --mode local-fixture) is only used when EVERY command says --local-fixture, and only
against a node on this machine (--rpc http://127.0.0.1:<port>): the mode written in the file is never trusted by itself.
Run \`remitweft <command> --help\` for details.`;

const USAGES: Record<string, string> = {
  init: INIT_USAGE,
  payer: PAYER_USAGE,
  import: IMPORT_USAGE,
  pay: PAY_USAGE,
  event: EVENT_USAGE,
  status: STATUS_USAGE,
  allocate: ALLOCATE_USAGE,
  report: REPORT_USAGE,
};

type Command = (args: string[], ctx: Ctx) => Promise<number>;
const COMMANDS: Record<string, Command> = { init, payer, import: importCmd, pay, event, status, allocate, report };

/** Run one command line (argv WITHOUT the node and script entries). Returns the process exit code. */
export async function run(argv: string[], deps: Deps): Promise<number> {
  const [name, ...rest] = argv;
  // last line of defence: whatever reaches a terminal has its control / bidi / zero-width characters shown as \uXXXX escapes
  const out = (s: string) => deps.stdout(cleanOutput(s));
  const err = (s: string) => deps.stderr(cleanOutput(s));
  if (name === undefined || name === "help" || name === "--help" || name === "-h") {
    const topic = name === "help" ? rest[0] : undefined;
    out((topic && USAGES[topic] ? USAGES[topic] : HELP) + "\n");
    return name === undefined ? 2 : 0;
  }
  if (name === "--version" || name === "-V" || name === "version") {
    out(VERSION + "\n");
    return 0;
  }
  const command = COMMANDS[name];
  if (!command) {
    err(`error: unknown command "${clean(name)}". Run \`remitweft --help\`.\n`);
    return 2;
  }

  // --json and --ledger-file are read here only to build the Ctx; each command re-parses its full option list
  const json = rest.includes("--json");
  // only the flag itself, and only before a bare `--` (after it everything is a positional argument)
  const dd = rest.indexOf("--");
  const localFixture = (dd < 0 ? rest : rest.slice(0, dd)).includes("--local-fixture");
  const lf = (() => {
    const i = rest.indexOf("--ledger-file");
    if (i >= 0) return rest[i + 1];
    const eq = rest.find((a) => a.startsWith("--ledger-file="));
    return eq ? eq.slice("--ledger-file=".length) : undefined;
  })();
  let bannered = false;
  const ctx: Ctx = {
    deps,
    ledgerFile: resolveLedgerFile(deps.cwd, lf),
    json,
    localFixture,
    say: (line = "") => {
      if (json) return;
      // the first line of every rehearsal command's output; a refusal says nothing on stdout, so it has none
      if (localFixture && !bannered) {
        bannered = true;
        out(LOCAL_FIXTURE_BANNER + "\n");
      }
      out(line + "\n");
    },
    // every machine-readable document of a rehearsal carries the banner too
    emit: (value) => out(JSON.stringify(localFixture && typeof value === "object" && value !== null && !Array.isArray(value) ? { ...value, localFixture: true, banner: LOCAL_FIXTURE_BANNER } : value, null, 2) + "\n"),
  };
  try {
    return await command(rest, ctx);
  } catch (e) {
    if (e instanceof CliError) {
      if (json) ctx.emit({ ok: false, error: { code: e.code, message: e.message } });
      else err(`error: ${e.message}\n`);
      return e.exitCode;
    }
    const msg = e instanceof Error ? e.message : String(e);
    if (json) ctx.emit({ ok: false, error: { code: "internal", message: msg } });
    else err(`error: unexpected failure: ${msg}\n`);
    return 70;
  }
}

export { UsageError };
