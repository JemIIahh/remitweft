import { RPC_URLS, checkReportRules, getConfig, toReport, type Address, type LedgerConfig, type LedgerState } from "@remitweft/core";
import { CliError, type Ctx } from "./context.js";
import { checksum } from "./format.js";
import { clean } from "./shell.js";
import { ZERO_HASH, readWorkspace } from "./workspace.js";

/**
 * ONE load step for every command that acts on the workspace's numbers or addresses.
 *
 * The workspace file is a plain JSON file anyone with write access can edit. `readWorkspace` only proves its SHAPE; this
 * adds the engine's whole `checkReportRules` (instruction hashes, signatures, references, caps, ledger id, and, for a
 * mainnet workspace, the registry the build pins). A command that would print something to be sent or signed
 * (`pay`, `payer bind`, `allocate request`, `report build`) refuses to continue on ANY failure; `status` shows the
 * failures at the top and never presents an unverified result as settled.
 */
export interface Checked {
  state: LedgerState;
  cfg: LedgerConfig;
  rules: Awaited<ReturnType<typeof checkReportRules>>;
}

/** Placeholder meta for the draft the rules are run over: the rules do not look at seq/nonce/createdAt. */
const DRAFT = { seq: 1, prevReportHash: null, nonce: ZERO_HASH, createdAt: "1970-01-01T00:00:00.000Z" } as const;

export const LOCAL_FIXTURE_BANNER =
  "LOCAL FIXTURE MODE: this ledger is a rehearsal, not mainnet evidence. It only works against a node on this machine (--rpc http://127.0.0.1:<port>), every report from it says so, a verifier prints a banner, and every remitweft command on it needs --local-fixture.";

/** `localhost`, `127.0.0.1` or `::1` (any port, any path): the only nodes a rehearsal may talk to. */
export function isLoopbackUrl(u: string): boolean {
  let url: URL;
  try {
    url = new URL(u);
  } catch {
    return false;
  }
  // the WHATWG parser has already normalised 127.1, 0x7f.1, userinfo tricks (127.0.0.1@evil.com) and upper case
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  const host = url.hostname.toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
}

/**
 * Whether this is a rehearsal is decided by the OPERATOR (`--local-fixture` on this invocation), never by the workspace
 * file: the file is the very thing that must not be trusted, and its `mode` field is part of what a forger would flip to
 * switch the registry pin off. So the two must AGREE, on every command:
 *  - the file says local-fixture but the operator did not say so: refused (`mode_not_allowed`), the mode was changed or forgotten;
 *  - the operator says so but the file records a mainnet ledger: refused (`mode_not_allowed`), a mainnet ledger is never operated as a rehearsal;
 *  - a rehearsal only ever uses a node on this machine: any RPC in use (the default QIE RPCs when none is given) that is not
 *    loopback is refused (`rpc_not_loopback`), so a rehearsal workspace never gets a printed command for a real network.
 * `rpcs` is the list of RPC URLs the command uses or prints (empty = the pinned QIE defaults), or null when it uses none.
 */
export function enforceMode(ctx: Ctx, cfg: LedgerConfig, rpcs: string[] | null): void {
  const fileSaysFixture = cfg.mode === "local-fixture";
  if (fileSaysFixture && !ctx.localFixture) {
    throw new CliError(
      "this workspace says it is a LOCAL FIXTURE rehearsal, but this command was not given --local-fixture. The mode written in the workspace file is not trusted on its own: anyone who can edit the file could flip it to switch off the check that the registry is the one pinned in this build. " +
        "If this really is a rehearsal, run the command again with --local-fixture (and --rpc http://127.0.0.1:<port>); if it is a real ledger, the file was edited: do not use it.",
      { code: "mode_not_allowed" },
    );
  }
  if (!fileSaysFixture && ctx.localFixture) {
    throw new CliError("--local-fixture was given, but this workspace is recorded as a mainnet ledger. A mainnet ledger is never operated as a rehearsal: leave --local-fixture out.", { code: "mode_not_allowed" });
  }
  if (ctx.localFixture && rpcs !== null) {
    const used = rpcs.length > 0 ? rpcs : [...RPC_URLS];
    const bad = used.filter((u) => !isLoopbackUrl(u));
    if (bad.length > 0) {
      throw new CliError(
        `--local-fixture only works against a node on this machine, but ${rpcs.length === 0 ? `no --rpc was given, so the default QIE mainnet RPC (${clean(bad[0] as string)}) would be used` : `the RPC in use is ${clean(bad[0] as string)}`}. ` +
          "Give --rpc http://127.0.0.1:<port> (or localhost, or ::1). A rehearsal workspace never gets a command for a real network.",
        { code: "rpc_not_loopback" },
      );
    }
  }
}

/**
 * Read the workspace file for a command and apply `enforceMode` and the registry pin. Every command that touches the
 * workspace goes through here. The rehearsal banner is not printed here: cli.ts prints it ahead of the first line any
 * command says (and adds it to every `--json` document), so no command can forget it and a refusal prints nothing.
 */
