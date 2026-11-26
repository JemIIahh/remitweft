import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useShellMode } from "../components/shell/ShellContext";
import { StillWeave } from "../components/StillWeave";
import { TrustChip } from "../components/TrustChip";
import { CARD, DotChip, ErrorState, Hash, Icon, MICRO, Micro, PageHead, SECONDARY, SECONDARY_SM, SectionRule, Skeleton } from "../components/ui";
import { CliCard, VerifyChecks, type VerifyState } from "../components/VerifyChecks";
import { prefersReducedMotion } from "../components/WeaveCanvas";
import { engine, type FixtureEntry, type VerifyReport } from "../engine";
import { TRUST_MEANING, trustedAnchor } from "../lib/anchor";
import { checksum, plural } from "../lib/format";
import { MAX_REPORT_BYTES, classifyFile, parseReportFile, type ReportFacts, withoutBom } from "../lib/reportFile";
import { HEADLINE_ATTACKS, failedCodes } from "../lib/verify";

/** The two bundled reports that show the attacks the verifier exists to stop. They are set apart. */
const ATTACKS: Record<string, { title: string; text: string }> = {
  "wrong-verifier": { title: "A registry of its own", text: "Consistent in every line on a contract the report itself names. That contract is not the trusted one." },
  "payer-not-bound": { title: "A wallet that never bound itself", text: "Payments counted from a wallet that is bound to another ledger." },
};

/** What is being verified: a bundled fixture, or files someone dropped. */
type Source = { kind: "fixture"; fixture: FixtureEntry } | { kind: "file"; name: string; facts: ReportFacts | null; chainName: string | null } | null;
type Outcome = VerifyState | { phase: "bad-file"; error: string };

/** A dropped report kept by the page, so that its chain file can be added to it afterwards. */
interface Held {
  name: string;
  text: string;
  facts: ReportFacts | null;
}

const pause = () => new Promise((resolve) => setTimeout(resolve, prefersReducedMotion() ? 0 : 420));

function FixtureButton({ id, title, text, on, onPick, attack = false }: { id: string; title: string; text: string; on: boolean; onPick(): void; attack?: boolean }) {
  return (
    <button
      type="button"
      data-testid={`fixture-${id}`}
      aria-pressed={on}
      onClick={onPick}
      className={`group flex w-full items-center justify-between gap-3 rounded-xl border p-3.5 text-left transition-colors aria-pressed:border-bone/70 aria-pressed:bg-raised motion-reduce:transition-none ${attack ? "border-bone/30 bg-raised/60 hover:border-bone/60" : "border-line bg-ink hover:border-bone/40"}`}
    >
      <span className="grid min-w-0 grid-cols-1 gap-0.5">
        <span className="flex items-center gap-2 text-[14.5px] leading-snug font-medium text-bone">
          {attack ? <Icon name="shield" size={14} className="text-bone/70" /> : null}
          {title}
        </span>
        <span className="text-[12.5px] leading-snug text-muted">{text}</span>
      </span>
      <Icon name="arrow" size={14} className="text-muted transition-transform group-hover:translate-x-0.5 group-hover:text-bone motion-reduce:transition-none" />
    </button>
  );
}

/**
 * Verify a report: drop a report.json (with its chain file, when it is a local fixture), or pick a
 * bundled one, and read the checks. The file's raw text goes to the verifier as it is, so that
 * even a key written twice is caught. The head of a run is VALID, INVALID or UNDETERMINED; each
 * check under it passes or fails with its exact reason. Read-only: no wallet, no key, no gas.
 */
