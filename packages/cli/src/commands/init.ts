import { relative } from "node:path";
import { isAddress } from "viem";
import { createLedger, ledgerIdOf, type Address, type Hex32, type ReportMode } from "@remitweft/core";
import { listOption, parse } from "../args.js";
import { CliError, UsageError, type Ctx } from "../context.js";
import { checksum } from "../format.js";
import { hint } from "../guard.js";
import { workspaceExists, writeWorkspace } from "../workspace.js";

export const INIT_USAGE = `remitweft init --owner <addr> --payer <addr>... --signer <addr>... [--verifier <ReportAnchor addr>] [--salt <hex32>] [--mode mainnet|local-fixture] [--local-fixture] [--force]

Creates the ledger workspace (default ./remitweft.ledger.json).
  --owner     the address that will anchor reports (the ledger id is keccak256(owner, salt))
  --payer     an address whose QUSDC transfers count as payments (repeat or comma-separate)
  --signer    an address allowed to sign allocations (repeat or comma-separate)
  --verifier  the deployed ReportAnchor contract (also the EIP-712 verifyingContract). Defaults to the address pinned
              in this build (REPORT_ANCHOR in @remitweft/core) once that exists; until then it is required, and a
              mainnet report naming it is checked by the verifier only with --anchor <address>
  --salt      32-byte hex; a random one is used if omitted (it is saved in the workspace)
  --mode      mainnet (default) or local-fixture (rehearsals; every output is labeled). A rehearsal also needs the
              --local-fixture flag, here and on every later command, and only works against a node on this machine
  --force     overwrite an existing workspace`;

const HEX32 = /^0x[0-9a-fA-F]{64}$/;

function addr(raw: string, what: string): Address {
  if (!isAddress(raw) || /^0x0{40}$/i.test(raw)) throw new CliError(`${what} "${raw}" is not a valid address (0x + 40 hex digits; mixed case must be a correct checksum)`, { code: "bad_address" });
  return raw.toLowerCase() as Address;
}

