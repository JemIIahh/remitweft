import { summarize, type EventView, type InvoiceView } from "@remitweft/core";
import { listOption, parse } from "../args.js";
import { type Ctx } from "../context.js";
import { contradicted, notConfirmed, recheckEvents, unreadable, unreadableEvents, type EventCheck } from "../chaincheck.js";
import { WITHDRAWABLE, formatFailures, hint, loadChecked, registryLabel, registryNote } from "../guard.js";
import { formatQusdc } from "../amount.js";
import { checksum, plural, shortAddr, shortTx, table } from "../format.js";
import { allBoundHere, bindingCheckFailures, bindingWarnings, contractWalletNote, contractWalletNotes, readPayerBindings, unreadableBindings, type PayerBinding } from "../payers.js";
import { invoiceLabels } from "../resolve.js";
import { clean, hex, uint } from "../shell.js";

export const STATUS_USAGE = `remitweft status [--rpc <url>...] [--offline]

Shows every invoice (IMPORTED amounts) with how much is allocated and by what evidence (CHAIN = a reference
carried in the payment's calldata, SIGNER = an allocation signed by an authorized signer), every recorded transfer
(CHAIN), the totals, and any issues. An invoice a transfer could settle but nobody has resolved reads
"allocation unresolved": that is the honest answer, not an error.
Unless --offline, it re-reads every recorded transfer from the chain (the workspace is a cache, the chain is the fact)
and reads whether every payer wallet has bound itself to this ledger (the verifier rejects a report otherwise), and
warns loudly when not. An invoice whose evidence the chain does not confirm is shown as "unverified", never as settled.
The same goes for a workspace that fails the engine's consistency rules (an edited or damaged file): the failures head
the output, and nothing is shown as settled. --offline skips every chain read and says so; --rpc picks the endpoint(s).`;

const evidenceOf = (i: InvoiceView): string => {
  const labels = new Set(i.allocations.map((a) => a.label));
  const out = (["CHAIN", "SIGNER"] as const).filter((l) => labels.has(l));
  return out.length > 0 ? out.join("+") : "-";
};

