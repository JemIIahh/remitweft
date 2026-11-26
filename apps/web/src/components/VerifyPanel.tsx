import type { CSSProperties } from "react";
import type { LedgerView } from "@remitweft/core";
import type { SessionInfo, TamperKind, VerifyCheck } from "../engine";
import { invoiceStatusInfo } from "../lib/status";
import { CLI_COMMAND } from "../judge/steps";
import type { VerifyState } from "../state/useWeave";
import { CopyButton, Icon, LabelChip } from "./ui";

interface Props {
  sectionRef: React.MutableRefObject<HTMLElement | null>;
  verify: VerifyState;
  view: LedgerView;
  info: SessionInfo;
  highlightTamper: boolean;
  onRun(): void;
  onTamper(k: TamperKind): void;
  onDownload(): void;
}

const PREVIEW: Array<[string, string]> = [
  ["Report is well-formed", "Parses the file and computes its canonical hash."],
  ["Ledger identity", "The ledger id must equal keccak256(owner, salt)."],
  ["Transfers re-read from the chain", "Every cited transfer is fetched by transaction hash and compared."],
  ["References read from the payment calldata", "Instruction references (RWFT + UETR) are re-read from the transaction input."],
  ["Chain references recomputed", "The derived allocations are recomputed and must equal the report's."],
  ["Signed allocations", "Each signature is recovered and must come from an authorized signer."],
  ["No double counting", "No transfer is assigned more than it carries, no invoice more than it is for."],
  ["Matches the anchored hash", "The report must hash to what the owner anchored on ReportAnchor."],
  ["Invoice statuses recomputed", "Statuses come from allocations only, never from raw transfer amounts."],
];

const TAMPERS: Array<{ kind: TamperKind; title: string; hint: string }> = [
  { kind: "amount", title: "Change a transfer amount", hint: "+5.00 on a transfer" },
  { kind: "txHash", title: "Swap a transaction hash", hint: "point at another tx" },
  { kind: "signer", title: "Swap the signer", hint: "keep the old signature" },
  { kind: "extra-allocation", title: "Add one more allocation", hint: "a valid signature, too much money" },
  { kind: "invoice-amount", title: "Lower an invoice amount", hint: "50.00 becomes 40.00" },
];

function CheckRow({ c, i }: { c: VerifyCheck; i: number }) {
  return (
    <li className={`check check-${c.status}`} style={{ "--i": i } as CSSProperties}>
      <span className="check-icon" aria-hidden="true">
        <Icon name={c.status === "pass" ? "check" : c.status === "fail" ? "cross" : "dash"} size={14} />
      </span>
      <div className="check-body">
        <p className="check-title">
          <span className="sr-only">{c.status === "pass" ? "Passed: " : c.status === "fail" ? "Failed: " : "Not applicable: "}</span>
          {c.title}
          {c.label && <LabelChip kind={c.label} quiet />}
          {c.code && c.status === "fail" && <code className="code-pill">{c.code}</code>}
        </p>
        <p className="check-plain">{c.plain}</p>
      </div>
    </li>
  );
}

