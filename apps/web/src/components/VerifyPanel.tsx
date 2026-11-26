import type { CSSProperties } from "react";
import type { LedgerView } from "@remitweft/core";
import type { SessionInfo, TamperKind, VerifyCheck, VerifyReport } from "../engine";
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
  /** when the report is not saved, say why the download is off */
  downloadNote?: string;
  /** replaces the default "Run verification" intro for modes that have their own words */
  heading?: { title: string; sub: string };
}

const PREVIEW: Array<[string, string]> = [
  ["Report format", "Parses the file as remitweft.report/v1 and computes its canonical hash."],
  ["Ledger identity", "The ledger id must equal keccak256(owner, salt)."],
  ["Transfers re-read from QIE", "Every cited transfer is fetched by transaction hash and compared field by field."],
  ["Chain references", "Allocations implied by an invoice reference in the payment's calldata are recomputed and must equal the report's."],
  ["Signed allocations", "Each EIP-712 signature is recovered and must come from an authorized signer."],
  ["Accounting rules", "No transfer is assigned more than it carries, no invoice more than it is for, no pair twice."],
  ["On-chain anchor", "The report must hash to what the owner anchored on ReportAnchor."],
  ["Invoice result", "Statuses come from allocations only, never from raw transfer amounts. Shown only when everything above passed."],
];

const TAMPERS: Array<{ kind: TamperKind; title: string; hint: string }> = [
  { kind: "amount", title: "Change a transfer amount", hint: "add a tenth to a transfer" },
  { kind: "txHash", title: "Swap a transaction hash", hint: "point at another tx" },
  { kind: "signer", title: "Swap the signer", hint: "keep the old signature" },
  { kind: "extra-allocation", title: "Add one more allocation", hint: "too much money for one transfer" },
  { kind: "invoice-amount", title: "Lower an invoice amount", hint: "cut an invoice by a fifth" },
];

function CheckRow({ c, i }: { c: VerifyCheck; i: number }) {
  return (
    <li className={`check check-${c.status}`} style={{ "--i": i } as CSSProperties}>
      <span className="check-icon" aria-hidden="true">
        <Icon name={c.status === "pass" ? "check" : c.status === "fail" ? "cross" : c.status === "unknown" ? "question" : "dash"} size={14} />
      </span>
      <div className="check-body">
        <p className="check-title">
          <span className="sr-only">{c.status === "pass" ? "Passed: " : c.status === "fail" ? "Failed: " : c.status === "unknown" ? "Could not be checked: " : "Not applicable: "}</span>
          {c.title}
          {c.label && <LabelChip kind={c.label} quiet />}
          {c.code && (c.status === "fail" || c.status === "unknown") && <code className="code-pill">{c.code}</code>}
        </p>
        <p className="check-plain">{c.plain}</p>
      </div>
    </li>
  );
}

function RpcLine({ report }: { report: VerifyReport }) {
  if (report.mode === "local-fixture") return null;
  const n = report.sources;
  const rpc = report.rpc;
  if (!n && !rpc) return null;
  return (
    <p className="rpc-note">
      <Icon name="chain" size={14} />
      <span>
        {n ? `Chain reads were backed by ${n.min === n.max ? n.min : `${n.min} to ${n.max}`} independent RPC source${n.max === 1 ? "" : "s"}.` : "No chain read completed."}
        {rpc && rpc.reachable < rpc.configured && (
          <> {rpc.reachable} of {rpc.configured} RPCs could be reached from this browser{rpc.blocked.length > 0 ? `: ${rpc.blocked.join(", ")} did not answer a browser request (it sends no CORS header)` : ""}. The command line can use both.</>
        )}
      </span>
    </p>
  );
}

