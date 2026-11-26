import { TRUST_MEANING, TRUST_WORD, type TrustedAnchorInfo } from "../lib/anchor";
import { DotChip } from "./ui";

type Trust = TrustedAnchorInfo["trust"];

const DOT: Record<Trust, string> = { pinned: "bg-chain", configured: "bg-chain", "user-supplied": "bg-hint", none: "bg-current opacity-35" };

/** Where a registry's address came from, as a chip: pinned, configured, supplied by you, or none. */
export function TrustChip({ trust }: { trust: Trust }) {
  return (
    <DotChip dot={DOT[trust]} className={`w-fit ${trust === "user-supplied" ? "text-hint" : trust === "none" ? "text-muted" : "text-bone"}`} title={TRUST_MEANING[trust]}>
      <span data-testid="trust-chip" data-trust={trust}>
        {TRUST_WORD[trust]}
      </span>
    </DotChip>
  );
}