export function VerifyPanel({ sectionRef, verify, view, info, highlightTamper, onRun, onTamper, onDownload }: Props) {
  const report = verify.phase === "done" ? verify.report : null;
  const hasSigned = view.invoices.some((i) => i.allocations.some((a) => a.label === "SIGNER"));
  const failed = report?.checks.filter((c) => c.status === "fail") ?? [];
  const running = verify.phase === "running";

  return (
    <section className="verify" id="verify" ref={sectionRef} aria-labelledby="verify-title" tabIndex={-1}>
      <header className="verify-head">
        <div>
          <h2 id="verify-title">The verifier's checks</h2>
          <p>Re-check the report against the chain and the hash the treasury anchored. Same checks the command line runs.</p>
        </div>
        <button type="button" className="btn btn-primary" onClick={onRun} disabled={running}>
          <Icon name="check" size={15} /> {report && !report.tampered ? "Run again" : "Run verification"}
        </button>
      </header>

      <div className="verify-grid">
        <div className="verify-main" aria-live="polite" aria-busy={running}>
          {info.mode === "local-fixture" && (
            <p className="fixture-note"><Icon name="alert" size={15} /> Local fixture: this verifier read a fixture chain and a fixture anchor, not QIE mainnet.</p>
          )}

          {report?.tampered && (
            <div className="tamper-note">
              <p className="tamper-kicker">Verifying a modified copy</p>
              <p>{report.tampered.what}</p>
              <button type="button" className="btn btn-small" onClick={onRun}>Back to the real report</button>
            </div>
          )}

          {verify.phase === "idle" && (
            <>
              <div className="verify-empty">
                <p>Not run yet. Run it to see each check pass or fail, with the exact reason.</p>
                <button type="button" className="btn" onClick={onRun}>Run verification</button>
              </div>
              <ol className="checks checks-preview" aria-label="Checks the verifier runs">
                {PREVIEW.map(([t, d]) => (
                  <li key={t} className="check check-preview">
                    <span className="check-icon" aria-hidden="true" />
                    <div className="check-body"><p className="check-title">{t}</p><p className="check-plain">{d}</p></div>
                  </li>
                ))}
              </ol>
            </>
          )}

          {running && (
            <ol className="checks checks-pending" aria-label="Running checks">
              {[0, 1, 2, 3, 4, 5].map((i) => (
                <li key={i} className="check check-pending" style={{ "--i": i } as CSSProperties}>
                  <span className="check-icon" aria-hidden="true" />
                  <div className="check-body"><span className="skeleton" /><span className="skeleton skeleton-short" /></div>
                </li>
              ))}
            </ol>
          )}

          {report && (
            <>
              <div className={`verdict ${report.ok ? "verdict-ok" : "verdict-bad"}`}>
                <span className="verdict-mark" aria-hidden="true"><Icon name={report.ok ? "check" : "cross"} size={22} /></span>
                <div>
                  <p className="verdict-title">{report.ok ? "Verified" : "Rejected"}</p>
                  <p className="verdict-sub">{report.summary.replace(/^(Verified|Rejected)[.:]\s*/i, "")}{!report.ok && failed[0] ? ` First failure: ${failed[0].title.toLowerCase()}.` : ""}</p>
                </div>
              </div>
              <ol className="checks" key={report.reportHash + failed.length + (report.tampered?.kind ?? "")}>
                {report.checks.map((c, i) => <CheckRow key={c.id} c={c} i={i} />)}
              </ol>
              {report.ok && <div className="statuses">
                <h3>Statuses the verifier recomputed</h3>
                <ul>
                  {report.statuses.map((s) => (
                    <li key={s.invoice}>
                      <b>{s.invoice}</b>
                      <span className={`status status-${invoiceStatusInfo(s.status as never)?.tone ?? "outstanding"}`}>
                        <span className="status-dot" aria-hidden="true" />{invoiceStatusInfo(s.status as never)?.label ?? s.status}
                      </span>
                      <LabelChip kind={s.label} quiet />
                    </li>
                  ))}
                </ul>
              </div>}
              <div className="limits">
                <p><b>What it proves:</b> {report.limits.proves}</p>
                <p><b>What it cannot prove:</b> {report.limits.cannotProve}</p>
              </div>
            </>
          )}
        </div>

        <aside className="verify-side">
          <div className={`tamper${highlightTamper ? " tamper-pulse" : ""}`}>
            <h3>Break it on purpose</h3>
            <p className="side-note">Verifies a modified copy. Your ledger is never changed.</p>
            <ul>
              {TAMPERS.map((t) => {
                const off = t.kind === "signer" && !hasSigned;
                return (
                  <li key={t.kind}>
                    <button type="button" className={`tamper-btn${report?.tampered?.kind === t.kind ? " is-on" : ""}`} onClick={() => onTamper(t.kind)} disabled={off || running}>
                      <span>{t.title}</span>
                      <span className="tamper-hint">{off ? "needs a signed allocation (step 3)" : t.hint}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>

          <div className="cli">
            <h3>Run it on your machine</h3>
            <div className="cli-line">
              <code className="mono"><span className="cli-prompt" aria-hidden="true">$</span> {CLI_COMMAND}</code>
              <CopyButton value={CLI_COMMAND} label="the command" />
            </div>
            <button type="button" className="btn btn-small" onClick={onDownload}><Icon name="download" size={14} /> Download report.json</button>
          </div>
        </aside>
      </div>
    </section>
  );
}
