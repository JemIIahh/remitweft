import { useRef, useState, type ReactNode } from "react";
import type { ImportResult } from "../engine";
import { Icon, useDialog } from "./ui";

type Source = "sample" | "uploaded";

interface Props {
  open: boolean;
  onClose(): void;
  onImport(xml: string, opts?: { source?: Source }): Promise<ImportResult>;
  /** a ready-made file offered as "Use sample" (the fixture walkthrough) */
  sampleXml?: string;
  /** anything extra under the drop area; gets `run` to import a generated file */
  extra?(run: (xml: string, label: string, source: Source) => Promise<void>): ReactNode;
}

export function ImportDialog({ open, onClose, onImport, sampleXml, extra }: Props) {
  const ref = useDialog(open, onClose);
  const input = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [name, setName] = useState<string | null>(null);

  const run = async (xml: string, label: string, source: Source = "uploaded") => {
    setError(null);
    setDone(null);
    setName(label);
    const r = await onImport(xml, { source });
    if (!r.ok) return setError(r.error);
    const s = r.summary;
    setDone(
      s
        ? `${s.added} added, ${s.unchanged} already on the ledger (unchanged).${s.conflicts.length > 0 ? ` Not imported: ${s.conflicts.join(", ")} ${s.conflicts.length === 1 ? "is" : "are"} already here with different content (instruction_conflict).` : " Importing the same file again changes nothing."}`
        : "Imported.",
    );
  };

  const readFile = async (f: File | undefined) => {
    if (!f) return;
    if (f.size > 2_000_000) return setError("That file is over 2 MB. A pain.001 file should be far smaller.");
    await run(await f.text(), f.name);
  };

  return (
    <dialog ref={ref} className="modal modal-narrow" aria-labelledby="imp-title">
      {open && (
        <div className="modal-in">
          <header className="modal-head">
            <div>
              <h2 id="imp-title">Import instructions</h2>
              <p>Drop a pain.001.001.09 file. Its invoices are <b>IMPORTED</b>: what the treasury says it owes, never checked against the chain.</p>
            </div>
            <button type="button" className="icon-btn icon-btn-lg" onClick={onClose} aria-label="Close"><Icon name="cross" size={18} /></button>
          </header>
          <div className="modal-body">
            <div
              className={`drop${drag ? " is-drag" : ""}`}
              onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
              onDragLeave={() => setDrag(false)}
              onDrop={(e) => { e.preventDefault(); setDrag(false); void readFile(e.dataTransfer.files[0]); }}
            >
              <Icon name="upload" size={22} />
              <p><b>Drop an XML file here</b></p>
              <p className="faint">or</p>
              <div className="drop-actions">
                <button type="button" className="btn" onClick={() => input.current?.click()}>Choose a file</button>
                {sampleXml && <button type="button" className="btn btn-primary" onClick={() => void run(sampleXml, "sample-pain001.xml", "sample")}>Use sample</button>}
              </div>
              <input ref={input} type="file" accept=".xml,text/xml,application/xml" hidden onChange={(e) => { void readFile(e.target.files?.[0]); e.target.value = ""; }} />
            </div>

            {extra?.(run)}

            {error && (
              <div className="callout callout-reject" role="alert">
                <Icon name="alert" size={18} />
                <div><p className="callout-title">{name ? `Couldn't import ${name}` : "Couldn't import"}</p><p>{error}</p></div>
              </div>
            )}
            {done && (
              <div className="callout callout-ok" role="status">
                <Icon name="check" size={18} />
                <div><p className="callout-title">{name}</p><p>{done}</p></div>
              </div>
            )}
          </div>
          <footer className="modal-foot"><button type="button" className="btn" onClick={onClose}>Done</button></footer>
        </div>
      )}
    </dialog>
  );
}
