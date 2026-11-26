import type { ReactNode } from "react";
import { FIXTURE_LINE } from "../../lib/copy";
import { plural } from "../../lib/format";
import type { Ledger } from "../../state/useLedger";
import { AllocateDialog } from "../AllocateDialog";
import { BoardLegend, LedgerBoard } from "../board/LedgerBoard";
import { EvidenceDrawer } from "../EvidenceDrawer";
import { useShell } from "../shell/ShellContext";
import { CARD, CARD_SOLID, ErrorState, EvidenceChip, INNER, Icon, MICRO, SECONDARY_SM, SectionRule, Skeleton } from "../ui";
import { CliCard, TamperCards, VerifyChecks } from "../VerifyChecks";
import { ImportCard, InvoiceCard, StatBlocks, TransferList } from "./cards";

/** The strip that says, on every page that shows one, that the ledger is a made-up local fixture. */
export function FixtureBanner() {
  return (
    <p role="note" data-testid="fixture-banner" className={`${INNER} flex flex-col items-start gap-x-4 gap-y-2 px-4 py-3 text-sm leading-relaxed text-muted sm:flex-row sm:items-center sm:px-6`}>
      <span className={`${MICRO} inline-flex shrink-0 items-center gap-2 whitespace-nowrap text-hint!`}>
        <span aria-hidden="true" className="size-1.5 rounded-full bg-hint" />
        Local fixture
      </span>
      <span className="min-w-0 flex-1">{FIXTURE_LINE}</span>
    </p>
  );
}

function BoardSkeleton() {
  return (
    <div className="grid grid-cols-1 gap-4 p-6 sm:p-8" role="status" aria-label="Weaving the ledger">
      <div className="grid grid-cols-[13.5rem_1fr_1fr] gap-6 max-sm:grid-cols-[6.25rem_1fr_1fr] max-sm:gap-2">
        <span />
        <Skeleton className="h-36 rounded-2xl" />
        <Skeleton className="h-36 rounded-2xl" />
        <Skeleton className="h-32 rounded-2xl" />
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
    <div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-24 z-40 grid grid-cols-1 justify-items-center gap-2 px-4 xl:bottom-6">
      {toasts.map((t) => (
        <p key={t.id} data-testid="toast" className="rise pointer-events-auto flex max-w-lg items-center gap-3 rounded-full border border-white/15 bg-black/80 px-5 py-3 text-sm font-medium text-bone shadow-glass backdrop-blur-xl">
          <Icon name={t.tone === "bad" ? "alert" : t.tone === "ok" ? "check" : "dash"} size={14} className={t.tone === "bad" ? "text-bad" : t.tone === "ok" ? "text-bone" : "text-muted"} />
          {t.text}
        </p>
      ))}
    </div>
  );
}

/**
 * A ledger, laid out: the woven board with the one heavy card beside it (`aside`), the four totals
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
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_24rem]">
        <section aria-labelledby="board-title" className={`${CARD_SOLID} min-w-0 overflow-hidden`}>
          <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-b border-rule px-4 py-4 sm:px-8">
            <h2 id="board-title" className="text-lg leading-tight font-bold tracking-tight text-bone">
              Ledger board
            </h2>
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
        <div className="grid grid-cols-2 gap-4 sm:gap-6 xl:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-44 rounded-3xl" />
          ))}
        </div>
      )}

      <section aria-labelledby="invoices-title" className="grid grid-cols-1 gap-6 pt-8">
        <SectionRule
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
        <ul className="grid grid-cols-1 gap-6 sm:grid-cols-2 xl:grid-cols-3">
          {view ? view.invoices.map((inv) => <InvoiceCard key={inv.invoiceKey} inv={inv} onOpen={() => w.setDrawer({ kind: "invoice", invoiceKey: inv.invoiceKey })} />) : [0, 1].map((i) => <Skeleton key={i} className="h-80 rounded-3xl" />)}
          {view ? <ImportCard onImport={shell.openImport} /> : null}
        </ul>
      </section>

      <section aria-labelledby="transfers-title" className="grid grid-cols-1 gap-6 pt-8">
        <SectionRule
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
        {view ? <TransferList view={view} onOpen={(k) => w.setDrawer({ kind: "event", eventKey: k })} /> : <Skeleton className="h-28 rounded-3xl" />}
      </section>

      <section id="verify" ref={w.verifyRef} tabIndex={-1} aria-labelledby="verify-title" className="grid grid-cols-1 scroll-mt-28 gap-6 pt-8 outline-none">
        <SectionRule
          id="verify-title"
          title="Verifier"
          aside={
            <button type="button" className={SECONDARY_SM} onClick={() => void w.runVerify()} disabled={w.verify.phase === "running" || !session} data-testid="run-verify">
              <Icon name="play" size={12} />
              {report && !report.tampered ? "Run again" : "Run verification"}
            </button>
          }
        />
        <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[minmax(0,1fr)_24rem]">
          <div className={`${CARD} min-w-0 p-6 sm:p-8`}>
            <VerifyChecks state={w.verify} fixture={info?.mode === "local-fixture"} onRun={() => void w.runVerify()} />
          </div>
          <div className="grid grid-cols-1 gap-6">
            <TamperCards active={report?.tampered?.kind} disabled={w.verify.phase === "running" || !session} hasSigned={hasSigned} pulse={w.pulseTamper > 0} onTamper={(kind) => void w.runTamper(kind)} />
            <CliCard onDownload={w.downloadReport} onDownloadChain={w.hasChainFile ? w.downloadChain : undefined} fixture={info?.mode === "local-fixture"} />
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
