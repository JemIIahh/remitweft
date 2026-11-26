import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import type { InvoiceStatus } from "@remitweft/core";
import { CalldataStrip } from "../components/CalldataStrip";
import { FactBlocks } from "../components/FactBlocks";
import { useShellMode } from "../components/shell/ShellContext";
import { Knot } from "../components/board/Knot";
import { CARD, EvidenceChip, Icon, Micro, Notice, PANEL_TITLE, PRIMARY_SM, PageHead, SECONDARY_SM, SectionRule, StatusChip } from "../components/ui";
import { CHECK_PREVIEW, Limits } from "../components/VerifyChecks";
import { LIMITS, RULE } from "../lib/copy";

const STATUSES: ReadonlyArray<{ status: InvoiceStatus; rule: string; text: string }> = [
  { status: "settled", rule: "Σ allocations = amount", text: "Fully covered by a reference, a signature, or both." },
  { status: "partial", rule: "0 < Σ < amount", text: "Some of it is covered. The rest is still owed." },
  { status: "unresolved", rule: "Σ = 0, a transfer fits", text: "A payment could be for it, and nothing proves it. The honest middle." },
  { status: "outstanding", rule: "Σ = 0, nothing fits", text: "No evidence, and no transfer that could be evidence." },
];

/** A section of the page: its head, then what it holds, with the same space above every one. */
const SECTION = "grid grid-cols-1 gap-6 pt-8";

/** One way a crossing comes to count: its knot, what it is, and what must hold for it. */
function Way({ kind, title, text, steps }: { kind: "CHAIN" | "SIGNER"; title: string; text: string; steps: string[] }) {
  return (
    <li className={`${CARD} grid grid-cols-1 content-start gap-4 p-6 sm:p-8`}>
      <div className="flex min-h-8 items-center justify-between gap-3">
        <EvidenceChip kind={kind} />
        <Knot state="lit" ink={kind === "CHAIN" ? "chain" : "signer"} />
      </div>
      <h3 className={PANEL_TITLE}>{title}</h3>
      <p className="text-[15px] leading-relaxed text-muted">{text}</p>
      <ul className="grid grid-cols-1 gap-3 border-t border-rule pt-6">
        {steps.map((step) => (
          <li key={step} className="flex gap-3 text-sm leading-relaxed text-bone">
            <Icon name="check" size={14} className="mt-1" />
            {step}
          </li>
        ))}
      </ul>
    </li>
  );
}

/** One of the three things that name something: a small picture of it, what it is, and a sentence. */
function Beat({ title, text, children }: { title: string; text: string; children: ReactNode }) {
  return (
    <li className={`${CARD} flex flex-col gap-4 p-6 sm:p-8`}>
      <div className="flex min-h-20 flex-col justify-center">{children}</div>
      <h3 className={PANEL_TITLE}>{title}</h3>
      <p className="text-[15px] leading-relaxed text-muted">{text}</p>
    </li>
  );
}

/** A box in one of the small pictures: what is written in it is code, so it is set in mono. `chain` marks what the chain vouches for. */
const BOX = "rounded-lg border border-white/15 bg-black/40 px-3 py-2 font-mono text-[11px] text-bone";
const BOX_CHAIN = "rounded-lg border border-chain/60 bg-black/40 px-3 py-2 font-mono text-[11px] text-chain";

