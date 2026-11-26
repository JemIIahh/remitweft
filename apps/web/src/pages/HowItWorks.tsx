import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import type { InvoiceStatus } from "@remitweft/core";
import { CalldataStrip } from "../components/CalldataStrip";
import { FactBlocks } from "../components/FactBlocks";
import { useShellMode } from "../components/shell/ShellContext";
import { StillWeave } from "../components/StillWeave";
import { CARD, EvidenceChip, Icon, Micro, PRIMARY_SM, PageHead, SECONDARY_SM, SectionRule, StatusChip } from "../components/ui";
import { CHECK_PREVIEW, Limits } from "../components/VerifyChecks";
import { LIMITS, RULE } from "../lib/copy";

const STATUSES: ReadonlyArray<{ status: InvoiceStatus; rule: string; text: string }> = [
  { status: "settled", rule: "Σ allocations = amount", text: "Fully covered by a reference, a signature, or both." },
  { status: "partial", rule: "0 < Σ < amount", text: "Some of it is covered. The rest is still owed." },
  { status: "unresolved", rule: "Σ = 0, a transfer fits", text: "A payment could be for it, and nothing proves it. The honest middle." },
  { status: "outstanding", rule: "Σ = 0, nothing fits", text: "No evidence, and no transfer that could be evidence." },
];

/** One way a crossing comes to count: drawn as the weft meeting the warp. */
function Way({ kind, title, text, steps }: { kind: "CHAIN" | "SIGNER"; title: string; text: string; steps: string[] }) {
  return (
    <li className={`${CARD} grid grid-cols-1 content-start gap-4 p-6`}>
      <div className="flex items-center justify-between gap-3">
        <EvidenceChip kind={kind} />
        <span aria-hidden="true" className={`grid grid-cols-1 size-9 place-items-center rounded-md border ${kind === "CHAIN" ? "border-chain/60 bg-chain/15 text-chain" : "border-signer/60 bg-signer/15 text-signer"}`}>
          <Icon name={kind === "CHAIN" ? "chain" : "pen"} size={15} />
        </span>
      </div>
      <h3 className="text-xl leading-snug font-medium tracking-[-0.02em] text-bone">{title}</h3>
      <p className="text-[14px] leading-relaxed text-muted">{text}</p>
      <ol className="grid grid-cols-1 gap-2 border-t border-line pt-4">
        {steps.map((step, i) => (
          <li key={step} className="flex gap-3 text-[13.5px] leading-relaxed text-bone/90">
            <span aria-hidden="true" className="font-mono text-[11px] leading-[1.9] text-dim">
              {i + 1}
            </span>
            {step}
          </li>
        ))}
      </ol>
    </li>
  );
}

/** One beat of the story: what names what, a small picture of it, and a sentence. */
function Beat({ n, title, text, children }: { n: number; title: string; text: string; children: ReactNode }) {
  return (
    <li className={`${CARD} flex min-h-64 flex-col gap-4 p-6`}>
      <span aria-hidden="true" className="font-mono text-[12px] text-muted">
        {String(n).padStart(2, "0")}
      </span>
      <div className="mt-2">{children}</div>
      <h3 className="mt-auto text-xl leading-snug font-medium tracking-[-0.02em] text-bone">{title}</h3>
      <p className="text-[14px] leading-relaxed text-muted">{text}</p>
    </li>
  );
}

