/**
 * RemitWeft's mark: three by three of plain weave. Bone warps hang, jade wefts cross them, and each
 * thread passes over, then under.
 */
export function Mark({ size = 26 }: { size?: number }) {
  const at = [3, 10, 17];
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" shapeRendering="crispEdges" className="shrink-0">
      {at.map((x) => (
        <rect key={`w${x}`} x={x} y="1" width="4" height="22" className="fill-bone [.on-paper_&]:fill-ink" />
      ))}
      {at.map((y) => (
        <rect key={`f${y}`} x="1" y={y} width="22" height="4" className="fill-chain" />
      ))}
      {at.flatMap((y, r) =>
        at.map((x, c) => ((r + c) % 2 === 1 ? <rect key={`o${r}${c}`} x={x} y={y} width="4" height="4" className="fill-bone [.on-paper_&]:fill-ink" /> : null)),
      )}
    </svg>
  );
}

/** The mark and the name, as one. */
export function Wordmark({ compact = false }: { compact?: boolean }) {
  return (
    <span className="flex items-center gap-2.5 text-[17px] font-semibold tracking-[-0.03em] text-bone">
      <Mark />
      <span translate="no" className={compact ? "max-sm:sr-only" : ""}>
        RemitWeft
      </span>
    </span>
  );
}
