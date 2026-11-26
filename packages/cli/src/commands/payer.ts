import { type Address } from "@remitweft/core";
import { CAST_OPTIONS, listOption, parse } from "../args.js";
import { castCall, castSendCall, printedRpc, signerFlags } from "../castcmd.js";
import { CliError, UsageError, type Ctx } from "../context.js";
import { checksum } from "../format.js";
import { allBoundHere, bindingLabel, contractWalletNote, readPayerBindings } from "../payers.js";
import { hint, loadSound, registryLabel, registryNote } from "../guard.js";

export const PAYER_USAGE = `remitweft payer bind   [--payer <addr>] [--rpc <url>] [--account <keystore> | --cast-signer "<cast flags>"] [--legacy]
remitweft payer status [--rpc <url>...]

A wallet counts as a payer of this ledger only if THE WALLET ITSELF binds itself to it on the ReportAnchor
contract, with bindPayer(ledgerId). The verifier rejects a report whose payers are not bound (payer_not_bound).
  bind    prints the exact \`cast send\` for each payer of the ledger (or just --payer). It never sends anything.
          The binding is PERMANENT and exclusive: one wallet belongs to exactly one ledger, forever, and only that
          wallet can make the call. Each printed command carries \`--from <that payer>\`, so cast refuses to send it
          with the keystore of any other wallet (which would bind the WRONG wallet, permanently).
  status  reads the binding of every payer from the chain: bound to this ledger / bound to another ledger / not bound.
          Exit code 0 only when every payer is bound to this ledger.`;

export async function payer(args: string[], ctx: Ctx): Promise<number> {
  const sub = args[0];
  if (sub === undefined || sub === "--help" || sub === "help") {
    ctx.say(PAYER_USAGE);
    return sub === undefined ? 2 : 0;
  }
  if (sub === "bind") return bind(args.slice(1), ctx);
  if (sub === "status") return statusCmd(args.slice(1), ctx);
  throw new UsageError(`unknown payer command "${sub}" (try: payer bind, payer status)`);
}

async function bind(args: string[], ctx: Ctx): Promise<number> {
  const { values } = parse(args, { ...CAST_OPTIONS, payer: { type: "string" } }, { min: 0, max: 0, names: "" });
  if (values.help) {
    ctx.say(PAYER_USAGE);
    return 0;
  }
  const { cfg } = await loadSound(ctx, "payer bind", listOption(values.rpc));
  let payers: Address[] = cfg.ledger.payers;
  if (values.payer !== undefined) {
    const want = (values.payer as string).toLowerCase();
    const hit = payers.find((p) => p.toLowerCase() === want);
    if (!hit) throw new CliError(`${values.payer} is not a payer of this ledger. Its payers: ${payers.map(checksum).join(", ")}.`, { code: "unknown_payer" });
    payers = [hit];
  }
  const env = { rpcUrl: printedRpc(listOption(values.rpc)), signer: signerFlags({ castSigner: values["cast-signer"], account: values.account }), legacy: values.legacy === true };
  const commands = payers.map((p) => ({ payer: p, from: p, castCommand: castSendCall(cfg.verifier, "bindPayer(bytes32)", [cfg.ledger.id], { ...env, from: p }) }));
  const checks = payers.map((p) => castCall(cfg.verifier, "ledgerOfPayer(address)(bytes32)", [p], env.rpcUrl));

  if (ctx.json) {
    ctx.emit({ ok: true, ledgerId: cfg.ledger.id, verifier: cfg.verifier, verifierPinned: registryNote(ctx, cfg).pinned, verifierNote: registryNote(ctx, cfg).text, permanent: true, commands, readBackCommands: checks });
    return 0;
  }
  ctx.say(`Bind ${payers.length === 1 ? "this payer" : `these ${payers.length} payers`} to ledger ${cfg.ledger.id} on the ReportAnchor ${registryLabel(ctx, cfg)}.`);
  ctx.say("PERMANENT: once a wallet is bound it can never belong to any other ledger and the binding cannot be undone. Only the wallet itself can make this call.");
  for (const c of commands) {
    ctx.say();
    ctx.say(`Send it FROM ${checksum(c.payer)} (use that wallet's keystore; the command carries --from ${checksum(c.payer)}, so cast refuses any other wallet). This spends gas, no QUSDC:`);
    ctx.say(`  ${c.castCommand}`);
  }
  ctx.say();
  ctx.say(`When it has 2 confirmations, check: ${hint(ctx, "remitweft payer status")}`);
  ctx.say(`Or read it yourself (must print ${cfg.ledger.id}):`);
  for (const c of checks) ctx.say(`  ${c}`);
  return 0;
}

async function statusCmd(args: string[], ctx: Ctx): Promise<number> {
  const { values } = parse(args, { rpc: { type: "string", multiple: true } }, { min: 0, max: 0, names: "" });
  if (values.help) {
    ctx.say(PAYER_USAGE);
    return 0;
  }
  const rpcs = listOption(values.rpc);
  const { cfg } = await loadSound(ctx, "payer status", rpcs);
  const reader = ctx.deps.makeReader(rpcs.length > 0 ? rpcs : undefined);
  const bindings = await readPayerBindings(reader, cfg);
  const ok = allBoundHere(bindings);

  if (ctx.json) {
    ctx.emit({ ok, ledgerId: cfg.ledger.id, verifier: cfg.verifier, verifierPinned: registryNote(ctx, cfg).pinned, verifierNote: registryNote(ctx, cfg).text, payers: bindings.map((b) => (b.contractWallet === true ? { ...b, contractNote: contractWalletNote(b.payer) } : b)) });
    return ok ? 0 : 1;
  }
  ctx.say(`Payer bindings for ledger ${cfg.ledger.id} (ReportAnchor ${registryLabel(ctx, cfg)})`);
  for (const b of bindings) {
    const at = b.atBlock === undefined ? "" : `   [block ${b.atBlock}, ${b.sources} ${b.sources === 1 ? "RPC" : "RPCs, which agree"}]`;
    ctx.say(`  ${checksum(b.payer)}  ${bindingLabel(b)}${at}`);
    if (b.state !== "bound_here") ctx.say(`      ${b.message}`);
    if (b.contractWallet === true) ctx.say(`      ${contractWalletNote(b.payer)}`);
  }
  ctx.say(ok ? "Every payer is bound to this ledger." : "Not every payer is bound to this ledger: the verifier will reject a report built now (payer_not_bound).");
  return ok ? 0 : 1;
}