export function VerifyPanel({ sectionRef, verify, view, info, highlightTamper, onRun, onTamper, onDownload, downloadNote, heading }: Props) {
  const report = verify.phase === "done" ? verify.report : null;
  const hasSigned = view.invoices.some((i) => i.allocations.some((a) => a.label === "SIGNER"));
  const failed = report?.checks.filter((c) => c.status === "fail") ?? [];
  const unknown = report?.checks.filter((c) => c.status === "unknown") ?? [];
  const running = verify.phase === "running";
  const progress = verify.phase === "running" ? verify.progress : undefined;
  const verdict = report?.verdict ?? null;

  return (
    <section className="verify" id="verify" ref={sectionRef} aria-labelledby="verify-title" tabIndex={-1}>
      <header className="verify-head">
        <div>
          <h2 id="verify-title">{heading?.title ?? "The verifier's checks"}</h2>
          <p>{heading?.sub ?? "Re-check the report against the chain and the hash the treasury anchored. Same checks the command line runs."}</p>
        </div>
        <button type="button" className="btn btn-primary" onClick={onRun} disabled={running}>
          <Icon name="check" size={15} /> {report && !report.tampered ? "Run again" : "Run verification"}
        </button>
      </header>

      <div className="verify-grid">
        <div className="verify-main" aria-live="polite" aria-busy={running}>
          {info.mode === "local-fixture" && (
            <p className="fixture-note"><Icon name="alert" size={15} /> Local fixture: this verifier read a fixture chain and a simulated anchor, not QIE mainnet.</p>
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
            <>
              <p className="progress-line" role="status">
                {progress && progress.total > 0 ? `Re-reading transfer ${Math.min(progress.done + 1, progress.total)} of ${progress.total} from the chain…` : "Running the checks…"}
              </p>
              <ol className="checks checks-pending" aria-label="Running checks">
                {[0, 1, 2, 3, 4, 5].map((i) => (
                  <li key={i} className="check check-pending" style={{ "--i": i } as CSSProperties}>
                    <span className="check-icon" aria-hidden="true" />
                    <div className="check-body"><span className="skeleton" /><span className="skeleton skeleton-short" /></div>
                  </li>
                ))}
              </ol>
            </>
          )}

          {report && (
            <>
              <div className={`verdict verdict-${verdict === "valid" ? "ok" : verdict === "invalid" ? "bad" : "warn"}`}>
                <span className="verdict-mark" aria-hidden="true"><Icon name={verdict === "valid" ? "check" : verdict === "invalid" ? "cross" : "question"} size={22} /></span>
                <div>
                  <p className="verdict-title">{verdict === "valid" ? "Verified" : verdict === "invalid" ? "Rejected" : "Could not verify"}</p>
                  <p className="verdict-sub">
                    {report.summary.replace(/^(Verified|Rejected)[.:]\s*/i, "")}
                    {verdict === "invalid" && failed[0] ? ` First failure: ${failed[0].title}.` : ""}
                    {verdict === "undetermined" && unknown[0] ? ` ${unknown[0].title} is the first check that could not be completed. Nothing failed, and nothing was proven either.` : ""}
                  </p>
                </div>
                {verdict === "undetermined" && <button type="button" className="btn btn-small verdict-retry" onClick={onRun}>Try again</button>}
              </div>
              <RpcLine report={report} />
              <ol className="checks" key={`${report.reportHash ?? "none"}-${failed.length}-${unknown.length}-${report.tampered?.kind ?? ""}`}>
                {report.checks.map((c, i) => <CheckRow key={c.id} c={c} i={i} />)}
              </ol>
              {report.ok && report.statuses.length > 0 && <div className="statuses">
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
                <div>
                  <p><b>What it proves</b></p>
                  <ul>{report.limits.proves.map((t) => <li key={t}>{t}</li>)}</ul>
                </div>
                <div>
                  <p><b>What it cannot prove</b></p>
                  <ul>{report.limits.cannotProve.map((t) => <li key={t}>{t}</li>)}</ul>
                </div>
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
                      <span className="tamper-hint">{off ? "needs a signed allocation" : t.hint}</span>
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
            <button type="button" className="btn btn-small" onClick={onDownload} disabled={downloadNote !== undefined}><Icon name="download" size={14} /> Download report.json</button>
            {downloadNote && <p className="side-note">{downloadNote}</p>}
          </div>
        </aside>
      </div>
    </section>
  );
}
