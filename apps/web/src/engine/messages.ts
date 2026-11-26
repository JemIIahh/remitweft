/**
 * THE ONE PLACE where a stable machine code becomes a sentence a finance person can read.
 *
 * Covers every engine reject code (RejectCode), every pain.001 parser code (Pain001ErrorCode), every chain read
 * code (ChainErrorCode), the ledger input codes, and the report-level codes the verifier adds. The records below are
 * typed `Record<Code, ...>`, so adding a code to the engine without a sentence here is a compile error.
 *
 * Rules: plain words, amounts formatted as QUSDC (never raw base units), no blame, say what to do next.
 */
import { CODE_PLAIN } from "remitweft-verify";
import type { LedgerInputError, Pain001Error, Pain001ErrorCode, RejectCode, ReportMode } from "@remitweft/core";
import type { ChainErrorCode } from "@remitweft/chain";
import { formatQusdc, shortHex } from "../lib/format";

export interface RejectCtx {
  invoice?: { name: string; amount: string; allocated: string; creditorName?: string; creditorWallet?: string };
  /** `holders`: names of the invoices that already hold part of this transfer */
  event?: { name: string; value: string; allocated: string; from?: string; to?: string; holders?: string[] };
  /** the amount being allocated, base units */
  amount?: string;
  /** the signed amount already recorded for this pair, base units */
  existing?: string;
  signer?: string;
  mode?: ReportMode;
}

const q = (units: string | bigint) => `${formatQusdc(units)} QUSDC`;
const inv = (c: RejectCtx) => c.invoice?.name ?? "This invoice";
const sum = (a: string, b: string) => BigInt(a) + BigInt(b);

export const REJECT_PLAIN: Record<RejectCode, (c: RejectCtx) => string> = {
  instruction_conflict: (c) =>
    `${c.invoice?.name ?? "An invoice in this file"} is already on this ledger with different content. Nothing was imported. Change the ids to import a corrected invoice.`,
  unknown_invoice: () => "That invoice isn't on this ledger. Import it first.",
  unknown_event: () => "That transfer isn't on this ledger yet. Add the transaction first.",
  counterparty_mismatch: (c) => {
    const to = c.event?.to?.toLowerCase();
    const creditor = c.invoice?.creditorWallet?.toLowerCase();
    if (to && creditor && to !== creditor) {
      return `This transfer went to ${shortHex(to)}, but ${inv(c)} is owed to ${c.invoice?.creditorName ?? "its supplier"} (${shortHex(creditor)}). A payment to someone else can't settle it.`;
    }
    return `${c.event?.from ? shortHex(c.event.from) : "The sender"} isn't one of this ledger's payers, so its transfers can't settle these invoices.`;
  },
  unauthorized_signer: (c) =>
    `${c.signer ? shortHex(c.signer) : "That account"} isn't an authorized signer for this ledger, so the verifier would reject it. ${c.mode === "local-fixture" ? "Use the demo signer." : "Sign with one of the ledger's authorized signers."}`,
  bad_signature: () => "The signature doesn't match the signer it names, or the allocation was changed after it was signed.",
  instruction_hash_mismatch: () => "This allocation was signed for a different version of the invoice. Sign it again against the current one.",
  wrong_ledger: () => "That signature is genuine but was made for another ledger or contract, so it can't count here.",
  zero_amount: () => "Enter an amount above zero.",
  duplicate_pair_conflict: (c) =>
    `A different amount${c.existing ? ` (${q(c.existing)})` : ""} is already signed for ${inv(c)} and this transfer. One invoice and transfer pair carries one signed amount.`,
  event_overallocated: (c) => {
    const e = c.event;
    if (!e) return "That would assign more than the transfer moved. A payment can only be counted once.";
    const total = c.amount ? sum(e.allocated, c.amount) : null;
    const to = e.holders && e.holders.length > 0 ? ` to ${e.holders.join(" and ")}` : "";
    return BigInt(e.allocated) === 0n
      ? `This transfer moved ${q(e.value)}. Assigning ${c.amount ? q(c.amount) : "that much"} would be more than it carries.`
      : `This transfer moved ${q(e.value)} and ${q(e.allocated)} of it is already assigned${to}${total !== null ? `. Assigning ${q(c.amount as string)} more would count ${q(total)}` : ""}. A payment can only be counted once.`;
  },
  invoice_overallocated: (c) => {
    const i = c.invoice;
    if (!i) return "That would pay the invoice more than it is for.";
    const rest = BigInt(i.amount) - BigInt(i.allocated);
    return BigInt(i.allocated) === 0n
      ? `${i.name} is for ${q(i.amount)}. Assigning ${c.amount ? q(c.amount) : "that much"} would overpay it.`
      : `${i.name} is for ${q(i.amount)} and ${q(i.allocated)} is already assigned, leaving ${q(rest < 0n ? 0n : rest)}. Assigning ${c.amount ? q(c.amount) : "more"} would overpay it.`;
  },
};

