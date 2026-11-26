import type { ScenarioId } from "../engine";

export type ActionKind = "inspect-transfer" | "double-assign" | "sign-a" | "inspect-p" | "tamper" | "download";

export interface JudgeStep {
  n: number;
  scenario: ScenarioId;
  /** label on the rail */
  rail: string;
  title: string;
  /** at most two short lines */
  lines: [string, string?];
  cta: string;
  action: ActionKind;
  /** run the verifier as soon as the step opens */
  autoVerify?: boolean;
}

export const CLI_COMMAND = "npx remitweft-verify ./report.json";

export const STEPS: JudgeStep[] = [
  {
    n: 1,
    scenario: "S1",
    rail: "Two invoices, one payment",
    title: "Two invoices, one payment",
    lines: ["Kestrel is owed 50.00 twice. One 50.00 payment arrived.", "It fits both invoices, so neither is marked paid."],
    cta: "Inspect the transfer",
    action: "inspect-transfer",
  },
  {
    n: 2,
    scenario: "S2",
    rail: "Try to count it twice",
    title: "Try to count it twice",
    lines: ["Assign that one payment to both invoices.", "The rules stop the second one before it exists."],
    cta: "Assign the full amount to both",
    action: "double-assign",
  },
  {
    n: 3,
    scenario: "S3",
    rail: "Sign one allocation",
    title: "Sign one allocation",
    lines: ["A treasury signer decides the payment was for INV‑A.", "Their signature settles it, and the board says so."],
    cta: "Sign for INV-A",
    action: "sign-a",
  },
  {
    n: 4,
    scenario: "S4",
    rail: "Two partial payments",
    title: "Two partial payments",
    lines: ["Two 25.00 transfers each carried INV‑P's reference.", "INV‑P is settled with no signature at all."],
    cta: "Inspect INV-P",
    action: "inspect-p",
  },
  {
    n: 5,
    scenario: "S6",
    rail: "Tamper with the report",
    title: "Tamper with the report",
    lines: ["Change one thing in the disclosed report.", "The verifier names the check that catches it."],
    cta: "Choose a tamper",
    action: "tamper",
    autoVerify: true,
  },
  {
    n: 6,
    scenario: "S6",
    rail: "Verify it yourself",
    title: "Verify it yourself",
    lines: ["Anyone can re-check this report against QIE.", "No wallet, no key, no gas."],
    cta: "Download report.json",
    action: "download",
    autoVerify: true,
  },
];

export const HONESTY_BULLETS = [
  "It reads the chain directly, by transaction hash. No wallet, no key, no gas.",
  "Edit the report and it fails with the exact reason, not a vague error.",
  "It can't prove the invoices are genuine or complete. That's the treasury's word, labelled IMPORTED.",
] as const;