export async function status(args: string[], ctx: Ctx): Promise<number> {
  const { values } = parse(args, { rpc: { type: "string", multiple: true }, offline: { type: "boolean" } }, { min: 0, max: 0, names: "" });
  if (values.help) {
    ctx.say(STATUS_USAGE);
    return 0;
  }
  const rpcsUsed = values.offline === true ? null : listOption(values.rpc);
  const { state, cfg, rules } = await loadChecked(ctx, rpcsUsed, { pin: false });
  const flag = ctx.localFixture ? " --local-fixture" : "";
  const view = summarize(state);
  const labels = invoiceLabels(state);
  const label = (k: string) => labels.get(k as `0x${string}`) ?? k;
  const offline = values.offline === true;
  let payers: PayerBinding[] | null = null;
  let checks: EventCheck[] | null = null;
  if (!offline) {
    const rpcs = listOption(values.rpc);
    try {
      const reader = ctx.deps.makeReader(rpcs.length > 0 ? rpcs : undefined);
      payers = await readPayerBindings(reader, cfg);
      checks = await recheckEvents(reader, state);
    } catch (e) {
      // `status` shows the ledger whatever the chain says: a reader that cannot even be built is one more "could not check"
      const why = e instanceof Error ? e.message : String(e);
      payers = unreadableBindings(cfg, why);
      checks = unreadableEvents(state, why);
    }
  }
  const bad = checks === null ? [] : contradicted(checks);
  const unread = checks === null ? [] : unreadable(checks);
  const unconfirmedKeys = new Set((checks === null ? [] : notConfirmed(checks)).map((c) => c.eventKey));
  // a failure the ledger itself explains and `allocate remove` fixes leaves the engine's figures right; any other failure means the file was edited or damaged
  const integrity = rules.failures.filter((f) => !WITHDRAWABLE.has(f.code));
  const unsound = integrity.length > 0;
  const shown = (i: InvoiceView): string =>
    (i.status === "settled" || i.status === "partial") && (unsound || i.allocations.some((a) => unconfirmedKeys.has(a.eventKey))) ? "unverified" : i.status;
  const ok = rules.ok && bad.length === 0;

  if (ctx.json) {
    const trustedView = { ...view, invoices: view.invoices.map((i) => (shown(i) === i.status ? i : { ...i, status: "unverified", engineStatus: i.status })) };
    ctx.emit({
      ok, mode: cfg.mode, ledger: cfg.ledger, verifier: cfg.verifier, verifierPinned: registryNote(ctx, cfg).pinned, verifierNote: registryNote(ctx, cfg).text,
      payerBindings: payers === null ? null : payers.map((b) => (b.contractWallet === true ? { ...b, contractNote: contractWalletNote(b.payer) } : b)), view: trustedView, ruleFailures: rules.failures, workspaceSound: !unsound,
      transfersReRead: offline ? "offline" : bad.length > 0 ? "contradicted" : unread.length > 0 ? "unreadable" : "confirmed", eventChecks: checks,
    });
    return ok ? 0 : 1;
  }

  // each problem is said once: the failures listed at the head (an unsound workspace) are not repeated under ISSUES
  const atHead = new Set<string>();
  if (!rules.ok) {
    if (unsound) {
      ctx.say("WARNING: THIS WORKSPACE FAILS THE ENGINE'S OWN RULES. It was edited or is damaged: do not act on it, and nothing below is shown as settled.");
      const failures = [...new Map(rules.failures.map((f) => [`${f.code}: ${clean(f.message)}`, f])).values()];
      for (const f of failures) atHead.add(`${f.code}: ${clean(f.message)}`);
      ctx.say(formatFailures(failures));
    } else {
      ctx.say("WARNING: this ledger has a signature that does not fit; the report is INVALID until it is withdrawn (details under the invoice and under ISSUES).");
    }
    ctx.say();
  }
  ctx.say(`Ledger ${cfg.ledger.id}   mode: ${cfg.mode}`);
  ctx.say(`  owner ${checksum(cfg.ledger.owner)}  payers ${cfg.ledger.payers.map(shortAddr).join(", ")}  signers ${cfg.ledger.signers.map(shortAddr).join(", ")}  registry ${registryLabel(ctx, cfg)}`);
  if (payers === null) ctx.say("  payer binding: not checked (--offline)");
  else if (allBoundHere(payers)) ctx.say("  payer binding: every payer is bound to this ledger");
  else {
    const warnings = bindingWarnings(payers);
    if (warnings.length > 0) {
      ctx.say();
      ctx.say("WARNING payer binding:");
      for (const w of warnings) ctx.say(`  - ${w}`);
    }
    // a failed read is one plain line, never an error: the tables below are still true
    for (const f of bindingCheckFailures(payers)) ctx.say(`  ${f}`);
  }
  // not a refusal, whatever the binding says: a contract payer is only as strong as its own call policy
  for (const n of contractWalletNotes(payers ?? [])) ctx.say(`  NOTE ${n}`);
  ctx.say();

  if (view.invoices.length === 0) {
    ctx.say("INVOICES: none imported yet (remitweft import <pain001.xml> --source sample|uploaded)");
  } else {
    ctx.say(`INVOICES (amounts are IMPORTED from the file; allocation evidence is CHAIN or SIGNER)`);
    const rows: string[][] = [["ID", "SUPPLIER", "DUE", "ALLOCATED", "STATUS", "EVIDENCE"]];
    for (const i of view.invoices) rows.push([label(i.invoiceKey), clean(i.creditorName), formatQusdc(i.amount), formatQusdc(i.allocated), shown(i), shown(i) === "unverified" ? "-" : evidenceOf(i)]);
    // the unresolved explanation goes under its row: print table lines and interleave
    const lines = table(rows, ["l", "l", "r", "r", "l", "l"]);
    ctx.say(lines[0] as string);
    view.invoices.forEach((i, n) => {
      ctx.say(lines[n + 1] as string);
      const note = invoiceNote(i, view.events);
      if (note) ctx.say(`      ${note}`);
      for (const d of [...displacedNotes(i, view.events, label, flag), ...overCapNotes(i, view.events, label, flag)]) ctx.say(`      ${d}`);
    });
  }
  ctx.say();

  if (view.events.length === 0) {
    ctx.say("TRANSFERS: none recorded yet (remitweft event add <txHash>)");
  } else {
    ctx.say(
      checks === null
        ? "TRANSFERS (saved by `event add` as CHAIN evidence; --offline: NOT re-read from QIE now, so these are the workspace's copies)"
        : notConfirmed(checks).length === 0
          ? "TRANSFERS (CHAIN: each one re-read from QIE by transaction hash just now and equal to the workspace, field by field)"
          : `TRANSFERS (${checks.length - notConfirmed(checks).length} of ${checks.length} re-read from QIE and confirmed; the others are marked NOT CONFIRMED)`,
    );
    for (const e of view.events) {
      ctx.say(`  ${shortTx(e.txHash, e.logIndex)}  ${formatQusdc(e.value)} QUSDC  ${shortAddr(e.from)} -> ${shortAddr(e.to)}  block ${e.blockNumber}`);
      const chk = checks?.find((c) => c.eventKey === e.eventKey);
      if (chk && chk.state !== "confirmed") ctx.say(`      NOT CONFIRMED ON CHAIN: ${chk.message}`);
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
  // the engine reports some problems both as view issues and as rule failures (e.g. reference_displaced): say each once
  const problems = [
    ...new Set([
      ...view.issues.map((i) => `${i.code}: ${clean(i.message)}`),
      ...rules.failures.map((f) => `${f.code}: ${clean(f.message)}`),
      ...bad.map((c) => `${c.code}: ${c.message}`),
    ]),
  ];
  ctx.say(problems.length === 0 ? "ISSUES  none" : `ISSUES  ${plural(problems.length, "issue")}${atHead.size > 0 ? ` (the rule failures are listed at the top)` : ""}`);
  for (const p of problems) if (!atHead.has(p)) ctx.say(`  - ${p}`);
  if (unread.length > 0) ctx.say(`  could not re-read ${plural(unread.length, "transfer")} from QIE (${unread[0]?.message}); invoices resting on them are shown as unverified.`);
  if (view.events.some((e) => e.ambiguous)) {
    ctx.say(`To resolve an ambiguous transfer a signer must choose the invoice: ${hint(ctx, "remitweft allocate request --invoice-key <invoiceKey> --event <txHash>:<logIndex> --amount <QUSDC>")}`);
  }
  return ok ? 0 : 1;
}

/**
 * SPEC §6.2: a signature that does not fit and has NO payment reference behind it (`over_cap`): signed against signed,
 * or against the invoice. The CLI refuses to record such a signature, so it can only appear in a hand-edited
 * workspace; it is shown, counted nowhere, and blocks the report just like a displaced one.
 */
export function overCapNotes(i: InvoiceView, events: EventView[], label: (k: string) => string, flags = ""): string[] {
  return i.allocations
    .filter((a) => a.conflict === "over_cap")
    .map((a) => {
      const e = events.find((x) => x.eventKey === a.eventKey);
      const mine = label(i.invoiceKey);
      const where = e ? `${hex(e.txHash, 32)}:${uint(e.logIndex)}` : "<txHash>:<logIndex>";
      const on = e ? shortTx(e.txHash, e.logIndex) : "the transfer";
      return `Signature for ${mine} does not fit: it asks for ${formatQusdc(a.amount)} QUSDC, more than ${on} has left or ${mine} is still owed. No payment reference is involved; it counts for nothing. Withdraw it with \`remitweft allocate remove --invoice-key ${hex(i.invoiceKey, 32)} --event ${where}${flags}\`.`;
    });
}

/**
 * SPEC §6.2: a signature that no longer fits once the payment's own reference is applied. It is shown, counted
 * nowhere, and blocks the report until the treasury withdraws it.
 */
export function displacedNotes(i: InvoiceView, events: EventView[], label: (k: string) => string, flags = ""): string[] {
  return i.allocations
    .filter((a) => a.conflict === "reference_displaced")
    .map((a) => {
      const e = events.find((x) => x.eventKey === a.eventKey);
      const mine = label(i.invoiceKey);
      const carries = e?.referencedInvoice ? `${label(e.referencedInvoice)}'s reference` : "another invoice's reference";
      const where = e ? `${hex(e.txHash, 32)}:${uint(e.logIndex)}` : "<txHash>:<logIndex>";
      // the command carries the invoice KEY (hex, always safe in a shell); the human id is only display text beside it
      return `Signature for ${mine} is displaced: this payment carries ${carries}. Withdraw it with \`remitweft allocate remove --invoice-key ${hex(i.invoiceKey, 32)} --event ${where}${flags}\`.`;
    });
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
