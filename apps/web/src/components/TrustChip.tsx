import { TRUST_MEANING, TRUST_WORD, type TrustedAnchorInfo } from "../lib/anchor";
import { Icon } from "./ui";

type Trust = TrustedAnchorInfo["trust"];

/**
 * Where a registry's address came from. `fixture` is the fifth: a recorded chain file's own
 * say-so, which only a local fixture run has.
 */
export type TrustKind = Trust | "fixture";

/**
 * One mark for each kind of trust, so that no two look alike and none is told by colour alone:
 *   pinned         a full jade disc: compiled into the app
 *   configured     a jade ring: set when the site was built, not compiled in
 *   user-supplied  an amber pen: typed by the person, vouched for by nobody else
 *   none           a dash: nothing is trusted
 *   fixture        an amber square: a local file says so
 */
export function TrustMark({ kind, className = "" }: { kind: TrustKind; className?: string }) {
  if (kind === "user-supplied") return <Icon name="pen" size={11} className={`text-hint ${className}`} />;
  if (kind === "none") return <Icon name="dash" size={11} className={`opacity-70 ${className}`} />;
  const shape = kind === "pinned" ? "rounded-full bg-chain" : kind === "configured" ? "rounded-full border-[1.5px] border-chain" : "rounded-[2px] bg-hint";
  return <span aria-hidden="true" data-mark={kind} className={`inline-block size-2 shrink-0 ${shape} ${className}`} />;
}

const INK: Record<Trust, string> = {
  pinned: "border-chain/45 text-bone",
  configured: "border-current/25 text-bone",
  "user-supplied": "border-dashed border-hint/70 text-hint",
  none: "border-dashed border-current/40 text-muted",
};

/** Where a registry's address came from, as a chip: pinned, configured, supplied by you, or none. */
export function TrustChip({ trust }: { trust: Trust }) {
  return (
    <span
      title={TRUST_MEANING[trust]}
      className={`inline-flex w-fit shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-[5px] font-mono text-[10.5px] leading-none tracking-[0.12em] whitespace-nowrap uppercase ${INK[trust]}`}
    >
      <TrustMark kind={trust} />
      <span data-testid="trust-chip" data-trust={trust}>
        {TRUST_WORD[trust]}
      </span>
    </span>
  );
}
