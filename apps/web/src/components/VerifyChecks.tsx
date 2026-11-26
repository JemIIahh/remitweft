import type { CSSProperties, ReactNode } from "react";
import type { InvoiceStatus } from "@remitweft/core";
import type { TamperKind, VerifyCheck, VerifyReport } from "../engine";
import { TRUST_WORD, type TrustedAnchorInfo } from "../lib/anchor";
import { CLI_COMMAND, CLI_FIXTURE_COMMAND, CLI_HINT, cliFilesHint } from "../lib/copy";
import { invoiceStatusInfo } from "../lib/status";
import { VERDICT_WORD, checkStatus, countChecks, limitLines, verdictOf, type CheckStatus, type Verdict } from "../lib/verify";
import { CodePill, CommandText, CopyButton, EvidenceChip, Icon, MICRO, Micro, PRIMARY_SM, SECONDARY_SM, Skeleton, StatusChip, type IconName } from "./ui";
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
  pass: { word: "Pass", icon: "check", ink: "text-chain", said: "Passed" },
  fail: { word: "Fail", icon: "cross", ink: "text-bad", said: "Failed" },
  skip: { word: "Skip", icon: "dash", ink: "text-muted", said: "Not applicable" },
  unknown: { word: "????", icon: "question", ink: "text-hint", said: "Could not be checked" },
};

const VERDICT: Record<Verdict, { icon: IconName; ink: string; ring: string }> = {
  valid: { icon: "check", ink: "text-chain", ring: "border-chain/45 bg-chain/[0.06]" },
  invalid: { icon: "cross", ink: "text-bad", ring: "border-bad/45 bg-bad/[0.06]" },
  undetermined: { icon: "question", ink: "text-hint", ring: "border-hint/45 bg-hint/[0.06]" },
};

