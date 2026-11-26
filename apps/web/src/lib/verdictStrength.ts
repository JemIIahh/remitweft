import type { VerifyReport } from "../engine/api";

type Trust = NonNullable<VerifyReport["trust"]>;
type Run = { mode?: string; trust?: Partial<Trust> };

export type ValidStrength = "pinned" | "simulated" | "local" | "configured" | "supplied" | "unpinned";

export function validStrength({ mode, trust }: Run): ValidStrength {
  if (mode === "local-fixture" || trust?.simulated || trust?.basis === "fixture-declared") return "simulated";
  if (trust?.localChain) return "local";
  if (trust?.source === "user-supplied") return "supplied";
  if (trust?.source === "configured") return "configured";
  if (mode === "mainnet" && trust?.source === "pinned" && trust.pinned === true && trust.simulated === false && trust.localChain === false) return "pinned";
  return "unpinned";
}

/** What a VALID verdict says at each strength: its head, and the sentence that says what it was valid against. */
export const VALID_WORDING: Record<ValidStrength, { head: string; line: string | null }> = {
  pinned: { head: "Valid", line: null },
  local: { head: "Valid on a local chain", line: "The verifier read a local node." },
  simulated: { head: "Valid, simulated", line: "Read from a recorded chain file, not QIE mainnet." },
  configured: { head: "Valid, not pinned", line: "Valid against the registry configured for this site, not pinned." },
  supplied: { head: "Valid, not pinned", line: "Valid against a registry you supplied, not pinned." },
  unpinned: { head: "Valid, not pinned", line: "Valid, but not against the registry pinned in this build." },
};
