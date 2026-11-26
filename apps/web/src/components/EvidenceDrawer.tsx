import type { ReactNode } from "react";
import { CHAIN_ID, QUSDC, type AllocationView, type EventView, type InvoiceView, type LedgerView } from "@remitweft/core";
import type { SessionInfo } from "../engine";
import { checksum, explorerAddr, formatQusdc, shortHex, splitEventKey } from "../lib/format";
import { invoiceStatusInfo, eventStatusInfo, cellState } from "../lib/status";
import type { AllocatePreset, DrawerTarget } from "../state/useWeave";
import { Fact, Hash, Icon, LabelChip, StatusChip, useDialog } from "./ui";

interface Props {
  view: LedgerView;
  info: SessionInfo;
  target: DrawerTarget | null;
  onClose(): void;
  onOpen(t: DrawerTarget): void;
  onAllocate(p: AllocatePreset): void;
}

const SOURCE_TEXT: Record<InvoiceView["source"], string> = {
  sample: "Sample pain.001 file",
  uploaded: "Uploaded pain.001 file",
  gateway: "QIE gateway record",
};

function howLinked(a: AllocationView, invName: string): string {
  return a.kind === "chain-reference"
    ? `The payment's own calldata carries ${invName}'s reference (RWFT + UETR). Anyone can re-read it from the transaction. No signature involved.`
    : `A treasury signer signed that this transfer paid ${invName} (EIP-712). The chain doesn't say this. The signer does.`;
}

function AllocationCard({ a, view, info }: { a: AllocationView; view: LedgerView; info: SessionInfo }) {
  const inv = view.invoices.find((i) => i.invoiceKey === a.invoiceKey);
  const { txHash, logIndex } = splitEventKey(a.eventKey);
  return (
    <li className={`alloc alloc-${a.label.toLowerCase()}`}>
      <div className="alloc-head">
        <LabelChip kind={a.label} />
        <span className="alloc-amount"><span className="num">{formatQusdc(a.amount)}</span> <span className="unit">QUSDC</span></span>
      </div>
      <p className="alloc-how">{howLinked(a, inv?.endToEndId ?? "the invoice")}</p>
      <dl className="facts facts-tight">
        <Fact k="Transfer"><Hash value={txHash} label="transaction hash" tx /> <span className="faint">log {logIndex}</span></Fact>
        {a.signer && (
          <Fact k="Signer">
            <Hash value={checksum(a.signer)} label="signer address" full={false} head={8} tail={6} />
            {info.authorizedSigners.map((s) => s.toLowerCase()).includes(a.signer.toLowerCase()) && <span className="faint"> authorized</span>}
          </Fact>
        )}
        {a.digest && <Fact k="EIP-712 digest"><Hash value={a.digest} label="digest" /></Fact>}
      </dl>
    </li>
  );
}

