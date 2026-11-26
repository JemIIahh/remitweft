import type { CSSProperties } from "react";
import { CHAIN_ID, MIN_CONFIRMATIONS, PAIN001_VERSION, QUSDC, REF_TAG } from "@remitweft/core";
import { ANCHOR_NOT_DEPLOYED, anchorAddress } from "../../lib/anchor";
import { checksum, shortHex } from "../../lib/format";
import { useScrollCue } from "../../lib/useScrollCue";

interface Item {
  label: string;
  value: string;
  /** written as it is, not in capitals (an address) */
  asWritten?: boolean;
}

/** Facts only: each is a pinned constant of the spec or of this build. Nothing here is a count or a reading. */
export function tickerItems(anchor: string | null = anchorAddress()): Item[] {
  return [
    { label: "Chain id", value: String(CHAIN_ID) },
    { label: "Token", value: `QUSDC ${shortHex(checksum(QUSDC), 6, 4)}`, asWritten: true },
    { label: "Verifier", value: "Read-only: no wallet, no key, no gas" },
    { label: "Reference tag", value: `RWFT ${REF_TAG}`, asWritten: true },
    { label: "Instructions", value: PAIN001_VERSION, asWritten: true },
    { label: "Confirmations", value: `${MIN_CONFIRMATIONS} minimum` },
    { label: "Anchor", value: anchor ? shortHex(checksum(anchor), 6, 4) : ANCHOR_NOT_DEPLOYED, asWritten: anchor !== null },
    { label: "QIE ISO gateway", value: "Not used, never claimed" },
    { label: "Demo data", value: "Local fixture" },
  ];
}

function Row({ items, hidden }: { items: Item[]; hidden?: boolean }) {
  return (
    <ul aria-hidden={hidden} className="flex">
      {items.map((item) => (
        <li key={item.label} className="flex shrink-0 items-center gap-2 px-5 whitespace-nowrap">
          <span aria-hidden="true" className="size-1.5 rounded-full bg-dim" />
          <span className="text-muted">{item.label}</span>
          <span className={`text-bone ${item.asWritten ? "normal-case" : ""}`} translate={item.asWritten ? "no" : undefined}>
            {item.value}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The quiet strip at the foot of the hero: the pinned facts, moving sideways. */
export function Ticker() {
  const items = tickerItems();
  const cue = useScrollCue<HTMLDivElement>();
  return (
    <section aria-label="Pinned facts" className="ticker relative border-t border-line bg-ink font-mono text-[11px] tracking-[0.08em] uppercase">
      <div ref={cue} className="ticker-viewport scroll-cue no-scrollbar overflow-hidden">
        <div className="ticker-rail flex w-max py-2.5" style={{ "--ticker-duration": `${items.length * 8}s` } as CSSProperties}>
          <Row items={items} />
          <Row items={items} hidden />
        </div>
      </div>
    </section>
  );
}
