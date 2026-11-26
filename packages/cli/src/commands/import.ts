import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { LedgerInputError, Pain001Error, getConfig, importBatch, parsePain001, type InstructionSource } from "@remitweft/core";
import { explainImportConflict } from "../explain.js";
import { clean } from "../shell.js";
import { parse } from "../args.js";
import { CliError, UsageError, type Ctx } from "../context.js";
import { formatQusdc } from "../amount.js";
import { openWorkspace } from "../guard.js";
import { writeWorkspace } from "../workspace.js";

export const IMPORT_USAGE = `remitweft import <pain001.xml> --source sample|uploaded

Parses a pain.001.001.09 file and adds its instructions to the ledger. Idempotent: an instruction already imported
is ignored; the same id with different content is a conflict and is NOT applied. Validation is structural only
(no official XSD). The file's source label is IMPORTED data: it is never checked against the chain.`;

export async function importCmd(args: string[], ctx: Ctx): Promise<number> {
  const { values, positionals } = parse(args, { source: { type: "string" } }, { min: 1, max: 1, names: "<pain001.xml>" });
  if (values.help) {
    ctx.say(IMPORT_USAGE);
    return 0;
  }
  const source = values.source as string | undefined;
  if (source === undefined) throw new UsageError("--source is required: say whether this file is a `sample` or an `uploaded` real file");
  if (source === "gateway") {
    throw new CliError('source "gateway" needs a real QIE gateway record id, which RemitWeft cannot obtain (the gateway API is key-gated). Use --source sample or --source uploaded.', { code: "source_invalid" });
  }
  if (source !== "sample" && source !== "uploaded") throw new UsageError(`--source must be sample or uploaded, got "${source}"`);

  const path = resolve(ctx.deps.cwd, positionals[0] as string);
  let xml: string;
  try {
    xml = readFileSync(path, "utf8");
  } catch (e) {
    throw new CliError(`cannot read ${clean(path)}: ${clean(String((e as NodeJS.ErrnoException).code ?? (e as Error).message))}`, { code: "unreadable" });
  }

  const state = openWorkspace(ctx, null);
  let parsed: ReturnType<typeof parsePain001>;
  try {
    parsed = parsePain001(xml, { ledgerId: getConfig(state).ledger.id, source: source as InstructionSource });
  } catch (e) {
    if (e instanceof Pain001Error) throw new CliError(`cannot import ${clean(positionals[0] as string)}: ${clean(e.message)} [${e.code}]`, { code: e.code });
    throw e;
  }
  let result: ReturnType<typeof importBatch>;
  try {
    result = importBatch(state, parsed.batch);
  } catch (e) {
    if (e instanceof LedgerInputError) throw new CliError(`cannot import ${clean(positionals[0] as string)}: ${clean(e.message)} [${e.code}]`, { code: e.code });
    throw e;
  }
  const changed = writeWorkspace(ctx.ledgerFile, result.state);

  const byKey = new Map(parsed.batch.instructions.map((i) => [i.invoiceKey, i]));
  const rowOf = (k: string) => {
    const i = byKey.get(k as `0x${string}`);
    return i ? `${clean(i.endToEndId)}  ${formatQusdc(i.amount)} QUSDC  ${clean(i.creditorName)}` : k;
  };
  const conflicts = result.conflicts.length;
  if (ctx.json) {
    ctx.emit({
      ok: conflicts === 0,
      msgId: parsed.batch.msgId,
      source,
      added: result.added.map((k) => byKey.get(k)?.endToEndId ?? k),
      ignored: result.ignored.map((k) => byKey.get(k)?.endToEndId ?? k),
      conflicts: result.conflicts.map((c) => ({ endToEndId: byKey.get(c.invoiceKey)?.endToEndId ?? c.invoiceKey, code: c.code, message: explainImportConflict(c.code as string, byKey.get(c.invoiceKey), result.state) })),
      warnings: parsed.warnings,
      changed,
    });
    return conflicts === 0 ? 0 : 1;
  }
  ctx.say(`Imported ${clean(parsed.batch.msgId)} (${source}, pain.001.001.09): ${result.added.length} added, ${result.ignored.length} already imported (ignored), ${conflicts} ${conflicts === 1 ? "conflict" : "conflicts"}`);
  for (const k of result.added) ctx.say(`  + ${rowOf(k)}`);
  for (const k of result.ignored) ctx.say(`  = ${rowOf(k)}   (already imported, unchanged)`);
  for (const c of result.conflicts) ctx.say(`  ! ${rowOf(c.invoiceKey)}   ${explainImportConflict(c.code as string, byKey.get(c.invoiceKey), result.state)}`);
  for (const w of parsed.warnings) ctx.say(`  note: ${w}`);
  if (result.added.length === 0 && conflicts === 0) ctx.say("Nothing changed.");
  ctx.say("These amounts and parties are IMPORTED data from the file; they are not checked against the chain.");
  return conflicts === 0 ? 0 : 1;
}
