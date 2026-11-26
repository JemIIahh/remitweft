import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ImportResult } from "../engine";
import { CodePill, DialogHead, EvidenceChip, Icon, Notice, PRIMARY, SECONDARY, useDialog } from "./ui";

/** Where an imported file came from: one the app made ("sample"), or anything the person supplied. */
export type ImportSource = "sample" | "uploaded";

interface Props {
  open: boolean;
  onClose(): void;
  onImport(xml: string, opts?: { source?: ImportSource }): Promise<ImportResult>;
  /** a ready-made file offered as "Use the sample" */
  sampleXml?: string | undefined;
  /** anything extra under the drop area; it gets `run` to import a file it made */
  extra?(run: (xml: string, label: string, source: ImportSource) => Promise<void>): ReactNode;
}

/** An invoice in the file that was not added, and why, under the engine's code for it. */
interface Conflict {
  code: string;
  plain: string;
}

type Phase =
  | { phase: "idle" }
  | { phase: "reading"; name: string }
  | { phase: "done"; name: string; text: string; conflicts: Conflict[] }
  | { phase: "error"; name: string | null; text: string; code?: string };

/**
 * Import a pain.001.001.09 file into the ledger on the page. What it adds is IMPORTED: what the
 * treasury says it owes. Importing the same file again changes nothing, and the window says so.
 */
export function ImportDialog({ open, onClose, onImport, sampleXml, extra }: Props) {
  const ref = useDialog(open, onClose);
  const input = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  const [state, setState] = useState<Phase>({ phase: "idle" });
  // What an import did is said right under the drop area, and brought into view: the window scrolls.
  const result = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (state.phase === "done" || state.phase === "error") result.current?.scrollIntoView({ block: "nearest" });
  }, [state]);

  const run = async (xml: string, name: string, source: ImportSource = "uploaded") => {
    setState({ phase: "reading", name });
    const r = await onImport(xml, { source });
    if (!r.ok) return setState({ phase: "error", name, text: r.error, ...(r.code ? { code: r.code } : {}) });
    const s = r.summary;
    // Each invoice that was left out, with its code. An engine that only names them gets the usual reason.
    const conflicts: Conflict[] =
      s?.conflictDetails ?? (s?.conflicts ?? []).map((c) => ({ code: "instruction_conflict", plain: c.includes(" ") ? c : `${c} is already here with different content, so it wasn't imported.` }));
    setState({
      phase: "done",
      name,
      conflicts,
      text: s ? `${s.added} added, ${s.unchanged} already on the ledger (unchanged).${conflicts.length === 0 ? " Importing the same file again changes nothing." : ""}` : "Imported.",
    });
  };

  const readFile = async (f: File | undefined) => {
    if (!f) return;
    if (f.size > 2_000_000) return setState({ phase: "error", name: f.name, text: "That file is over 2 MB. A pain.001 file should be far smaller." });
    await run(await f.text(), f.name);
  };

  return (
    <dialog ref={ref} className="window" aria-labelledby="imp-title" style={{ "--window-w": "36rem" } as React.CSSProperties}>
      {open ? (
        <div className="flex max-h-[calc(100dvh-1.5rem)] flex-col overflow-hidden rounded-2xl border border-line bg-panel" data-testid="import-dialog">
          <DialogHead kicker="Instructions" title="Import pain.001" titleId="imp-title" onClose={onClose}>
            What the file says is owed arrives as <EvidenceChip kind="IMPORTED" quiet className="mx-1 align-middle" /> data: it is never checked against the chain.
          </DialogHead>
          <div className="grid grid-cols-1 gap-4 overflow-y-auto px-5 py-5 sm:px-7">
            <div
              data-drag={drag}
              onDragOver={(e) => {
                e.preventDefault();
                setDrag(true);
              }}
              onDragLeave={() => setDrag(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDrag(false);
                void readFile(e.dataTransfer.files[0]);
              }}
              className="grid grid-cols-1 justify-items-center gap-4 rounded-xl border border-dashed border-dim bg-ink px-5 py-9 text-center transition-colors data-[drag=true]:border-bone data-[drag=true]:bg-raised motion-reduce:transition-none"
            >
              <Icon name="upload" size={22} className="text-muted" />
              <div className="grid grid-cols-1 gap-1">
                <p className="text-[15px] font-medium text-bone">Drop a pain.001.001.09 file</p>
                <p className="text-[13px] text-muted">XML, up to 2 MB. It is read in this browser and sent nowhere.</p>
              </div>
              <div className="flex flex-wrap justify-center gap-2">
                <button type="button" className={SECONDARY} onClick={() => input.current?.click()}>
                  Choose a file
                </button>
                {sampleXml ? (
                  <button type="button" className={PRIMARY} onClick={() => void run(sampleXml, "sample-pain001.xml", "sample")}>
                    Use the sample
                  </button>
                ) : null}
              </div>
              <input
                ref={input}
                type="file"
                accept=".xml,text/xml,application/xml"
                hidden
                onChange={(e) => {
                  void readFile(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
            </div>

            <div ref={result} aria-live="polite" className="grid scroll-my-4 grid-cols-1 gap-3 empty:hidden">
              {state.phase === "reading" ? <span aria-label={`Reading ${state.name}`} className="skeleton block h-14" /> : null}
              {state.phase === "error" ? (
                <div role="alert">
                  <Notice tone="bad" icon="alert">
                    <p className="font-medium">{state.name ? `Couldn't import ${state.name}` : "Couldn't import"}</p>
                    <p className="mt-1 text-muted wrap-anywhere">
                      {state.text} {state.code ? <CodePill>{state.code}</CodePill> : null}
                    </p>
                  </Notice>
                </div>
              ) : null}
              {state.phase === "done" ? (
                <Notice tone={state.conflicts.length > 0 ? "hint" : "plain"} icon={state.conflicts.length > 0 ? "alert" : "check"}>
                  <div data-testid="import-result" data-conflicts={state.conflicts.length}>
                    <p className="font-medium wrap-anywhere">{state.name}</p>
                    <p className="mt-1 text-muted">{state.text}</p>
                    {state.conflicts.length > 0 ? (
                      <div className="mt-3 grid grid-cols-1 gap-2 border-t border-hint/25 pt-3">
                        <p className="font-mono text-[10.5px] tracking-[0.14em] text-hint uppercase">Not imported</p>
                        <ul className="grid grid-cols-1 gap-2">
                          {state.conflicts.map((c, i) => (
                            <li key={i} data-testid="import-conflict" data-code={c.code} className="text-[13.5px] leading-relaxed text-bone wrap-anywhere">
                              {c.plain} <CodePill>{c.code}</CodePill>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                  </div>
                </Notice>
              ) : null}
            </div>

            {extra?.(run)}
          </div>
          <footer className="flex justify-end border-t border-line px-5 py-4 sm:px-7">
            <button type="button" className={SECONDARY} onClick={onClose}>
              Done
            </button>
          </footer>
        </div>
      ) : null}
    </dialog>
  );
}
