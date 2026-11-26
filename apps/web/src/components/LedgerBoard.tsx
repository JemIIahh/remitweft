import type { CSSProperties } from "react";
import type { EventView, InvoiceView, LedgerView } from "@remitweft/core";
import { formatQusdc, ratio, shortHex } from "../lib/format";
import { cellState, eventStatusInfo, unresolvedNote } from "../lib/status";
import type { Flash, Rejection } from "../state/useWeave";
import { Icon, LabelChip, StatusChip } from "./ui";

interface Props {
  view: LedgerView;
  sceneKey: string;
  flash: Flash | null;
  rejection: Rejection | null;
  onInvoice(key: string): void;
  onEvent(key: string): void;
  onPair(invoiceKey: string, eventKey: string): void;
  onDismissRejection(): void;
}

const v = (n: number) => ({ "--v": n }) as CSSProperties;

function InvoiceTag({ inv, col, onOpen }: { inv: InvoiceView; col: number; onOpen(): void }) {
  const chainAmt = inv.allocations.filter((a) => a.label === "CHAIN").reduce((s, a) => s + BigInt(a.amount), 0n);
  const signerAmt = inv.allocations.filter((a) => a.label === "SIGNER").reduce((s, a) => s + BigInt(a.amount), 0n);
  return (
    <button type="button" className="tag" data-status={inv.status} onClick={onOpen} style={{ "--d": `${col * 90}ms` } as CSSProperties} aria-label={`Invoice ${inv.endToEndId}, ${inv.creditorName}, ${formatQusdc(inv.amount)} QUSDC, ${inv.status}. Open evidence.`}>
      <span className="tag-eyelet" aria-hidden="true" />
      <span className="tag-band"><LabelChip kind="IMPORTED" quiet /></span>
      <span className="tag-id">{inv.endToEndId}</span>
      <span className="tag-who">{inv.creditorName}</span>
      <span className="tag-amount">
        <span className="num">{formatQusdc(inv.amount)}</span>
        <span className="unit">QUSDC</span>
      </span>
      <span className="meter" aria-hidden="true">
        <i className="seg seg-chain" style={v(ratio(chainAmt, inv.amount))} />
        <i className="seg seg-signer" style={{ ...v(ratio(signerAmt, inv.amount)), "--c": ratio(chainAmt, inv.amount) } as CSSProperties} />
      </span>
      <StatusChip status={inv.status} />
    </button>
  );
}

function EventHead({ ev, view, row, onOpen }: { ev: EventView; view: LedgerView; row: number; onOpen(): void }) {
  const to = view.invoices.find((i) => i.creditorWallet.toLowerCase() === ev.to.toLowerCase())?.creditorName ?? shortHex(ev.to, 6, 4);
  const st = eventStatusInfo(ev);
  const ref = ev.refUetr ? view.invoices.find((i) => i.uetr.toLowerCase() === ev.refUetr!.toLowerCase())?.endToEndId : undefined;
  return (
    <button type="button" className="rowhead" data-tone={st.tone} onClick={onOpen} style={{ "--d": `${row * 70 + 120}ms` } as CSSProperties} aria-label={`Transfer ${shortHex(ev.txHash)} of ${formatQusdc(ev.value)} QUSDC, ${st.label}. Open evidence.`}>
      <span className="rh-top">
        <span className="rh-kind">Transfer</span>
        <LabelChip kind="CHAIN" quiet />
      </span>
      <span className="rh-amount">
        <span className="num">{formatQusdc(ev.value)}</span>
        <span className="unit">QUSDC</span>
      </span>
      <span className="rh-flow">
        <code className="mono">{shortHex(ev.txHash, 6, 4)}</code>
        <span className="rh-to">to {to}</span>
      </span>
      <span className="meter meter-row" aria-hidden="true">
        <i className="seg seg-fill" style={v(ratio(ev.allocated, ev.value))} />
      </span>
      <span className="rh-status" data-tone={st.tone}>
        {st.label}
        {ref ? <span className="rh-ref"> · carries {ref}</span> : ev.refUetr ? <span className="rh-ref"> · carries a reference</span> : null}
      </span>
    </button>
  );
}

