import { useEffect, useRef, useState } from "react";
import { engine } from "../engine";
import { CLI_COMMAND, CLI_HINT } from "../lib/copy";
import { terminalLines, type TerminalLine } from "../lib/verify";
import { CopyButton, Icon, Micro, SEGMENT, SEGMENTS } from "./ui";
import { prefersReducedMotion } from "./WeaveCanvas";

type Which = "report" | "tampered";

const TONE: Record<TerminalLine["tone"], string> = {
  prompt: "text-bone",
  banner: "text-hint",
  dim: "text-muted",
  pass: "text-bone/85",
  fail: "text-bone",
  warn: "text-bone/85",
  plain: "text-bone/85",
  "verdict-valid": "text-chain",
  "verdict-invalid": "text-bad",
  "verdict-undetermined": "text-hint",
};
const WORD: Partial<Record<TerminalLine["tone"], string>> = { pass: "text-chain", fail: "text-bad", warn: "text-hint" };

type Run = { phase: "loading" } | { phase: "ready"; lines: Record<Which, TerminalLine[]> } | { phase: "error"; message: string };

/**
 * A run of the verifier, typed out as the command line prints it. The lines are not written by
 * hand: the page verifies the bundled fixture report (and a copy with one transfer's amount
 * changed) when this block first comes on screen, and prints what the checks said.
 */
export function VerifyTerminal({ className = "" }: { className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [run, setRun] = useState<Run>({ phase: "loading" });
  const [which, setWhich] = useState<Which>("report");
  const [shown, setShown] = useState(0);
  const [seen, setSeen] = useState(false);

  useEffect(() => {
    const el = box.current;
    if (!el || typeof IntersectionObserver === "undefined") return setSeen(true);
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) {
        setSeen(true);
        observer.disconnect();
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!seen) return;
    let live = true;
    void (async () => {
      try {
        const session = await engine.open("S6");
        const [report, tampered] = [await session.verify(), await session.tamper("amount")];
        if (live) setRun({ phase: "ready", lines: { report: terminalLines(report), tampered: terminalLines(tampered, "./report-edited.json") } });
      } catch {
        if (live) setRun({ phase: "error", message: "The verifier could not run in this browser." });
      }
    })();
    return () => {
      live = false;
    };
  }, [seen]);

  const lines = run.phase === "ready" ? run.lines[which] : [];
  useEffect(() => {
    if (lines.length === 0) return;
    if (prefersReducedMotion()) return setShown(lines.length);
    setShown(1);
    let n = 1;
    const timer = setInterval(() => {
      n += 1;
      setShown(n);
      if (n >= lines.length) clearInterval(timer);
    }, 110);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run.phase, which]);

  return (
    <div ref={box} className={`overflow-hidden rounded-2xl border border-line bg-panel ${className}`} data-testid="verify-terminal">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3 sm:px-5">
        <Micro className="flex items-center gap-2">
          <Icon name="terminal" size={13} />
          Read-only · no wallet, no key, no gas
        </Micro>
        <div role="group" aria-label="Which file to verify" className={SEGMENTS}>
          <button type="button" aria-pressed={which === "report"} onClick={() => setWhich("report")} className={`${SEGMENT} normal-case! tracking-[0.04em]!`}>
            report.json
          </button>
          <button type="button" aria-pressed={which === "tampered"} onClick={() => setWhich("tampered")} className={`${SEGMENT} normal-case! tracking-[0.04em]!`}>
            one amount edited
          </button>
        </div>
      </div>
      <div className="min-h-[21.5rem] overflow-x-auto px-4 py-4 font-mono text-[12.5px] leading-[1.75] sm:px-5" aria-live="off">
        {run.phase === "loading" ? (
          <div className="grid grid-cols-1 gap-2.5" aria-label="Running the verifier">
            {[62, 44, 30, 70, 56, 64, 48].map((w, i) => (
              <span key={i} className="skeleton block h-3.5" style={{ width: `${w}%` }} />
            ))}
          </div>
        ) : null}
        {run.phase === "error" ? <p className="text-bad">{run.message}</p> : null}
        {run.phase === "ready" ? (
          <>
            <p className="sr-only">
              A verifier run on {which === "report" ? "the bundled fixture report" : "a copy with one amount changed"}: {lines[lines.length - 1]?.text}
            </p>
            <pre aria-hidden="true" className="whitespace-pre">
              {lines.map((line, i) => (
                <div key={`${which}-${i}`} className={`${TONE[line.tone]} ${i < shown ? "" : "invisible"} ${line.tone.startsWith("verdict") ? "mt-2 font-medium" : ""}`}>
                  {line.tone === "prompt" ? <span className="text-chain">$ </span> : null}
                  {line.word ? <span className={WORD[line.tone]}>{line.word}  </span> : null}
                  {line.text}
                  {i === shown - 1 && shown < lines.length ? <span className="caret bg-bone/80">&nbsp;</span> : null}
                </div>
              ))}
            </pre>
          </>
        ) : null}
      </div>
      <div className="flex items-center justify-between gap-3 border-t border-line px-4 py-2.5 sm:px-5">
        <code translate="no" className="min-w-0 truncate font-mono text-[12px] text-muted">
          <span className="text-chain">$</span> {CLI_COMMAND}
          {CLI_HINT ? <span className="font-sans text-[12.5px] text-muted max-sm:hidden"> · {CLI_HINT.replace(/\.$/, "").toLowerCase()}</span> : null}
        </code>
        <CopyButton value={CLI_COMMAND} label="the command" />
      </div>
    </div>
  );
}
