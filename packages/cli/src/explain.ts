import { eventKeyFor, getInstructions, hex16ToUuid, summarize, type Address, type Hex32, type Instruction, type LedgerState } from "@remitweft/core";
import { formatQusdc } from "./amount.js";
import { checksum, shortTx } from "./format.js";
import { invoiceLabels } from "./resolve.js";
import { clean } from "./shell.js";

export interface RejectContext {
  state: LedgerState;
  invoice?: Instruction | undefined;
  event?: { txHash: Hex32; logIndex: number } | undefined;
  /** base units the caller tried to allocate */
  amount?: bigint | undefined;
  signer?: Address | undefined;
}

/** One plain sentence for an engine reject code, with the numbers filled in from the ledger. */
export function explainReject(code: string, rawDetail: string, c: RejectContext): string {
  const detail = clean(rawDetail);
  const view = summarize(c.state);
  const labels = invoiceLabels(c.state);
  const asked = c.amount === undefined ? undefined : formatQusdc(c.amount);
  const ev = c.event ? view.events.find((e) => e.eventKey === eventKeyFor(c.event as { txHash: Hex32; logIndex: number })) : undefined;
  const inv = c.invoice ? view.invoices.find((i) => i.invoiceKey === (c.invoice as Instruction).invoiceKey) : undefined;

  switch (code) {
    case "event_overallocated": {
      if (!ev) break;
      const holders = view.invoices.flatMap((i) => i.allocations.filter((a) => a.eventKey === ev.eventKey).map((a) => `${formatQusdc(a.amount)} to ${labels.get(i.invoiceKey) ?? clean(i.endToEndId)} (${a.label})`));
      return `That transfer cannot cover this. It moved ${formatQusdc(ev.value)} QUSDC and ${formatQusdc(ev.allocated)} of it is already allocated${holders.length ? ` (${holders.join(", ")})` : ""}, leaving ${formatQusdc(ev.remaining)}${asked ? `, but ${asked} was asked` : ""}. A transfer can settle invoices only up to its own value.`;
    }
    case "invoice_overallocated": {
      if (!inv) break;
      return `${labels.get(inv.invoiceKey) ?? clean(inv.endToEndId)} is worth ${formatQusdc(inv.amount)} QUSDC and already has ${formatQusdc(inv.allocated)} allocated, leaving ${formatQusdc(inv.remaining)}${asked ? `, but ${asked} was asked` : ""}. An invoice cannot be settled for more than it is worth.`;
    }
    case "duplicate_pair_conflict":
      return "A different allocation is already signed for this invoice and transfer. There can be only one per invoice and transfer; the earlier one stands.";
    case "unauthorized_signer":
      return `${c.signer ? checksum(c.signer) : "That signer"} is not an authorized signer of this ledger. Authorized: ${c.state.cfg.ledger.signers.map(checksum).join(", ")}.`;
    case "bad_signature":
      return "The signature does not match this allocation and signer. Sign the exact file that `allocate request` wrote, with an authorized signer's key, and pass the whole 65-byte signature.";
    case "wrong_ledger":
      return "The signature is genuine but was made over different data: another ledger or verifier contract, or the request file was edited after signing.";
    case "instruction_hash_mismatch":
      return "The invoice's content differs from the version this request was made for. Make a new request.";
    case "unknown_event":
      return `That transfer is not in this workspace${c.event ? ` (${shortTx(c.event.txHash, c.event.logIndex)})` : ""}. Run \`remitweft event add <txHash>:<logIndex>\` first.`;
    case "unknown_invoice":
      return "That invoice is not in this workspace. Import its pain.001 file first.";
    case "zero_amount":
      return "The amount must be greater than zero.";
    case "counterparty_mismatch":
      return detail.charAt(0).toUpperCase() + detail.slice(1) + ". An allocation must connect a ledger payer's transfer to that invoice's supplier wallet.";
    default:
      break;
  }
  return detail;
}

/** One plain sentence for a chain-read failure code (see @remitweft/chain). */
export function explainChainFailure(code: string, rawDetail: string): string {
  const detail = clean(rawDetail);
  switch (code) {
    case "not_enough_confirmations":
      return `Not final yet: ${detail}. Wait until it has 2 confirmations, then run this again.`;
    case "tx_not_found":
      return `The chain has no such transaction (${detail}). Check the hash and the --rpc endpoint, or wait a few seconds if you just sent it.`;
    case "tx_failed":
      return `That transaction reverted, so it moved no QUSDC (${detail}).`;
    case "log_not_found":
      return `That transaction has no log at that index (${detail}).`;
    case "not_qusdc_transfer":
      return `That log is not a QUSDC Transfer (${detail}).`;
    case "malformed_log":
      return `The Transfer log is malformed (${detail}).`;
    case "wrong_chain":
      return `That RPC is not QIE mainnet (${detail}). RemitWeft only reads chain id 1990.`;
    case "rpc_unavailable":
      return `Could not get a consistent answer from the RPC (${detail}). Try again in a moment, or pass another --rpc.`;
    case "bad_anchor_response":
      return `That address does not behave like a ReportAnchor contract (${detail}).`;
    default:
      return detail;
  }
}

/**
 * One plain sentence for an import conflict. `state` is the ledger AFTER the import, which is where the instruction
 * that already owns a duplicated UETR lives (it may even come from the same file).
 */
export function explainImportConflict(code: string, instruction: Instruction | undefined, state: LedgerState): string {
  if (code === "instruction_conflict") return "instruction_conflict: same id as an imported instruction but different content; NOT imported";
  if (code === "duplicate_uetr") {
    const labels = invoiceLabels(state);
    const holder = instruction ? getInstructions(state).find((i) => i.uetr === instruction.uetr && i.invoiceKey !== instruction.invoiceKey) : undefined;
    const uetr = instruction ? hex16ToUuid(instruction.uetr) : "this UETR";
    const owner = holder ? `${labels.get(holder.invoiceKey) ?? clean(holder.endToEndId)} (MsgId ${clean(holder.msgId)})` : "another invoice";
    return `duplicate_uetr: its UETR ${uetr} already belongs to ${owner} in this ledger. A UETR must be unique per ledger, otherwise a payment's reference could mean either invoice; NOT imported. Give it its own UETR, or leave it out of the file.`;
  }
  return `${code}: NOT imported`;
}