function InvoiceBody({ inv, view, info, onOpen, onAllocate }: { inv: InvoiceView; view: LedgerView; info: SessionInfo; onOpen: Props["onOpen"]; onAllocate: Props["onAllocate"] }) {
  const st = invoiceStatusInfo(inv.status);
  const hints = view.events.filter((e) => inv.candidateEvents.includes(e.eventKey));
  return (
    <>
      <div className={`drawer-status drawer-status-${st.tone}`}>
        <StatusChip status={inv.status} />
        <p>{st.blurb}</p>
        <p className="drawer-sum">
          <span className="num">{formatQusdc(inv.allocated)}</span> of <span className="num">{formatQusdc(inv.amount)}</span> QUSDC covered by evidence
          {BigInt(inv.remaining) > 0n && <> · <span className="num">{formatQusdc(inv.remaining)}</span> still owed</>}
        </p>
      </div>

      <section className="drawer-sec">
        <h3>What the file says <LabelChip kind="IMPORTED" /></h3>
        <p className="sec-note">Imported from the treasury's instruction. Never checked against the chain.</p>
        <dl className="facts">
          <Fact k="Invoice">{inv.endToEndId}</Fact>
          <Fact k="Supplier">{inv.creditorName}</Fact>
          <Fact k="Supplier wallet"><Hash value={checksum(inv.creditorWallet)} label="supplier wallet" /></Fact>
          <Fact k="Amount owed"><span className="num">{formatQusdc(inv.amount)}</span> QUSDC</Fact>
          <Fact k="Message id">{inv.msgId}</Fact>
          <Fact k="Reference (UETR)"><Hash value={inv.uetr} label="UETR" head={10} tail={6} /></Fact>
          <Fact k="Source">{SOURCE_TEXT[inv.source]}{inv.source !== "gateway" && <span className="faint"> · not processed by the QIE gateway</span>}</Fact>
        </dl>
      </section>

      <section className="drawer-sec">
        <h3>What covers it</h3>
        {inv.allocations.length === 0 ? (
          <p className="sec-note">Nothing yet. A transfer alone never settles an invoice: it needs a reference in its calldata or a signed allocation.</p>
        ) : (
          <ul className="alloc-list">{inv.allocations.map((a, i) => <AllocationCard key={i} a={a} view={view} info={info} />)}</ul>
        )}
      </section>

      {hints.length > 0 && (
        <section className="drawer-sec">
          <h3>Could have paid it <span className="hint-tag">hint, not evidence</span></h3>
          <ul className="hint-list">
            {hints.map((e) => (
              <li key={e.eventKey}>
                <button type="button" className="linklike" onClick={() => onOpen({ kind: "event", eventKey: e.eventKey })}>
                  <span className="num">{formatQusdc(e.remaining)}</span> QUSDC left on <code className="mono">{shortHex(e.txHash, 6, 4)}</code>
                </button>
                <span className="faint">amount and supplier wallet fit</span>
                <button type="button" className="btn btn-small" onClick={() => onAllocate({ invoiceKey: inv.invoiceKey, eventKey: e.eventKey })}>Allocate…</button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function EventBody({ ev, view, info, onOpen, onAllocate }: { ev: EventView; view: LedgerView; info: SessionInfo; onOpen: Props["onOpen"]; onAllocate: Props["onAllocate"] }) {
  const st = eventStatusInfo(ev);
  const { chainId, token } = splitEventKey(ev.eventKey);
  const allocs = view.invoices.flatMap((i) => i.allocations.filter((a) => a.eventKey === ev.eventKey));
  const hints = view.invoices.filter((i) => ev.candidateInvoices.includes(i.invoiceKey));
  const refInv = ev.refUetr ? view.invoices.find((i) => i.uetr.toLowerCase() === ev.refUetr!.toLowerCase()) : undefined;
  return (
    <>
      <div className="drawer-status">
        <span className={`rh-status rh-chip`} data-tone={st.tone}>{st.label}</span>
        <p className="drawer-sum">
          <span className="num">{formatQusdc(ev.allocated)}</span> of <span className="num">{formatQusdc(ev.value)}</span> QUSDC assigned
          {BigInt(ev.remaining) > 0n && <> · <span className="num">{formatQusdc(ev.remaining)}</span> unassigned</>}
        </p>
        {ev.ambiguous && <p>It fits {ev.candidateInvoices.length} invoices equally. The chain can't say which one it paid.</p>}
      </div>

      <section className="drawer-sec">
        <h3>What the chain says <LabelChip kind="CHAIN" /></h3>
        <p className="sec-note">A QUSDC Transfer log. Anyone can re-read it by transaction hash.</p>
        <dl className="facts">
          <Fact k="Chain">QIE mainnet, id {chainId || CHAIN_ID}{info.mode === "local-fixture" && <span className="faint"> · local fixture</span>}</Fact>
          <Fact k="Token contract"><Hash value={checksum(token || QUSDC)} label="token contract" /></Fact>
          <Fact k="Transaction"><Hash value={ev.txHash} label="transaction hash" tx /></Fact>
          <Fact k="Log index">{ev.logIndex}</Fact>
          <Fact k="Block"><span className="num">{ev.blockNumber.toLocaleString()}</span></Fact>
          <Fact k="From"><Hash value={checksum(ev.from)} label="sender" /></Fact>
          <Fact k="To"><Hash value={checksum(ev.to)} label="recipient" /> <a className="icon-btn" href={explorerAddr(ev.to)} target="_blank" rel="noreferrer" aria-label="Open recipient in the QIE explorer"><Icon name="out" size={14} /></a></Fact>
          <Fact k="Amount"><span className="num">{formatQusdc(ev.value)}</span> QUSDC</Fact>
          <Fact k="Reference in calldata">
            {ev.refUetr ? (
              <>
                <Hash value={ev.refUetr} label="reference" head={10} tail={6} />
                <span className="faint"> {refInv ? `matches ${refInv.endToEndId}` : "matches no known invoice"}</span>
              </>
            ) : (
              <span>None. A plain transfer says nothing about which invoice it is for.</span>
            )}
          </Fact>
        </dl>
        {info.mode === "local-fixture" && <p className="sec-note sec-note-fixture">Fixture transaction: the explorer won't have a page for it.</p>}
      </section>

      <section className="drawer-sec">
        <h3>Where it's assigned</h3>
        {allocs.length === 0 ? (
          <p className="sec-note">Nowhere yet.</p>
        ) : (
          <ul className="alloc-list">{allocs.map((a, i) => <AllocationCard key={i} a={a} view={view} info={info} />)}</ul>
        )}
      </section>

      {hints.length > 0 && (
        <section className="drawer-sec">
          <h3>Could be for <span className="hint-tag">hint, not evidence</span></h3>
          <ul className="hint-list">
            {hints.map((i) => (
              <li key={i.invoiceKey}>
                <button type="button" className="linklike" onClick={() => onOpen({ kind: "invoice", invoiceKey: i.invoiceKey })}>
                  {i.endToEndId}, <span className="num">{formatQusdc(i.remaining)}</span> still owed
                </button>
                <span className="faint">supplier wallet matches</span>
                <button type="button" className="btn btn-small" onClick={() => onAllocate({ invoiceKey: i.invoiceKey, eventKey: ev.eventKey })}>Allocate…</button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function PairBody({ inv, ev, view, info, onOpen, onAllocate }: { inv: InvoiceView; ev: EventView; view: LedgerView; info: SessionInfo; onOpen: Props["onOpen"]; onAllocate: Props["onAllocate"] }) {
  const cs = cellState(inv, ev);
  const walletOk = inv.creditorWallet.toLowerCase() === ev.to.toLowerCase();
  return (
    <>
      <div className="pair-head">
        <button type="button" className="pair-side" onClick={() => onOpen({ kind: "invoice", invoiceKey: inv.invoiceKey })}>
          <span className="pair-kind">Invoice</span>
          <b>{inv.endToEndId}</b>
          <span className="num">{formatQusdc(inv.amount)}</span>
          <StatusChip status={inv.status} />
        </button>
        <span className="pair-x" aria-hidden="true">×</span>
        <button type="button" className="pair-side" onClick={() => onOpen({ kind: "event", eventKey: ev.eventKey })}>
          <span className="pair-kind">Transfer</span>
          <b className="mono">{shortHex(ev.txHash, 6, 4)}</b>
          <span className="num">{formatQusdc(ev.value)}</span>
          <LabelChip kind="CHAIN" quiet />
        </button>
      </div>

      {cs.kind === "allocated" && (
        <section className="drawer-sec">
          <h3>This crossing is evidenced</h3>
          <ul className="alloc-list">{cs.allocations.map((a, i) => <AllocationCard key={i} a={a} view={view} info={info} />)}</ul>
        </section>
      )}
      {cs.kind === "hint" && (
        <section className="drawer-sec">
          <h3>Only a hint <span className="hint-tag">not evidence</span></h3>
          <p className="sec-note">The amount fits and the transfer went to {inv.creditorName}'s wallet. That is a coincidence of numbers, not proof it was meant for {inv.endToEndId}. It isn't counted.</p>
        </section>
      )}
      {cs.kind === "empty" && (
        <section className="drawer-sec">
          <h3>No link</h3>
          <p className="sec-note">
            {!walletOk
              ? `This transfer went to a different wallet than ${inv.creditorName}'s, so it can't pay ${inv.endToEndId}.`
              : BigInt(ev.remaining) === 0n
                ? "This transfer is already fully assigned."
                : BigInt(inv.remaining) === 0n
                  ? `${inv.endToEndId} is already fully covered.`
                  : "Nothing ties this transfer to this invoice."}
          </p>
        </section>
      )}
      <div className="drawer-actions">
        <button type="button" className="btn btn-primary" onClick={() => onAllocate({ invoiceKey: inv.invoiceKey, eventKey: ev.eventKey })}>
          <Icon name="pen" size={15} /> Allocate…
        </button>
      </div>
    </>
  );
}

export function EvidenceDrawer({ view, info, target, onClose, onOpen, onAllocate }: Props) {
  const ref = useDialog(target !== null, onClose);
  const inv = target && "invoiceKey" in target ? view.invoices.find((i) => i.invoiceKey === target.invoiceKey) : undefined;
  const ev = target && "eventKey" in target ? view.events.find((e) => e.eventKey === target.eventKey) : undefined;

  let title: ReactNode = "";
  let kicker = "";
  if (target?.kind === "invoice" && inv) [kicker, title] = ["Invoice", inv.endToEndId];
  if (target?.kind === "event" && ev) [kicker, title] = ["Transfer", shortHex(ev.txHash, 8, 6)];
  if (target?.kind === "pair" && inv && ev) [kicker, title] = ["Crossing", <>{inv.endToEndId} × <span className="mono title-hash" translate="no">{shortHex(ev.txHash, 6, 4)}</span></>];

  return (
    <dialog ref={ref} className="drawer" aria-labelledby="drawer-title">
      {target && (
        <div className="drawer-in">
          <header className="drawer-head">
            <div>
              <p className="drawer-kicker">{kicker}</p>
              <h2 id="drawer-title" className={target.kind === "event" ? "mono" : ""}>{title}</h2>
            </div>
            <button type="button" className="icon-btn icon-btn-lg" onClick={onClose} aria-label="Close evidence"><Icon name="cross" size={18} /></button>
          </header>
          <div className="drawer-body">
            {target.kind === "invoice" && inv && <InvoiceBody inv={inv} view={view} info={info} onOpen={onOpen} onAllocate={onAllocate} />}
            {target.kind === "event" && ev && <EventBody ev={ev} view={view} info={info} onOpen={onOpen} onAllocate={onAllocate} />}
            {target.kind === "pair" && inv && ev && <PairBody inv={inv} ev={ev} view={view} info={info} onOpen={onOpen} onAllocate={onAllocate} />}
          </div>
        </div>
      )}
    </dialog>
  );
}