function Row({ n, title, plain, status, label, code, i }: { n: number; title: string; plain: string; status?: CheckStatus; label?: VerifyCheck["label"]; code?: string | undefined; i: number }) {
  const s = status ? STATUS[status] : null;
  return (
    <li
      data-testid="verify-check"
      data-status={status ?? "pending"}
      className={`grid grid-cols-[1.75rem_minmax(0,1fr)] gap-x-3 border-t border-line py-3.5 first:border-t-0 sm:grid-cols-[1.75rem_minmax(0,1fr)_auto] ${status ? "rise" : ""}`}
      style={{ "--i": i } as CSSProperties}
    >
      <span aria-hidden="true" className="pt-[3px] font-mono text-[11px] text-dim">
        {String(n).padStart(2, "0")}
      </span>
      <div className="grid grid-cols-1 min-w-0 gap-1">
        <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-[15px] leading-snug font-medium text-bone">
          {s ? <span className="sr-only">{s.said}: </span> : null}
          {title}
          {label ? <EvidenceChip kind={label} quiet /> : null}
          {code && (status === "fail" || status === "unknown") ? <CodePill tone={status === "fail" ? "bad" : "plain"}>{code}</CodePill> : null}
        </p>
        <p className={`text-[13.5px] leading-relaxed wrap-anywhere ${status === "fail" ? "text-bone/90" : "text-muted"}`}>{plain}</p>
      </div>
      <span aria-hidden="true" className={`flex items-center gap-1.5 self-start pt-[2px] font-mono text-[10.5px] tracking-[0.14em] uppercase max-sm:col-start-2 max-sm:pt-1.5 ${s ? s.ink : "text-dim"}`}>
        {s ? <Icon name={s.icon} size={13} /> : <span className="size-1.5 rounded-full bg-current opacity-60" />}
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
  return (
    <div data-testid="verdict" data-verdict={verdict} className={`pop flex items-center gap-4 rounded-xl border p-4 sm:p-5 ${v.ring}`}>
      <span aria-hidden="true" className={`grid grid-cols-1 size-11 shrink-0 place-items-center rounded-full border border-current/40 ${v.ink}`}>
        <Icon name={v.icon} size={20} />
      </span>
      <div className="grid grid-cols-1 min-w-0 gap-1">
        <p className={`font-mono text-[1.35rem] leading-none font-medium tracking-[0.1em] uppercase ${v.ink}`}>{VERDICT_WORD[verdict]}</p>
        <p className="text-[14px] leading-relaxed text-bone/85">
          {report.summary.replace(/^(Verified|Rejected|Valid|Invalid)[.:]\s*/i, "")}
          {verdict === "invalid" && firstFail ? ` First failure: ${firstFail.title}.` : ""}
          {verdict === "undetermined" ? " A check that could not be carried out is neither a pass nor a fail." : ""}
        </p>
      </div>
      <p className="ml-auto hidden shrink-0 gap-3 font-mono text-[10.5px] tracking-[0.12em] text-muted uppercase sm:flex">
        <span>
          <span className="num text-bone">{counts.pass}</span> pass
        </span>
        <span>
          <span className={`num ${counts.fail > 0 ? "text-bad" : "text-bone"}`}>{counts.fail}</span> fail
        </span>
        {counts.skip + counts.unknown > 0 ? (
          <span>
            <span className="num text-bone">{counts.skip + counts.unknown}</span> other
          </span>
        ) : null}
      </p>
    </div>
  );
}

/** What a verification proves and cannot prove, as the verifier prints it at the end of every run. */
export function Limits({ limits }: { limits: { proves: string | readonly string[]; cannotProve: string | readonly string[] } }) {
  return (
    <div className="grid grid-cols-1 gap-5 rounded-xl border border-line bg-raised p-4 sm:grid-cols-2 sm:p-5" data-testid="limits">
      <div className="grid grid-cols-1 content-start gap-2.5">
        <Micro marker>What it proves</Micro>
        <ul className="grid grid-cols-1 gap-1.5">
          {limitLines(limits.proves).map((line) => (
            <li key={line} className="flex gap-2.5 text-[13.5px] leading-relaxed text-bone/90">
              <Icon name="check" size={13} className="mt-[4px] text-chain" />
              <span className="first-letter:uppercase">{line}</span>
            </li>
          ))}
        </ul>
      </div>
      <div className="grid grid-cols-1 content-start gap-2.5">
        <Micro marker>What it cannot prove</Micro>
        <ul className="grid grid-cols-1 gap-1.5">
          {limitLines(limits.cannotProve).map((line) => (
            <li key={line} className="flex gap-2.5 text-[13.5px] leading-relaxed text-bone/90">
              <Icon name="dash" size={13} className="mt-[4px] text-muted" />
              <span className="first-letter:uppercase">{line}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/**
 * The verifier's word for why it believed a registry, as the pages' kind of trust and its name.
 * "supplied" is the verifier being handed an address by whoever ran it: on this site, the one the
 * deployment was configured with. An address a person typed is "user-supplied", and says so.
 */
export const BASIS: Record<string, { kind: TrustKind; word: string }> = {
  pinned: { kind: "pinned", word: TRUST_WORD.pinned },
  configured: { kind: "configured", word: TRUST_WORD.configured },
  supplied: { kind: "configured", word: TRUST_WORD.configured },
  "user-supplied": { kind: "user-supplied", word: TRUST_WORD["user-supplied"] },
  "fixture-declared": { kind: "fixture", word: "Declared by the fixture's chain file" },
  none: { kind: "none", word: "None trusted" },
};

type RunTrust = { anchor: string | null; basis: string; plain: string };

/**
 * What the trust line says for a run. Where the ledger on the page was given its registry by the
 * person, the run is never shown as configured: an older verifier calls both "supplied", and the
 * page knows which it was.
 */
export function trustOfRun(trust: RunTrust, ledgerTrust?: TrustedAnchorInfo["trust"]): { basis: string; kind: TrustKind; word: string; plain: string } {
  if (ledgerTrust === "user-supplied" && (trust.basis === "supplied" || trust.basis === "configured")) {
    return {
      basis: "user-supplied",
      kind: "user-supplied",
      word: TRUST_WORD["user-supplied"],
      plain: `The registry trusted here is ${trust.anchor ?? "an address"}. Its address was supplied by you, not pinned or configured: nothing vouches for it but you.`,
    };
  }
  const known = BASIS[trust.basis];
  return { basis: trust.basis, kind: known?.kind ?? "none", word: known?.word ?? trust.basis, plain: trust.plain };
}

/**
 * Which ReportAnchor registry this run believed, and why, in the verifier's own sentence. It is
 * never the address a report names on its own say-so. Each kind of trust has its own mark and edge.
 */
function TrustLine({ report, ledgerTrust }: { report: VerifyReport; ledgerTrust?: TrustedAnchorInfo["trust"] | undefined }) {
  const raw = (report as VerifyReport & { trust?: RunTrust }).trust;
  if (!raw) return null;
  const trust = trustOfRun(raw, ledgerTrust);
  const edge =
    trust.kind === "none"
      ? "border-dashed border-hint/55 bg-hint/[0.06]"
      : trust.kind === "user-supplied"
        ? "border-dashed border-hint/60 bg-hint/[0.05]"
        : trust.kind === "pinned"
          ? "border-chain/40 bg-chain/[0.05]"
          : "border-line bg-raised";
  const ink = trust.kind === "none" || trust.kind === "user-supplied" ? "text-hint" : "text-bone";
  return (
    <div data-testid="trust-line" data-basis={trust.basis} data-kind={trust.kind} className={`grid grid-cols-1 gap-2 rounded-xl border p-3.5 ${edge}`}>
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className={MICRO}>Registry trusted for this run</span>
        <span className={`inline-flex items-center gap-1.5 font-mono text-[10px] tracking-[0.12em] uppercase ${ink}`}>
          <TrustMark kind={trust.kind} />
          {trust.word}
        </span>
      </p>
      <p className="text-[13.5px] leading-relaxed text-bone/90 wrap-anywhere">{trust.plain}</p>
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
    <p data-testid="rpc-line" className="flex items-start gap-2.5 rounded-xl border border-line bg-raised p-3.5 text-[13.5px] leading-relaxed text-bone/90">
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
  ledgerTrust,
}: {
  state: VerifyState;
  fixture: boolean;
  onRun?: (() => void) | undefined;
  runLabel?: string;
  idleText?: string;
  note?: ReactNode;
  /** how the ledger on the page came by its registry, where there is one: a typed address is never shown as configured */
  ledgerTrust?: TrustedAnchorInfo["trust"] | undefined;
}) {
  const report = state.phase === "done" ? state.report : null;
  const running = state.phase === "running";
  return (
    <div className="grid grid-cols-1 gap-4" aria-live="polite" aria-busy={running} data-testid="verify-checks" data-phase={state.phase}>
      {fixture ? (
        <p className="flex items-start gap-2.5 rounded-xl border border-hint/40 bg-hint/[0.06] p-3.5 text-[13.5px] leading-relaxed text-bone">
          <Icon name="alert" size={15} className="mt-[3px] text-hint" />
          <span>
            <span className="font-mono text-[10.5px] tracking-[0.12em] text-hint uppercase">Local fixture</span> · this verifier read a fixture chain and a simulated anchor, not QIE mainnet.
          </span>
        </p>
      ) : null}
      {note}

      {report?.tampered ? (
        <div data-testid="tamper-note" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-bad/50 p-3.5">
          <div className="grid grid-cols-1 min-w-0 gap-1">
            <p className="font-mono text-[10.5px] tracking-[0.14em] text-bad uppercase">Verifying a modified copy</p>
            <p className="text-[14px] leading-relaxed text-bone wrap-anywhere">{report.tampered.what}</p>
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
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-line p-4">
            <p className="text-[14px] text-muted">{idleText}</p>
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
          <p role="status" data-testid="verify-progress" className="font-mono text-[10.5px] tracking-[0.12em] text-muted uppercase">
            {state.progress && state.progress.total > 0
              ? `Re-reading transfer ${Math.min(state.progress.done + 1, state.progress.total)} of ${state.progress.total} from the chain…`
              : "Running the checks…"}
          </p>
          <Skeleton className="h-[4.75rem] rounded-xl" />
          <ol>
            {[72, 54, 80, 64, 58, 70].map((width, i) => (
              <li key={i} className="grid grid-cols-[1.75rem_minmax(0,1fr)] gap-x-3 border-t border-line py-3.5 first:border-t-0">
                <span aria-hidden="true" className="pt-[3px] font-mono text-[11px] text-dim">
                  {String(i + 1).padStart(2, "0")}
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
          <TrustLine report={report} ledgerTrust={ledgerTrust} />
          <RpcLine report={report} />
          <ol key={`${report.reportHash}-${report.tampered?.kind ?? "real"}`}>
            {report.checks.map((c, i) => (
              <Row key={c.id} n={i + 1} title={c.title} plain={c.plain} status={checkStatus(c)} label={c.label} code={c.code} i={i} />
            ))}
          </ol>
          {verdictOf(report) === "valid" && report.statuses.length > 0 ? (
            <div className="grid grid-cols-1 gap-3 rounded-xl border border-line p-4 sm:p-5" data-testid="recomputed">
              <p className={MICRO}>Statuses the verifier recomputed</p>
              <ul className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {report.statuses.map((s) => (
                  <li key={s.invoice} className="flex items-center justify-between gap-3 rounded-lg bg-raised px-3 py-2.5">
                    <span className="text-[14.5px] font-medium text-bone">{s.invoice}</span>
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
    <div data-testid="tamper-cards" data-pulse={pulse ?? false} className="grid grid-cols-1 gap-3 rounded-2xl border border-line bg-panel p-4 transition-colors data-[pulse=true]:border-bone/50 motion-reduce:transition-none sm:p-5">
      <div className="grid grid-cols-1 gap-1.5">
        <Micro marker>Break it on purpose</Micro>
        <p className="text-[13px] leading-relaxed text-muted">Each one verifies a modified copy. Your ledger is never changed.</p>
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
                className="group flex w-full items-center justify-between gap-3 rounded-xl border border-line bg-ink p-3.5 text-left transition-colors hover:border-bone/40 disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:border-line aria-pressed:border-bad/60 aria-pressed:bg-bad/[0.06] motion-reduce:transition-none"
              >
                <span className="grid grid-cols-1 min-w-0 gap-0.5">
                  <span className="text-[14.5px] leading-snug font-medium text-bone">{t.title}</span>
                  <span className="text-[12.5px] text-muted">{off ? "Needs a signed allocation (step 3)" : t.hint}</span>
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
    <div className="grid grid-cols-1 gap-3 rounded-2xl border border-line bg-panel p-4 sm:p-5" data-testid="cli-card">
      <div className="grid grid-cols-1 gap-1.5">
        <Micro marker>Run it on your machine</Micro>
        <p className="text-[13px] leading-relaxed text-muted">Read-only. No wallet, no key, no gas.</p>
      </div>
      <div className="flex items-start justify-between gap-2 rounded-xl border border-line bg-ink py-2 pr-1.5 pl-3.5">
        <code translate="no" data-testid="cli-command" className="min-w-0 py-1 font-mono text-[12px] leading-relaxed wrap-anywhere text-bone">
          <span aria-hidden="true" className="text-chain">
            ${" "}
          </span>
          <CommandText text={command} />
        </code>
        <CopyButton value={command} label="the command" />
      </div>
      <p className="text-[12.5px] leading-relaxed text-muted">
        {CLI_HINT ? `${CLI_HINT} ` : ""}
        {onDownload || onDownloadChain ? `${cliFilesHint(onDownloadChain ? 2 : 1) ?? ""} ` : ""}
        {fixture ? "A local fixture is checked against the chain file saved with it." : "It reads QIE mainnet itself."}
      </p>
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