export const rejectPlain = (code: RejectCode, ctx: RejectCtx = {}): string => REJECT_PLAIN[code](ctx);

// -------------------------------------------------------------------------------------------------------------------
// pain.001

export const PAIN001_PLAIN: Record<Pain001ErrorCode, string> = {
  input_too_large: "That file is too large for a pain.001 payment file.",
  xml_malformed: "That isn't well-formed XML, so it can't be read.",
  doctype_forbidden: "That file declares a DOCTYPE. RemitWeft refuses those, because they can hide external content.",
  unsupported_xml_feature: "That file uses an XML feature (CDATA, processing instructions or similar) that a payment file doesn't need and RemitWeft refuses.",
  bad_entity: "That file contains a character reference or entity that isn't valid.",
  entity_in_plain_field: "A field that must be plain text (an amount, id or address) contains an XML entity.",
  wrong_namespace: "That doesn't look like a pain.001 file: the <Document> element is missing or declares another namespace.",
  unsupported_version: "Only pain.001.001.09 is supported. This file is another version.",
  missing_element: "A required element is missing from the file.",
  unexpected_repeat: "An element that should appear once appears more than once.",
  empty_field: "A required field is empty.",
  field_too_long: "A field is longer than any payment file should need.",
  no_instructions: "The file has no payment instructions.",
  amount_invalid: "An amount isn't a plain decimal number. Use digits and one decimal point, like 25.00.",
  amount_precision: "An amount has more than 6 decimals. QUSDC has 6.",
  amount_zero: "An amount is zero. Instructions must be for more than 0.",
  amount_out_of_range: "An amount is larger than RemitWeft accepts.",
  currency_unsupported: 'Only QUSDC is supported. An amount is in another currency (Ccy must be "QUSDC").',
  wallet_invalid: "A wallet address isn't valid. Use 0x followed by 40 hex characters.",
  uetr_invalid: "A UETR isn't a valid UUID, or is the all-zero one.",
  duplicate_instruction: "The same payment id (PmtInfId and EndToEndId) appears twice in the file.",
  duplicate_uetr: "Two instructions share one UETR. A UETR identifies exactly one payment.",
  count_mismatch: "The transaction count in the file doesn't match the instructions it contains.",
  ctrlsum_mismatch: "The control sum in the file doesn't match the sum of its instructions.",
  count_invalid: "A transaction count in the file isn't a valid number.",
  forbidden_character: "That file contains a control, direction-changing or invisible character, which RemitWeft refuses because it can make text look different from what it is.",
  source_invalid: "That import source isn't allowed.",
  gateway_record_missing: "A gateway record id is required for gateway imports, and there isn't one.",
};

export function pain001Plain(e: Pain001Error): string {
  const base = PAIN001_PLAIN[e.code] ?? "That file couldn't be read as pain.001.";
  const detail = e.message.length > 240 ? `${e.message.slice(0, 237)}…` : e.message;
  return `${base} (${detail})`;
}

// -------------------------------------------------------------------------------------------------------------------
// ledger input (malformed data rather than a business rule)

export const INPUT_PLAIN = {
  ledger_invalid: "The ledger settings aren't valid.",
  batch_invalid: "That batch of instructions is malformed, so nothing was imported.",
  instruction_invalid: "An instruction in that batch is malformed, so nothing was imported.",
  event_invalid: "That transfer's data is malformed, so it wasn't recorded.",
  event_conflict: "That transfer is already recorded with different data. Nothing was changed.",
  allocation_invalid: "That signed allocation is malformed, so it wasn't recorded.",
  report_invalid: "That isn't a well-formed RemitWeft report, so it couldn't be loaded as a ledger.",
  // exhaustive by type: a code added to core's LedgerInputError that is missing here fails the build
} as const satisfies Record<LedgerInputError["code"], string>;

