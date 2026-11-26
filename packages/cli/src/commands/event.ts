import { MIN_CONFIRMATIONS, QUSDC, TRANSFER_TOPIC0, LedgerInputError, addEvents, getConfig, getEvent, hex16ToUuid, summarize, type EventView } from "@remitweft/core";
import { ChainError, evaluateTransfer, type ReadTransferResult } from "@remitweft/chain";
import { listOption, parse } from "../args.js";
import { CliError, UsageError, type Ctx } from "../context.js";
import { formatQusdc } from "../amount.js";
import { explainChainFailure } from "../explain.js";
import { checksum, shortTx } from "../format.js";
import { invoiceLabels, parseEventRef } from "../resolve.js";
import { clean } from "../shell.js";
import { openWorkspace } from "../guard.js";
import { writeWorkspace } from "../workspace.js";

export const EVENT_USAGE = `remitweft event add <txHash>[:<logIndex>] [--rpc <url>...]

Reads one QUSDC Transfer from QIE (by transaction hash, cross-checked across the RPCs, at least 2 confirmations)
and records it in the ledger as CHAIN evidence. Without :<logIndex> the transaction must contain exactly one QUSDC
Transfer. Idempotent. --rpc replaces the two default QIE RPCs (e.g. a local node).`;

export async function event(args: string[], ctx: Ctx): Promise<number> {
  const sub = args[0];
  if (sub === undefined || sub === "--help" || sub === "help") {
    ctx.say(EVENT_USAGE);
    return sub === undefined ? 2 : 0;
  }
  if (sub !== "add") throw new UsageError(`unknown event command "${sub}" (try: event add)`);
  const { values, positionals } = parse(args.slice(1), { rpc: { type: "string", multiple: true } }, { min: 1, max: 1, names: "<txHash>[:<logIndex>]" });
  if (values.help) {
    ctx.say(EVENT_USAGE);
    return 0;
  }
  const state = openWorkspace(ctx, listOption(values.rpc));
  const ref = parseEventRef(positionals[0] as string);
  const reader = ctx.deps.makeReader(listOption(values.rpc).length > 0 ? listOption(values.rpc) : undefined);

  let read: ReadTransferResult;
  try {
    if (ref.logIndex === undefined && reader.fetchRaw) {
      // no log index given: look at the receipt (one cross-checked fetch) to find the transaction's single QUSDC transfer,
      // then apply the reader's own decoding rules to that same fetch (no second round of RPC calls)
      const raw = await reader.fetchRaw(ref.txHash);
      if (!raw.ok) return fail(ctx, raw.code, raw.detail);
      if (!raw.receipt.success) return fail(ctx, "tx_failed", `receipt status is 0 (transaction reverted) in block ${raw.receipt.blockNumber}`);
      const logs = raw.receipt.logs.filter((l) => l.address === QUSDC && l.topics[0] === TRANSFER_TOPIC0).map((l) => l.logIndex);
      if (logs.length === 0) throw new CliError(`transaction ${shortTx(ref.txHash)} emitted no QUSDC Transfer, so there is nothing to record. [not_qusdc_transfer]`, { code: "not_qusdc_transfer" });
      if (logs.length > 1) throw new CliError(`transaction ${shortTx(ref.txHash)} has ${logs.length} QUSDC transfers; say which: ${logs.map((i) => `${ref.txHash}:${i}`).join(" or ")}`, { code: "ambiguous_event" });
      read = evaluateTransfer({ txHash: ref.txHash, logIndex: logs[0] as number, receipt: raw.receipt, tx: raw.tx, head: raw.head, minConfirmations: MIN_CONFIRMATIONS, sources: raw.sources });
    } else {
      read = await reader.readTransferEvent(ref.txHash, ref.logIndex ?? 0);
    }
  } catch (e) {
    if (e instanceof ChainError) return fail(ctx, e.code, e.detail);
    throw e;
  }
  if (!read.ok) return fail(ctx, read.code, read.detail);

  const known = getEvent(state, read.event.txHash, read.event.logIndex);
  let next;
  try {
    next = addEvents(state, [read.event]);
  } catch (e) {
    if (e instanceof LedgerInputError) throw new CliError(`${clean(e.message)}. The chain now disagrees with what this workspace recorded earlier (a reorg?); investigate before continuing.`, { code: e.code });
    throw e;
  }
  const changed = writeWorkspace(ctx.ledgerFile, next);

  const view = summarize(next);
  const ev = view.events.find((e) => e.txHash === read.event.txHash && e.logIndex === read.event.logIndex) as EventView;
  const labels = invoiceLabels(next);
  const cfg = getConfig(next);
  const fromIsPayer = cfg.ledger.payers.map((p) => p.toLowerCase()).includes(read.event.from.toLowerCase());
  const refInvoice = ev.referencedInvoice ? (labels.get(ev.referencedInvoice) ?? ev.referencedInvoice) : null;
  const candidates = ev.candidateInvoices.map((k) => labels.get(k) ?? k);

  if (ctx.json) {
    ctx.emit({
      ok: true,
      alreadyRecorded: known !== undefined,
      changed,
      eventKey: ev.eventKey,
      txHash: ev.txHash,
      logIndex: ev.logIndex,
      blockNumber: ev.blockNumber,
      from: ev.from,
      to: ev.to,
      value: ev.value,
      confirmations: read.confirmations,
      sources: read.sources,
      callKind: read.callKind,
      fromIsLedgerPayer: fromIsPayer,
      reference: ev.refUetr ? { uetr: ev.refUetr, invoice: refInvoice } : null,
      candidateInvoices: candidates,
      ambiguous: ev.ambiguous,
    });
    return 0;
  }
  ctx.say(`${known ? "Already recorded (unchanged)" : "Recorded"}: ${shortTx(ev.txHash, ev.logIndex)}  (CHAIN)`);
  ctx.say(`  from          ${checksum(ev.from)}${fromIsPayer ? "   (ledger payer)" : "   (NOT a ledger payer: it cannot settle anything)"}`);
  ctx.say(`  to            ${checksum(ev.to)}`);
  ctx.say(`  value         ${formatQusdc(ev.value)} QUSDC`);
  ctx.say(`  block         ${ev.blockNumber}, ${read.confirmations} confirmations, read from ${read.sources} ${read.sources === 1 ? "RPC" : "RPCs, which agree"}`);
  ctx.say(`  call          ${read.callKind === "direct-transfer" ? "direct transfer to the QUSDC contract" : "through another contract (a reference in its input would be ignored)"}`);
  if (refInvoice) ctx.say(`  reference     YES: UETR ${hex16ToUuid(ev.refUetr as `0x${string}`)} -> invoice ${refInvoice} (settled from chain evidence, no signature needed)`);
  else if (ev.refUetr) ctx.say(`  reference     carries UETR ${hex16ToUuid(ev.refUetr)} but it matches no imported invoice from this payer to this recipient; ignored`);
  else ctx.say("  reference     none (a plain transfer: it stays unresolved until a signer allocates it)");
  if (candidates.length > 0 && !refInvoice) ctx.say(`  could settle  ${candidates.join(", ")}${ev.ambiguous ? "   AMBIGUOUS" : ""}`);
  return 0;
}

function fail(_ctx: Ctx, code: string, detail: string): never {
  throw new CliError(explainChainFailure(code, detail) + ` [${code}]`, { code });
}
