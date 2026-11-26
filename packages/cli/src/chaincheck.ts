import { getEvents, eventKeyFor, type LedgerState, type TransferEvent } from "@remitweft/core";
import { ChainError, type ReadTransferResult } from "@remitweft/chain";
import type { CliReader } from "./context.js";
import { explainChainFailure } from "./explain.js";
import { shortTx } from "./format.js";
import { clean } from "./shell.js";

/**
 * The workspace is a CACHE; the chain is the fact. Every transfer a ledger cites is re-read from QIE by transaction hash
 * and compared field by field (the same fields, in the same way, as the verifier's `events` check), before `report build`
 * writes a report or prints an anchor command, and by `status` before it calls anything settled.
 *
 * Three outcomes per transfer:
 *   confirmed    the chain returned the transfer and every field (incl. the calldata reference suffix) is equal
 *   contradicted the chain says something else, or says there is no such transfer
 *   unreadable   the RPCs did not answer: nothing is proven either way
 */
export type EventCheck =
  | { state: "confirmed"; eventKey: string; txHash: string; logIndex: number; sources: number; confirmations: number }
  | { state: "contradicted"; eventKey: string; txHash: string; logIndex: number; code: string; message: string }
  | { state: "unreadable"; eventKey: string; txHash: string; logIndex: number; message: string };

const lc = (v: string | undefined): string | null => (v === undefined ? null : v.toLowerCase());

/** The fields compared, in the order the verifier compares them. */
export function eventDiffs(local: TransferEvent, chain: TransferEvent): { field: string; workspace: string; chain: string }[] {
  const pairs: [string, unknown, unknown][] = [
    ["chainId", local.chainId, chain.chainId],
    ["token", lc(local.token), lc(chain.token)],
    ["txHash", lc(local.txHash), lc(chain.txHash)],
    ["logIndex", local.logIndex, chain.logIndex],
    ["blockNumber", local.blockNumber, chain.blockNumber],
    ["blockHash", lc(local.blockHash), lc(chain.blockHash)],
    ["from", lc(local.from), lc(chain.from)],
    ["to", lc(local.to), lc(chain.to)],
    ["value", local.value, chain.value],
    ["refSuffix", lc(local.refSuffix), lc(chain.refSuffix)],
  ];
  return pairs.filter(([, a, b]) => a !== b).map(([field, a, b]) => ({ field, workspace: String(a), chain: String(b) }));
}

const isResult = (r: unknown): r is ReadTransferResult =>
  typeof r === "object" && r !== null && typeof (r as { ok?: unknown }).ok === "boolean" && ((r as { ok: boolean }).ok ? "event" in (r as object) : "code" in (r as object));

/** Re-read every transfer the workspace cites. Never throws: every failure is a row. Stops hammering the RPCs when they stop answering. */
export async function recheckEvents(reader: CliReader, state: LedgerState): Promise<EventCheck[]> {
  const out: EventCheck[] = [];
  const events = getEvents(state);
  let down: string | null = null;
  for (const e of events) {
    const base = { eventKey: eventKeyFor(e), txHash: e.txHash, logIndex: e.logIndex };
    const where = shortTx(e.txHash, e.logIndex);
    if (down !== null) {
      out.push({ state: "unreadable", ...base, message: `${where}: not read, the RPC was not answering (${down})` });
      continue;
    }
    let r: unknown;
    try {
      r = await reader.readTransferEvent(e.txHash, e.logIndex);
    } catch (err) {
      const detail = err instanceof ChainError ? `${explainChainFailure(err.code, err.detail)} [${err.code}]` : err instanceof Error ? err.message : String(err);
      down = clean(detail);
      out.push({ state: "unreadable", ...base, message: `${where}: could not be read: ${down}` });
      continue;
    }
    if (!isResult(r)) {
      out.push({ state: "unreadable", ...base, message: `${where}: the chain reader returned something that is not a transfer read` });
      continue;
    }
    if (!r.ok) {
      if (r.code === "rpc_unavailable") {
        down = clean(r.detail);
        out.push({ state: "unreadable", ...base, message: `${where}: could not be read: ${clean(explainChainFailure(r.code, r.detail))} [${r.code}]` });
      } else {
        out.push({ state: "contradicted", ...base, code: r.code, message: `${where}: the chain does not confirm this transfer: ${clean(explainChainFailure(r.code, r.detail))} [${r.code}]` });
      }
      continue;
    }
    const diffs = eventDiffs(e, r.event);
    if (diffs.length > 0) {
      out.push({
        state: "contradicted", ...base, code: "event_mismatch",
        message: `${where}: the workspace and the chain disagree: ${diffs.map((d) => `${d.field} (workspace ${clean(d.workspace)}, chain ${clean(d.chain)})`).join("; ")} [event_mismatch]`,
      });
      continue;
    }
    out.push({ state: "confirmed", ...base, sources: r.sources, confirmations: r.confirmations });
  }
  return out;
}

export const contradicted = (cs: EventCheck[]) => cs.filter((c): c is Extract<EventCheck, { state: "contradicted" }> => c.state === "contradicted");
export const unreadable = (cs: EventCheck[]) => cs.filter((c): c is Extract<EventCheck, { state: "unreadable" }> => c.state === "unreadable");
export const notConfirmed = (cs: EventCheck[]) => cs.filter((c) => c.state !== "confirmed");

/** Every cited transfer `unreadable` for one shared reason (the reader itself could not be built, e.g. a bad --rpc). */
export function unreadableEvents(state: LedgerState, reason: string): EventCheck[] {
  return getEvents(state).map((e) => ({ state: "unreadable" as const, eventKey: eventKeyFor(e), txHash: e.txHash, logIndex: e.logIndex, message: `${shortTx(e.txHash, e.logIndex)}: could not be read: ${clean(reason)}` }));
}
