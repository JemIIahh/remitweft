import { STEPS } from "../../judge/steps";
import { useScrollCue } from "../../lib/useScrollCue";
import { Icon, SEGMENT, SEGMENTS } from "../ui";

const ARROW = "grid grid-cols-1 size-9 shrink-0 place-items-center rounded-full bg-raised text-bone transition-colors hover:bg-line disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-raised motion-reduce:transition-none";

/** The judge path's dock: the six steps as chips in one track, with back and next at its ends. */
export function StepDock({ current, onGo }: { current: number; onGo(index: number): void }) {
  const cue = useScrollCue<HTMLDivElement>();
  return (
    <nav aria-label="The judge path" className="min-w-0" data-testid="step-dock">
      <div ref={cue} className="scroll-cue no-scrollbar -mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
        <ol className={`${SEGMENTS} max-w-none`}>
          <li>
            <button type="button" className={ARROW} disabled={current === 0} onClick={() => onGo(current - 1)} aria-label="Previous step">
              <Icon name="back" size={14} />
            </button>
          </li>
          {STEPS.map((step, i) => (
            <li key={step.n}>
              <button type="button" data-testid={`step-${step.n}`} aria-current={i === current ? "step" : undefined} onClick={() => onGo(i)} className={SEGMENT} aria-label={`Step ${step.n}: ${step.dock}`}>
                <span aria-hidden="true" className="opacity-55">
                  {step.n}
                </span>
                <span aria-hidden="true">{step.dock}</span>
              </button>
            </li>
          ))}
          <li>
            <button type="button" className={ARROW} disabled={current === STEPS.length - 1} onClick={() => onGo(current + 1)} aria-label="Next step">
              <Icon name="arrow" size={14} />
            </button>
          </li>
        </ol>
      </div>
    </nav>
  );
}