/** a sentence for any ledger-input failure, with the engine's own detail when it has one */
export const inputPlain = (e: LedgerInputError): string => `${INPUT_PLAIN[e.code]}${e.message ? ` (${e.message.length > 240 ? `${e.message.slice(0, 237)}…` : e.message})` : ""}`;

/** why a ledger fails its own rules, for the one place that refuses to build a report (the first failure is the one shown) */
export function ruleFailurePlain(code: string): string {
  switch (code) {
    case "reference_displaced":
      return "A signed allocation no longer counts because a payment that carries another invoice's reference has priority for that money. Withdraw it, then build the report.";
    case "event_overallocated":
    case "invoice_overallocated":
      return "A signed allocation doesn't fit the amount left on its transfer or invoice. Withdraw it, then build the report.";
    case "duplicate_uetr":
      return "Two invoices share one payment reference (UETR), so a payment could settle the wrong one. Remove one of them before building a report.";
    default:
      return "The ledger doesn't pass its own accounting rules, so no report was built.";
  }
}

/** an invoice in an import that could not be added to the ledger, and why */
export function importConflictPlain(code: "instruction_conflict" | "duplicate_uetr", name: string): string {
  return code === "duplicate_uetr"
    ? `${name} uses the payment reference (UETR) of another invoice already on this ledger, so it wasn't imported. A reference identifies exactly one invoice; otherwise one payment could settle the wrong one.`
    : rejectPlain("instruction_conflict", { invoice: { name, amount: "0", allocated: "0" } });
}

/**
 * A signed allocation that no longer counts, in a sentence that says what to do.
 *  - "reference_displaced": a payment that carries another invoice's reference has priority for that money (SPEC 6.2).
 *  - "over_cap": the allocation doesn't fit the amount left on the transfer or the invoice; no payment reference is involved.
 */
export function displacedPlain(reason: "reference_displaced" | "over_cap", a: { amount: string; transfer: string; invoice: string }): string {
  const head = `The signed allocation of ${a.amount} QUSDC from transfer ${a.transfer} to ${a.invoice} no longer counts`;
  return reason === "reference_displaced"
    ? `${head}: a payment that carries another invoice's reference has priority for that money. Withdraw it to make the report valid again.`
    : `${head}: it doesn't fit the amount left on the transfer or the invoice (no payment reference is involved). Withdraw it to make the report valid again.`;
}

// -------------------------------------------------------------------------------------------------------------------
// chain reads

export const CHAIN_PLAIN: Record<ChainErrorCode, string> = {
  rpc_unavailable: "QIE couldn't be reached from this browser, or the sources disagreed. Nothing was recorded. Try again in a moment.",
  wrong_chain: "That RPC isn't QIE mainnet (chain 1990).",
  tx_not_found: "QIE doesn't know that transaction. It may be a typo, still pending, or on another network.",
  tx_failed: "That transaction failed on chain (it reverted), so no transfer happened.",
  not_enough_confirmations: "That transaction is too new. It needs 2 confirmations before it counts. Try again in a minute.",
  log_not_found: "That transaction has no log at that position.",
  not_qusdc_transfer: "That isn't a QUSDC transfer. The log wasn't emitted by the QUSDC token, or isn't a Transfer.",
  malformed_log: "The Transfer log on chain is malformed, so it can't be read.",
  bad_anchor_response: "The contract at that address doesn't answer like a ReportAnchor.",
};

export const chainPlain = (code: ChainErrorCode | string): string => (CHAIN_PLAIN as Record<string, string>)[code] ?? `QIE returned ${code}.`;

// -------------------------------------------------------------------------------------------------------------------
// report level, used by the verifier: one plain clause per code (lowercase, no final stop; the verifier joins them)

/** the verifier's own table is the single source: a code it adds is covered here the moment it ships */
export const REPORT_CODE_PLAIN: Record<string, string> = CODE_PLAIN;

export const describeReportCode = (code: string): string => REPORT_CODE_PLAIN[code] ?? code;
