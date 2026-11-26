import { useRef, useState } from "react";
import type { ImportResult } from "../engine";
import { SAMPLE_PAIN001 } from "../engine/sample-pain001";
import { Icon, useDialog } from "./ui";

interface Props {
  open: boolean;
  onClose(): void;
  onImport(xml: string): Promise<ImportResult>;
}

export function ImportDialog({ open, onClose, onImport }: Props) {
  const ref = useDialog(open, onClose);
  const input = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [name, setName] = useState<string | null>(null);

  const run = async (xml: string, label: string) => {
    setError(null);
    setDone(null);
    setName(label);
    const r = await onImport(xml);
    if (!r.ok) return setError(r.error);
    const s = r.summary;
    setDone(
      s
        ? `${s.added} added, ${s.unchanged} already on the ledger (unchanged). Importing the same file again changes nothing.`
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
                <button type="button" className="btn btn-primary" onClick={() => void run(SAMPLE_PAIN001, "sample-pain001.xml")}>Use sample</button>
              </div>
              <input ref={input} type="file" accept=".xml,text/xml,application/xml" hidden onChange={(e) => { void readFile(e.target.files?.[0]); e.target.value = ""; }} />
            </div>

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