/** How it works, mostly in pictures: the three kinds of fact, the two ways a crossing counts, the reference, the checks, the limits. */
export default function HowItWorks() {
  useShellMode("none");
  return (
    <div className="grid grid-cols-1 gap-6" data-testid="how-page">
      <PageHead label="Learn · How it works" title="A transfer is not a paid invoice." muted="Evidence is." art={<StillWeave name="how" className="size-full" />}>
        {RULE}
      </PageHead>

      <section aria-labelledby="how-beats" className="grid grid-cols-1 gap-5 pt-2">
        <SectionRule n={1} id="how-beats" title="Three things, each naming one thing" aside="none of them a promise" />
        <ol className="grid grid-cols-1 gap-4 lg:grid-cols-3" data-testid="beats">
          <Beat n={1} title="The payment names its invoice" text="The treasury appends the instruction's own id to the payment. Anyone can read it back from the transaction.">
            <div className="flex items-stretch gap-1 font-mono text-[10.5px]" aria-hidden="true">
              <span className="flex-[3] rounded-md border border-line bg-ink px-2 py-2 text-muted">transfer(to, amount)</span>
              <span className="flex-1 rounded-md border border-chain/50 bg-chain/10 px-2 py-2 text-chain">RWFT</span>
              <span className="flex-[2] rounded-md border border-chain/50 bg-chain/10 px-2 py-2 text-chain">UETR</span>
            </div>
          </Beat>
          <Beat n={2} title="The wallet names its ledger" text="A paying wallet binds itself to one ledger, by its own transaction, once and for good. No other ledger can count its transfers.">
            <div className="flex items-center gap-2 font-mono text-[10.5px]" aria-hidden="true">
              <span className="rounded-md border border-line bg-ink px-2 py-2 text-bone">wallet</span>
              <span className="h-px flex-1 bg-chain/60" />
              <span className="rounded-md border border-chain/50 bg-chain/10 px-2 py-2 text-chain">bindPayer</span>
              <span className="h-px flex-1 bg-chain/60" />
              <span className="rounded-md border border-line bg-ink px-2 py-2 text-bone">one ledger</span>
            </div>
          </Beat>
          <Beat n={3} title="The report names one registry" text="The verifier trusts one ReportAnchor, pinned in the build. A report that names another is invalid, however consistent it is there.">
            <div className="grid grid-cols-1 gap-1 font-mono text-[10.5px]" aria-hidden="true">
              <span className="flex items-center justify-between gap-2 rounded-md border border-chain/50 bg-chain/10 px-2 py-1.5 text-chain">
                trusted registry <Icon name="check" size={11} />
              </span>
              <span className="flex items-center justify-between gap-2 rounded-md border border-bad/50 bg-bad/[0.07] px-2 py-1.5 text-bad">
                the report's own <span>wrong_verifier</span>
              </span>
            </div>
          </Beat>
        </ol>
      </section>

      <section aria-labelledby="how-facts" className="grid grid-cols-1 gap-5 pt-6">
        <SectionRule n={2} id="how-facts" title="Three kinds of fact, never blended" />
        <FactBlocks />
      </section>

      <section aria-labelledby="how-ways" className="grid grid-cols-1 gap-5 pt-6">
        <SectionRule n={3} id="how-ways" title="Two ways a crossing counts" aside="and one way it never does" />
        <ul className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <Way
            kind="CHAIN"
            title="The payment names its invoice"
            text="The treasury appends the instruction's own id to the payment's calldata. No signature is needed."
            steps={["The transaction is a direct QUSDC transfer with one Transfer log.", "Its calldata ends in RWFT and the invoice's UETR.", "It went from a ledger payer to the invoice's supplier."]}
          />
          <Way
            kind="SIGNER"
            title="A treasury signer names it"
            text="For a plain transfer, an authorized signer signs which invoice it paid, and how much of it."
            steps={["An EIP-712 allocation: ledger, invoice, transfer, amount.", "The signature recovers to a signer the ledger lists.", "It fits the transfer and the invoice. Neither is counted twice."]}
          />
          <li className="grid grid-cols-1 content-start gap-4 rounded-2xl border border-dashed border-hint/45 p-6">
            <div className="flex items-center justify-between gap-3">
              <span className="flex items-center gap-1.5 font-mono text-[10px] tracking-[0.12em] text-hint uppercase">
                <Icon name="question" size={12} />
                Hint, not evidence
              </span>
              <span aria-hidden="true" className="size-9 rounded-md border border-dashed border-hint/70" />
            </div>
            <h3 className="text-xl leading-snug font-medium tracking-[-0.02em] text-bone">The numbers happen to match</h3>
            <p className="text-[14px] leading-relaxed text-muted">The same amount, the right wallet, a plausible day. All of it is shown, and none of it is counted. The invoice stays unresolved until one of the other two arrives.</p>
          </li>
        </ul>
        <p className="flex items-start gap-3 rounded-xl border border-line bg-raised/60 p-4 text-[14px] leading-relaxed text-bone/90">
          <Icon name="cross" size={14} className="mt-[4px] text-bad" />
          <span>
            When both speak, the chain wins. A signature that a later reference displaces stays in view, is counted nowhere, and makes a report invalid until the treasury withdraws it.
          </span>
        </p>
      </section>

      <section aria-labelledby="how-status" className="grid grid-cols-1 gap-5 pt-6">
        <SectionRule n={4} id="how-status" title="What an invoice can be" aside="from allocations only, never from raw amounts" />
        <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {STATUSES.map((s) => (
            <li key={s.status} className={`${CARD} flex min-h-44 flex-col gap-3 p-5`}>
              <span>
                <StatusChip status={s.status} />
              </span>
              <p translate="no" className="mt-auto font-mono text-[12px] text-bone">
                {s.rule}
              </p>
              <p className="text-[13.5px] leading-relaxed text-muted">{s.text}</p>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="how-ref" className="grid grid-cols-1 gap-5 pt-6">
        <SectionRule n={5} id="how-ref" title="How a reference rides in the calldata" />
        <div className={`${CARD} p-5 sm:p-7`}>
          <CalldataStrip />
        </div>
      </section>

      <section aria-labelledby="how-checks" className="grid grid-cols-1 gap-5 pt-6">
        <SectionRule
          n={6}
          id="how-checks"
          title="What the verifier checks"
          aside={
            <Link to="/app/verify" className={PRIMARY_SM}>
              Verify a report
            </Link>
          }
        />
        <ol className={`${CARD} grid grid-cols-1 gap-x-10 p-5 sm:p-7 lg:grid-cols-2`}>
          {CHECK_PREVIEW.map(([title, text], i) => (
            <li key={title} className="grid grid-cols-[1.75rem_minmax(0,1fr)] gap-x-3 border-t border-line py-3.5 first:border-t-0 lg:[&:nth-child(2)]:border-t-0">
              <span aria-hidden="true" className="pt-[3px] font-mono text-[11px] text-dim">
                {String(i + 1).padStart(2, "0")}
              </span>
              <div className="grid grid-cols-1 content-start gap-1">
                <p className="text-[15px] leading-snug font-medium text-bone">{title}</p>
                <p className="text-[13.5px] leading-relaxed text-muted">{text}</p>
              </div>
            </li>
          ))}
        </ol>
      </section>

      <section aria-labelledby="how-limits" className="grid grid-cols-1 gap-5 pt-6">
        <SectionRule n={7} id="how-limits" title="The limits" aside="printed at the end of every run" />
        <Limits limits={LIMITS} />
      </section>

      <p className="flex flex-wrap items-center gap-3 pt-2">
        <Micro as="span">See it happen</Micro>
        <Link to="/app/demo" className={SECONDARY_SM}>
          Open the judge path
        </Link>
      </p>
    </div>
  );
}
