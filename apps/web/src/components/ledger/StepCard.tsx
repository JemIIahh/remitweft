import { STEPS, type ActionKind } from "../../judge/steps";
import { stepMessage } from "../../judge/story";
import { CLI_COMMAND, CLI_FIXTURE_COMMAND, CLI_HINT, cliFilesHint } from "../../lib/copy";
import type { Ledger } from "../../state/useLedger";
import { CARD_HEAVY, CodePill, CommandText, CopyButton, INNER, Icon, MICRO, Micro, PRIMARY, SECONDARY, type IconName } from "../ui";

const ACTION_ICON: Record<ActionKind, IconName> = {
  "inspect-transfer": "arrow",
  "double-assign": "play",
  "sign-a": "pen",
  "inspect-p": "arrow",
  tamper: "sliders",
  "download-pair": "download",
};

/**
 * The judge path's one heavy card: the current step's key message, large, with the one thing
 * to do. What it says follows the ledger: "50.00 received. 50.00 still owed." becomes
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
    <section data-testid="step-card" data-step={step.n} data-tone={message?.tone ?? "plain"} aria-labelledby="step-head" className={`${CARD_HEAVY} flex min-h-[24rem] flex-col p-6 sm:p-8 xl:sticky xl:top-28 xl:self-start`}>
      <Micro>
        Step {step.n} of {STEPS.length}
      </Micro>
      {message ? (
        <div key={`${step.n}-${message.head}`} className="rise mt-6 grid grid-cols-1 gap-3">
          <h2 id="step-head" className="text-[1.75rem] leading-[1.1] font-bold tracking-tight text-balance text-bone">
            {message.head}
          </h2>
          <p className="text-[15px] leading-relaxed text-muted">
            {message.body} {message.code ? <CodePill>{message.code}</CodePill> : null}
          </p>
        </div>
      ) : (
        <div className="mt-6 grid grid-cols-1 gap-3" aria-hidden="true">
          <span className="skeleton block h-9 w-4/5" />
          <span className="skeleton block h-4 w-full" />
          <span className="skeleton block h-4 w-2/3" />
        </div>
      )}

      {w.trace.length > 0 ? (
        <ol aria-live="polite" data-testid="trace" className="mt-6 grid grid-cols-1 gap-2 border-t border-rule pt-4">
          {w.trace.map((line, i) => (
            <li key={i} className="rise flex gap-3 text-sm leading-snug text-bone">
              <Icon name={line.tone === "ok" ? "check" : line.tone === "bad" ? "cross" : "arrow"} size={14} className={`mt-[3px] ${line.tone === "ok" ? "text-bone" : line.tone === "bad" ? "text-bad" : "text-muted"}`} />
              <span className="min-w-0 wrap-anywhere">
                {line.text} {line.code ? <CodePill>{line.code}</CodePill> : null}
              </span>
            </li>
          ))}
        </ol>
      ) : null}

      {step.action === "download-pair" ? (
        <div className="mt-6 grid grid-cols-1 gap-2">
          <div className={`${INNER} flex items-start justify-between gap-2 py-2 pr-2 pl-4`}>
            <code translate="no" data-testid="step-command" className="min-w-0 py-1.5 font-mono text-[12px] leading-relaxed wrap-anywhere text-bone">
              <span aria-hidden="true" className="text-muted">
                ${" "}
              </span>
              <CommandText text={command} />
            </code>
            <CopyButton value={command} label="the command" />
          </div>
          {CLI_HINT ? (
            <p className="text-[13px] leading-relaxed text-muted">
              {CLI_HINT} {cliFilesHint(w.hasChainFile ? 2 : 1)}
            </p>
          ) : null}
        </div>
      ) : null}

      {/* the step's one thing to do, and the file that goes with it, one under the other */}
      <div className="mt-auto grid grid-cols-1 gap-2 pt-8">
        <button
          type="button"
          data-testid="step-cta"
          className={`${PRIMARY} w-full`}
          disabled={w.loading || w.busy || !view}
          onClick={() => {
            if (signedAlready && view) {
              const signed = view.invoices.find((i) => i.allocations.some((a) => a.label === "SIGNER"));
              if (signed) w.setDrawer({ kind: "invoice", invoiceKey: signed.invoiceKey });
            } else act(step.action);
          }}
        >
          <Icon name={ACTION_ICON[step.action]} size={14} />
          {cta}
        </button>
        {step.action === "download-pair" && w.hasChainFile ? (
          <button type="button" data-testid="step-chain" className={`${SECONDARY} w-full`} disabled={w.loading || w.busy || !view} onClick={w.downloadChain}>
            <Icon name="download" size={14} />
            Download chain.json
          </button>
        ) : null}
      </div>
      <div className="mt-6 flex min-h-10 items-center justify-between gap-4 border-t border-rule pt-4">
        <span className={MICRO}>{step.dock}</span>
        {next ? (
          <button type="button" data-testid="step-next" onClick={() => void w.goStep(stepIndex + 1)} className="group inline-flex min-h-10 items-center gap-2 text-sm font-medium text-muted transition-colors hover:text-bone motion-reduce:transition-none">
            Next: {next.dock}
            <Icon name="arrow" size={14} className="transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none" />
          </button>
        ) : (
          <span className="text-sm text-muted">Last step</span>
        )}
      </div>
    </section>
  );
}
