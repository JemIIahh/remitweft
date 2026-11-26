/**
 * The ONE place that decides which ReportAnchor contract is trusted.
 *
 *   1. `REPORT_ANCHOR` pinned in @remitweft/core (the real contract, compiled in)  -> "pinned"
 *   2. `VITE_ANCHOR_ADDRESS` set at build time                                      -> "configured"
 *   3. nothing                                                                      -> "none"
 *
 * An address written inside a report, or typed into the page, is never "trusted" in this sense. The workspace allows a manual
 * address only when this resolves to "none", and flags it "user-supplied".
 */
import { REPORT_ANCHOR, type Address } from "@remitweft/core";

export type PinnedTrust = "pinned" | "configured" | "none";

export interface TrustedAnchorInfo {
  address: Address | null;
  /** "user-supplied" = typed in by the person while nothing is pinned or configured; it is trusted for that ledger only */
  trust: PinnedTrust | "user-supplied";
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const ZERO = /^0x0{40}$/;

const usable = (v: string | null | undefined): Address | null => {
  const t = (v ?? "").trim();
  return ADDRESS.test(t) && !ZERO.test(t) ? (t.toLowerCase() as Address) : null;
};

export function resolveTrustedAnchor(
  src: { pinned?: string | null; configured?: string | undefined } = { pinned: REPORT_ANCHOR, configured: import.meta.env.VITE_ANCHOR_ADDRESS },
): TrustedAnchorInfo {
  const pinned = usable(src.pinned);
  if (pinned) return { address: pinned, trust: "pinned" };
  const configured = usable(src.configured);
  if (configured) return { address: configured, trust: "configured" };
  return { address: null, trust: "none" };
}

export const noAnchorPlain = "ReportAnchor is not deployed yet: anchoring is off.";
