import { checkReportRules, getConfig, toReport, type Address, type LedgerConfig, type LedgerState } from "@remitweft/core";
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

/**
 * The registry a mainnet workspace must name: the ReportAnchor pinned in this build, when there is one. A workspace made
 * before the address was pinned (or edited by hand) that names another contract is a `wrong_verifier` failure. A
 * local-fixture workspace is a rehearsal against a contract of its own, so nothing is pinned for it.
 */
export function expectedVerifier(ctx: Ctx, cfg: LedgerConfig): Address | undefined {
  return cfg.mode === "mainnet" && ctx.deps.reportAnchor !== null ? ctx.deps.reportAnchor : undefined;
}

export async function checkWorkspace(ctx: Ctx, state: LedgerState): Promise<Checked> {
  const cfg = getConfig(state);
  const ev = expectedVerifier(ctx, cfg);
  const rules = await checkReportRules(toReport(state, DRAFT), ev === undefined ? {} : { expectedVerifier: ev });
  return { state, cfg, rules };
}

/** Load the workspace and run the rules; never refuses on a rule failure (the caller decides). A damaged FILE still throws. */
export async function loadChecked(ctx: Ctx): Promise<Checked> {
  return checkWorkspace(ctx, readWorkspace(ctx.ledgerFile));
}

export const formatFailures = (failures: { code: string; message: string }[]): string => failures.map((f) => `  - ${f.code}: ${clean(f.message)}`).join("\n");

/** Failures the ledger itself explains and `allocate remove` fixes (a signature that no longer fits); every other failure means the file was edited or is damaged. */
export const WITHDRAWABLE = new Set(["reference_displaced", "event_overallocated", "invoice_overallocated"]);

/**
 * Load for a command that prints something to be sent, signed or anchored: refuse on any rule failure. Nothing is printed.
 * `what` names the thing that is refused ("pay", "payer bind", ...).
 */
export async function loadSound(ctx: Ctx, what: string): Promise<Checked> {
  const c = await loadChecked(ctx);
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
  if (cfg.mode === "local-fixture") return { address: cfg.verifier, pinned: false, text: "a local rehearsal contract, not the pinned mainnet ReportAnchor" };
  if (pin === null) {
    return { address: cfg.verifier, pinned: false, text: "not pinned in this build: nothing but this workspace says it is the right contract; a verifier checks a mainnet report against it only with --anchor <address>" };
  }
  if (pin.toLowerCase() === cfg.verifier.toLowerCase()) return { address: cfg.verifier, pinned: true, text: "the ReportAnchor pinned in this build" };
  return { address: cfg.verifier, pinned: false, text: `DOES NOT MATCH the ReportAnchor pinned in this build (${checksum(pin)})` };
}

/** `0xAbc… (the ReportAnchor pinned in this build)` */
export const registryLabel = (ctx: Ctx, cfg: LedgerConfig): string => `${checksum(cfg.verifier)} (${registryNote(ctx, cfg).text})`;
