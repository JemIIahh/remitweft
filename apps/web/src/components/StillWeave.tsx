import { useCallback } from "react";
import { swatchModel, type SwatchName } from "../art/scenes";
import { WeaveCanvas, type WeaveBuilder } from "./WeaveCanvas";

/**
 * One still swatch of cloth: the picture at the head of an app page or in an empty state. The app
 * is calm, so it never moves. The landing's cloth does (components/landing/HeroBoard.tsx).
 */
export function StillWeave({ name, cell = 3, className = "" }: { name: SwatchName; cell?: number; className?: string }) {
  const build = useCallback<WeaveBuilder>(({ w, h, cell: c }) => swatchModel(w, h, c, name), [name]);
  return (
    <div aria-hidden="true" className={className}>
      {/* It fades in from its left edge, on whatever ground it sits. */}
      <div className="relative size-full [mask-image:linear-gradient(to_right,transparent,black_42%)]">
        <WeaveCanvas build={build} cell={cell} animate={false} className="size-full" testId={`still-${name}`} />
        <div className="scanlines pointer-events-none absolute inset-0" />
      </div>
    </div>
  );
}
