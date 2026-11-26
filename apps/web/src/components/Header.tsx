import type { SessionInfo } from "../engine";
import { Icon } from "./ui";

/** 3x3 plain weave: the product mark. Verdigris weft over/under ink warp. */
export function WeaveMark({ size = 30 }: { size?: number }) {
  const bars = [4, 13, 22];
  return (
    <svg width={size} height={size} viewBox="0 0 30 30" aria-hidden="true" className="mark">
      {bars.map((p) => (
        <rect key={`h${p}`} x="1" y={p} width="28" height="5" rx="1" fill="var(--chain)" />
      ))}
      {bars.map((p) => (
        <rect key={`v${p}`} x={p} y="1" width="5" height="28" rx="1" fill="var(--ink)" />
      ))}
      {bars.flatMap((y, r) =>
        bars.map((x, c) => ((r + c) % 2 === 0 ? <rect key={`o${r}${c}`} x={x - 1} y={y} width="7" height="5" fill="var(--chain)" /> : null)),
      )}
    </svg>
  );
}

export function Banner({ info }: { info: SessionInfo | null }) {
  if (!info) return <div className="banner banner-quiet" />;
  if (info.mode === "local-fixture") {
    return (
      <div className="banner" role="note">
        <span className="banner-tag">Local fixture</span>
        <span>Made-up transactions on a local chain. Nothing here was read from QIE mainnet, and the QIE ISO 20022 gateway processed none of it.</span>
      </div>
    );
  }
  return (
    <div className="banner banner-live" role="note">
      <span className="banner-tag">QIE mainnet</span>
      <span>Chain 1990. Transfers are real QUSDC events. Invoices are imported instructions, never gateway records.</span>
    </div>
  );
}

export function TopBar({ onImport }: { onImport(): void }) {
  return (
    <header className="topbar">
      <h1 className="brand-h">
        <a className="brand" href="#step-1" aria-label="RemitWeft, back to step 1">
          <WeaveMark />
          <span className="brand-name" translate="no">RemitWeft</span>
        </a>
      </h1>
      <p className="tagline">What was instructed, against what settled on QIE. No evidence, no “paid”.</p>
      <button type="button" className="btn" onClick={onImport}>
        <Icon name="upload" size={15} /> Import pain.001
      </button>
    </header>
  );
}
