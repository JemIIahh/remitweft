import { useRef, useState, type ReactNode } from "react";
import type { ImportResult } from "../engine";
import { DialogHead, EvidenceChip, Icon, Notice, PRIMARY, SECONDARY, useDialog } from "./ui";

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

type Phase = { phase: "idle" } | { phase: "reading"; name: string } | { phase: "done"; name: string; text: string } | { phase: "error"; name: string | null; text: string };

/**
 * Import a pain.001.001.09 file into the ledger on the page. What it adds is IMPORTED: what the
 * treasury says it owes. Importing the same file again changes nothing, and the window says so.
 */
export function ImportDialog({ open, onClose, onImport, sampleXml, extra }: Props) {
  const ref = useDialog(open, onClose);
  const input = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  const [state, setState] = useState<Phase>({ phase: "idle" });

  const run = async (xml: string, name: string, source: ImportSource = "uploaded") => {
    setState({ phase: "reading", name });
    const r = await onImport(xml, { source });
    if (!r.ok) return setState({ phase: "error", name, text: r.error });
    const s = r.summary;
    const conflicts = s?.conflicts ?? [];
    setState({
      phase: "done",
      name,
      text: s
        ? `${s.added} added, ${s.unchanged} already on the ledger (unchanged).${
            conflicts.length === 0
              ? " Importing the same file again changes nothing."
              : conflicts.some((c) => c.includes(" "))
                ? ` Not imported: ${conflicts.join(" ")}`
                : ` Not imported: ${conflicts.join(", ")} ${conflicts.length === 1 ? "is" : "are"} already here with different content (instruction_conflict).`
          }`
        : "Imported.",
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

            {extra?.(run)}

            <div aria-live="polite" className="grid grid-cols-1 gap-3 empty:hidden">
              {state.phase === "reading" ? <span aria-label={`Reading ${state.name}`} className="skeleton block h-14" /> : null}
              {state.phase === "error" ? (
                <div role="alert">
                  <Notice tone="bad" icon="alert">
                    <p className="font-medium">{state.name ? `Couldn't import ${state.name}` : "Couldn't import"}</p>
                    <p className="mt-1 text-muted wrap-anywhere">{state.text}</p>
                  </Notice>
                </div>
              ) : null}
              {state.phase === "done" ? (
                <Notice tone="plain" icon="check">
                  <p className="font-medium wrap-anywhere">{state.name}</p>
                  <p className="mt-1 text-muted">{state.text}</p>
                </Notice>
              ) : null}
            </div>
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
