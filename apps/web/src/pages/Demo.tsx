import { FixtureBanner, LedgerWorkspace } from "../components/ledger/LedgerWorkspace";
import { StepCard } from "../components/ledger/StepCard";
import { StepDock } from "../components/ledger/StepDock";
import { useImportHandler, useShellMode } from "../components/shell/ShellContext";
import { PageHead } from "../components/ui";
import { SAMPLE_PAIN001 } from "../engine/sample-pain001";
import { useLedger } from "../state/useLedger";

/**
 * The judge path: six steps through one small ledger. Each step opens its scenario, the board
 * shows it, and the light card beside the board says the step's key message and the one thing to do.
 */
export default function Demo() {
  const ledger = useLedger({ guided: true });
  useShellMode("fixture");
  useImportHandler(ledger.importXml, SAMPLE_PAIN001);
  const { step } = ledger;
  return (
    <div className="grid grid-cols-1 gap-5" data-testid="demo-page" data-step={step.n}>
      <FixtureBanner />
      <PageHead label="Demo · Judge path" title={step.title} muted={step.muted} titleId="demo-title">
        {step.text}
      </PageHead>
      <StepDock current={ledger.stepIndex} onGo={(i) => void ledger.goStep(i)} />
      <LedgerWorkspace ledger={ledger} aside={<StepCard ledger={ledger} />} />
    </div>
  );
}
