/**
 * RemitWeft's mark: a small white tile with a piece of plain weave on it. Two threads hang, two
 * cross them, and each passes over, then under.
 */
export function Mark({ size = 40 }: { size?: number }) {
  return (
    <span aria-hidden="true" className="grid shrink-0 place-items-center rounded-xl bg-white shadow-[0_0_20px_rgb(255_255_255/0.3)]" style={{ width: size, height: size }}>
      <svg width={size * 0.5} height={size * 0.5} viewBox="0 0 20 20" fill="none" stroke="#000" strokeWidth="2.6" strokeLinecap="butt">
        {/* warps, each broken where a weft passes over it */}
        <path d="M6.5 1v3.2M6.5 8.8v10.2M13.5 1v10.2M13.5 15.8V19" />
        {/* wefts, each broken where a warp passes over it */}
        <path d="M1 6.5h10.2M15.8 6.5H19M1 13.5h3.2M8.8 13.5H19" />
      </svg>
    </span>
  );
}

/** The mark and the name, as one. */
export function Wordmark({ compact = false }: { compact?: boolean }) {
  return (
    <span className="flex items-center gap-3 text-xl font-bold tracking-tight text-bone">
      <Mark />
      <span translate="no" className={compact ? "max-[22rem]:sr-only" : ""}>
        RemitWeft
      </span>
    </span>
  );
}
