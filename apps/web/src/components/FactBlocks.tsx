import type { EvidenceLabel } from "@remitweft/core";
import type { SwatchName } from "../art/scenes";
import { StillWeave } from "./StillWeave";
import { EvidenceChip, Micro } from "./ui";

const ART: Record<EvidenceLabel, SwatchName> = { CHAIN: "fact-chain", SIGNER: "fact-signer", IMPORTED: "fact-imported" };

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

/** The three kinds of fact, as three blocks: what each is, and who vouches for it. */
export function FactBlocks({ heading = "h3", className = "" }: { heading?: "h2" | "h3"; className?: string }) {
  const Heading = heading;
  return (
    <ul className={`grid grid-cols-1 gap-4 md:grid-cols-3 ${className}`} data-testid="fact-blocks">
      {FACTS.map((fact) => (
        <li key={fact.kind} className="relative isolate flex min-h-72 flex-col gap-4 overflow-hidden rounded-2xl border border-line bg-panel p-6 md:p-7">
          {/* The fact, as cloth: a weft the chain vouches for, a crossing a signer darned in, warps hanging on the file's word. */}
          <StillWeave name={ART[fact.kind]} className="absolute top-0 right-0 -z-10 h-44 w-[62%] [mask-image:linear-gradient(to_bottom,black_45%,transparent)]" />
          <EvidenceChip kind={fact.kind} className="w-fit bg-panel" />
          <Heading className="mt-24 text-2xl font-semibold tracking-[-0.03em] text-bone">{fact.title}</Heading>
          <p className="max-w-sm text-[14.5px] leading-relaxed text-muted">{fact.text}</p>
          <p className="mt-auto flex items-baseline justify-between gap-4 border-t border-line pt-4">
            <Micro as="span">Who vouches</Micro>
            <span className="text-[14px] text-bone">{fact.by}</span>
          </p>
        </li>
      ))}
    </ul>
  );
}
