import { explorerTx, shortHex } from "../../lib/format";
import type { Operation } from "../../workspace/api";
import { CodePill, CopyButton, ICON_BUTTON, Icon, MICRO, SECONDARY_SM } from "../ui";
import { OPERATION_TITLE, SENDS_TRANSACTION } from "./nextStep";

const STEPS = ["Confirm in your wallet", "Sent to QIE", "Confirmations", "Read back from QIE"] as const;

/** Where a transaction is among its four steps: -1 before the wallet is asked, 4 once it is all done. */
export function transactionStep(phase: Operation["phase"]): number {
  switch (phase.phase) {
    case "confirming-in-wallet":
      return 0;
    case "broadcast":
      return 1;
    case "waiting-confirmations":
      return 2;
    case "reading-chain":
      return 3;
    case "done":
      return 4;
    default:
      return -1;
  }
}

function TxHash({ hash }: { hash: string }) {
  return (
    <span className="inline-flex items-center gap-0.5">
      <code translate="no" className="font-mono text-[12px] text-bone">
        {shortHex(hash, 8, 6)}
      </code>
      <CopyButton value={hash} label="the transaction hash" />
      <a className={`${ICON_BUTTON} size-7`} href={explorerTx(hash)} target="_blank" rel="noreferrer" aria-label="Open the transaction in the QIE explorer" title="Open in the QIE explorer">
        <Icon name="out" size={13} />
      </a>
    </span>
  );
}

/**
 * The one thing in progress, or just finished, pinned to the foot of the screen so that it is in
 * view wherever the page is scrolled. A transaction shows its four steps (the wallet, sent, its
 * confirmations, read back from QIE); other work says what it is doing. A finished one stays, with
 * what it came to, until it is dismissed.
 */
export function OperationDock({ operation, onDismiss }: { operation: Operation | null; onDismiss(): void }) {
  if (!operation) return null;
  const { phase, kind, subject } = operation;
  const failed = phase.phase === "failed";
  const done = phase.phase === "done";
  const sends = SENDS_TRANSACTION.has(kind);
  const at = transactionStep(phase);
  const txHash = "txHash" in phase ? phase.txHash : undefined;
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-4 z-40 grid grid-cols-1 justify-items-center px-4">
      <section
        role="status"
        aria-live="polite"
        data-testid="operation"
        data-kind={kind}
        data-phase={phase.phase}
        className={`rise pointer-events-auto grid w-full max-w-[42rem] grid-cols-1 gap-3 rounded-2xl border bg-raised p-4 shadow-2xl shadow-black/60 sm:p-5 ${failed ? "border-bad/55" : done ? "border-chain/45" : "border-bone/25"}`}
      >
        <div className="flex items-start justify-between gap-4">
          <div className="grid min-w-0 grid-cols-1 gap-1.5">
            <p className={`${MICRO} flex items-center gap-2`}>
              <span aria-hidden="true" className={`size-1.5 rounded-full ${failed ? "bg-bad" : done ? "bg-chain" : "caret bg-bone"}`} />
              {failed ? "Did not go through" : done ? "Done" : "In progress"}
            </p>
            <p className="text-[16px] leading-snug font-medium tracking-[-0.01em] text-bone wrap-anywhere">
              {OPERATION_TITLE[kind] ?? "Working"}
              {subject ? <span className="text-muted"> · {subject.length > 28 ? shortHex(subject, 8, 6) : subject}</span> : null}
            </p>
          </div>
          {failed || done ? (
            <button type="button" className={SECONDARY_SM} onClick={onDismiss} data-testid="operation-dismiss">
              Dismiss
            </button>
          ) : null}
        </div>

        {sends && !failed ? (
          <ol className="grid grid-cols-2 gap-1.5 sm:grid-cols-4" aria-label="The steps of the transaction">
            {STEPS.map((label, i) => {
              const state = i < at ? "done" : i === at ? "now" : "idle";
              const text = i === 2 && phase.phase === "waiting-confirmations" ? `${phase.confirmations} of ${phase.needed} confirmations` : label;
              return (
                <li key={label} data-state={state} className="group flex items-center gap-2 rounded-lg border border-line bg-ink px-2.5 py-2 data-[state=now]:border-bone/60">
                  <span
                    aria-hidden="true"
                    className="grid size-[18px] shrink-0 grid-cols-1 place-items-center rounded-full border border-dim font-mono text-[9.5px] text-muted group-data-[state=done]:border-chain group-data-[state=done]:text-chain group-data-[state=now]:border-bone group-data-[state=now]:text-bone"
                  >
                    {state === "done" ? <Icon name="check" size={10} /> : i + 1}
                  </span>
                  <span className="text-[12.5px] leading-tight text-muted group-data-[state=done]:text-bone group-data-[state=now]:text-bone">{text}</span>
                </li>
              );
            })}
          </ol>
        ) : null}

        {phase.phase === "working" ? <p className="text-[13.5px] text-muted">{sends ? "Preparing the transaction…" : "Working…"}</p> : null}
        {phase.phase === "verifying" ? (
          <p className="text-[13.5px] text-muted">{phase.total > 0 ? `Re-reading transfer ${Math.min(phase.done + 1, phase.total)} of ${phase.total} from QIE…` : "Running the checks…"}</p>
        ) : null}
        {phase.phase === "reading-chain" && !sends ? <p className="text-[13.5px] text-muted">Reading from QIE…</p> : null}
        {done ? <p className="text-[14px] leading-relaxed text-bone">{phase.plain}</p> : null}
        {failed ? (
          <p className="text-[14px] leading-relaxed text-bone wrap-anywhere">
            {phase.plain} <CodePill>{phase.code}</CodePill>
          </p>
        ) : null}
        {txHash ? (
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-muted">
            Transaction
            <TxHash hash={txHash} />
            {failed ? <span>It may still land. If it does, add it by its hash.</span> : null}
          </p>
        ) : null}
      </section>
    </div>
  );
}
