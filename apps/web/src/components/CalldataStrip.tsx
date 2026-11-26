import type { CSSProperties } from "react";
import { REF_TAG, TRANSFER_SELECTOR } from "@remitweft/core";
import { MICRO } from "./ui";

interface Part {
  name: string;
  bytes: number;
  hex: string;
  /** what it is, in a few words */
  note: string;
  suffix?: boolean;
}

/**
 * The calldata of a payment that carries its instruction's reference (SPEC section 3), byte for
 * byte: the ordinary `transfer(address,uint256)` call, then the 20 bytes RemitWeft appends. The
 * values are the demo fixture's INV-A: a 50.00 QUSDC payment and its UETR.
 */
const PARTS: readonly Part[] = [
  { name: "selector", bytes: 4, hex: TRANSFER_SELECTOR.slice(2), note: "transfer()" },
  { name: "to", bytes: 32, hex: "000000000000000000000000 4be2f9a1…b8d61c9e", note: "the supplier's wallet" },
  { name: "amount", bytes: 32, hex: "00000000…0000 02faf080", note: "50.00 QUSDC, in base units" },
  { name: "tag", bytes: 4, hex: REF_TAG.slice(2), note: "“RWFT”", suffix: true },
  { name: "UETR", bytes: 16, hex: "d9a4f1c26b834e57 a0d231c7e5b98f64", note: "the instruction's own id", suffix: true },
];

/** How a reference rides in the calldata: a strip of bytes, the appended suffix marked with the chain's colour on its edge. */
export function CalldataStrip({ className = "" }: { className?: string }) {
  return (
    <figure className={`grid grid-cols-1 gap-4 ${className}`} data-testid="calldata-strip">
      <div className="hidden items-end gap-2 md:flex">
        <span className={`${MICRO} flex flex-[68_1_0%] items-center gap-3`}>
          An ordinary transfer, 68 bytes
          <span aria-hidden="true" className="h-px flex-1 bg-white/10" />
        </span>
        <span className={`${MICRO} flex flex-[20_1_0%] items-center gap-3 whitespace-nowrap text-chain!`} style={{ minWidth: "17rem" } as CSSProperties}>
          The reference, 20 bytes
          <span aria-hidden="true" className="h-px flex-1 bg-chain/50" />
        </span>
      </div>
      <ol className="grid grid-cols-1 gap-2 md:flex md:items-stretch">
        {PARTS.map((part) => (
          <li
            key={part.name}
            data-suffix={part.suffix ?? false}
            className="glass grid min-w-0 grid-cols-1 content-between gap-4 rounded-2xl p-4 data-[suffix=true]:border-chain/60 max-md:grid-cols-[5.5rem_minmax(0,1fr)] max-md:items-center md:min-h-32"
            style={{ flex: `${part.bytes} 1 ${part.bytes <= 4 ? "6.5rem" : part.suffix ? "10rem" : "9rem"}` }}
          >
            <div className="grid grid-cols-1 gap-2">
              <p className={`${MICRO} ${part.suffix ? "text-chain!" : "text-bone!"}`}>{part.name}</p>
              <p className="text-xs text-muted">
                {part.bytes} {part.bytes === 1 ? "byte" : "bytes"}
              </p>
            </div>
            <div className="grid min-w-0 grid-cols-1 gap-2">
              <code translate="no" className={`font-mono text-[12px] leading-snug break-all ${part.suffix ? "text-chain" : "text-bone"}`}>
                {part.hex}
              </code>
              <p className="text-[13px] leading-snug text-muted">{part.note}</p>
            </div>
          </li>
        ))}
      </ol>
      <figcaption className="flex flex-wrap items-baseline gap-x-6 gap-y-2 pt-2">
        <code translate="no" className="font-mono text-[12px] text-bone">
          0xa9059cbb ‖ to ‖ amount ‖ RWFT ‖ UETR
        </code>
        <span className="text-sm text-muted">88 bytes. Anyone can read it back from the transaction's input. No signature, no gateway.</span>
      </figcaption>
    </figure>
  );
}
