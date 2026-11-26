import { useWeave } from "./state/useWeave";
import { Banner, TopBar } from "./components/Header";
import { JudgeRail } from "./components/JudgeRail";
import { StepCard } from "./components/StepCard";
import { LedgerBoard } from "./components/LedgerBoard";
import { EvidenceDrawer } from "./components/EvidenceDrawer";
import { AllocateDialog } from "./components/AllocateDialog";
import { VerifyPanel } from "./components/VerifyPanel";
import { ImportDialog } from "./components/ImportDialog";
import { Icon, LabelChip } from "./components/ui";
import { SAMPLE_PAIN001 } from "./engine/sample-pain001";

export default function App() {
  const w = useWeave();
  const { view, info, session } = w;

  return (
    <div className="app" id="top">
      <a className="skip" href="#main">Skip to the ledger</a>
      <Banner info={info} />
      <div className="shell">
        <TopBar onImport={() => w.setImportOpen(true)} />
        <JudgeRail current={w.stepIndex} onGo={(i) => void w.goStep(i)} />

        <main className="stage" id="main" tabIndex={-1}>
          <StepCard w={w} />

          <section className="board-card" aria-labelledby="board-title">
            <header className="board-head">
              <div>
                <h2 id="board-title">Ledger board</h2>
                <p>Invoices hang as warp threads. Transfers run across as weft.</p>
              </div>
              <div className="board-legend" aria-label="Evidence labels">
                <LabelChip kind="CHAIN" />
                <LabelChip kind="SIGNER" />
                <LabelChip kind="IMPORTED" />
                <span className="legend-hint"><span className="legend-dash" aria-hidden="true" /> hint, not evidence</span>
              </div>
            </header>
            {view && info && !w.loading ? (
              <LedgerBoard
                view={view}
                sceneKey={`${w.step.n}-${info.ledgerId}-${view.invoices.length}`}
                flash={w.flash}
                rejection={w.rejection}
                onInvoice={(k) => w.setDrawer({ kind: "invoice", invoiceKey: k })}
                onEvent={(k) => w.setDrawer({ kind: "event", eventKey: k })}
                onPair={(i, e) => w.setDrawer({ kind: "pair", invoiceKey: i, eventKey: e })}
                onDismissRejection={() => w.setRejection(null)}
              />
            ) : (
              <div className="board-loading" role="status"><span className="skeleton" /> Weaving the ledger…</div>
            )}
          </section>
        </main>

        {view && info && (
          <VerifyPanel
            sectionRef={w.verifyRef}
            verify={w.verify}
            view={view}
            info={info}
            highlightTamper={w.pulseTamper > 0}
            onRun={w.runVerify}
            onTamper={(k) => void w.runTamper(k)}
            onDownload={w.downloadReport}
          />
        )}

        <footer className="foot">
          <p>
            RemitWeft never claims the QIE ISO 20022 gateway processed anything. A transfer alone never settles an invoice: it takes a reference in the payment's calldata or a signature from an authorized treasury signer.
          </p>
        </footer>
      </div>

      {view && info && (
        <>
          <EvidenceDrawer view={view} info={info} target={w.drawer} onClose={() => w.setDrawer(null)} onOpen={w.setDrawer} onAllocate={(p) => { w.setDrawer(null); w.setAllocate({ open: true, preset: p }); }} />
          <AllocateDialog open={w.allocate.open} session={session} view={view} info={info} preset={w.allocate.preset} onClose={() => w.setAllocate({ open: false, preset: {} })} onCommit={w.commitAllocate} />
        </>
      )}
      <ImportDialog open={w.importOpen} onClose={() => w.setImportOpen(false)} onImport={w.importXml} sampleXml={SAMPLE_PAIN001} />

      <div className="toasts" role="status" aria-live="polite">
        {w.toasts.map((t) => (
          <p key={t.id} className={`toast toast-${t.tone}`}><Icon name={t.tone === "bad" ? "alert" : "check"} size={15} /> {t.text}</p>
        ))}
      </div>
    </div>
  );
}
