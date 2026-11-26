import { getEvents, getInstructions, type Hex32, type Instruction, type LedgerState } from "@remitweft/core";
import { CliError, UsageError } from "./context.js";
import { shortTx } from "./format.js";
import { clean, hex, uint } from "./shell.js";

/** invoiceKey -> the name shown to people: the EndToEndId, or `MsgId/EndToEndId` when the EndToEndId is not unique. */
export function invoiceLabels(state: LedgerState): Map<Hex32, string> {
  const all = getInstructions(state);
  const count = new Map<string, number>();
  for (const i of all) count.set(i.endToEndId, (count.get(i.endToEndId) ?? 0) + 1);
  // untrusted text from an imported file: neutralised for display here, once, for every command that shows a label
  return new Map(all.map((i) => [i.invoiceKey, clean((count.get(i.endToEndId) ?? 0) > 1 ? `${i.msgId}/${i.endToEndId}` : i.endToEndId)]));
}

export interface InvoiceFilter {
  msgId?: string | undefined;
  pmtInfId?: string | undefined;
}

/** Find an imported invoice by EndToEndId (or its 32-byte invoiceKey). Ambiguity is an error that says how to fix it. */
export function findInvoice(state: LedgerState, ref: string, filter: InvoiceFilter = {}): Instruction {
  const all = getInstructions(state);
  if (all.length === 0) throw new CliError("this ledger has no imported invoices yet. Run `remitweft import <pain001.xml> --source sample|uploaded`.", { code: "no_invoices" });
  const byKey = /^0x[0-9a-fA-F]{64}$/.test(ref) ? all.filter((i) => i.invoiceKey === ref.toLowerCase()) : [];
  const hits =
    byKey.length > 0
      ? byKey
      : all.filter((i) => i.endToEndId === ref && (filter.msgId === undefined || i.msgId === filter.msgId) && (filter.pmtInfId === undefined || i.pmtInfId === filter.pmtInfId));
  if (hits.length === 1) return hits[0] as Instruction;
  if (hits.length === 0) {
    const known = all.map((i) => clean(i.endToEndId)).slice(0, 12).join(", ");
    throw new CliError(`no imported invoice with EndToEndId "${clean(ref)}"${filter.msgId || filter.pmtInfId ? " (with those --msg-id/--pmt-inf-id filters)" : ""}. Known: ${known}${all.length > 12 ? ", …" : ""}.`, { code: "unknown_invoice" });
  }
  const which = [...hits].sort((a, b) => (a.msgId < b.msgId ? -1 : a.msgId > b.msgId ? 1 : a.pmtInfId < b.pmtInfId ? -1 : 1)).map((i) => `MsgId ${clean(i.msgId)} / PmtInfId ${clean(i.pmtInfId)}`).join("; ");
  throw new CliError(`"${clean(ref)}" matches ${hits.length} invoices (${which}). Add --msg-id and/or --pmt-inf-id to pick one.`, { code: "ambiguous_invoice" });
}

const INVOICE_KEY = /^0x[0-9a-fA-F]{64}$/;

/**
 * The invoice a command names: `--invoice-key <0x… 32 bytes>` (what every printed hint uses: hex is always safe in a
 * shell) or `--invoice <endToEndId>` (what a person types). Exactly one of them.
 */
export function pickInvoice(state: LedgerState, values: Record<string, unknown>, positional?: string): Instruction {
  const key = values["invoice-key"] as string | undefined;
  const id = (values.invoice as string | undefined) ?? positional;
  if (key !== undefined && id !== undefined) throw new UsageError("give --invoice-key or the invoice id, not both");
  if (key === undefined && id === undefined) throw new UsageError("--invoice <endToEndId> or --invoice-key <0x… 32 bytes> is required");
  if (key !== undefined) {
    if (!INVOICE_KEY.test(key)) throw new UsageError("--invoice-key must be 0x followed by 64 hex digits (the invoiceKey `status --json` shows)");
    const hit = getInstructions(state).find((i) => i.invoiceKey === key.toLowerCase());
    if (!hit) throw new CliError(`no imported invoice with that invoice key. Run \`remitweft status\` to see what is imported.`, { code: "unknown_invoice" });
    return hit;
  }
  return findInvoice(state, id as string, { msgId: values["msg-id"] as string | undefined, pmtInfId: values["pmt-inf-id"] as string | undefined });
}

const EVENT_REF = /^(0x[0-9a-fA-F]{64})(?::(\d+))?$/;

export interface EventRef {
  txHash: Hex32;
  logIndex: number | undefined;
}

/** `<txHash>` or `<txHash>:<logIndex>` */
export function parseEventRef(ref: string): EventRef {
  const m = EVENT_REF.exec(ref.trim());
  if (!m) throw new CliError(`"${clean(ref)}" is not a transfer reference: write <txHash>:<logIndex>, e.g. 0x…64 hex digits…:0`, { code: "bad_event_ref" });
  const logIndex = m[2] === undefined ? undefined : Number(m[2]);
  if (logIndex !== undefined && !(Number.isSafeInteger(logIndex) && logIndex <= 0xffffffff)) {
    throw new CliError(`log index ${m[2]} is out of range`, { code: "bad_event_ref" });
  }
  return { txHash: (m[1] as string).toLowerCase() as Hex32, logIndex };
}

/** An event already recorded in the workspace; a missing log index is inferred when the transaction has exactly one. */
export function resolveKnownEvent(state: LedgerState, ref: string): { txHash: Hex32; logIndex: number } {
  const { txHash, logIndex } = parseEventRef(ref);
  const known = getEvents(state).filter((e) => e.txHash === txHash);
  if (logIndex !== undefined) return { txHash, logIndex };
  if (known.length === 1) return { txHash, logIndex: (known[0] as { logIndex: number }).logIndex };
  if (known.length === 0) {
    throw new CliError(`transaction ${shortTx(txHash)} is not in this workspace. Run \`remitweft event add ${hex(txHash, 32)}\` first.`, { code: "unknown_event" });
  }
  throw new CliError(`transaction ${shortTx(txHash)} has ${known.length} recorded transfers; say which: ${known.map((e) => `${hex(txHash, 32)}:${uint(e.logIndex)}`).join(" or ")}`, { code: "ambiguous_event" });
}
