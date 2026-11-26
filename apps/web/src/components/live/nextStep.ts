// What the live ledger's one light card says: the next thing to do, worked out from the workspace
// as it stands. Pure, so that every state of a ledger has words and a test.

import { formatQusdc } from "../../lib/format";
import { VALID_WORDING, validStrength } from "../../lib/verdictStrength";
import { verdictOf } from "../../lib/verify";
import type { Gate, PayerBinding, WorkspaceState } from "../../workspace/api";

export type NextAction = "import" | "read-bindings" | "bind" | "pay" | "allocate" | "withdraw" | "build" | "anchor" | "verify" | "download" | "confirm-registry" | "recheck";

export interface NextStep {
  id: string;
  /** the line said large */
  head: string;
  /** the sentence under it */
  body: string;
  /** a machine code, when the step is about a refusal */
  code?: string;
  /** the one thing to do, and its words; null when there is nothing to press */
  action: { kind: NextAction; label: string } | null;
  /** whether it can be done now, and why not when it cannot */
  gate: Gate;
  tone: "plain" | "hint" | "bad" | "ok";
}

const OPEN: Gate = { ok: true };

/** How the ledger's paying wallets stand, taken together: the worst of them decides. */
export function bindingSummary(state: Pick<WorkspaceState, "ledger" | "payerBindings">): PayerBinding | "none" {
  const payers = state.ledger?.payers ?? [];
  if (payers.length === 0) return "none";
  const all = payers.map((p) => state.payerBindings[p] ?? "unknown");
  if (all.includes("bound-elsewhere")) return "bound-elsewhere";
  if (all.includes("unknown")) return "unknown";
  if (all.includes("unbound")) return "unbound";
  return "bound-here";
}

/**
 * The rule behind a signature that stopped counting, in two sentences. Which signature, which transfer
 * and which invoice is said once, by the notice above the board, in the workspace's own words.
 */
const DISPLACED_RULE = {
  reference_displaced: "A payment that names its own invoice wins over a signer's word. Withdraw the signature it displaced, and a report can be built again.",
  over_cap: "It does not fit the amount left on its transfer or its invoice. No payment reference is involved. Withdraw it, and a report can be built again.",
} as const;