export default function Verify() {
  useShellMode("none");
  const [params, setParams] = useSearchParams();
  const [fixtures, setFixtures] = useState<FixtureEntry[] | null>(null);
  const [listError, setListError] = useState(false);
  const [source, setSource] = useState<Source>(null);
  const [outcome, setOutcome] = useState<Outcome>({ phase: "idle" });
  const [held, setHeld] = useState<Held | null>(null);
  const [drag, setDrag] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const chainInput = useRef<HTMLInputElement>(null);
  const result = useRef<HTMLDivElement>(null);
  const run = useRef(0);
  const trusted = trustedAnchor();

  const show = () => {
    if (window.matchMedia?.("(max-width: 79.99rem)").matches) setTimeout(() => result.current?.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "start" }), 80);
  };

  const verify = useCallback(async (go: () => Promise<VerifyReport>) => {
    const my = ++run.current;
    setOutcome({ phase: "running" });
    try {
      const [report] = await Promise.all([go(), pause()]);
      if (my === run.current) setOutcome({ phase: "done", report });
    } catch {
      if (my === run.current) setOutcome({ phase: "bad-file", error: "The verifier could not run. Nothing was verified." });
    }
  }, []);

  const runFixture = useCallback(
    (fixture: FixtureEntry, reveal = true) => {
      setHeld(null);
      setSource({ kind: "fixture", fixture });
      if (reveal) show();
      void verify(() => engine.verifyReportText(fixture.reportText, { chainFixtureText: fixture.chainFixtureText }));
    },
    [verify],
  );

  /** The files as they were dropped: a report, the chain file that goes with a local fixture, or both. */
  const runFiles = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return;
      if (files.some((f) => f.size > MAX_REPORT_BYTES)) {
        setSource({ kind: "file", name: files[0]?.name ?? "file", facts: null, chainName: null });
        return setOutcome({ phase: "bad-file", error: "That file is over 5 MB. A report is far smaller." });
      }
      const read = await Promise.all(files.map(async (f) => ({ name: f.name, text: await f.text() })));
      const chain = read.find((f) => classifyFile(f.name, f.text) === "chain") ?? null;
      const dropped = read.find((f) => f !== chain) ?? null;
      const report: Held | null = dropped ? { name: dropped.name, text: dropped.text, facts: ((p) => (p.ok ? p.facts : null))(parseReportFile(dropped.text)) } : held;
      if (!report) {
        setSource({ kind: "file", name: chain?.name ?? "file", facts: null, chainName: chain?.name ?? null });
        return setOutcome({ phase: "bad-file", error: "That is a chain file. Drop the report.json it goes with, too." });
      }
      setHeld(report);
      setSource({ kind: "file", name: report.name, facts: report.facts, chainName: chain?.name ?? null });
      show();
      // The report goes to the verifier as the file is (it reads a leading byte-order mark itself). The chain file is only data.
      void verify(() => engine.verifyReportText(report.text, chain ? { chainFixtureText: withoutBom(chain.text) } : {}));
    },
    [held, verify],
  );

  // The bundled reports, and the one a link asks for: /app/verify?fixture=wrong-verifier
  useEffect(() => {
    let live = true;
    engine
      .fixtures()
      .then((list) => {
        if (!live) return;
        setFixtures(list);
        const wanted = list.find((f) => f.id === params.get("fixture"));
        if (wanted) runFixture(wanted, false);
      })
      .catch(() => {
        if (!live) return;
        setFixtures([]);
        setListError(true);
      });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pick = (fixture: FixtureEntry) => {
    setParams({ fixture: fixture.id }, { replace: true });
    runFixture(fixture);
  };

  const state: VerifyState = outcome.phase === "bad-file" ? { phase: "idle" } : outcome;
  const report = outcome.phase === "done" ? outcome.report : null;
  const file = source?.kind === "file" ? source : null;
  const codes = report ? failedCodes(report) : [];
  const attack = codes.map((c) => HEADLINE_ATTACKS[c]).find(Boolean);
  // A local-fixture report with no chain file: the verifier could not read a chain, and says so.
  const needsChain = file !== null && file.chainName === null && (file.facts?.mode === "local-fixture" || report?.mode === "local-fixture");
  const on = (id: string) => source?.kind === "fixture" && source.fixture.id === id;
  const attacks = (fixtures ?? []).filter((f) => ATTACKS[f.id]);
  const holds = (fixtures ?? []).filter((f) => !ATTACKS[f.id] && f.expect === "valid");
  const fails = (fixtures ?? []).filter((f) => !ATTACKS[f.id] && f.expect === "invalid");

  return (
    <div className="grid grid-cols-1 gap-6" data-testid="verify-page">
      <PageHead label="Verify · Read-only" title="Verify a report." muted="No wallet, no key, no gas." art={<StillWeave name="verify" className="size-full" />}>
        Drop a report.json, or pick one of the bundled fixtures. Every transfer is read again, every signature recovered, and the report compared with the hash its owner anchored.
      </PageHead>

      <div className="grid grid-cols-1 items-start gap-x-6 gap-y-4 xl:grid-cols-[23rem_minmax(0,1fr)]">
        <div className="grid min-w-0 grid-cols-1 gap-4">
          <div
            data-drag={drag}
            data-testid="report-drop"
            onDragOver={(e) => {
              e.preventDefault();
              setDrag(true);
            }}
            onDragLeave={() => setDrag(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDrag(false);
              void runFiles([...e.dataTransfer.files]);
            }}
            className="grid grid-cols-1 justify-items-start gap-5 rounded-2xl border border-dashed border-dim/80 p-6 transition-colors data-[drag=true]:border-bone data-[drag=true]:bg-raised motion-reduce:transition-none"
          >
            <span className="grid size-11 grid-cols-1 place-items-center rounded-full border border-line text-muted">
              <Icon name="upload" size={16} />
            </span>
            <div className="grid grid-cols-1 gap-1.5">
              <p className="text-xl leading-snug font-medium tracking-[-0.02em] text-bone">Drop a report.json</p>
              <p className="text-[14px] leading-relaxed text-muted">And, for a local fixture, the chain.json that goes with it. Both are read in this browser and sent nowhere.</p>
            </div>
            <button type="button" className={SECONDARY} onClick={() => input.current?.click()}>
              Choose files
            </button>
            <input
              ref={input}
              type="file"
              accept=".json,application/json"
              multiple
              hidden
              data-testid="report-input"
              onChange={(e) => {
                void runFiles([...(e.target.files ?? [])]);
                e.target.value = "";
              }}
            />
            <input
              ref={chainInput}
              type="file"
              accept=".json,application/json"
              hidden
              data-testid="chain-input"
              onChange={(e) => {
                void runFiles([...(e.target.files ?? [])]);
                e.target.value = "";
              }}
            />
          </div>

          <div className={`${CARD} grid grid-cols-1 gap-4 p-4 sm:p-5`} data-testid="fixture-list">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Micro marker>Or pick a bundled report</Micro>
              <span className="flex items-center gap-1.5 font-mono text-[10px] tracking-[0.12em] text-hint uppercase">
                <span aria-hidden="true" className="size-1.5 rounded-full bg-hint" />
                Local fixtures
              </span>
            </div>
            {fixtures === null ? (
              <div className="grid grid-cols-1 gap-2" aria-label="Loading the bundled reports">
                {[0, 1, 2, 3].map((i) => (
                  <Skeleton key={i} className="h-[4.25rem] rounded-xl" />
                ))}
              </div>
            ) : fixtures.length === 0 ? (
              <p data-testid="no-fixtures" className="rounded-xl border border-dashed border-line p-3.5 text-[13.5px] leading-relaxed text-muted">
                {listError ? "The bundled reports could not be loaded. A dropped file still works." : "No reports are bundled with this build. Drop one of your own."}
              </p>
            ) : (
              <>
                {attacks.length > 0 ? (
                  <div className="grid grid-cols-1 gap-2" data-testid="attack-fixtures">
                    <p className={`${MICRO} text-bone/90`}>Two attacks it stops</p>
                    <ul className="grid grid-cols-1 gap-2">
                      {attacks.map((f) => (
                        <li key={f.id}>
                          <FixtureButton id={f.id} title={ATTACKS[f.id]?.title ?? f.title} text={ATTACKS[f.id]?.text ?? f.shows} on={on(f.id)} onPick={() => pick(f)} attack />
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                {(
                  [
                    ["Reports that hold", holds],
                    ["Reports that fail", fails],
                  ] as const
                ).map(([label, list]) =>
                  list.length > 0 ? (
                    <div key={label} className="grid grid-cols-1 gap-2">
                      <p className={MICRO}>{label}</p>
                      <ul className="grid grid-cols-1 gap-2">
                        {list.map((f) => (
                          <li key={f.id}>
                            <FixtureButton id={f.id} title={f.title} text={f.shows} on={on(f.id)} onPick={() => pick(f)} />
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null,
                )}
              </>
            )}
          </div>

          <div className={`${CARD} grid grid-cols-1 gap-3 p-4 sm:p-5`} data-testid="verify-trust">
            <Micro marker>The registry this build trusts</Micro>
            <TrustChip trust={trusted.trust} />
            {trusted.address ? <Hash value={checksum(trusted.address)} label="the trusted ReportAnchor" /> : null}
            <p className="text-[13px] leading-relaxed text-muted">{TRUST_MEANING[trusted.trust]} The address written inside a report is never trusted. A local fixture's registry is simulated in its chain file.</p>
          </div>
          <CliCard fixture={report ? report.mode === "local-fixture" : true} />
        </div>

        <div ref={result} className="grid min-w-0 scroll-mt-24 grid-cols-1 gap-4">
          <SectionRule
            n={1}
            title={source === null ? "Checks" : source.kind === "fixture" ? (ATTACKS[source.fixture.id]?.title ?? source.fixture.title) : source.name}
            aside={
              report ? (
                <DotChip dot={report.mode === "local-fixture" ? "bg-hint" : "bg-chain"} className={report.mode === "local-fixture" ? "text-hint" : "text-bone"}>
                  {report.mode === "local-fixture" ? "Local fixture" : "Mainnet"}
                </DotChip>
              ) : null
            }
          />
          <div className={`${CARD} grid min-w-0 grid-cols-1 gap-4 p-4 sm:p-6`}>
            {outcome.phase === "bad-file" ? (
              <div className="grid grid-cols-1 gap-4" data-testid="verify-bad-file">
                <ErrorState message={outcome.error} />
                <p className="text-[13.5px] leading-relaxed text-muted">A report is written by "Download report.json" in the app, or by the command line. Nothing was verified.</p>
              </div>
            ) : null}

            {file && outcome.phase !== "bad-file" ? (
              <dl data-testid="report-facts" className="grid grid-cols-2 gap-x-6 gap-y-3 rounded-xl border border-line bg-raised p-4 sm:grid-cols-4">
                {(
                  [
                    ["Mode", file.facts?.mode ?? "not read"],
                    ["Instructions", file.facts ? String(file.facts.instructions) : "not read"],
                    ["Transfers", file.facts ? String(file.facts.events) : "not read"],
                    ["Chain file", file.chainName ?? (needsChain ? "missing" : "not needed")],
                  ] as const
                ).map(([k, v]) => (
                  <div key={k} className="grid min-w-0 grid-cols-1 gap-1.5">
                    <dt className={MICRO}>{k}</dt>
                    <dd className="truncate text-[14px] text-bone" title={v}>
                      {v}
                    </dd>
                  </div>
                ))}
                {file.facts ? <p className="col-span-full border-t border-line pt-3 text-[12.5px] text-muted">{`${file.facts.allocations} signed ${file.facts.allocations === 1 ? "allocation" : "allocations"}, ${plural(file.facts.references, "chain reference")}. Read from the file for display only: the verifier reads the raw text itself.`}</p> : null}
              </dl>
            ) : null}

            {needsChain && outcome.phase === "done" ? (
              <div data-testid="needs-chain" className="grid grid-cols-1 gap-3 rounded-xl border border-hint/45 bg-hint/[0.06] p-4 sm:flex sm:items-center sm:justify-between sm:gap-6">
                <div className="grid grid-cols-1 gap-1">
                  <p className="font-mono text-[10.5px] tracking-[0.14em] text-hint uppercase">A local-fixture report needs its chain file</p>
                  <p className="text-[14px] leading-relaxed text-bone">Its transfers live in the recorded chain that goes with it, not on QIE. Add that file, or run the command line with --fixture.</p>
                </div>
                <button type="button" className={`${SECONDARY_SM} shrink-0`} onClick={() => chainInput.current?.click()} data-testid="add-chain">
                  Add its chain file
                </button>
              </div>
            ) : null}

            {attack && outcome.phase === "done" ? (
              <div role="alert" data-testid="attack" className="grid grid-cols-1 gap-2.5 rounded-xl border border-bad/55 bg-bad/[0.07] p-5">
                <p className="flex items-center gap-2 font-mono text-[10.5px] tracking-[0.14em] text-bad uppercase">
                  <Icon name="shield" size={14} />
                  The attack this check exists for
                </p>
                <p className="text-[1.45rem] leading-[1.1] font-semibold tracking-[-0.03em] text-bone">{attack.title}</p>
                <p className="max-w-2xl text-[14.5px] leading-relaxed text-bone/85">{attack.text}</p>
              </div>
            ) : null}

            {outcome.phase === "bad-file" ? null : <VerifyChecks state={state} fixture={report?.mode === "local-fixture" && !needsChain} idleText="Nothing verified yet. Drop a report, or pick a bundled one." />}
          </div>
        </div>
      </div>
    </div>
  );
}
