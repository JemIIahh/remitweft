import { resolveTrustedAnchor, type TrustedAnchorInfo } from "../engine/anchor";

export type { TrustedAnchorInfo };

/**
 * The ReportAnchor this build trusts, and why: the address pinned in @remitweft/core once the
 * contract is deployed, else the one configured at build time (`VITE_ANCHOR_ADDRESS`), else none.
 * The engine decides (`engine/anchor.ts`); the pages only say what it decided. An address written
 * inside a report is never trusted.
 */
export const trustedAnchor = (src?: Parameters<typeof resolveTrustedAnchor>[0]): TrustedAnchorInfo => (src ? resolveTrustedAnchor(src) : resolveTrustedAnchor());

/** The trusted ReportAnchor's address, or null: until there is one, the anchor is "not deployed yet". */
export const anchorAddress = (info: TrustedAnchorInfo = resolveTrustedAnchor()): string | null => info.address;

export const ANCHOR_NOT_DEPLOYED = "not deployed yet";

/** How the pages name where a registry's address came from. */
export const TRUST_WORD: Record<TrustedAnchorInfo["trust"], string> = {
  pinned: "Pinned in this build",
  configured: "Configured for this deployment",
  "user-supplied": "Supplied by you",
  none: "No trusted registry",
};

/** One sentence on what that trust means for a report. */
export const TRUST_MEANING: Record<TrustedAnchorInfo["trust"], string> = {
  pinned: "The one real contract, compiled into the app. A report that names any other is invalid.",
  configured: "Set when this site was built. A report that names any other is invalid.",
  "user-supplied": "Typed in by you, for this ledger only, and flagged on it. Nothing vouches for it but you.",
  none: "No registry is trusted yet, so a mainnet report cannot be called valid: its verdict is undetermined.",
};
