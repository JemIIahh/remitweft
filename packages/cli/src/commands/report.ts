import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { hashReport, serializeReport, summarize, toReport, type Hex32 } from "@remitweft/core";
import { ChainError } from "@remitweft/chain";
import { CAST_OPTIONS, listOption, parse } from "../args.js";
import { castCall, castSendCall, printedRpc, signerFlags } from "../castcmd.js";
import { notConfirmed, recheckEvents } from "../chaincheck.js";
import { CliError, UsageError, type Ctx } from "../context.js";
import { explainChainFailure } from "../explain.js";
import { checksum, plural } from "../format.js";
import { clean, pathArg, rpcArg } from "../shell.js";
import { allBoundHere, bindingProblems, readPayerBindings } from "../payers.js";
import { invoiceLabels } from "../resolve.js";
import { hint, loadSound, registryLabel, registryNote } from "../guard.js";
import { ZERO_HASH, writeTextAtomic } from "../workspace.js";

export const REPORT_USAGE = `remitweft report build [--out report.json] [--rpc <url>...] [--seq <n> --prev <hash>] [--nonce <hex32>] [--force] [--allow-unbound]
                      [--account <keystore> | --cast-signer "<cast flags>"] [--legacy]

Builds the disclosed report from the ledger and prints its hash and the \`cast send\` that anchors it. It never sends.
seq and the previous hash are read from the ReportAnchor contract (latestSeq + 1, and the hash anchored at
latestSeq); if the chain cannot be read the command refuses unless you pass --seq (and --prev when seq > 1) yourself.
report.json holds exactly the bytes whose keccak256 is the hash (canonical JSON, no trailing newline).
It refuses on a workspace that fails the engine's consistency rules (an edited or damaged file), and unless EVERY transfer
the ledger cites has just been re-read from QIE by transaction hash and matches the workspace field by field: the
workspace is a cache, the chain is the fact. The printed \`cast send\` carries \`--from <ledger owner>\`.
It refuses unless every payer wallet has bound itself to this ledger on the ReportAnchor (\`remitweft payer bind\`):
the verifier rejects a report with an unbound payer (payer_not_bound). --allow-unbound builds it anyway, with a loud
warning (for a rehearsal you will not anchor).`;

const HEX32 = /^0x[0-9a-fA-F]{64}$/;