export function nextStep(state: WorkspaceState): NextStep {
  const { view, ledger, gates } = state;
  const account = state.wallet.status === "connected" ? state.wallet.account : null;

  // A ledger put back from this browser's storage, with a registry nothing vouches for: before anything else,
  // because until it is confirmed nothing is sent to it, signed for it or verified against it.
  if (ledger && ledger.verifier && ledger.anchorConfirmed === false) {
    return {
      id: "confirm-registry",
      head: "Confirm this ledger's registry.",
      body: "It came back from this browser's storage with a typed-in address. Until you enter that address again, nothing is sent to it, signed for it or verified against it.",
      code: "anchor_unconfirmed",
      action: { kind: "confirm-registry", label: "Confirm it" },
      gate: OPEN,
      tone: "hint",
    };
  }

  if (state.displaced.length > 0) {
    const first = state.displaced[0];
    // why the first one stopped counting: a reference won its place, or it runs over a cap with no reference involved
    const reason = first?.reason ?? "reference_displaced";
    return {
      id: "displaced",
      head: state.displaced.length === 1 ? "A signature no longer counts." : `${state.displaced.length} signatures no longer count.`,
      body: DISPLACED_RULE[reason],
      code: reason,
      action: { kind: "withdraw", label: "Withdraw it" },
      gate: OPEN,
      tone: "bad",
    };
  }

  // Transfers the saved draft carried, not yet confirmed by the chain. While they are being read the totals are
  // not the whole story, so nothing else is offered; where QIE could not be read, reading again is the thing to do.
  // (One QIE does not know stays listed and counted for nothing: there is nothing to press about it.)
  const saved = state.unverifiedTransfers ?? [];
  const checking = saved.filter((t) => t.status === "checking").length;
  const unreachable = saved.filter((t) => t.status === "unreachable").length;
  if (checking > 0) {
    return {
      id: "saved-checking",
      head: checking === 1 ? "Reading a saved transfer again." : `Reading ${checking} saved transfers again.`,
      body: "They came back with this ledger's saved draft. A saved copy is not a chain fact: each counts only once QIE shows the very same transfer.",
      action: null,
      gate: OPEN,
      tone: "plain",
    };
  }
  if (unreachable > 0) {
    return {
      id: "saved-unreachable",
      head: "QIE could not be read.",
      body: `${unreachable === 1 ? "A saved transfer is" : `${unreachable} saved transfers are`} not counted yet, and a report cannot be built until ${unreachable === 1 ? "it has" : "they have"} been read from the chain again.`,
      code: "transfers_unverified",
      action: { kind: "recheck", label: unreachable === 1 ? "Read it again" : "Read them again" },
      gate: OPEN,
      tone: "hint",
    };
  }

  if (!view || view.invoices.length === 0) {
    return {
      id: "import",
      head: "Import what you instructed.",
      body: "A pain.001.001.09 file, or a sample you describe. It arrives labelled IMPORTED, and nothing is sent anywhere.",
      action: { kind: "import", label: "Import pain.001" },
      gate: gates.import,
      tone: "plain",
    };
  }

  // The paying wallets come before the payments: a transfer counts only from a wallet bound to this ledger.
  if (ledger?.verifier) {
    const binding = bindingSummary(state);
    if (binding === "bound-elsewhere") {
      return {
        id: "bound-elsewhere",
        head: "A paying wallet serves another ledger.",
        body: "It bound itself elsewhere, and a binding is permanent. Its payments can never count here, so no report can be built with it as a payer.",
        code: "payer_not_bound",
        action: null,
        gate: OPEN,
        tone: "bad",
      };
    }
    if (binding === "unknown") {
      return {
        id: "read-bindings",
        head: "Read the paying wallets from the chain.",
        body: "A wallet's payments count only once it has bound itself to this ledger. The chain says whether it has.",
        action: { kind: "read-bindings", label: "Read from QIE" },
        gate: OPEN,
        tone: "plain",
      };
    }
    if (binding === "unbound") {
      const mine = account !== null && ledger.payers.includes(account) && state.payerBindings[account] === "unbound";
      return {
        id: "bind",
        head: "Bind the paying wallet.",
        body: mine
          ? "Once, and permanently: from then on this wallet serves only this ledger, and no other ledger can count its transfers."
          : "The wallet that pays must bind itself. Connect that wallet, and bind it from there.",
        action: mine ? { kind: "bind", label: "Bind this wallet" } : null,
        gate: gates.bindPayer,
        tone: "hint",
      };
    }
  }

  const unresolved = view.invoices.filter((i) => i.status === "unresolved");
  if (unresolved.length > 0) {
    const received = BigInt(view.totals.unallocatedOnChain);
    return {
      id: "allocate",
      head: `${formatQusdc(received)} received. Which invoice?`,
      body: `A plain transfer fits ${unresolved.length === 1 ? unresolved[0]?.endToEndId : `${unresolved.length} invoices`}, and nothing proves what it was for. A signer says; the board marks it SIGNER.`,
      action: { kind: "allocate", label: "Sign an allocation" },
      gate: gates.allocate,
      tone: "hint",
    };
  }

  const owed = view.invoices.filter((i) => BigInt(i.remaining) > 0n);
  if (owed.length > 0 && view.events.length === 0) {
    return {
      id: "pay",
      head: `${formatQusdc(view.totals.outstanding)} owed. Nothing paid.`,
      body: "Pay an invoice with its reference and the chain alone settles it. Or add a payment someone already sent, by its transaction hash.",
      action: { kind: "pay", label: "Pay an invoice" },
      gate: gates.pay,
      tone: "plain",
    };
  }

  if (!state.reportDraft && state.anchoring.status !== "anchored") {
    return {
      id: "build",
      head: owed.length > 0 ? `${formatQusdc(view.totals.allocated)} settled. ${formatQusdc(view.totals.outstanding)} still owed.` : `${formatQusdc(view.totals.allocated)} settled by evidence.`,
      body: "Freeze the ledger as a report. It says what is settled and by which kind of fact, and what is still owed.",
      action: { kind: "build", label: "Build the report" },
      gate: gates.buildReport,
      tone: owed.length > 0 ? "plain" : "ok",
    };
  }

  if (state.anchoring.status === "off") {
    return {
      id: "download",
      head: "The report is built.",
      body: state.anchoring.off ?? "Anchoring is off, so the report can be downloaded and not yet anchored.",
      action: { kind: "download", label: "Download report.json" },
      gate: OPEN,
      tone: "plain",
    };
  }

  if (state.anchoring.status !== "anchored") {
    return {
      id: "anchor",
      head: "Anchor its hash.",
      body: "Only the report's hash goes on chain, at this ledger's next position. Invoice ids and suppliers stay in the file.",
      action: { kind: "anchor", label: "Anchor on QIE" },
      gate: gates.anchor,
      tone: "plain",
    };
  }

  const result = state.verification.result;
  if (state.verification.status === "done" && result) {
    const verdict = verdictOf(result);
    if (verdict === "valid") {
      const strength = validStrength(result);
      const wording = VALID_WORDING[strength];
      return {
        id: "verified",
        head: strength === "pinned" ? "Verified, live." : wording.head,
        body: [wording.line, result.summary].filter(Boolean).join(" "),
        action: { kind: "download", label: "Download report.json" },
        gate: OPEN,
        tone: strength === "pinned" ? "ok" : "hint",
      };
    }
    const failed = result.checks.find((c) => c.status === "fail") ?? result.checks.find((c) => (c.status as string) === "unknown");
    return {
      id: verdict,
      head: verdict === "invalid" ? "The report does not verify." : "The verdict is undetermined.",
      body: failed?.plain ?? result.summary,
      ...(failed?.code ? { code: failed.code } : {}),
      action: { kind: "verify", label: "Verify again" },
      gate: gates.verify,
      tone: verdict === "invalid" ? "bad" : "hint",
    };
  }
  return {
    id: "verify",
    head: "Anchored. Now verify it.",
    body: "Every transfer is read again from QIE and the report is compared with the hash you anchored.",
    action: { kind: "verify", label: "Verify live" },
    gate: gates.verify,
    tone: "plain",
  };
}

/** What each kind of work is called while it runs, for the operation's panel. */
export const OPERATION_TITLE: Record<string, string> = {
  pay: "Paying",
  "bind-payer": "Binding the paying wallet",
  "read-bindings": "Reading the paying wallets",
  "add-transfer": "Adding a transfer",
  allocate: "Signing an allocation",
  "build-report": "Building the report",
  anchor: "Anchoring the report",
  verify: "Verifying",
  import: "Importing",
};

/** The kinds of work that send a transaction, and so pass through the wallet and the chain. */
export const SENDS_TRANSACTION = new Set(["pay", "bind-payer", "anchor"]);

export const BINDING_WORD: Record<PayerBinding, string> = {
  unknown: "Not read yet",
  unbound: "Not bound",
  "bound-here": "Bound to this ledger",
  "bound-elsewhere": "Bound to another ledger",
};
