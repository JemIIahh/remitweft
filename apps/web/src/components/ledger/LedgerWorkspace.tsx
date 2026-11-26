import type { ReactNode } from "react";
import { FIXTURE_LINE } from "../../lib/copy";
import { plural } from "../../lib/format";
import type { Ledger } from "../../state/useLedger";
import { AllocateDialog } from "../AllocateDialog";
import { BoardLegend, LedgerBoard } from "../board/LedgerBoard";
import { EvidenceDrawer } from "../EvidenceDrawer";
import { useShell } from "../shell/ShellContext";
import { CARD, ErrorState, EvidenceChip, Icon, Micro, PRIMARY_SM, SectionRule, Skeleton } from "../ui";
import { CliCard, TamperCards, VerifyChecks } from "../VerifyChecks";
import { ImportCard, InvoiceCard, StatBlocks, TransferList } from "./cards";

/** The strip that says, on every page that shows one, that the ledger is a made-up local fixture. */
export function FixtureBanner() {
  return (
    <p role="note" data-testid="fixture-banner" className="flex items-start gap-3 rounded-xl border border-hint/35 bg-hint/[0.05] px-4 py-3 text-[13.5px] leading-relaxed text-bone/90">
      <span className="mt-[1px] inline-flex shrink-0 items-center gap-1.5 font-mono text-[10.5px] tracking-[0.14em] whitespace-nowrap text-hint uppercase">
        <span aria-hidden="true" className="size-1.5 rounded-full bg-hint" />
        Local fixture
      </span>
      <span>{FIXTURE_LINE}</span>
    </p>
  );
}

function BoardSkeleton() {
  return (
    <div className="grid grid-cols-1 gap-4 p-5" role="status" aria-label="Weaving the ledger">
      <div className="grid grid-cols-[13rem_1fr_1fr] gap-4 max-sm:grid-cols-[6.5rem_1fr_1fr]">
        <span />
        <Skeleton className="h-36 rounded-xl" />
        <Skeleton className="h-36 rounded-xl" />
        <Skeleton className="h-32 rounded-xl" />
        <span className="col-span-2 self-center">
          <Skeleton className="h-1.5 rounded-full" />
        </span>
      </div>
      <span className="h-10" />
    </div>
  );
}

/** Small lines that come and go at the foot of the screen: what an action came to. */
export function Toasts({ toasts }: { toasts: Ledger["toasts"] }) {
  return (
    <div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-5 z-40 grid grid-cols-1 justify-items-center gap-2 px-4">
      {toasts.map((t) => (
        <p key={t.id} data-testid="toast" className="rise pointer-events-auto flex max-w-lg items-center gap-2.5 rounded-full border border-line bg-raised px-4 py-2.5 text-[13.5px] text-bone shadow-lg shadow-black/50">
          <Icon name={t.tone === "bad" ? "alert" : t.tone === "ok" ? "check" : "dash"} size={14} className={t.tone === "bad" ? "text-bad" : t.tone === "ok" ? "text-signer" : "text-muted"} />
          {t.text}
        </p>
      ))}
    </div>
  );
}

/**
 * A ledger, laid out: the woven board with the one light card beside it (`aside`), the four totals
 * as blocks of their own, the invoices as a grid of cards, the transfers as rows, and the verifier
 * with its tamper cards. The judge path and the free board are both this, with a different `aside`.
 */
