import { useEffect, useRef, useState } from "react";
import { engine } from "../engine";
import { CLI_FIXTURE_COMMAND, CLI_HINT } from "../lib/copy";
import { terminalLines, type TerminalLine } from "../lib/verify";
import { CARD, CopyButton, Icon, Micro, SEGMENT, SEGMENTS } from "./ui";
import { prefersReducedMotion } from "../lib/motion";

type Which = "report" | "tampered";

const TONE: Record<TerminalLine["tone"], string> = {
  prompt: "text-bone",
  banner: "text-hint",
  dim: "text-muted",
  pass: "text-bone/85",
  fail: "text-bone",
  warn: "text-bone/85",
  plain: "text-bone/85",
  "verdict-valid": "text-bone",
  "verdict-invalid": "text-bad",
  "verdict-undetermined": "text-hint",
};
const WORD: Partial<Record<TerminalLine["tone"], string>> = { pass: "text-bone", fail: "text-bad", warn: "text-hint" };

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

  const command = lines[0]?.text ?? CLI_FIXTURE_COMMAND;
  return (
    <div ref={box} className={`${CARD} overflow-hidden ${className}`} data-testid="verify-terminal">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-rule px-6 py-4 sm:px-8">
        <Micro className="flex items-center gap-2">
          <Icon name="terminal" size={14} />
          Read-only: no wallet, no key, no gas
        </Micro>
        <div role="group" aria-label="Which file to verify" className={SEGMENTS}>
          <button type="button" aria-pressed={which === "report"} onClick={() => setWhich("report")} className={SEGMENT}>
            report.json
          </button>
          <button type="button" aria-pressed={which === "tampered"} onClick={() => setWhich("tampered")} className={SEGMENT}>
            One amount edited
          </button>
        </div>
      </div>
      <div className="min-h-[22rem] overflow-x-auto px-6 py-6 font-mono text-[12.5px] leading-[1.75] sm:px-8" aria-live="off">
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
                  {line.tone === "prompt" ? <span className="text-muted">$ </span> : null}
                  {line.word ? <span className={WORD[line.tone]}>{line.word}  </span> : null}
                  {line.text}
                  {i === shown - 1 && shown < lines.length ? <span className="caret bg-white/80">&nbsp;</span> : null}
                </div>
              ))}
            </pre>
          </>
        ) : null}
      </div>
      <div className="flex items-center justify-between gap-4 border-t border-rule px-6 py-3 sm:px-8">
        <code translate="no" className="min-w-0 truncate font-mono text-[12px] text-muted">
          <span>$</span> <span className="text-bone">{command}</span>
          {CLI_HINT ? <span className="font-sans text-[13px] text-muted max-sm:hidden">, {CLI_HINT.replace(/\.$/, "").toLowerCase()}</span> : null}
        </code>
        <CopyButton value={command} label="the command" />
      </div>
    </div>
  );
}