export async function init(args: string[], ctx: Ctx): Promise<number> {
  const { values } = parse(
    args,
    {
      owner: { type: "string" },
      payer: { type: "string", multiple: true },
      signer: { type: "string", multiple: true },
      verifier: { type: "string" },
      salt: { type: "string" },
      mode: { type: "string" },
      force: { type: "boolean" },
    },
    { min: 0, max: 0, names: "" },
  );
  if (values.help) {
    ctx.say(INIT_USAGE);
    return 0;
  }
  if (values.owner === undefined) throw new UsageError("--owner is required");
  const pinned = ctx.deps.reportAnchor;
  if (values.verifier === undefined && pinned === null) {
    throw new UsageError("--verifier is required: the ReportAnchor address is not pinned in this build yet (it is pinned in @remitweft/core once the contract is deployed). Give the address you deployed.");
  }
  const payersRaw = listOption(values.payer);
  const signersRaw = listOption(values.signer);
  if (payersRaw.length === 0) throw new UsageError("at least one --payer is required (the address(es) that send the QUSDC payments)");
  if (signersRaw.length === 0) throw new UsageError("at least one --signer is required (the address(es) allowed to sign allocations)");

  // the mode is recorded here, once; every later command must say the same (guard.ts enforceMode), and a rehearsal is
  // chosen by the operator's --local-fixture flag, so `--mode` may only repeat what the flag says
  const mode = (values.mode ?? (ctx.localFixture ? "local-fixture" : "mainnet")) as string;
  if (mode !== "mainnet" && mode !== "local-fixture") throw new UsageError(`--mode must be mainnet or local-fixture, got "${mode}"`);
  if ((mode === "local-fixture") !== ctx.localFixture) {
    throw new CliError(
      mode === "local-fixture"
        ? "--mode local-fixture needs --local-fixture too: a rehearsal workspace is only ever used when the operator says so on every command."
        : "--local-fixture was given but --mode is mainnet: a mainnet ledger is never operated as a rehearsal.",
      { code: "mode_not_allowed" },
    );
  }
  const salt = (values.salt ?? ctx.deps.randomHex32()) as string;
  if (!HEX32.test(salt)) throw new CliError(`--salt must be 32 bytes of hex (0x + 64 hex digits)`, { code: "bad_salt" });
  const owner = addr(values.owner, "--owner");
  const verifier = values.verifier === undefined ? (pinned as Address) : addr(values.verifier, "--verifier");
  if (mode === "mainnet" && pinned !== null && verifier.toLowerCase() !== pinned.toLowerCase()) {
    throw new CliError(`--verifier ${checksum(verifier)} is not the ReportAnchor pinned in this build (${checksum(pinned)}). A mainnet report naming any other contract is rejected by the verifier (wrong_verifier). Leave --verifier out to use the pinned one, or use --mode local-fixture for a rehearsal.`, { code: "verifier_not_pinned" });
  }
  const isPinned = pinned !== null && verifier.toLowerCase() === pinned.toLowerCase();
  const verifierNote = isPinned
    ? values.verifier === undefined
      ? "the ReportAnchor pinned in this build (REPORT_ANCHOR)"
      : "matches the ReportAnchor pinned in this build"
    : mode === "local-fixture"
      ? "a local rehearsal contract, not the pinned mainnet ReportAnchor"
      : "not pinned in this build yet: a verifier will check a mainnet report against it only with --anchor <address>, until REPORT_ANCHOR is set in @remitweft/core";
  const payers = payersRaw.map((p) => addr(p, "--payer"));
  const signers = signersRaw.map((s) => addr(s, "--signer"));

  if (workspaceExists(ctx.ledgerFile) && !values.force) {
    throw new CliError(`${ctx.ledgerFile} already exists. Pass --force to replace it (this discards its imported data), or use --ledger-file for another one.`, { code: "exists" });
  }

  const ledgerId = ledgerIdOf(owner, salt.toLowerCase() as Hex32);
  const state = createLedger({
    ledger: { id: ledgerId, owner, salt: salt.toLowerCase() as Hex32, payers, signers },
    verifier,
    mode: mode as ReportMode,
  });
  writeWorkspace(ctx.ledgerFile, state);

  const cfg = state.cfg;
  if (ctx.json) {
    ctx.emit({ ok: true, file: ctx.ledgerFile, ledgerId: cfg.ledger.id, salt: cfg.ledger.salt, owner: cfg.ledger.owner, payers: cfg.ledger.payers, signers: cfg.ledger.signers, verifier: cfg.verifier, verifierPinned: isPinned, verifierNote, mode: cfg.mode });
    return 0;
  }
  const rel = relative(ctx.deps.cwd, ctx.ledgerFile);
  ctx.say(`Ledger created: ${rel === "" || rel.startsWith("..") ? ctx.ledgerFile : rel}`);
  ctx.say(`  ledgerId  ${cfg.ledger.id}`);
  ctx.say(`  salt      ${cfg.ledger.salt}${values.salt === undefined ? "   (random; kept in the workspace, needed to anchor)" : ""}`);
  ctx.say(`  owner     ${checksum(cfg.ledger.owner)}   (only this address can anchor reports for this ledger)`);
  ctx.say(`  payers    ${cfg.ledger.payers.map(checksum).join(", ")}`);
  ctx.say(`  signers   ${cfg.ledger.signers.map(checksum).join(", ")}`);
  ctx.say(`  verifier  ${checksum(cfg.verifier)}   (ReportAnchor, also the EIP-712 verifyingContract; ${verifierNote})`);
  ctx.say(`  mode      ${cfg.mode}`);
  ctx.say(`Next: ${hint(ctx, "remitweft import <pain001.xml> --source sample|uploaded")}`);
  ctx.say(`Then, before any payment: ${hint(ctx, "remitweft payer bind")}   (each payer wallet binds itself to this ledger on the ReportAnchor; permanent)`);
  return 0;
}