export function LedgerWorkspace({ ledger: w, aside }: { ledger: Ledger; aside: ReactNode }) {
  const shell = useShell();
  const { view, info, session } = w;
  const ready = view !== null && info !== null && !w.loading;
  const report = w.verify.phase === "done" ? w.verify.report : null;
  const hasSigned = view?.invoices.some((i) => i.allocations.some((a) => a.label === "SIGNER")) ?? false;

  if (w.loadError) return <ErrorState message={`The ledger could not be opened. ${w.loadError}`} onRetry={() => void w.retry()} />;

  return (
    <>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_23rem]">
        <section aria-labelledby="board-title" className={`${CARD} min-w-0 overflow-hidden`}>
          <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-b border-line px-4 py-3.5 sm:px-5">
            <Micro as="h2" id="board-title" marker>
              Ledger board
            </Micro>
            <BoardLegend />
          </header>
          {ready && view ? (
            <LedgerBoard
              key={`${w.scenario}-${w.stepIndex}-${info?.ledgerId}`}
              view={view}
              flash={w.flash}
              rejection={w.rejection}
              onInvoice={(k) => w.setDrawer({ kind: "invoice", invoiceKey: k })}
              onEvent={(k) => w.setDrawer({ kind: "event", eventKey: k })}
              onPair={(i, e) => w.setDrawer({ kind: "pair", invoiceKey: i, eventKey: e })}
              onDismissRejection={() => w.setRejection(null)}
            />
          ) : (
            <BoardSkeleton />
          )}
        </section>
        {aside}
      </div>

      {view ? (
        <StatBlocks view={view} />
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-[9.25rem] rounded-2xl" />
          ))}
        </div>
      )}

      <section aria-labelledby="invoices-title" className="grid grid-cols-1 gap-5 pt-6">
        <SectionRule
          n={1}
          id="invoices-title"
          title="Invoices"
          aside={
            view ? (
              <>
                <span className="num">{plural(view.invoices.length, "instruction")}</span>
                <EvidenceChip kind="IMPORTED" quiet />
              </>
            ) : null
          }
        />
        <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {view ? view.invoices.map((inv) => <InvoiceCard key={inv.invoiceKey} inv={inv} onOpen={() => w.setDrawer({ kind: "invoice", invoiceKey: inv.invoiceKey })} />) : [0, 1].map((i) => <Skeleton key={i} className="h-80 rounded-2xl" />)}
          {view ? <ImportCard onImport={shell.openImport} /> : null}
        </ul>
      </section>

      <section aria-labelledby="transfers-title" className="grid grid-cols-1 gap-5 pt-6">
        <SectionRule
          n={2}
          id="transfers-title"
          title="Transfers"
          aside={
            view ? (
              <>
                <span className="num">{view.events.length} on chain</span>
                <EvidenceChip kind="CHAIN" quiet />
              </>
            ) : null
          }
        />
        {view ? <TransferList view={view} onOpen={(k) => w.setDrawer({ kind: "event", eventKey: k })} /> : <Skeleton className="h-28 rounded-2xl" />}
      </section>

      <section id="verify" ref={w.verifyRef} tabIndex={-1} aria-labelledby="verify-title" className="grid grid-cols-1 scroll-mt-24 gap-5 pt-6 outline-none">
        <SectionRule
          n={3}
          id="verify-title"
          title="Verifier"
          aside={
            <button type="button" className={PRIMARY_SM} onClick={() => void w.runVerify()} disabled={w.verify.phase === "running" || !session} data-testid="run-verify">
              <Icon name="play" size={12} />
              {report && !report.tampered ? "Run again" : "Run verification"}
            </button>
          }
        />
        <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_23rem]">
          <div className={`${CARD} min-w-0 p-4 sm:p-6`}>
            <VerifyChecks state={w.verify} fixture={info?.mode === "local-fixture"} onRun={() => void w.runVerify()} />
          </div>
          <div className="grid grid-cols-1 gap-4">
            <TamperCards active={report?.tampered?.kind} disabled={w.verify.phase === "running" || !session} hasSigned={hasSigned} pulse={w.pulseTamper > 0} onTamper={(kind) => void w.runTamper(kind)} />
            <CliCard
              onDownload={w.downloadReport}
              fixture={info?.mode === "local-fixture"}
              {...(info?.mode === "local-fixture" ? { downloadNote: "The report made on this page is a fixture with no chain file of its own: this page can check it, and it is there to be read." } : {})}
            />
          </div>
        </div>
      </section>

      {view && info ? (
        <>
          <EvidenceDrawer
            view={view}
            info={info}
            target={w.drawer}
            onClose={() => w.setDrawer(null)}
            onOpen={w.setDrawer}
            onAllocate={(preset) => {
              w.setDrawer(null);
              w.setAllocate({ open: true, preset });
            }}
            onWithdraw={w.withdraw}
          />
          <AllocateDialog open={w.allocate.open} session={session} view={view} info={info} preset={w.allocate.preset} onClose={() => w.setAllocate({ open: false, preset: {} })} onCommit={w.commitAllocate} />
        </>
      ) : null}
      <Toasts toasts={w.toasts} />
    </>
  );
}