/** How it works, mostly in pictures: the three kinds of fact, the two ways a crossing counts, the reference, the checks, the limits. */
export default function HowItWorks() {
  useShellMode("none");
  return (
    <div className="grid grid-cols-1 gap-8" data-testid="how-page">
      <PageHead title="A transfer is not a paid invoice." muted="Evidence is.">
        {RULE}
      </PageHead>

      <section aria-labelledby="how-beats" className={SECTION}>
        <SectionRule id="how-beats" title="Three things, each naming one thing" aside="None of them a promise" />
        <ul className="grid grid-cols-1 gap-6 lg:grid-cols-3" data-testid="beats">
          <Beat title="The payment names its invoice" text="The treasury appends the instruction's own id to the payment. Anyone can read it back from the transaction.">
            <div className="flex items-stretch gap-1" aria-hidden="true">
              <span className={`${BOX} min-w-0 flex-1 truncate text-muted!`}>transfer(to, amount)</span>
              <span className={BOX_CHAIN}>RWFT</span>
              <span className={BOX_CHAIN}>UETR</span>
            </div>
          </Beat>
          <Beat title="The wallet names its ledger" text="A paying wallet binds itself to one ledger, by its own transaction, once and for good. No other ledger can count its transfers.">
            <div className="flex items-center gap-2" aria-hidden="true">
              <span className={BOX}>wallet</span>
              <span className="h-px flex-1 bg-chain/70" />
              <span className={BOX_CHAIN}>bindPayer</span>
              <span className="h-px flex-1 bg-chain/70" />
              <span className={BOX}>one ledger</span>
            </div>
          </Beat>
          <Beat title="The report names one registry" text="The verifier trusts one ReportAnchor, pinned in the build. A report that names another is invalid, however consistent it is there.">
            <div className="grid grid-cols-1 gap-1" aria-hidden="true">
              <span className={`${BOX_CHAIN} flex items-center justify-between gap-2`}>
                trusted registry <Icon name="check" size={12} />
              </span>
              <span className={`${BOX} flex items-center justify-between gap-2 border-bad/60! text-bad!`}>
                the report's own <span>wrong_verifier</span>
              </span>
            </div>
          </Beat>
        </ul>
      </section>

      <section aria-labelledby="how-facts" className={SECTION}>
        <SectionRule id="how-facts" title="Three kinds of fact, never blended" />
        <FactBlocks />
      </section>

      <section aria-labelledby="how-ways" className={SECTION}>
        <SectionRule id="how-ways" title="Two ways a crossing counts" aside="And one way it never does" />
        <ul className="grid grid-cols-1 gap-6 lg:grid-cols-3">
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
          <li className="grid grid-cols-1 content-start gap-4 rounded-3xl border border-dashed border-hint/50 p-6 sm:p-8">
            <div className="flex min-h-8 items-center justify-between gap-3">
              <span className="text-xs font-bold text-hint">Hint, not evidence</span>
              <Knot state="hint" />
            </div>
            <h3 className={PANEL_TITLE}>The numbers happen to match</h3>
            <p className="text-[15px] leading-relaxed text-muted">The same amount, the right wallet, a plausible day. All of it is shown, and none of it is counted. The invoice stays unresolved until one of the other two arrives.</p>
          </li>
        </ul>
        <Notice tone="bad" icon="cross">
          When both speak, the chain wins. A signature that a later reference displaces stays in view, is counted nowhere, and makes a report invalid until the treasury withdraws it.
        </Notice>
      </section>

      <section aria-labelledby="how-status" className={SECTION}>
        <SectionRule id="how-status" title="What an invoice can be" aside="From allocations only, never from raw amounts" />
        <ul className="grid grid-cols-1 gap-6 sm:grid-cols-2 xl:grid-cols-4">
          {STATUSES.map((s) => (
            <li key={s.status} className={`${CARD} flex min-h-48 flex-col gap-3 p-6`}>
              <span>
                <StatusChip status={s.status} />
              </span>
              <p translate="no" className="mt-auto font-mono text-[12.5px] text-bone">
                {s.rule}
              </p>
              <p className="text-sm leading-relaxed text-muted">{s.text}</p>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="how-ref" className={SECTION}>
        <SectionRule id="how-ref" title="How a reference rides in the calldata" />
        <CalldataStrip />
      </section>

      <section aria-labelledby="how-checks" className={SECTION}>
        <SectionRule
          id="how-checks"
          title="What the verifier checks"
          aside={
            <Link to="/app/verify" className={SECONDARY_SM}>
              Verify a report
            </Link>
          }
        />
        <ol className={`${CARD} grid grid-cols-1 gap-x-12 p-6 sm:p-8 lg:grid-cols-2`}>
          {CHECK_PREVIEW.map(([title, text], i) => (
            <li key={title} className="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-x-4 border-t border-rule py-4 first:border-t-0 first:pt-0 lg:[&:nth-child(2)]:border-t-0 lg:[&:nth-child(2)]:pt-0">
              <span aria-hidden="true" className="num text-sm leading-6 text-muted">
                {i + 1}
              </span>
              <div className="grid grid-cols-1 content-start gap-1">
                <p className="text-base leading-6 font-medium text-bone">{title}</p>
                <p className="text-sm leading-relaxed text-muted">{text}</p>
              </div>
            </li>
          ))}
        </ol>
      </section>

      <section aria-labelledby="how-limits" className={SECTION}>
        <SectionRule id="how-limits" title="The limits" aside="Printed at the end of every run" />
        <Limits limits={LIMITS} className={`${CARD} p-6 sm:p-8`} />
      </section>

      <p className="flex flex-wrap items-center gap-4 pt-8">
        <Micro as="span">See it happen</Micro>
        <Link to="/app/demo" className={PRIMARY_SM}>
          Open the judge path
        </Link>
      </p>
    </div>
  );
}
