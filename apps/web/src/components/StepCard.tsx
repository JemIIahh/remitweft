import type { LedgerView } from "@remitweft/core";
import { CLI_COMMAND, HONESTY_BULLETS, STEPS, type ActionKind } from "../judge/steps";
import { LABEL_MEANING } from "../lib/status";
import type { Weave } from "../state/useWeave";
import { CopyButton, Icon, LabelChip } from "./ui";

function outcome(step: number, view: LedgerView): string | null {
  const a = view.invoices.find((i) => i.endToEndId === "INV-A");
  const b = view.invoices.find((i) => i.endToEndId === "INV-B");
  if (step === 2 && a?.allocations.some((x) => x.label === "SIGNER")) {
    return `INV-A is settled by a signature (SIGNER). The transfer itself is still CHAIN fact. ${b ? `${b.endToEndId} has no payment left to count, so it is ${b.status}.` : ""}`;
  }
  return null;
}

export function StepCard({ w }: { w: Weave }) {
  const { step, view, stepIndex } = w;
  const next = STEPS[stepIndex + 1];
  const prev = STEPS[stepIndex - 1];

  const act = (kind: ActionKind) => {
    if (!view) return;
    const a = view.invoices.find((i) => i.endToEndId === "INV-A") ?? view.invoices[0];
    const p = view.invoices.find((i) => i.endToEndId === "INV-P");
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
      case "download":
        w.downloadReport();
        break;
    }
  };

  const done = view ? outcome(stepIndex, view) : null;
  const doubleDone = step.action === "double-assign" && w.trace.length > 0;

  return (
    <section className="step" aria-labelledby="step-title" key={step.n}>
      <p className="step-count">Step {step.n} of {STEPS.length}</p>
      <h2 id="step-title">{step.title}</h2>
      {step.lines.map((l, i) => l && <p key={i} className="step-line">{l}</p>)}

      <div className="step-actions">
        <button type="button" className="btn btn-primary btn-lg" onClick={() => act(step.action)} disabled={w.loading || w.busy}>
          <Icon name={step.action === "download" ? "download" : step.action === "sign-a" ? "pen" : "arrow"} size={16} />
          {w.busy ? "Working…" : doubleDone ? "Run it again" : step.cta}
        </button>
      </div>

      {w.trace.length > 0 && (
        <ol className="trace" aria-live="polite">
          {w.trace.map((t, i) => (
            <li key={i} className={`trace-${t.tone}`}>
              <span className="trace-icon" aria-hidden="true"><Icon name={t.tone === "ok" ? "check" : t.tone === "bad" ? "cross" : "arrow"} size={12} /></span>
              <span>{t.text}{t.code && <code className="code-pill">{t.code}</code>}</span>
            </li>
          ))}
        </ol>
      )}

      {done && <p className="step-outcome"><Icon name="check" size={16} /> {done}</p>}

      {step.action === "download" && (
        <div className="step-cli">
          <div className="cli-line cli-line-lg">
            <code className="mono"><span className="cli-prompt" aria-hidden="true">$</span> {CLI_COMMAND}</code>
            <CopyButton value={CLI_COMMAND} label="the command" />
          </div>
          <ul className="honesty">
            {HONESTY_BULLETS.map((b) => <li key={b}>{b}</li>)}
          </ul>
        </div>
      )}

      <div className="step-nav">
        {prev ? <button type="button" className="linklike" onClick={() => w.goStep(stepIndex - 1)}>Back</button> : <span />}
        {next && <button type="button" className="linklike linklike-strong" onClick={() => w.goStep(stepIndex + 1)}>Next: {next.rail} <Icon name="arrow" size={14} /></button>}
      </div>

      <div className="legend" aria-label="The three kinds of fact">
        <h3>Three kinds of fact, never blended</h3>
        <dl>
          {(["CHAIN", "SIGNER", "IMPORTED"] as const).map((k) => (
            <div key={k}>
              <dt><LabelChip kind={k} /></dt>
              <dd>{LABEL_MEANING[k].long}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}
