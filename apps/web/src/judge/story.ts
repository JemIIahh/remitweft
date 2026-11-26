// What the judge path's one light card says at each step: the step's key message, worked out from
// the ledger as it stands, so that it changes when the viewer acts.

import type { LedgerView } from "@remitweft/core";
import type { VerifyReport } from "../engine";
import { formatQusdc } from "../lib/format";
import { checkStatus, verdictOf } from "../lib/verify";
import type { ActionKind } from "./steps";

export interface StepMessage {
  /** the line said large */
  head: string;
  /** the sentence under it */
  body: string;
  /** the machine code of a refusal or a failed check, when there is one */
  code?: string;
  tone: "plain" | "hint" | "bad" | "ok";
}

export interface StepFacts {
  view: LedgerView;
  /** the last rejection the rules gave, if any */
  rejection: { code: string; plain: string } | null;
  /** the verifier's last report, if it has run */
  report: VerifyReport | null;
}

const fmt = (units: string | bigint) => formatQusdc(units);

export function stepMessage(action: ActionKind, { view, rejection, report }: StepFacts): StepMessage {
  const received = BigInt(view.totals.unallocatedOnChain);
  const owed = BigInt(view.totals.outstanding);
  const stillOwed = owed > received ? owed - received : 0n;
  const unresolved = view.invoices.filter((i) => i.status === "unresolved");
  const fits = Math.max(0, ...view.events.map((e) => e.candidateInvoices.length));
  const signed = view.invoices.find((i) => i.allocations.some((a) => a.label === "SIGNER"));

  switch (action) {
    case "inspect-transfer":
      if (unresolved.length > 0) {
        return {
          head: `${fmt(received)} received. ${fmt(stillOwed)} still owed.`,
          body: fits >= 2 ? `Unresolved: the payment fits ${fits} invoices and nothing proves which one it was for.` : `Unresolved: the payment fits ${unresolved[0]?.endToEndId}, and nothing ties it to that invoice.`,
          tone: "hint",
        };
      }
      return { head: `${fmt(view.totals.allocated)} settled by evidence.`, body: "Nothing on this ledger is waiting on a decision.", tone: "ok" };

    case "double-assign":
      if (rejection) return { head: "Refused.", body: rejection.plain, code: rejection.code, tone: "bad" };
      return { head: "One payment, two invoices?", body: `Assign the full ${fmt(view.events[0]?.value ?? "0")} to both and watch the rules.`, tone: "plain" };

    case "sign-a":
      if (signed) {
        const other = view.invoices.find((i) => i.invoiceKey !== signed.invoiceKey);
        return {
          head: `${signed.endToEndId} is ${signed.status === "settled" ? "settled" : "partly paid"}.`,
          body: `By a signature, labelled SIGNER. The transfer itself is still CHAIN fact.${other ? ` ${other.endToEndId} has no payment left to count, so it is ${other.status}.` : ""}`,
          tone: "ok",
        };
      }
      return { head: "Who says it was INV-A?", body: "A treasury signer does. Sign the allocation and the board marks it SIGNER, never CHAIN.", tone: "plain" };

    case "inspect-p": {
      const p = view.invoices.find((i) => i.status === "settled" && i.allocations.every((a) => a.label === "CHAIN"));
      if (p) return { head: `${p.endToEndId}: settled, zero signatures.`, body: `${p.allocations.length} transfers each carry its reference in their calldata. Anyone can re-read that from the chain.`, tone: "ok" };
      return { head: "Paid by reference.", body: "A transfer that carries an invoice's reference in its calldata settles it with no signature.", tone: "plain" };
    }

    case "tamper": {
      if (report?.tampered) {
        const verdict = verdictOf(report);
        const failed = report.checks.find((c) => checkStatus(c) === "fail");
        if (verdict === "invalid" && failed) return { head: "Caught.", body: failed.plain, ...(failed.code ? { code: failed.code } : {}), tone: "bad" };
      }
      return { head: "Change one thing.", body: "Pick a tamper below. The verifier runs on a modified copy, and your ledger is never changed.", tone: "plain" };
    }

    case "verify-bundled":
      return {
        head: "Don't take our word for it.",
        body: "This scenario ships with the repository as a report and its recorded chain. Verify that pair in the browser, or with the command line.",
        tone: "plain",
      };
  }
}
