import type { CSSProperties, ReactNode } from "react";
import type { InvoiceStatus } from "@remitweft/core";
import type { TamperKind, VerifyCheck, VerifyReport } from "../engine";
import { TRUST_WORD } from "../lib/anchor";
import { CLI_COMMAND, CLI_FIXTURE_COMMAND, CLI_HINT, cliFilesHint } from "../lib/copy";
import { invoiceStatusInfo } from "../lib/status";
import { VERDICT_WORD, checkStatus, countChecks, limitLines, verdictOf, type CheckStatus, type Verdict } from "../lib/verify";
import { checkNotes } from "../lib/checkNotes";
import { VALID_WORDING, validStrength } from "../lib/verdictStrength";
import { CARD, CodePill, CommandText, CopyButton, EvidenceChip, INNER, Icon, MICRO, Micro, PANEL_TITLE, PRIMARY_SM, SECONDARY_SM, Skeleton, StatusChip, type IconName } from "./ui";
import { TrustMark, type TrustKind } from "./TrustChip";

/** How far a run has got: the transfers it has re-read from the chain so far. */
export interface VerifyProgressLike {
  done: number;
  total: number;
}

/** What the verifier is doing, for whatever shows its checks. */
export type VerifyState = { phase: "idle" } | { phase: "running"; tampered?: TamperKind; progress?: VerifyProgressLike } | { phase: "done"; report: VerifyReport };

/** The verifier's nine checks, by the names it prints them under, in the order it runs them. */
export const CHECK_PREVIEW: ReadonlyArray<readonly [string, string]> = [
  ["Report format", "The raw text is parsed strictly as remitweft.report/v1 (a key written twice is refused), and its canonical hash computed."],
  ["Ledger identity and registry", "The ledger id must equal keccak256(owner, salt), and the report must name the trusted ReportAnchor, never one of its own."],
  ["Paying wallets bound on chain", "A wallet counts as a payer of this ledger only if it bound itself to it on the registry."],
  ["Transfers re-read from QIE", "Every cited transfer is fetched by transaction hash and compared field by field."],
  ["Chain references", "Allocations implied by a reference in the payment's calldata are recomputed and must equal the report's. No signature may hold what a reference is entitled to."],
  ["Signed allocations", "Each EIP-712 signature is recovered and must come from an authorized signer."],
  ["Accounting rules", "No transfer is assigned more than it carries, no invoice more than it is for, no pair twice, and no two invoices share one reference."],
  ["On-chain anchor", "The report must hash to what the owner anchored at its position, after the report it says it follows."],
  ["Invoice result", "Statuses come from allocations only, never from raw transfer amounts. Shown only when everything above passed."],
];

const STATUS: Record<CheckStatus, { word: string; icon: IconName; ink: string; said: string }> = {
  pass: { word: "Passed", icon: "check", ink: "text-bone", said: "Passed" },
  fail: { word: "Failed", icon: "cross", ink: "text-bad", said: "Failed" },
  skip: { word: "Skipped", icon: "dash", ink: "text-muted", said: "Not applicable" },
  unknown: { word: "Not known", icon: "question", ink: "text-hint", said: "Could not be checked" },
};

const VERDICT: Record<Verdict, { icon: IconName; ink: string; ring: string }> = {
  // a verdict's colour is its edge's and its word's, never its ground's. A valid one is white; how much light it gets
  // depends on what it was valid against (see VerdictHead)
  valid: { icon: "check", ink: "text-bone", ring: "border-white/15" },
  invalid: { icon: "cross", ink: "text-bad", ring: "border-bad/55" },
  undetermined: { icon: "question", ink: "text-hint", ring: "border-hint/55" },
};