export function LedgerBoard({ view, sceneKey, flash, rejection, onInvoice, onEvent, onPair, onDismissRejection }: Props) {
  const cols = view.invoices.length;
  const note = unresolvedNote(view, formatQusdc);
  const rejectedInv = rejection ? view.invoices.find((i) => i.invoiceKey === rejection.invoiceKey) : undefined;

  return (
    <div className="board-wrap">
      <div className="board-scroll">
        <div className="board" key={sceneKey} style={{ "--cols": cols } as CSSProperties}>
          <div className="corner">
            <p>Each crossing asks one question: did this transfer pay this invoice?</p>
          </div>
          {view.invoices.map((inv, c) => (
            <div className="board-col-head" key={inv.invoiceKey}>
              <InvoiceTag inv={inv} col={c} onOpen={() => onInvoice(inv.invoiceKey)} />
            </div>
          ))}
          <div className="selvedge-head" aria-hidden="true" />

          {view.events.length === 0 && (
            <div className="board-empty" style={{ gridColumn: "1 / -1" }}>
              <p>No QUSDC transfers to these suppliers yet. Invoices stay outstanding until evidence arrives.</p>
            </div>
          )}

          {view.events.map((ev, r) => (
            <div className="board-row" key={ev.eventKey} style={{ display: "contents" }}>
              <EventHead ev={ev} view={view} row={r} onOpen={() => onEvent(ev.eventKey)} />
              {view.invoices.map((inv, c) => {
                const cs = cellState(inv, ev);
                const isFlash = flash && flash.invoiceKey === inv.invoiceKey && flash.eventKey === ev.eventKey;
                const labelKey = cs.labels.length > 1 ? "mixed" : (cs.labels[0]?.toLowerCase() ?? "");
                const aria =
                  cs.kind === "allocated"
                    ? `${inv.endToEndId} and transfer ${shortHex(ev.txHash)}: ${formatQusdc(cs.amount)} QUSDC assigned, ${cs.labels.join(" and ")}. Open evidence.`
                    : cs.kind === "hint"
                      ? `${inv.endToEndId} and transfer ${shortHex(ev.txHash)}: could fit, but that is a hint, not evidence. Open details.`
                      : `${inv.endToEndId} and transfer ${shortHex(ev.txHash)}: no link. Open details.`;
                return (
                  <button
                    type="button"
                    key={inv.invoiceKey}
                    className="cell"
                    data-kind={cs.kind}
                    data-over={(r + c) % 2 === 0 ? "warp" : "weft"}
                    onClick={() => onPair(inv.invoiceKey, ev.eventKey)}
                    style={{ "--d": `${c * 90 + r * 60 + 160}ms` } as CSSProperties}
                    aria-label={aria}
                  >
                    <span className="warp" aria-hidden="true" />
                    <span className="weft" aria-hidden="true" />
                    {cs.kind === "allocated" && (
                      <>
                        <span key={isFlash && flash!.kind === "accept" ? flash!.n : "p"} className={`patch patch-${labelKey}${isFlash && flash!.kind === "accept" ? " patch-new" : ""}`} style={v(ratio(cs.amount, inv.amount))} aria-hidden="true">
                          <span className="patch-fill" />
                        </span>
                        <span className="cell-note">
                          <b className="num">{formatQusdc(cs.amount)}</b> {cs.labels.join(" + ")}
                        </span>
                      </>
                    )}
                    {cs.kind === "hint" && (
                      <>
                        <span className="patch patch-hint" aria-hidden="true">
                          <Icon name="question" size={18} />
                        </span>
                        <span className="cell-note cell-note-hint">hint, not evidence</span>
                      </>
                    )}
                    {cs.kind === "empty" && (
                      <span className="patch patch-ghost" aria-hidden="true">
                        <Icon name="plus" size={14} />
                      </span>
                    )}
                    {isFlash && flash!.kind === "reject" && (
                      <span key={flash!.n} className="patch patch-reject" aria-hidden="true">
                        <Icon name="cross" size={22} />
                      </span>
                    )}
                  </button>
                );
              })}
              <div className="selvedge" aria-hidden="true"><i /><i /><i /></div>
            </div>
          ))}

          {view.events.length > 0 && (
            <>
              <div aria-hidden="true" />
              {view.invoices.map((inv) => (
                <div className="fringe" key={inv.invoiceKey} aria-hidden="true"><i /><i /><i /></div>
              ))}
              <div aria-hidden="true" />
            </>
          )}
        </div>
      </div>

      {rejection && (
        <div className="callout callout-reject" role="alert">
          <Icon name="alert" size={18} />
          <div>
            <p className="callout-title">
              Rejected{rejectedInv ? ` for ${rejectedInv.endToEndId}` : ""}
              <code className="code-pill">{rejection.code}</code>
            </p>
            <p>{rejection.plain}</p>
          </div>
          <button type="button" className="icon-btn" onClick={onDismissRejection} aria-label="Dismiss">
            <Icon name="cross" size={14} />
          </button>
        </div>
      )}
      {note && !rejection && (
        <div className="callout callout-unresolved">
          <Icon name="question" size={18} />
          <p>{note}</p>
        </div>
      )}

      <dl className="totals">
        <div>
          <dt>Owed</dt>
          <dd className="num">{formatQusdc(view.totals.due)}</dd>
        </div>
        <div>
          <dt>Settled by evidence</dt>
          <dd className="num">{formatQusdc(view.totals.allocated)}</dd>
        </div>
        <div>
          <dt>Still owed</dt>
          <dd className="num">{formatQusdc(view.totals.outstanding)}</dd>
        </div>
        <div>
          <dt>On chain, not assigned</dt>
          <dd className="num">{formatQusdc(view.totals.unallocatedOnChain)}</dd>
        </div>
      </dl>
    </div>
  );
}
