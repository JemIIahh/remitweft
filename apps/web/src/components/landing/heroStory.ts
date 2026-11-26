// The hero's story, as data: five stages of one small ledger (two 50.00 invoices to one supplier,
// one 50.00 transfer), and what the page says at each. The numbers are the demo fixture's.

import type { InvoiceStatus } from "@remitweft/core";

export const HERO_STAGES = ["instructed", "paid", "unresolved", "signed", "verified"] as const;
export type HeroStage = (typeof HERO_STAGES)[number];

/** Who the signer signs for at "signed": one invoice, the other, or (refused) both. */
export type HeroChoice = "A" | "B" | "both";

/** What each crossing of the hero is, for the knot drawn on it and the words under it. */
export type HeroCrossing = "none" | "plain" | "hint" | "signer" | "reject";

export function heroCrossings(stage: HeroStage, choice: HeroChoice): [HeroCrossing, HeroCrossing] {
  if (stage === "instructed") return ["none", "none"];
  if (stage === "paid") return ["plain", "plain"];
  if (stage === "unresolved") return ["hint", "hint"];
  if (stage === "signed" && choice === "both") return ["signer", "reject"];
  // Verified shows a report that verifies: the refused second signature never got into it.
  const picked = choice === "B" ? 1 : 0;
  return picked === 0 ? ["signer", "plain"] : ["plain", "signer"];
}

export const STAGE_LABEL: Record<HeroStage, string> = {
  instructed: "Instructed",
  paid: "Paid",
  unresolved: "Unresolved",
  signed: "Signed",
  verified: "Verified",
};

/** How long a stage holds while the hero plays on its own, in milliseconds. */
export const STAGE_MS: Record<HeroStage, number> = {
  instructed: 3600,
  paid: 3600,
  unresolved: 4800,
  signed: 5200,
  verified: 5200,
};

export const nextStage = (index: number) => (index + 1) % HERO_STAGES.length;

export interface StageCopy {
  /** the line the paper card says large */
  head: string;
  /** the sentence under it */
  body: string;
  /** a machine code the rules gave, when they refused */
  code?: string;
}

export function stageCopy(stage: HeroStage, choice: HeroChoice): StageCopy {
  switch (stage) {
    case "instructed":
      return { head: "100.00 owed.", body: "Two invoices from a pain.001 file. That is the treasury's word, and it is labelled IMPORTED." };
    case "paid":
      return { head: "50.00 arrived.", body: "One QUSDC transfer to the same supplier. The chain says it happened. It does not say what it was for." };
    case "unresolved":
      return { head: "50.00 received. 50.00 still owed. Which invoice?", body: "It fits both. A matching amount is a hint, not evidence, so neither is marked paid." };
    case "signed":
      if (choice === "both") return { head: "Refused.", body: "The transfer carries 50.00, not 100.00. The second signature is stopped before it exists.", code: "event_overallocated" };
      return {
        head: `A signer says ${choice === "B" ? "INV-B" : "INV-A"}.`,
        body: `An authorized treasury signer's signature settles it. ${choice === "B" ? "INV-A" : "INV-B"} is still owed.`,
      };
    case "verified":
      return { head: "Anyone can re-check it.", body: "The verifier re-reads the transfer, recovers the signature and compares the report with its anchored hash. No wallet, no key, no gas." };
  }
}

/** The two invoices' statuses at a stage, as the engine's rules give them. */
export function stageStatuses(stage: HeroStage, choice: HeroChoice): [InvoiceStatus, InvoiceStatus] {
  if (stage === "instructed" || stage === "paid") return ["outstanding", "outstanding"];
  if (stage === "unresolved") return ["unresolved", "unresolved"];
  return choice === "B" ? ["outstanding", "settled"] : ["settled", "outstanding"];
}
