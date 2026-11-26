import type { EvidenceLabel } from "@remitweft/core";
import { Knot } from "./board/Knot";
import { CARD, EvidenceChip, MICRO } from "./ui";

export const FACTS: ReadonlyArray<{ kind: EvidenceLabel; title: string; text: string; by: string }> = [
  {
    kind: "CHAIN",
    title: "Read from QIE",
    text: "A QUSDC transfer, and the reference its transaction carries, if it carries one. Anyone can read it again by transaction hash.",
    by: "QIE mainnet",
  },
  {
    kind: "SIGNER",
    title: "A signer's word",
    text: "A signed allocation that names the invoice, the transfer and the amount. It says what a plain transfer cannot: which invoice it was for.",
    by: "The signer's key",
  },
  {
    kind: "IMPORTED",
    title: "From the file",
    text: "The pain.001 instruction: invoice, supplier, amount owed. It is never checked against the chain, and never shown as verified.",
    by: "The treasury",
  },
];

const WARP = "absolute top-0 bottom-0 w-px bg-linear-to-b from-white/40 from-60% to-transparent";
const WEFT = "absolute top-1/2 right-0 left-0 h-px bg-linear-to-r from-white from-70% to-transparent";

/**
 * Each fact, as threads: a transfer the chain vouches for runs across; a signer ties one crossing;
 * the file's invoices only hang, tied to nothing.
 */
function FactThreads({ kind }: { kind: EvidenceLabel }) {
  return (
    <div aria-hidden="true" className="relative h-24">
      <i className={`${WARP} left-[30%]`} />
      <i className={`${WARP} left-[70%]`} />
      {kind === "IMPORTED" ? null : <i className={`${WEFT} ${kind === "CHAIN" ? "shadow-[0_0_12px_rgb(255_255_255/0.5)]" : "opacity-50"}`} />}
      {kind === "CHAIN" ? (
        <span className="absolute top-1/2 left-[30%] -translate-x-1/2 -translate-y-1/2">
          <Knot state="lit" ink="chain" />
        </span>
      ) : null}
      {kind === "SIGNER" ? (
        <>
          <span className="absolute top-1/2 left-[30%] -translate-x-1/2 -translate-y-1/2">
            <Knot state="lit" ink="signer" />
          </span>
          <span className="absolute top-1/2 left-[70%] -translate-x-1/2 -translate-y-1/2">
            <Knot state="plain" />
          </span>
        </>
      ) : null}
    </div>
  );
}

/** The three kinds of fact, as three cards: what each is, and who vouches for it. */
export function FactBlocks({ heading = "h3", className = "" }: { heading?: "h2" | "h3"; className?: string }) {
  const Heading = heading;
  return (
    <ul className={`grid grid-cols-1 gap-6 md:grid-cols-3 ${className}`} data-testid="fact-blocks">
      {FACTS.map((fact) => (
        <li key={fact.kind} className={`${CARD} flex flex-col gap-4 p-6 sm:p-8`}>
          <EvidenceChip kind={fact.kind} className="w-fit" />
          <FactThreads kind={fact.kind} />
          <Heading className="text-2xl leading-tight font-bold tracking-tight text-bone">{fact.title}</Heading>
          <p className="text-[15px] leading-relaxed text-muted">{fact.text}</p>
          <p className="mt-auto flex items-center justify-between gap-4 border-t border-rule pt-6">
            <span className={MICRO}>Who vouches</span>
            <span className="text-[15px] text-bone">{fact.by}</span>
          </p>
        </li>
      ))}
    </ul>
  );
}