export async function report(args: string[], ctx: Ctx): Promise<number> {
  const sub = args[0];
  if (sub === undefined || sub === "--help" || sub === "help") {
    ctx.say(REPORT_USAGE);
    return sub === undefined ? 2 : 0;
  }
  if (sub !== "build") throw new UsageError(`unknown report command "${sub}" (try: report build)`);
  const { values } = parse(
    args.slice(1),
    { ...CAST_OPTIONS, out: { type: "string" }, seq: { type: "string" }, prev: { type: "string" }, nonce: { type: "string" }, force: { type: "boolean" }, "allow-unbound": { type: "boolean" } },
    { min: 0, max: 0, names: "" },
  );
  if (values.help) {
    ctx.say(REPORT_USAGE);
    return 0;
  }

  // 1. nothing that fails the engine's own report rules (or names another registry than the one pinned) may be anchored
  const { state, cfg } = await loadSound(ctx, "report build", listOption(values.rpc));

  // 2. the workspace is a cache: every transfer the report would cite is re-read from the chain, field by field
  const rpcs = listOption(values.rpc);
  const reader = ctx.deps.makeReader(rpcs.length > 0 ? rpcs : undefined);
  const eventChecks = await recheckEvents(reader, state);
  const unconfirmed = notConfirmed(eventChecks);
  if (unconfirmed.length > 0) {
    throw new CliError(
      `the chain does not confirm every transfer this ledger cites, so no report was written and no anchor command was printed:\n${unconfirmed.map((c) => `  - ${c.message}`).join("\n")}\n` +
        (unconfirmed.every((c) => c.state === "unreadable")
          ? "The RPCs could not be read; nothing is proven either way. Try again, or give another --rpc."
          : "A transfer the chain does not show, or shows differently, cannot be part of an anchored report. The workspace was edited, or the chain changed (a reorg?): investigate before continuing."),
      { code: "events_not_confirmed" },
    );
  }

  // 3. every payer wallet must have bound itself to this ledger on the contract, or the verifier will reject the report
  const bindings = await readPayerBindings(reader, cfg);
  const unboundWarnings = allBoundHere(bindings) ? [] : bindingProblems(bindings);
  if (unboundWarnings.length > 0 && values["allow-unbound"] !== true) {
    throw new CliError(
      `the verifier will reject this report: payer_not_bound. Nothing was written.\n${unboundWarnings.map((w) => `  - ${w}`).join("\n")}\nBind each payer (${hint(ctx, "remitweft payer bind")}), wait for 2 confirmations, and build again. To build it anyway pass --allow-unbound.`,
      { code: "payer_not_bound" },
    );
  }

  // 4. where in the anchor chain does this report go?
  let seq: number;
  let prev: Hex32 | null;
  let seqSource: string;
  if (values.seq !== undefined || values.prev !== undefined) {
    if (values.seq === undefined) throw new UsageError("--prev needs --seq");
    if (!/^[1-9]\d{0,14}$/.test(values.seq)) throw new UsageError("--seq must be a positive integer");
    seq = Number(values.seq);
    if (seq === 1) {
      if (values.prev !== undefined) throw new UsageError("--prev must not be given for seq 1 (the first report has no predecessor)");
      prev = null;
    } else {
      if (values.prev === undefined) throw new UsageError(`--prev is required when --seq is ${seq}: the hash anchored at seq ${seq - 1}`);
      if (!HEX32.test(values.prev)) throw new UsageError("--prev must be a 32-byte hex hash");
      prev = (values.prev as string).toLowerCase() as Hex32;
    }
    seqSource = "given on the command line (NOT checked against the chain)";
  } else {
    try {
      const head = await reader.readLatestSeq(cfg.verifier, cfg.ledger.id);
      if (!head.hasCode) {
        throw new CliError(`there is no contract at ${checksum(cfg.verifier)} on this chain (at block ${head.atBlock}). Deploy ReportAnchor first, or check the --verifier given to \`init\`.`, { code: "no_contract" });
      }
      seq = head.latestSeq + 1;
      if (head.latestSeq === 0) prev = null;
      else {
        const last = await reader.readAnchor(cfg.verifier, cfg.ledger.id, head.latestSeq);
        if (last.hash === null) throw new CliError(`the contract reports latestSeq ${head.latestSeq} but no hash at that sequence number; refusing to guess.`, { code: "bad_anchor_response" });
        prev = last.hash;
      }
      seqSource = `read from the contract at block ${head.atBlock} (${head.sources} ${head.sources === 1 ? "RPC" : "RPCs, which agree"}): latestSeq ${head.latestSeq}`;
    } catch (e) {
      if (e instanceof ChainError) {
        throw new CliError(`cannot read the anchor chain: ${explainChainFailure(e.code, e.detail)} [${e.code}]\nTry again, or pass --seq (and --prev when seq > 1) yourself; then YOU vouch for them.`, { code: e.code });
      }
      throw e;
    }
  }

  // 5. build, hash, write
  const nonce = ((values.nonce as string | undefined) ?? ctx.deps.randomHex32()).toLowerCase() as Hex32;
  if (!HEX32.test(nonce)) throw new UsageError("--nonce must be 32 bytes of hex");
  const built = toReport(state, { seq, prevReportHash: prev, nonce, createdAt: ctx.deps.now().toISOString() });
  const hash = hashReport(built);
  const text = serializeReport(built);
  const out = (values.out as string | undefined) ?? "report.json";
  const outPath = resolve(ctx.deps.cwd, out);
  if (existsSync(outPath) && !values.force) {
    throw new CliError(`${clean(out)} already exists. Use another --out, or --force to overwrite it (do not overwrite a report you have already disclosed or anchored).`, { code: "exists" });
  }
  // build (and so validate) every printed command BEFORE anything is written
  const env = { rpcUrl: printedRpc(listOption(values.rpc)), from: cfg.ledger.owner, signer: signerFlags({ castSigner: values["cast-signer"], account: values.account }), legacy: values.legacy === true };
  const anchorCmd = castSendCall(cfg.verifier, "anchor(bytes32,bytes32,uint64)", [cfg.ledger.salt, hash, String(seq)], env);
  const readBack = castCall(cfg.verifier, "anchorOf(bytes32,uint64)(bytes32)", [cfg.ledger.id, String(seq)], env.rpcUrl);
  // while this build pins no ReportAnchor (or the workspace names another one, a rehearsal) the verifier must be told which
  // registry to trust; once the workspace names the pinned one it is not told, and a good report can exit 0
  const pin = ctx.deps.reportAnchor;
  const needsAnchor = cfg.mode === "mainnet" && (pin === null || cfg.verifier.toLowerCase() !== pin.toLowerCase());
  const verifyArgs = [pathArg(out)];
  if (cfg.mode === "local-fixture") verifyArgs.push("--fixture", "chain.json");
  else for (const url of rpcs) verifyArgs.push("--rpc", rpcArg(url));
  if (needsAnchor) verifyArgs.push("--anchor", checksum(cfg.verifier));
  const verifyCmd = `pnpm verify ${verifyArgs.join(" ")}`;
  writeTextAtomic(outPath, text);

  const view = summarize(state);
  const labels = invoiceLabels(state);
  const statuses = view.invoices.map((i) => `${labels.get(i.invoiceKey)} ${i.status}`);

  if (ctx.json) {
    ctx.emit({
      ok: true, file: outPath, hash, seq, prevReportHash: prev, nonce, mode: cfg.mode, ledgerId: cfg.ledger.id, salt: cfg.ledger.salt, verifier: cfg.verifier, owner: cfg.ledger.owner,
      seqSource, verifierPinned: registryNote(ctx, cfg).pinned, verifierNote: registryNote(ctx, cfg).text, eventsReRead: eventChecks.length, from: cfg.ledger.owner, payerBindings: bindings, payerWarnings: unboundWarnings, invoices: statuses, anchorCommand: anchorCmd, readBackCommand: readBack, verifyCommand: verifyCmd,
    });
    return 0;
  }
  ctx.say(`Report built: ${clean(out)}   (mode ${cfg.mode})`);
  ctx.say(`  hash      ${hash}   (keccak256 of the file's exact bytes)`);
  ctx.say(`  seq       ${seq}   ${seqSource}`);
  ctx.say(`  prev      ${prev ?? "none (first report in this ledger)"}`);
  ctx.say(`  registry  ${registryLabel(ctx, cfg)}`);
  ctx.say(`  chain     ${eventChecks.length === 0 ? "no transfers are cited" : `${plural(eventChecks.length, "cited transfer")} re-read from QIE by transaction hash just now; every field matches the workspace`}`);
  ctx.say(`  contents  ${plural(view.invoices.length, "invoice")}, ${plural(view.events.length, "transfer")}, ${plural(built.allocations.length, "signed allocation")}, ${plural(built.references.length, "chain reference")}`);
  ctx.say(`  invoices  ${statuses.join(", ") || "none"}`);
  if (unboundWarnings.length > 0) {
    ctx.say("WARNING (--allow-unbound): the verifier will reject this report: payer_not_bound.");
    for (const w of unboundWarnings) ctx.say(`  - ${w}`);
  }
  ctx.say(`Anchor it FROM the ledger owner ${checksum(cfg.ledger.owner)} (the ledger id is derived from the sender, so any other account writes to a different ledger). The command carries --from ${checksum(cfg.ledger.owner)}, so cast refuses any other wallet. This spends gas:`);
  ctx.say(`  ${anchorCmd}`);
  ctx.say(`After 2 confirmations, read it back (must print ${hash}):`);
  ctx.say(`  ${readBack}`);
  ctx.say(`Then verify: ${verifyCmd}`);
  if (cfg.mode === "local-fixture") ctx.say("  Save the matching recorded chain file as chain.json before verification.");
  if (needsAnchor) {
    ctx.say(`  (the registry is not pinned in this build, so --anchor names the one you trust; a good report then exits 3, "registry supplied by you, not pinned". Exit 0 comes once REPORT_ANCHOR is pinned.)`);
  }
  return 0;
}
