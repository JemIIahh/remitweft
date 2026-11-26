import { checkReportRules, getConfig, summarize, toReport, type EventView, type InvoiceView } from "@remitweft/core";
import { parse } from "../args.js";
import { type Ctx } from "../context.js";
import { formatQusdc } from "../amount.js";
import { checksum, plural, shortAddr, shortTx, table } from "../format.js";
import { invoiceLabels } from "../resolve.js";
import { readWorkspace, ZERO_HASH } from "../workspace.js";

export const STATUS_USAGE = `remitweft status

Shows every invoice (IMPORTED amounts) with how much is allocated and by what evidence (CHAIN = a reference
carried in the payment's calldata, SIGNER = an allocation signed by an authorized signer), every recorded transfer
(CHAIN), the totals, and any issues. An invoice a transfer could settle but nobody has resolved reads
"allocation unresolved": that is the honest answer, not an error.`;

const evidenceOf = (i: InvoiceView): string => {
  const labels = new Set(i.allocations.map((a) => a.label));
  const out = (["CHAIN", "SIGNER"] as const).filter((l) => labels.has(l));
  return out.length > 0 ? out.join("+") : "-";
};

export async function status(args: string[], ctx: Ctx): Promise<number> {
  const { values } = parse(args, {}, { min: 0, max: 0, names: "" });
  if (values.help) {
    ctx.say(STATUS_USAGE);
    return 0;
  }
  const state = readWorkspace(ctx.ledgerFile);
  const cfg = getConfig(state);
  const view = summarize(state);
  const labels = invoiceLabels(state);
  const label = (k: string) => labels.get(k as `0x${string}`) ?? k;
  const rules = await checkReportRules(toReport(state, { seq: 1, prevReportHash: null, nonce: ZERO_HASH, createdAt: "1970-01-01T00:00:00.000Z" }));

  if (ctx.json) {
    ctx.emit({ ok: rules.ok, mode: cfg.mode, ledger: cfg.ledger, verifier: cfg.verifier, view, ruleFailures: rules.failures });
    return rules.ok ? 0 : 1;
  }

  ctx.say(`Ledger ${cfg.ledger.id}   mode: ${cfg.mode}`);
  if (cfg.mode === "local-fixture") ctx.say("LOCAL FIXTURE MODE: this ledger is a rehearsal, not mainnet evidence.");
  ctx.say(`  owner ${checksum(cfg.ledger.owner)}  payers ${cfg.ledger.payers.map(shortAddr).join(", ")}  signers ${cfg.ledger.signers.map(shortAddr).join(", ")}  verifier ${shortAddr(cfg.verifier)}`);
  ctx.say();

  if (view.invoices.length === 0) {
    ctx.say("INVOICES: none imported yet (remitweft import <pain001.xml> --source sample|uploaded)");
  } else {
    ctx.say(`INVOICES (amounts are IMPORTED from the file; allocation evidence is CHAIN or SIGNER)`);
    const rows: string[][] = [["ID", "SUPPLIER", "DUE", "ALLOCATED", "STATUS", "EVIDENCE"]];
    for (const i of view.invoices) rows.push([label(i.invoiceKey), i.creditorName, formatQusdc(i.amount), formatQusdc(i.allocated), i.status, evidenceOf(i)]);
    // the unresolved explanation goes under its row: print table lines and interleave
    const lines = table(rows, ["l", "l", "r", "r", "l", "l"]);
    ctx.say(lines[0] as string);
    view.invoices.forEach((i, n) => {
      ctx.say(lines[n + 1] as string);
      const note = invoiceNote(i, view.events);
      if (note) ctx.say(`      ${note}`);
    });
  }
  ctx.say();

  if (view.events.length === 0) {
    ctx.say("TRANSFERS: none recorded yet (remitweft event add <txHash>)");
  } else {
    ctx.say("TRANSFERS (CHAIN: read from QIE by transaction hash)");
    for (const e of view.events) {
      ctx.say(`  ${shortTx(e.txHash, e.logIndex)}  ${formatQusdc(e.value)} QUSDC  ${shortAddr(e.from)} -> ${shortAddr(e.to)}  block ${e.blockNumber}`);
      const bits = [`allocated ${formatQusdc(e.allocated)}`, `remaining ${formatQusdc(e.remaining)}`, e.status.replace("_", " ")];
      if (e.referencedInvoice) bits.push(`carries reference -> ${label(e.referencedInvoice)}`);
      else if (e.refUetr) bits.push("carries a reference that matches no invoice");
      else bits.push("no reference");
      ctx.say(`      ${bits.join(" · ")}`);
      if (e.candidateInvoices.length > 0) {
        ctx.say(`      ${e.ambiguous ? "AMBIGUOUS: could settle " : "could still settle "}${e.candidateInvoices.map(label).join(" or ")}${e.ambiguous ? ", and nothing says which" : ""}`);
      }
    }
  }
  ctx.say();

  const t = view.totals;
  ctx.say(`TOTALS  due ${formatQusdc(t.due)} · allocated ${formatQusdc(t.allocated)} · outstanding ${formatQusdc(t.outstanding)} · transferred ${formatQusdc(t.transferred)} · unallocated on chain ${formatQusdc(t.unallocatedOnChain)}`);
  const problems = [...view.issues.map((i) => `${i.code}: ${i.message}`), ...rules.failures.map((f) => `${f.code}: ${f.message}`)];
  ctx.say(problems.length === 0 ? "ISSUES  none" : `ISSUES  ${plural(problems.length, "issue")}`);
  for (const p of problems) ctx.say(`  - ${p}`);
  if (view.events.some((e) => e.ambiguous)) {
    ctx.say("To resolve an ambiguous transfer a signer must choose the invoice: remitweft allocate request --invoice <id> --event <txHash>:<logIndex> --amount <QUSDC>");
  }
  return rules.ok ? 0 : 1;
}

/** "50.00 received, 50.00 still owed, allocation unresolved" and its cousins. */
function invoiceNote(i: InvoiceView, events: EventView[]): string | null {
  if (i.status === "unresolved") {
    const received = events.filter((e) => i.candidateEvents.includes(e.eventKey)).reduce((s, e) => s + BigInt(e.remaining), 0n);
    return `${formatQusdc(received)} received, ${formatQusdc(i.remaining)} still owed, allocation unresolved`;
  }
  if (i.status === "partial") return `${formatQusdc(i.allocated)} allocated, ${formatQusdc(i.remaining)} still owed`;
  if (i.status === "outstanding") return `nothing received that could settle it, ${formatQusdc(i.remaining)} still owed`;
  return null;
}
