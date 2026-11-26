import { STEPS } from "../../judge/steps";
import { CARD, Icon, Stepper } from "../ui";

const ARROW =
  "grid size-8 shrink-0 place-items-center rounded-full border border-white/15 bg-black/40 text-muted transition-colors duration-300 hover:border-white/30 hover:text-bone disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:border-white/15 disabled:hover:text-muted motion-reduce:transition-none max-md:hidden";

const DOTS = STEPS.map((step) => ({ key: String(step.n), label: step.dock }));

/** The judge path's dock: the six steps as lit dots on a line, with back and next at its ends. */
export function StepDock({ current, onGo }: { current: number; onGo(index: number): void }) {
  return (
    <div className={`${CARD} flex items-start gap-6 px-6 pt-6 pb-4 sm:px-8 md:pb-6`} data-testid="step-dock">
      <button type="button" className={ARROW} disabled={current === 0} onClick={() => onGo(current - 1)} aria-label="Previous step">
        <Icon name="back" size={14} />
      </button>
      <Stepper steps={DOTS} current={current} onGo={onGo} label="The judge path" stepTestId={(step) => `step-${step.key}`} className="flex-1" />
      <button type="button" className={ARROW} disabled={current === STEPS.length - 1} onClick={() => onGo(current + 1)} aria-label="Next step">
        <Icon name="arrow" size={14} />
      </button>
    </div>
  );
}
