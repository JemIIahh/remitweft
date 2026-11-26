import type { CSSProperties } from "react";
import { Icon, type IconName } from "../ui";

/** What a crossing of two threads shows. */
export type KnotState = "plain" | "hint" | "lit" | "reject" | "displaced" | "overcap";

const BASE = "grid shrink-0 place-items-center rounded-full transition-[background-color,border-color,box-shadow,transform] duration-300 motion-reduce:transition-none";

/**
 * The knot where a transfer's thread crosses an invoice's.
 *
 *   plain      a faint dot: the threads only cross
 *   hint       a dashed amber ring with a question mark: it could fit, and that proves nothing
 *   lit        a white disc with a soft white glow: evidence ties the two. A thin ring in the
 *              evidence's colour says which kind (CHAIN or SIGNER); `fill` under 1 draws only that
 *              share of the disc's rim, for a part payment
 *   reject     a red ring with a cross: the rules refused it
 *   displaced  a dashed red ring with a cross: a signature a reference struck out
 *   overcap    a dashed red ring with a rising arrow: a signature past a cap
 *
 * It is never told by colour alone: every state has its own shape and mark.
 */
export function Knot({ state, ink = "chain", fill = 1, size = 28, className = "" }: { state: KnotState; ink?: "chain" | "signer"; fill?: number; size?: number; className?: string }) {
  const box = { width: size, height: size } as CSSProperties;
  if (state === "plain") return <span aria-hidden="true" data-knot="plain" className={`${BASE} bg-white/35 ${className}`} style={{ width: 6, height: 6 }} />;
  if (state === "hint")
    return (
      <span aria-hidden="true" data-knot="hint" className={`${BASE} border border-dashed border-hint bg-black text-hint ${className}`} style={box}>
        <Icon name="question" size={13} />
      </span>
    );
  if (state === "lit") {
    const icon: IconName = ink === "signer" ? "pen" : "chain";
    const whole = fill >= 0.995;
    return (
      <span
        aria-hidden="true"
        data-knot="lit"
        data-ink={ink}
        className={`${BASE} relative text-black shadow-glow outline outline-1 outline-offset-[3px] ${ink === "signer" ? "outline-signer" : "outline-chain"} ${className}`}
        style={{ ...box, background: whole ? "#fff" : `conic-gradient(#fff ${Math.max(0.04, fill) * 360}deg, rgb(255 255 255 / 0.18) 0)` }}
      >
        {whole ? null : <i className="absolute inset-[3px] rounded-full bg-black" />}
        <Icon name={icon} size={13} className={whole ? "" : "relative text-bone"} />
      </span>
    );
  }
  const mark: IconName = state === "overcap" ? "over" : "cross";
  return (
    <span aria-hidden="true" data-knot={state} className={`${BASE} border bg-black text-bad ${state === "reject" ? "border-bad" : "border-dashed border-bad"} ${className}`} style={box}>
      <Icon name={mark} size={13} />
    </span>
  );
}
