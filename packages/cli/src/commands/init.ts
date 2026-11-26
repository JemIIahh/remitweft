import { relative } from "node:path";
import { isAddress } from "viem";
import { createLedger, ledgerIdOf, type Address, type Hex32, type ReportMode } from "@remitweft/core";
import { listOption, parse } from "../args.js";
import { CliError, UsageError, type Ctx } from "../context.js";
import { checksum } from "../format.js";
import { workspaceExists, writeWorkspace } from "../workspace.js";

export const INIT_USAGE = `remitweft init --owner <addr> --payer <addr>... --signer <addr>... --verifier <ReportAnchor addr> [--salt <hex32>] [--mode mainnet|local-fixture] [--force]

Creates the ledger workspace (default ./remitweft.ledger.json).
  --owner     the address that will anchor reports (the ledger id is keccak256(owner, salt))
  --payer     an address whose QUSDC transfers count as payments (repeat or comma-separate)
  --signer    an address allowed to sign allocations (repeat or comma-separate)
  --verifier  the deployed ReportAnchor contract (also the EIP-712 verifyingContract)
  --salt      32-byte hex; a random one is used if omitted (it is saved in the workspace)
  --mode      mainnet (default) or local-fixture (rehearsals; every output is labeled)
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
  for (const k of ["owner", "verifier"] as const) if (values[k] === undefined) throw new UsageError(`--${k} is required`);
  const payersRaw = listOption(values.payer);
  const signersRaw = listOption(values.signer);
  if (payersRaw.length === 0) throw new UsageError("at least one --payer is required (the address(es) that send the QUSDC payments)");
  if (signersRaw.length === 0) throw new UsageError("at least one --signer is required (the address(es) allowed to sign allocations)");

  const mode = (values.mode ?? "mainnet") as string;
  if (mode !== "mainnet" && mode !== "local-fixture") throw new UsageError(`--mode must be mainnet or local-fixture, got "${mode}"`);
  const salt = (values.salt ?? ctx.deps.randomHex32()) as string;
  if (!HEX32.test(salt)) throw new CliError(`--salt must be 32 bytes of hex (0x + 64 hex digits)`, { code: "bad_salt" });
  const owner = addr(values.owner, "--owner");
  const verifier = addr(values.verifier, "--verifier");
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
    ctx.emit({ ok: true, file: ctx.ledgerFile, ledgerId: cfg.ledger.id, salt: cfg.ledger.salt, owner: cfg.ledger.owner, payers: cfg.ledger.payers, signers: cfg.ledger.signers, verifier: cfg.verifier, mode: cfg.mode });
    return 0;
  }
  const rel = relative(ctx.deps.cwd, ctx.ledgerFile);
  ctx.say(`Ledger created: ${rel === "" || rel.startsWith("..") ? ctx.ledgerFile : rel}`);
  ctx.say(`  ledgerId  ${cfg.ledger.id}`);
  ctx.say(`  salt      ${cfg.ledger.salt}${values.salt === undefined ? "   (random; kept in the workspace, needed to anchor)" : ""}`);
  ctx.say(`  owner     ${checksum(cfg.ledger.owner)}   (only this address can anchor reports for this ledger)`);
  ctx.say(`  payers    ${cfg.ledger.payers.map(checksum).join(", ")}`);
  ctx.say(`  signers   ${cfg.ledger.signers.map(checksum).join(", ")}`);
  ctx.say(`  verifier  ${checksum(cfg.verifier)}   (ReportAnchor, also the EIP-712 verifyingContract)`);
  ctx.say(`  mode      ${cfg.mode}`);
  if (cfg.mode === "local-fixture") ctx.say("LOCAL FIXTURE MODE: nothing in this ledger is mainnet evidence; reports say so and verifiers print a banner.");
  ctx.say("Next: remitweft import <pain001.xml> --source sample|uploaded");
  return 0;
}