export function openWorkspace(ctx: Ctx, rpcs: string[] | null, opts: { pin?: boolean } = {}): LedgerState {
  const state = readWorkspace(ctx.ledgerFile);
  const cfg = getConfig(state);
  enforceMode(ctx, cfg, rpcs);
  // the registry pin, for every command (`status` opts out: it shows the mismatch among its issues instead of refusing)
  const pin = expectedVerifier(ctx);
  if (opts.pin !== false && pin !== undefined && cfg.verifier.toLowerCase() !== pin.toLowerCase()) {
    throw new CliError(
      `this workspace names the registry ${checksum(cfg.verifier)}, but this build pins ${checksum(pin)}. A report naming any other registry is rejected by the verifier (wrong_verifier), so nothing is done with it. ` +
        "If you meant to rehearse against a local node, re-create the workspace with `init --local-fixture` and use --local-fixture with --rpc http://127.0.0.1:<port> on every command; otherwise the workspace file was edited: do not use it.",
      { code: "wrong_verifier" },
    );
  }
  return state;
}

/** A printed `remitweft ...` hint, carrying `--local-fixture` when this invocation did (the pasted line must be accepted as it is). */
export const hint = (ctx: Ctx, line: string): string => (ctx.localFixture ? `${line} --local-fixture` : line);

/**
 * The registry the workspace must name: the ReportAnchor pinned in this build, whenever there is one, for EVERY workspace.
 * Only the operator's `--local-fixture` (which `enforceMode` has just checked against the file, and which confines the
 * command to a loopback node) switches it off, because a rehearsal uses a contract of its own. The workspace's own
 * `mode` field is never consulted here.
 */
export function expectedVerifier(ctx: Ctx): Address | undefined {
  return !ctx.localFixture && ctx.deps.reportAnchor !== null ? ctx.deps.reportAnchor : undefined;
}

export async function checkWorkspace(ctx: Ctx, state: LedgerState): Promise<Checked> {
  const cfg = getConfig(state);
  const ev = expectedVerifier(ctx);
  const rules = await checkReportRules(toReport(state, DRAFT), ev === undefined ? {} : { expectedVerifier: ev });
  return { state, cfg, rules };
}

/** Load the workspace and run the rules; never refuses on a rule failure (the caller decides). A damaged FILE still throws. */
export async function loadChecked(ctx: Ctx, rpcs: string[] | null, opts: { pin?: boolean } = {}): Promise<Checked> {
  return checkWorkspace(ctx, openWorkspace(ctx, rpcs, opts));
}

export const formatFailures = (failures: { code: string; message: string }[]): string => failures.map((f) => `  - ${f.code}: ${clean(f.message)}`).join("\n");

/** Failures the ledger itself explains and `allocate remove` fixes (a signature that no longer fits); every other failure means the file was edited or is damaged. */
export const WITHDRAWABLE = new Set(["reference_displaced", "event_overallocated", "invoice_overallocated"]);

/**
 * Load for a command that prints something to be sent, signed or anchored: refuse on any rule failure. Nothing is printed.
 * `what` names the thing that is refused ("pay", "payer bind", ...).
 */
export async function loadSound(ctx: Ctx, what: string, rpcs: string[] | null): Promise<Checked> {
  const c = await loadChecked(ctx, rpcs);
  if (!c.rules.ok) {
    const fixable = c.rules.failures.every((f) => WITHDRAWABLE.has(f.code));
    throw new CliError(
      `this workspace fails the engine's own consistency rules, so \`${what}\` will not print anything from it:\n${formatFailures(c.rules.failures)}\n` +
        (fixable
          ? "`remitweft status` shows each one with the `remitweft allocate remove` command that withdraws it."
          : "The workspace file was edited or is damaged: do not act on it. Re-create it from the original pain.001 file (`remitweft init`, `import`, `event add`), or restore a copy you trust. `remitweft status` shows the whole ledger with these failures at the top."),
      { code: "workspace_unsound" },
    );
  }
  return c;
}

/**
 * Where the registry address comes from, said next to the address wherever it is printed: pinned in this build, a local
 * rehearsal contract, or (mainnet, nothing pinned yet) NOT pinned, so nothing but the workspace itself says it is the right contract.
 */
export interface RegistryNote {
  address: Address;
  /** true only when the build pins an address and the workspace names exactly it */
  pinned: boolean;
  text: string;
}

export function registryNote(ctx: Ctx, cfg: LedgerConfig): RegistryNote {
  const pin = ctx.deps.reportAnchor;
  if (ctx.localFixture) return { address: cfg.verifier, pinned: false, text: "a local rehearsal contract, not the pinned mainnet ReportAnchor" };
  if (pin === null) {
    return { address: cfg.verifier, pinned: false, text: "not pinned in this build: nothing but this workspace says it is the right contract; a verifier checks a mainnet report against it only with --anchor <address>" };
  }
  if (pin.toLowerCase() === cfg.verifier.toLowerCase()) return { address: cfg.verifier, pinned: true, text: "the ReportAnchor pinned in this build" };
  return { address: cfg.verifier, pinned: false, text: `DOES NOT MATCH the ReportAnchor pinned in this build (${checksum(pin)})` };
}

/** `0xAbc… (the ReportAnchor pinned in this build)` */
export const registryLabel = (ctx: Ctx, cfg: LedgerConfig): string => `${checksum(cfg.verifier)} (${registryNote(ctx, cfg).text})`;
