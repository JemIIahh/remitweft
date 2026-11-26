import type { CSSProperties } from "react";
import { STEPS } from "../judge/steps";

export function JudgeRail({ current, onGo }: { current: number; onGo(i: number): void }) {
  return (
    <nav className="rail" aria-label="Walkthrough">
      <ol style={{ "--p": current / (STEPS.length - 1) } as CSSProperties}>
        {STEPS.map((s, i) => (
          <li key={s.n}>
            <button type="button" className="rail-step" data-state={i < current ? "done" : i === current ? "current" : "next"} aria-current={i === current ? "step" : undefined} onClick={() => onGo(i)}>
              <span className="rail-n" aria-hidden="true">{s.n}</span>
              <span className="rail-label">{s.rail}</span>
            </button>
          </li>
        ))}
      </ol>
    </nav>
  );
}
