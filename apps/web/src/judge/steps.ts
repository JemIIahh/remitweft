import type { ScenarioId } from "../engine";

export type ActionKind = "inspect-transfer" | "double-assign" | "sign-a" | "inspect-p" | "tamper" | "verify-bundled";

export interface JudgeStep {
  n: number;
  scenario: ScenarioId;
  /** the step's name on the dock: two words at most */
  dock: string;
  /** the page's headline at this step, and the second half of it, said quieter */
  title: string;
  muted: string;
  /** one or two sentences under the headline */
  text: string;
  cta: string;
  action: ActionKind;
  /** run the verifier as soon as the step opens */
  autoVerify?: boolean;
}

export const STEPS: JudgeStep[] = [
  {
    n: 1,
    scenario: "S1",
    dock: "One payment",
    title: "Two invoices, one payment.",
    muted: "Neither is marked paid.",
    text: "Kestrel is owed 50.00 twice. One 50.00 payment arrived, and it fits both invoices.",
    cta: "Inspect the transfer",
    action: "inspect-transfer",
  },
  {
    n: 2,
    scenario: "S2",
    dock: "Count it twice",
    title: "Try to count it twice.",
    muted: "The rules stop it.",
    text: "Assign that one payment to both invoices. The second is refused before it exists.",
    cta: "Assign the full amount to both",
    action: "double-assign",
  },
  {
    n: 3,
    scenario: "S3",
    dock: "Sign one",
    title: "Sign one allocation.",
    muted: "The signer's word, labelled.",
    text: "A treasury signer decides the payment was for INV-A. Their signature settles it, and the board says so.",
    cta: "Sign for INV-A",
    action: "sign-a",
  },
  {
    n: 4,
    scenario: "S4",
    dock: "Two partials",
    title: "Two partial payments.",
    muted: "No signature needed.",
    text: "Two 25.00 transfers each carried INV-P's reference in their calldata. The chain alone settles INV-P.",
    cta: "Inspect INV-P",
    action: "inspect-p",
  },
  {
    n: 5,
    scenario: "S6",
    dock: "Tamper",
    title: "Tamper with the report.",
    muted: "The verifier names the check.",
    text: "Change one thing in the disclosed report and run the verifier on the copy.",
    cta: "Choose a tamper",
    action: "tamper",
    autoVerify: true,
  },
  {
    n: 6,
    scenario: "S6",
    dock: "Verify",
    title: "Verify it yourself.",
    muted: "No wallet, no key, no gas.",
    text: "Anyone can run the same checks: in the browser, or with one command from a clone of the repository.",
    cta: "Verify the bundled report",
    action: "verify-bundled",
    autoVerify: true,
  },
];
