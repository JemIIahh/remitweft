import { ChainError } from "@remitweft/chain";
import { clean } from "./shell.js";
import type { Address, Hex32, LedgerConfig } from "@remitweft/core";
import type { CliReader } from "./context.js";
import { explainChainFailure } from "./explain.js";
import { checksum, shortAddr } from "./format.js";

/**
 * SPEC §7: a wallet counts as a payer of a ledger only if the wallet itself called `bindPayer(ledgerId)` on the
 * ReportAnchor. The verifier rejects a report whose `ledger.payers` are not bound to it (`payer_not_bound`), so the
 * CLI reads the binding of every payer and says so plainly BEFORE anyone anchors anything.
 */
export type BindingState =
  /** bound to this ledger: fine */
  | "bound_here"
  /** bound to a different ledger, forever: this ledger can never use that wallet */
  | "bound_elsewhere"
  /** not bound yet: run `remitweft payer bind` */
  | "unbound"
  /** the verifier address has no contract code at the pinned block */
  | "no_contract"
  /** the chain could not be read (or this reader cannot read bindings): nothing is proven either way */
  | "unreadable";

export interface PayerBinding {
  payer: Address;
  state: BindingState;
  /** the ledger the wallet is bound to, when it is */
  boundTo: Hex32 | null;
  /** one plain sentence */
  message: string;
  /** the payer address holds contract code at the pinned block (a contract wallet, not an ordinary key); `bindPayer` then ran through that contract */
  contractWallet?: boolean | undefined;
  atBlock?: number | undefined;
  sources?: number | undefined;
}

const BIND_HINT = "Run `remitweft payer bind`, send the printed command from that wallet, wait for 2 confirmations, then check `remitweft payer status`.";

const checkFailed = (reason: string): string => `could not check payer binding: ${clean(reason)}`;

/** Every payer `unreadable` for one shared reason (the reader itself could not be built, e.g. a bad --rpc). */
export function unreadableBindings(cfg: LedgerConfig, reason: string): PayerBinding[] {
  return cfg.ledger.payers.map((payer) => ({ payer, state: "unreadable" as const, boundTo: null, message: checkFailed(reason) }));
}

/** Never throws: every failure, expected or not, becomes an `unreadable` row with the reason, so a caller can always carry on. */
export async function readPayerBindings(reader: CliReader, cfg: LedgerConfig): Promise<PayerBinding[]> {
  const out: PayerBinding[] = [];
  for (const payer of cfg.ledger.payers) {
    out.push(await readOne(reader, cfg, payer));
  }
  return out;
}

async function readOne(reader: CliReader, cfg: LedgerConfig, payer: Address): Promise<PayerBinding> {
  const who = checksum(payer);
  try {
    const r = await reader.readPayerLedger(cfg.verifier, payer);
    const base = { payer, atBlock: r.atBlock, sources: r.sources, ...(r.payerHasCode ? { contractWallet: true } : {}) };
    if (!r.hasCode) {
      return { ...base, state: "no_contract", boundTo: null, message: `${who}: there is no contract at the verifier address ${checksum(cfg.verifier)} (block ${r.atBlock}), so nothing can be bound. Deploy ReportAnchor first, or check the --verifier given to \`init\`.` };
    }
    if (r.ledgerId === null) {
      return { ...base, state: "unbound", boundTo: null, message: `${who} is NOT bound to this ledger, so the verifier will reject this report: payer_not_bound. ${BIND_HINT}` };
    }
    if (r.ledgerId.toLowerCase() === cfg.ledger.id.toLowerCase()) {
      return { ...base, state: "bound_here", boundTo: r.ledgerId, message: `${who} is bound to this ledger.` };
    }
    return {
      ...base,
      state: "bound_elsewhere",
      boundTo: r.ledgerId,
      message: `${who} is bound to a DIFFERENT ledger (${r.ledgerId}). A wallet belongs to exactly one ledger, forever, so this ledger can never count its payments, and the verifier will reject this report: payer_not_bound. Use another wallet as the payer (\`remitweft init\` with that address).`,
    };
  } catch (e) {
    if (e instanceof ChainError) {
      return { payer, state: "unreadable", boundTo: null, message: checkFailed(`${explainChainFailure(e.code, e.detail)} [${e.code}]`) };
    }
    return { payer, state: "unreadable", boundTo: null, message: checkFailed(e instanceof Error ? e.message : String(e)) };
  }
}

/**
 * A payer that is a contract: its binding is only as strong as that contract's own call policy, because the contract is
 * what called `bindPayer`. Not a refusal (a guarded multisig such as Safe is a fine payer); one plain line, once per such payer.
 */
export const contractWalletNote = (payer: Address): string =>
  `${checksum(payer)} is a contract wallet: its binding is only as strong as the contract's own call policy. A guarded multisig (such as Safe) is fine; an open relay can be bound by anyone.`;

export const contractWalletNotes = (bs: PayerBinding[]): string[] => bs.filter((b) => b.contractWallet === true).map((b) => contractWalletNote(b.payer));

/** The one-line labels used in tables. */
export function bindingLabel(b: PayerBinding): string {
  switch (b.state) {
    case "bound_here":
      return "bound to this ledger";
    case "bound_elsewhere":
      return "bound to ANOTHER ledger";
    case "unbound":
      return "NOT bound";
    case "no_contract":
      return "no contract at the verifier";
    default:
      return "could not check";
  }
}

export const allBoundHere = (bs: PayerBinding[]): boolean => bs.length > 0 && bs.every((b) => b.state === "bound_here");

/** The loud block `status` and `report build` print when something is not bound. Empty when all are fine. Unreadable rows are not here: see `bindingCheckFailures`. */
export function bindingWarnings(bs: PayerBinding[]): string[] {
  return bs.filter((b) => b.state !== "bound_here" && b.state !== "unreadable").map((b) => b.message);
}

/** Everything that is not bound to this ledger, unreadable included: what `report build` refuses on (it cannot anchor what it could not check). */
export function bindingProblems(bs: PayerBinding[]): string[] {
  return bs.filter((b) => b.state !== "bound_here").map((b) => b.message);
}

/** "could not check payer binding: <reason>", once per distinct reason (every payer usually fails the same way). */
export function bindingCheckFailures(bs: PayerBinding[]): string[] {
  return [...new Set(bs.filter((b) => b.state === "unreadable").map((b) => b.message))];
}

export const shortBinding = (b: PayerBinding): string => `${shortAddr(b.payer)} ${bindingLabel(b)}`;
