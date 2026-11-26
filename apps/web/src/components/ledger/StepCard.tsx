import { STEPS, type ActionKind } from "../../judge/steps";
import { stepMessage } from "../../judge/story";
import { CLI_COMMAND, CLI_FIXTURE_COMMAND, CLI_HINT, cliFilesHint } from "../../lib/copy";
import type { Ledger } from "../../state/useLedger";
import { CodePill, CommandText, CopyButton, Icon, Micro, PRIMARY, SECONDARY, type IconName } from "../ui";

const ACTION_ICON: Record<ActionKind, IconName> = {
  "inspect-transfer": "arrow",
  "double-assign": "play",
  "sign-a": "pen",
  "inspect-p": "arrow",
  tamper: "sliders",
  "download-pair": "download",
};

/**
 * The judge path's one light card: the current step's key message, large, on paper, with the one
 * thing to do. What it says follows the ledger: "50.00 received. 50.00 still owed." becomes
 * "INV-A is settled." once the signer has signed, and "Refused." when the rules stop something.
 */
export function StepCard({ ledger: w }: { ledger: Ledger }) {
  const { step, view, stepIndex } = w;
  // The last step hands over the files: a fixture's report goes with the chain file it was checked against.
  const command = w.hasChainFile ? CLI_FIXTURE_COMMAND : CLI_COMMAND;
  const next = STEPS[stepIndex + 1];

  const act = (kind: ActionKind) => {
    if (!view) return;
    const a = view.invoices.find((i) => i.endToEndId === "INV-A") ?? view.invoices[0];
    const p = view.invoices.find((i) => i.endToEndId === "INV-P") ?? view.invoices[0];
    switch (kind) {
      case "inspect-transfer": {
        const e = view.events[0];
        if (e) w.setDrawer({ kind: "event", eventKey: e.eventKey });
        break;
      }
      case "double-assign":
        void w.playDoubleAssign();
        break;
      case "sign-a":
        if (a && view.events[0]) w.setAllocate({ open: true, preset: { invoiceKey: a.invoiceKey, eventKey: view.events[0].eventKey, amount: a.remaining } });
        break;
      case "inspect-p":
        if (p) w.setDrawer({ kind: "invoice", invoiceKey: p.invoiceKey });
        break;
      case "tamper":
        w.scrollToVerify();
        w.setPulseTamper(Date.now());
        break;
      case "download-pair":
        w.downloadReport();
        break;
    }
  };

  const message = view ? stepMessage(step.action, { view, rejection: w.rejection, report: w.verify.phase === "done" ? w.verify.report : null }) : null;
  const signedAlready = step.action === "sign-a" && view?.invoices.some((i) => i.allocations.some((a) => a.label === "SIGNER"));
  const ran = step.action === "double-assign" && w.trace.length > 0;
  const cta = w.busy ? "Working…" : ran ? "Run it again" : signedAlready ? "Inspect the signature" : step.cta;

  return (
    <section data-testid="step-card" data-step={step.n} data-tone={message?.tone ?? "plain"} aria-labelledby="step-head" className="on-paper flex min-h-[22rem] flex-col rounded-2xl bg-paper p-6 pb-4 text-ink sm:p-7 sm:pb-5">
      <Micro marker>
        Step {step.n} of {STEPS.length}
      </Micro>
      {message ? (
        <div key={`${step.n}-${message.head}`} className="rise mt-7 grid grid-cols-1 gap-3">
          <h2 id="step-head" className="text-[1.95rem] leading-[1.04] font-semibold tracking-[-0.04em] text-balance">
            {message.head}
          </h2>
          <p className="text-[15px] leading-relaxed text-ink/75">
            {message.body} {message.code ? <CodePill>{message.code}</CodePill> : null}
          </p>
        </div>
      ) : (
        <div className="mt-7 grid grid-cols-1 gap-3" aria-hidden="true">
          <span className="block h-9 w-4/5 rounded-lg bg-ink/10" />
          <span className="block h-4 w-full rounded-lg bg-ink/10" />
          <span className="block h-4 w-2/3 rounded-lg bg-ink/10" />
        </div>
      )}

      {w.trace.length > 0 ? (
        <ol aria-live="polite" data-testid="trace" className="mt-5 grid grid-cols-1 gap-2 border-t border-ink/15 pt-4">
          {w.trace.map((line, i) => (
            <li key={i} className="rise flex gap-2.5 text-[13.5px] leading-snug text-ink/85">
              <Icon name={line.tone === "ok" ? "check" : line.tone === "bad" ? "cross" : "arrow"} size={13} className={`mt-[3px] ${line.tone === "ok" ? "text-signer" : line.tone === "bad" ? "text-bad" : "text-ink/45"}`} />
              <span className="min-w-0 wrap-anywhere">
                {line.text} {line.code ? <CodePill>{line.code}</CodePill> : null}
              </span>
            </li>
          ))}
        </ol>
      ) : null}

      {step.action === "download-pair" ? (
        <div className="mt-5 grid grid-cols-1 gap-2">
          <div className="flex items-start justify-between gap-2 rounded-xl border border-ink/20 py-2 pr-1.5 pl-3.5">
            <code translate="no" data-testid="step-command" className="min-w-0 py-1 font-mono text-[11.5px] leading-relaxed wrap-anywhere">
              <span aria-hidden="true" className="text-chain">
                ${" "}
              </span>
              <CommandText text={command} />
            </code>
            <CopyButton value={command} label="the command" />
          </div>
          {CLI_HINT ? (
            <p className="text-[12.5px] leading-relaxed text-ink/65">
              {CLI_HINT} {cliFilesHint(w.hasChainFile ? 2 : 1)}
            </p>
          ) : null}
        </div>
      ) : null}

      {/* one column, as wide as its widest pill: the two downloads read as a pair */}
      <div className="grid w-fit max-w-full grid-cols-1 gap-2.5 pt-7 pb-6">
        <button
          type="button"
          data-testid="step-cta"
          className={PRIMARY}
          disabled={w.loading || w.busy || !view}
          onClick={() => {
            if (signedAlready && view) {
              const signed = view.invoices.find((i) => i.allocations.some((a) => a.label === "SIGNER"));
              if (signed) w.setDrawer({ kind: "invoice", invoiceKey: signed.invoiceKey });
            } else act(step.action);
          }}
        >
          <Icon name={ACTION_ICON[step.action]} size={13} />
          {cta}
        </button>
        {step.action === "download-pair" && w.hasChainFile ? (
          <button type="button" data-testid="step-chain" className={SECONDARY} disabled={w.loading || w.busy || !view} onClick={w.downloadChain}>
            <Icon name="download" size={13} />
            Download chain.json
          </button>
        ) : null}
      </div>
      <div className="mt-auto flex items-center justify-between gap-4 border-t border-ink/15 pt-4">
        <span className="font-mono text-[10.5px] tracking-[0.12em] text-ink/55 uppercase">{step.dock}</span>
        {next ? (
          <button type="button" data-testid="step-next" onClick={() => void w.goStep(stepIndex + 1)} className="group inline-flex min-h-9 items-center gap-2 font-mono text-[10.5px] tracking-[0.12em] text-ink/70 uppercase transition-colors hover:text-ink motion-reduce:transition-none">
            Next: {next.dock}
            <Icon name="arrow" size={13} className="transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none" />
          </button>
        ) : (
          <span className="font-mono text-[10.5px] tracking-[0.12em] text-ink/55 uppercase">Last step</span>
        )}
      </div>
    </section>
  );
}
