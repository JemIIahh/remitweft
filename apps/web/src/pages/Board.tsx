import { useMemo } from "react";
import { FixtureBanner, LedgerWorkspace } from "../components/ledger/LedgerWorkspace";
import { useImportHandler, useShellMode } from "../components/shell/ShellContext";
import { CARD_HEAVY, Icon, Micro, PRIMARY, PageHead, SEGMENT, SEGMENTS } from "../components/ui";
import { engine } from "../engine";
import { useScrollCue } from "../lib/useScrollCue";
import { SAMPLE_PAIN001 } from "../engine/sample-pain001";
import { useLedger } from "../state/useLedger";

/**
 * The board on its own: any of the fixture scenarios, with nothing guiding the hand. Press a
 * crossing to see its evidence, allocate what you like, and run the verifier on what you made.
 */
export default function Board() {
  const ledger = useLedger({ guided: false });
  useShellMode("fixture");
  useImportHandler(ledger.importXml, SAMPLE_PAIN001);
  const scenarios = useMemo(() => engine.scenarios(), []);
  const cue = useScrollCue<HTMLDivElement>();
  const current = scenarios.find((s) => s.id === ledger.scenario) ?? scenarios[0];
  const at = scenarios.findIndex((s) => s.id === ledger.scenario);

  const aside = (
    <section data-testid="scenario-card" aria-labelledby="scenario-head" className={`${CARD_HEAVY} flex min-h-[24rem] flex-col p-6 sm:p-8 xl:sticky xl:top-28 xl:self-start`}>
      <Micro>
        Scenario {at + 1} of {scenarios.length}
      </Micro>
      <div key={current?.id} className="rise mt-6 grid grid-cols-1 gap-3">
        <h2 id="scenario-head" className="text-[1.75rem] leading-[1.1] font-bold tracking-tight text-balance text-bone">
          {current?.title}.
        </h2>
        <p className="text-[15px] leading-relaxed text-muted">{current?.start}</p>
      </div>
      <div className="mt-auto grid grid-cols-1 pt-8">
        <button type="button" className={`${PRIMARY} w-full`} disabled={!ledger.view || ledger.loading} onClick={() => ledger.setAllocate({ open: true, preset: {} })} data-testid="open-allocate">
          <Icon name="pen" size={14} />
          Allocate a payment
        </button>
      </div>
    </section>
  );

  return (
    <div className="grid grid-cols-1 gap-8" data-testid="board-page">
      <PageHead title="The ledger board." muted="Every crossing is a question.">
        Did this transfer pay this invoice? Press a crossing for its evidence, allocate what you like, then run the verifier on what you made.
      </PageHead>
      <div ref={cue} className="scroll-cue no-scrollbar -mx-4 -my-2 overflow-x-auto px-4 py-2 sm:-mx-6 sm:px-6 xl:-mx-2 xl:px-2">
        <div role="group" aria-label="Scenario" className={`${SEGMENTS} max-w-none`}>
          {scenarios.map((s) => (
            <button key={s.id} type="button" title={s.start} aria-pressed={s.id === ledger.scenario} onClick={() => void ledger.openScenario(s.id)} className={SEGMENT} data-testid={`scenario-${s.id}`}>
              <span aria-hidden="true" className="opacity-60">
                {s.id}
              </span>
              {s.title}
            </button>
          ))}
        </div>
      </div>
      <FixtureBanner />
      <LedgerWorkspace ledger={ledger} aside={aside} />
    </div>
  );
}
