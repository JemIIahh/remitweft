import { CHAIN_ID, MIN_CONFIRMATIONS, PAIN001_VERSION, QUSDC, REF_TAG } from "@remitweft/core";
import { ANCHOR_NOT_DEPLOYED, anchorAddress } from "../../lib/anchor";
import { checksum, shortHex } from "../../lib/format";

export interface PinnedFact {
  label: string;
  value: string;
  /** copied character by character (an address, a tag): set in mono */
  asWritten?: boolean;
}

/** Facts only: each is a pinned constant of the spec or of this build. Nothing here is a count or a reading. */
export function pinnedFacts(anchor: string | null = anchorAddress()): PinnedFact[] {
  return [
    { label: "Chain id", value: String(CHAIN_ID) },
    { label: "Token", value: `QUSDC ${shortHex(checksum(QUSDC), 6, 4)}`, asWritten: true },
    { label: "Verifier", value: "Read-only: no wallet, no key, no gas" },
    { label: "Reference tag", value: `RWFT ${REF_TAG}`, asWritten: true },
    { label: "Instructions", value: PAIN001_VERSION, asWritten: true },
    { label: "Confirmations", value: `${MIN_CONFIRMATIONS} minimum` },
    { label: "Anchor", value: anchor ? shortHex(checksum(anchor), 6, 4) : ANCHOR_NOT_DEPLOYED, asWritten: anchor !== null },
    { label: "QIE ISO gateway", value: "Not used, never claimed" },
    { label: "Demo data", value: "Local fixture" },
  ];
}
