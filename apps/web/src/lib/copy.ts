// Words that more than one page says, kept in one place so that they stay the same everywhere.

/**
 * SPEC section 8, word for word: what a verification proves and what it cannot. The verifier
 * prints the same text at the end of every run; `verify.test.ts` holds this copy to the engine's.
 */
export const LIMITS = {
  proves: [
    "the disclosed ledger is internally consistent",
    "the cited events are real QUSDC transfers on chain 1990",
    "each signed allocation came from an authorized signer",
    "the disclosed report is the one the owner anchored",
  ],
  cannotProve: [
    "that the treasury disclosed every invoice it owes",
    "that an IMPORTED invoice is genuine",
    "that a plain transfer was meant for a given invoice (that is exactly what the signature says)",
    "that a later report still contains everything an earlier report disclosed (every anchor is permanent, so compare the reports of consecutive sequence numbers yourself)",
  ],
} as const;

/** The rule the whole product stands on, in one sentence. */
export const RULE =
  "A transfer alone never settles an invoice. It takes a reference carried in the payment's calldata, or an allocation signed by an authorized treasury signer.";

/** The line that is never left out where a gateway could be assumed. */
export const NO_GATEWAY = "RemitWeft never claims the QIE ISO 20022 gateway processed anything.";

export const FIXTURE_LINE =
  "Made-up transactions on a local chain. Nothing here was read from QIE mainnet, and the QIE ISO 20022 gateway processed none of it.";

export const CLI_COMMAND = "npx remitweft-verify ./report.json";