function Row({ n, title, plain, status, label, code, notes = [], i }: { n: number; title: string; plain: string; status?: CheckStatus; label?: VerifyCheck["label"]; code?: string | undefined; notes?: readonly string[]; i: number }) {
  const s = status ? STATUS[status] : null;
  return (
    <li
      data-testid="verify-check"
      data-status={status ?? "pending"}
      className={`grid grid-cols-[1.5rem_minmax(0,1fr)] gap-x-4 border-t border-rule py-4 first:border-t-0 sm:grid-cols-[1.5rem_minmax(0,1fr)_6.5rem] ${status ? "rise" : ""}`}
      style={{ "--i": i } as CSSProperties}
    >
      <span aria-hidden="true" className="num text-sm leading-6 text-muted">
        {n}
      </span>
      <div className="grid min-w-0 grid-cols-1 gap-1">
        <p className={`flex flex-wrap items-center gap-x-3 gap-y-2 text-base leading-6 text-bone ${status === "fail" ? "font-bold" : "font-medium"}`}>
          {s ? <span className="sr-only">{s.said}: </span> : null}
          {title}
          {label ? <EvidenceChip kind={label} quiet /> : null}
          {code && (status === "fail" || status === "unknown") ? <CodePill tone={status === "fail" ? "bad" : "plain"}>{code}</CodePill> : null}
        </p>
        <p className={`text-sm leading-relaxed wrap-anywhere ${status === "fail" ? "text-bone" : "text-muted"}`}>{plain}</p>
        {/* what the verifier adds beside its result: neither a pass nor a fail, and said in its own words */}
        {notes.length > 0 ? (
          <ul data-testid="check-notes" className="mt-1 grid grid-cols-1 gap-1 border-l border-white/20 pl-4">
            {notes.map((note) => (
              <li key={note} className="text-sm leading-relaxed text-muted wrap-anywhere">
                <span className="font-bold text-bone">Note.</span> {note}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      <span aria-hidden="true" className={`flex items-center gap-2 self-start text-sm leading-6 max-sm:col-start-2 max-sm:pt-1 ${status === "fail" ? "font-bold" : "font-medium"} ${s ? s.ink : "text-muted"}`}>
        {s ? <Icon name={s.icon} size={14} /> : <span className="size-1.5 rounded-full border border-current" />}
        {s ? s.word : "Not run"}
      </span>
    </li>
  );
}

/** The head of a run: VALID, INVALID or UNDETERMINED, large, with what that came to in one line. */
export function VerdictHead({ report }: { report: VerifyReport }) {
  const verdict = verdictOf(report);
  const v = VERDICT[verdict];
  const counts = countChecks(report.checks);
  const firstFail = report.checks.find((c) => checkStatus(c) === "fail");
  // A pass is worded and drawn from what it was a pass against, never from the verdict alone: only a
  // pass against the pinned registry, on mainnet, is plain "Valid" with the full light.
  const strength = verdict === "valid" ? validStrength(report) : null;
  const wording = strength ? VALID_WORDING[strength] : null;
  const strongest = strength === "pinned";
  return (
    <div
      data-testid="verdict"
      data-verdict={verdict}
      data-strength={strength ?? undefined}
      className={`pop flex flex-wrap items-center gap-x-6 gap-y-4 rounded-2xl border bg-black/40 p-6 ${verdict === "valid" ? (strongest ? "border-white/40 shadow-glow-soft" : "border-white/15") : v.ring}`}
    >
      <span aria-hidden="true" className={`grid size-12 shrink-0 grid-cols-1 place-items-center rounded-full ${strongest ? "bg-white text-black shadow-glow" : `border border-current ${verdict === "valid" ? "text-muted" : v.ink}`}`}>
        <Icon name={v.icon} size={20} />
      </span>
      <div className="grid min-w-0 flex-1 grid-cols-1 gap-2">
        <p className={`text-3xl leading-none font-bold tracking-tight ${v.ink}`}>{wording?.head ?? VERDICT_WORD[verdict]}</p>
        {wording?.line ? (
          <p data-testid="verdict-against" className="text-[15px] leading-relaxed font-medium text-hint">
            {wording.line}
          </p>
        ) : null}
        <p className="text-[15px] leading-relaxed text-muted">
          {report.summary.replace(/^(Verified|Rejected|Valid|Invalid)[.:]\s*/i, "")}
          {verdict === "invalid" && firstFail ? ` First failure: ${firstFail.title}.` : ""}
          {verdict === "undetermined" ? " A check that could not be carried out is neither a pass nor a fail." : ""}
        </p>
      </div>
      <p className="hidden shrink-0 gap-4 text-sm text-muted sm:flex">
        <span>
          <span className="num font-bold text-bone">{counts.pass}</span> passed
        </span>
        <span>
          <span className={`num font-bold ${counts.fail > 0 ? "text-bad" : "text-bone"}`}>{counts.fail}</span> failed
        </span>
        {counts.skip + counts.unknown > 0 ? (
          <span>
            <span className="num font-bold text-bone">{counts.skip + counts.unknown}</span> other
          </span>
        ) : null}
      </p>
    </div>
  );
}

/** What a verification proves and cannot prove, as the verifier prints it at the end of every run. */
export function Limits({ limits, className = `${INNER} p-6` }: { limits: { proves: string | readonly string[]; cannotProve: string | readonly string[] }; className?: string }) {
  return (
    <div className={`grid grid-cols-1 gap-6 sm:grid-cols-2 ${className}`} data-testid="limits">
      <div className="grid grid-cols-1 content-start gap-3">
        <Micro>What it proves</Micro>
        <ul className="grid grid-cols-1 gap-2">
          {limitLines(limits.proves).map((line) => (
            <li key={line} className="flex gap-3 text-sm leading-relaxed text-bone">
              <Icon name="check" size={14} className="mt-[4px]" />
              <span className="first-letter:uppercase">{line}</span>
            </li>
          ))}
        </ul>
      </div>
      <div className="grid grid-cols-1 content-start gap-3">
        <Micro>What it cannot prove</Micro>
        <ul className="grid grid-cols-1 gap-2">
          {limitLines(limits.cannotProve).map((line) => (
            <li key={line} className="flex gap-3 text-sm leading-relaxed text-muted">
              <Icon name="dash" size={14} className="mt-[4px]" />
              <span className="first-letter:uppercase">{line}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/**
 * The verifier's `basis` for why it believed a registry, as the pages' kind of trust and its name.
 * It is read only where a run gives no `source`: a recorded chain file's own registry, or none.
 * ("supplied" is the older word for an address this site was configured with.)
 */
export const BASIS: Record<string, { kind: TrustKind; word: string }> = {
  pinned: { kind: "pinned", word: TRUST_WORD.pinned },
  configured: { kind: "configured", word: TRUST_WORD.configured },
  supplied: { kind: "configured", word: TRUST_WORD.configured },
  "user-supplied": { kind: "user-supplied", word: TRUST_WORD["user-supplied"] },
  "fixture-declared": { kind: "fixture", word: "Simulated registry (named by the chain file)" },
  none: { kind: "none", word: TRUST_WORD.none },
};

type RunTrust = { anchor: string | null; source?: "pinned" | "configured" | "user-supplied" | null | undefined; basis: string; plain: string };

/**
 * What the trust line says for a run. The verifier states where the registry's address came from
 * (`source`), and its check sentences are written from the same fact, so the chip is drawn from it
 * and the two cannot disagree. With no source, the run's `basis` says which of the two is left: a
 * recorded chain file named the registry, or nothing was trusted.
 */
export function trustOfRun(trust: RunTrust): { basis: string; kind: TrustKind; word: string; plain: string } {
  if (trust.source) return { basis: trust.basis, kind: trust.source, word: TRUST_WORD[trust.source], plain: trust.plain };
  const known = BASIS[trust.basis];
  return { basis: trust.basis, kind: known?.kind ?? "none", word: known?.word ?? trust.basis, plain: trust.plain };
}

/**
 * Which ReportAnchor registry this run believed, and why, in the verifier's own sentence. It is
 * never the address a report names on its own say-so. Each kind of trust has its own mark and edge.
 */
function TrustLine({ report }: { report: VerifyReport }) {
  if (!report.trust) return null;
  const trust = trustOfRun(report.trust);
  const edge =
    trust.kind === "none"
      ? "border-dashed border-hint/60"
      : trust.kind === "user-supplied"
        ? "border-dashed border-hint/60"
        : trust.kind === "pinned"
          ? "border-chain/45"
          : "border-white/10";
  const ink = trust.kind === "none" || trust.kind === "user-supplied" ? "text-hint" : "text-bone";
  return (
    <div data-testid="trust-line" data-basis={trust.basis} data-kind={trust.kind} className={`grid grid-cols-1 gap-2 rounded-2xl border bg-white/[0.03] p-4 ${edge}`}>
      <p className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className={MICRO}>Registry trusted for this run</span>
        <span className={`inline-flex items-center gap-2 text-xs font-medium ${ink}`}>
          <TrustMark kind={trust.kind} />
          {trust.word}
        </span>
      </p>
      <p className="text-sm leading-relaxed text-muted wrap-anywhere">{trust.plain}</p>
    </div>
  );
}

/** How many independent RPC endpoints stood behind the chain reads, when the report says (a mainnet run). */
function RpcLine({ report }: { report: VerifyReport }) {
  const loose = report as VerifyReport & { sources?: { min: number; max: number } | null; rpc?: { configured: number; reachable: number; blocked: string[] } };
  if (report.mode === "local-fixture") return null;
  const n = loose.sources;
  const rpc = loose.rpc;
  if (!n && !rpc) return null;
  return (
    <p data-testid="rpc-line" className={`${INNER} flex items-start gap-3 p-4 text-sm leading-relaxed text-muted`}>
      <Icon name="chain" size={14} className="mt-[3px] text-chain" />
      <span>
        {n ? `Chain reads were backed by ${n.min === n.max ? n.min : `${n.min} to ${n.max}`} independent RPC ${n.max === 1 ? "source" : "sources"}.` : "No chain read completed."}
        {rpc && rpc.reachable < rpc.configured
          ? ` ${rpc.reachable} of ${rpc.configured} RPCs could be reached from this browser${rpc.blocked.length > 0 ? `: ${rpc.blocked.join(", ")} did not answer a browser request` : ""}. The command line can use both.`
          : ""}
      </span>
    </p>
  );
}

/**
 * The verifier's checks: not run yet (the list of what it would check), running (placeholders), or
 * done: the verdict, each check in order with PASS or FAIL and its exact reason, the statuses it
 * recomputed, and the limits. A fixture says it is one. A run on a tampered copy says what changed.
 */
export function VerifyChecks({
  state,
  fixture,
  onRun,
  runLabel = "Run verification",
  idleText = "Not run yet. Each check passes or fails with its exact reason.",
  note,
}: {
  state: VerifyState;
  fixture: boolean;
  onRun?: (() => void) | undefined;
  runLabel?: string;
  idleText?: string;
  note?: ReactNode;
}) {
  const report = state.phase === "done" ? state.report : null;
  const running = state.phase === "running";
  return (
    <div className="grid grid-cols-1 gap-4" aria-live="polite" aria-busy={running} data-testid="verify-checks" data-phase={state.phase}>
      {fixture ? (
        <p className={`${INNER} flex flex-col items-start gap-x-4 gap-y-2 px-4 py-3 text-sm leading-relaxed text-muted sm:flex-row sm:items-center`}>
          <span className={`${MICRO} inline-flex shrink-0 items-center gap-2 whitespace-nowrap text-hint!`}>
            <span aria-hidden="true" className="size-1.5 rounded-full bg-hint" />
            Local fixture
          </span>
          <span className="min-w-0 flex-1">This verifier read a fixture chain and a simulated anchor, not QIE mainnet.</span>
        </p>
      ) : null}
      {note}

      {report?.tampered ? (
        <div data-testid="tamper-note" className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-dashed border-bad/55 p-4">
          <div className="grid min-w-0 grid-cols-1 gap-2">
            <p className={`${MICRO} text-bad!`}>Verifying a modified copy</p>
            <p className="text-[15px] leading-relaxed text-bone wrap-anywhere">{report.tampered.what}</p>
          </div>
          {onRun ? (
            <button type="button" className={SECONDARY_SM} onClick={onRun}>
              Back to the real report
            </button>
          ) : null}
        </div>
      ) : null}

      {state.phase === "idle" ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-dashed border-white/20 p-4 sm:pl-6">
            <p className="text-[15px] text-muted">{idleText}</p>
            {onRun ? (
              <button type="button" className={PRIMARY_SM} onClick={onRun}>
                <Icon name="play" size={12} />
                {runLabel}
              </button>
            ) : null}
          </div>
          <ol aria-label="Checks the verifier runs">
            {CHECK_PREVIEW.map(([title, plain], i) => (
              <Row key={title} n={i + 1} title={title} plain={plain} i={i} />
            ))}
          </ol>
        </>
      ) : null}

      {running ? (
        <div className="grid grid-cols-1 gap-4" aria-label="Running the checks">
          <p role="status" data-testid="verify-progress" className="text-sm font-medium text-muted">
            {state.progress && state.progress.total > 0
              ? `Re-reading transfer ${Math.min(state.progress.done + 1, state.progress.total)} of ${state.progress.total} from the chain…`
              : "Running the checks…"}
          </p>
          <Skeleton className="h-24 rounded-2xl" />
          <ol>
            {[72, 54, 80, 64, 58, 70].map((width, i) => (
              <li key={i} className="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-x-4 border-t border-rule py-4 first:border-t-0">
                <span aria-hidden="true" className="num text-sm leading-6 text-muted">
                  {i + 1}
                </span>
                <div className="grid grid-cols-1 gap-2">
                  <Skeleton className="h-4 w-48 max-w-full" />
                  <Skeleton className="h-3" />
                  <span className="hidden" style={{ width: `${width}%` }} />
                </div>
              </li>
            ))}
          </ol>
        </div>
      ) : null}

      {report ? (
        <>
          <VerdictHead report={report} />
          <TrustLine report={report} />
          <RpcLine report={report} />
          <ol key={`${report.reportHash}-${report.tampered?.kind ?? "real"}`}>
            {report.checks.map((c, i) => (
              <Row key={c.id} n={i + 1} title={c.title} plain={c.plain} status={checkStatus(c)} label={c.label} code={c.code} notes={checkNotes(c)} i={i} />
            ))}
          </ol>
          {verdictOf(report) === "valid" && report.statuses.length > 0 ? (
            <div className={`${INNER} grid grid-cols-1 gap-2 p-6`} data-testid="recomputed">
              <p className={MICRO}>Statuses the verifier recomputed</p>
              <ul className="grid grid-cols-1 gap-x-12 sm:grid-cols-2">
                {report.statuses.map((s) => (
                  <li key={s.invoice} className="flex min-h-12 items-center justify-between gap-4 border-b border-rule">
                    <span className="text-[15px] font-bold text-bone">{s.invoice}</span>
                    <span className="flex items-center gap-3">
                      <EvidenceChip kind={s.label} quiet />
                      {invoiceStatusInfo(s.status as InvoiceStatus) ? <StatusChip status={s.status as InvoiceStatus} evidence={s.label} compact /> : <span className={MICRO}>{s.status}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <Limits limits={report.limits} />
        </>
      ) : null}
    </div>
  );
}

const TAMPERS: ReadonlyArray<{ kind: TamperKind; title: string; hint: string }> = [
  { kind: "amount", title: "Change a transfer amount", hint: "Add to what a transfer carried" },
  { kind: "txHash", title: "Swap a transaction hash", hint: "Point at another transaction" },
  { kind: "signer", title: "Swap the signer", hint: "Keep the old signature" },
  { kind: "extra-allocation", title: "Add one more allocation", hint: "A valid signature, too much money" },
  { kind: "invoice-amount", title: "Lower an invoice amount", hint: "So that it looks paid" },
];

/** Break it on purpose: five ways to change a copy of the report. The ledger itself is never changed. */
export function TamperCards({ active, disabled, hasSigned, pulse, onTamper }: { active: TamperKind | undefined; disabled: boolean; hasSigned: boolean; pulse?: boolean; onTamper(kind: TamperKind): void }) {
  return (
    <div data-testid="tamper-cards" data-pulse={pulse ?? false} className={`${CARD} grid grid-cols-1 gap-4 p-6 transition-colors duration-300 data-[pulse=true]:border-white/60 motion-reduce:transition-none`}>
      <div className="grid grid-cols-1 gap-2">
        <h3 className={PANEL_TITLE}>Break it on purpose</h3>
        <p className="text-sm leading-relaxed text-muted">Each one verifies a modified copy. Your ledger is never changed.</p>
      </div>
      <ul className="grid grid-cols-1 gap-2">
        {TAMPERS.map((t) => {
          const off = t.kind === "signer" && !hasSigned;
          return (
            <li key={t.kind}>
              <button
                type="button"
                data-testid={`tamper-${t.kind}`}
                aria-pressed={active === t.kind}
                disabled={off || disabled}
                onClick={() => onTamper(t.kind)}
                className={`${INNER} group flex w-full items-center justify-between gap-4 p-4 text-left transition-colors duration-300 hover:border-white/30 disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:border-white/[0.06] aria-pressed:border-bad/70 motion-reduce:transition-none`}
              >
                <span className="grid min-w-0 grid-cols-1 gap-1">
                  <span className="text-[15px] leading-snug font-bold text-bone">{t.title}</span>
                  <span className="text-[13px] text-muted">{off ? "Needs a signed allocation (step 3)" : t.hint}</span>
                </span>
                <Icon name="arrow" size={14} className="text-muted transition-transform group-hover:translate-x-0.5 group-hover:text-bone group-disabled:translate-x-0 motion-reduce:transition-none" />
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * Run it on your own machine: the command, and the files to run it on. A report from mainnet is
 * all the command needs. A local fixture's report goes with the chain file it was checked against,
 * so the card gives both and the command names both.
 */
export function CliCard({ onDownload, onDownloadChain, fixture = false }: { onDownload?: (() => void) | undefined; onDownloadChain?: (() => void) | undefined; fixture?: boolean }) {
  const command = fixture ? CLI_FIXTURE_COMMAND : CLI_COMMAND;
  return (
    <div className={`${CARD} grid grid-cols-1 gap-4 p-6`} data-testid="cli-card">
      <div className="grid grid-cols-1 gap-2">
        <h3 className={PANEL_TITLE}>Run it on your machine</h3>
        <p className="text-sm leading-relaxed text-muted">Read-only. No wallet, no key, no gas.</p>
      </div>
      <div className={`${INNER} flex items-start justify-between gap-2 py-2 pr-2 pl-4`}>
        <code translate="no" data-testid="cli-command" className="min-w-0 py-1.5 font-mono text-[12px] leading-relaxed wrap-anywhere text-bone">
          <span aria-hidden="true" className="text-muted">
            ${" "}
          </span>
          <CommandText text={command} />
        </code>
        <CopyButton value={command} label="the command" />
      </div>
      <p className="text-[13px] leading-relaxed text-muted">
        {CLI_HINT ? `${CLI_HINT} ` : ""}
        {onDownload || onDownloadChain ? `${cliFilesHint(onDownloadChain ? 2 : 1) ?? ""} ` : ""}
        {fixture ? "A local fixture is checked against the chain file saved with it." : "It reads QIE mainnet itself."}
      </p>
      <dl aria-label="Verifier exit codes" className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm text-muted">
        <dt>0</dt><dd>Valid against the pinned registry on QIE mainnet</dd>
        <dt>1</dt><dd>Invalid report</dd>
        <dt>2</dt><dd>Undetermined or incorrect command usage</dd>
        <dt>3</dt><dd>Valid against a simulated registry, an unpinned registry, or a local chain</dd>
      </dl>
      {onDownload || onDownloadChain ? (
        <div className="flex flex-wrap gap-2">
          {onDownload ? (
            <button type="button" className={SECONDARY_SM} onClick={onDownload} data-testid="download-report">
              <Icon name="download" size={13} />
              {onDownloadChain ? "report.json" : "Download report.json"}
            </button>
          ) : null}
          {onDownloadChain ? (
            <button type="button" className={SECONDARY_SM} onClick={onDownloadChain} data-testid="download-chain">
              <Icon name="download" size={13} />
              chain.json
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
