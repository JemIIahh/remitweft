import type { ReactNode } from "react";
import { CHAIN_ID, QUSDC, type AllocationView, type EventView, type InvoiceView, type LedgerView } from "@remitweft/core";
import type { SessionInfo } from "../engine";
import { checksum, formatQusdc, shortHex, splitEventKey } from "../lib/format";
import { CONFLICT_TEXT, cellState, conflictOf, eventStatusInfo, invoiceEvidenceLabel, invoiceStatusInfo, isDisplaced } from "../lib/status";
import { DisplacedChip } from "./ledger/cards";
import type { AllocatePreset, DrawerTarget } from "../state/useLedger";
import { Amount, DialogHead, SHEET_DRAWER, DotChip, EvidenceChip, Fact, Hash, INNER, Icon, MICRO, Notice, PRIMARY, PRIMARY_SM, SECONDARY, SECONDARY_SM, StatusChip, useDialog } from "./ui";

/** What the drawer needs to know about the ledger it shows: a fixture or mainnet, and who may sign. */
export type DrawerInfo = Pick<SessionInfo, "mode" | "authorizedSigners">;

interface Props {
  view: LedgerView;
  info: DrawerInfo;
  target: DrawerTarget | null;
  onClose(): void;
  onOpen(t: DrawerTarget): void;
  onAllocate(p: AllocatePreset): void;
  /** Takes a displaced signed allocation off the ledger. Without it, a displaced allocation is shown and cannot be withdrawn here. */
  onWithdraw?: ((digest: string) => void) | undefined;
}

const SOURCE_TEXT: Record<InvoiceView["source"], string> = {
  sample: "Sample pain.001 file",
  uploaded: "Uploaded pain.001 file",
  gateway: "QIE gateway record",
};

/** The facts of one thing, as rows in one inner panel: the label at the left, the value at the right. */
const ROWS = `${INNER} px-6 py-2`;

function howLinked(a: AllocationView, name: string): string {
  return a.kind === "chain-reference"
    ? `The payment's own calldata carries ${name}'s reference (RWFT + UETR). Anyone can re-read it from the transaction. No signature involved.`
    : `A treasury signer signed that this transfer paid ${name} (EIP-712). The chain doesn't say this. The signer does.`;
}

function Section({ title, aside, note, children }: { title: string; aside?: ReactNode; note?: ReactNode; children: ReactNode }) {
  return (
    <section className="grid grid-cols-1 gap-4">
      <div className="grid grid-cols-1 gap-2">
        <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
          <h3 className="text-lg leading-tight font-bold tracking-tight text-bone">{title}</h3>
          {aside}
        </div>
        {note ? <p className="text-sm leading-relaxed text-muted">{note}</p> : null}
      </div>
      {children}
    </section>
  );
}

const HintTag = () => (
  <span className="flex items-center gap-2 text-xs font-bold text-hint">
    <span aria-hidden="true" className="size-3 rounded-full border border-dashed border-hint" />
    Hint, not evidence
  </span>
);

/** One heading for the signatures at a crossing that count for nothing: by a reference, over a cap, or both. */
function uncountedTitle(list: AllocationView[]): string {
  const kinds = new Set(list.map((a) => conflictOf(a)));
  if (kinds.size === 1 && kinds.has("reference_displaced")) return "Displaced by a chain reference";
  if (kinds.size === 1 && kinds.has("over_cap")) return "Signed, and over a cap";
  return "Signed, and not counted";
}

function AllocationCard({ a, view, info, onWithdraw }: { a: AllocationView; view: LedgerView; info: DrawerInfo; onWithdraw?: Props["onWithdraw"] }) {
  const inv = view.invoices.find((i) => i.invoiceKey === a.invoiceKey);
  const { txHash, logIndex } = splitEventKey(a.eventKey);
  const signer = a.label === "SIGNER";
  const displaced = isDisplaced(a);
  return (
    <li
      data-testid={displaced ? "allocation-displaced" : "allocation"}
      className={`grid grid-cols-1 gap-4 rounded-2xl border bg-black/30 px-6 pt-6 pb-2 ${displaced ? "border-dashed border-bad/60" : signer ? "border-signer/45" : "border-chain/45"}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="flex flex-wrap items-center gap-2">
          <EvidenceChip kind={a.label} className={displaced ? "line-through decoration-bad" : ""} />
          {displaced ? <DisplacedChip kind={conflictOf(a) ?? "other"} /> : null}
        </span>
        <span className={`text-2xl leading-none font-bold tracking-tight ${displaced ? "text-muted line-through decoration-bad" : "text-bone"}`}>
          <Amount units={a.amount} />
        </span>
      </div>
      {displaced ? (
        <p className="text-sm leading-relaxed text-bone">{CONFLICT_TEXT[conflictOf(a) ?? "other"]}</p>
      ) : (
        <p className="text-sm leading-relaxed text-muted">{howLinked(a, inv?.endToEndId ?? "the invoice")}</p>
      )}
      <dl className="border-t border-rule">
        <Fact k="Transfer">
          <Hash value={txHash} label="transaction hash" tx={info.mode !== "local-fixture"} />
          <span className="text-xs text-muted">log {logIndex}</span>
        </Fact>
        {a.signer ? (
          <Fact k="Signer">
            <Hash value={checksum(a.signer)} label="signer address" />
            {info.authorizedSigners.map((s) => s.toLowerCase()).includes(a.signer.toLowerCase()) ? <span className="text-xs font-bold text-signer">Authorized</span> : null}
          </Fact>
        ) : null}
        {a.digest ? (
          <Fact k="EIP-712 digest">
            <Hash value={a.digest} label="digest" />
          </Fact>
        ) : null}
      </dl>
      {displaced && a.digest && onWithdraw ? (
        <div className="pb-4">
          <button type="button" data-testid="withdraw" className={`${PRIMARY_SM} w-full`} onClick={() => onWithdraw(a.digest as string)}>
            Withdraw this allocation
          </button>
        </div>
      ) : null}
    </li>
  );
}

function Summary({ children }: { children: ReactNode }) {
  return <div className={`${INNER} grid grid-cols-1 justify-items-start gap-3 p-6`}>{children}</div>;
}

function InvoiceBody({ inv, view, info, onOpen, onAllocate, onWithdraw }: { inv: InvoiceView; view: LedgerView; info: DrawerInfo; onOpen: Props["onOpen"]; onAllocate: Props["onAllocate"]; onWithdraw?: Props["onWithdraw"] }) {
  const st = invoiceStatusInfo(inv.status);
  const hints = view.events.filter((e) => inv.candidateEvents.includes(e.eventKey));
  return (
    <>
      <Summary>
        <StatusChip status={inv.status} evidence={invoiceEvidenceLabel(inv)} />
        <p className="text-[15px] leading-relaxed text-bone">{st.blurb}</p>
        <p className="text-sm text-muted">
          <span className="num text-bone">{formatQusdc(inv.allocated)}</span> of <span className="num text-bone">{formatQusdc(inv.amount)}</span> QUSDC covered by evidence
          {BigInt(inv.remaining) > 0n ? (
            <>
              , <span className="num text-bone">{formatQusdc(inv.remaining)}</span> still owed
            </>
          ) : null}
        </p>
      </Summary>

      <Section title="What the file says" aside={<EvidenceChip kind="IMPORTED" />} note="Imported from the treasury's instruction. Never checked against the chain.">
        <dl className={ROWS}>
          <Fact k="Invoice">{inv.endToEndId}</Fact>
          <Fact k="Supplier">{inv.creditorName}</Fact>
          <Fact k="Supplier wallet">
            <Hash value={checksum(inv.creditorWallet)} label="supplier wallet" />
          </Fact>
          <Fact k="Amount owed">
            <Amount units={inv.amount} />
          </Fact>
          <Fact k="Message id">
            <code translate="no" className="rounded-md bg-white/[0.06] px-2 py-1 font-mono text-[12.5px]">
              {inv.msgId}
            </code>
          </Fact>
          <Fact k="Reference (UETR)">
            <Hash value={inv.uetr} label="UETR" head={10} tail={6} />
          </Fact>
          <Fact k="Source">
            {SOURCE_TEXT[inv.source]}
            {inv.source !== "gateway" ? <span className="text-[13px] text-muted">Not processed by the QIE gateway</span> : null}
          </Fact>
        </dl>
      </Section>

      <Section title="What covers it">
        {inv.allocations.length === 0 ? (
          <p className="text-sm leading-relaxed text-muted">Nothing yet. A transfer alone never settles an invoice: it needs a reference in its calldata or a signed allocation.</p>
        ) : (
          <ul className="grid grid-cols-1 gap-3">
            {inv.allocations.map((a, i) => (
              <AllocationCard key={i} a={a} view={view} info={info} onWithdraw={onWithdraw} />
            ))}
          </ul>
        )}
      </Section>

      {hints.length > 0 ? (
        <Section title="Could have paid it" aside={<HintTag />}>
          <ul className="grid grid-cols-1 gap-2">
            {hints.map((e) => (
              <li key={e.eventKey} className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-dashed border-hint/50 p-4 pl-6">
                <button type="button" className="grid grid-cols-1 gap-1 text-left" onClick={() => onOpen({ kind: "event", eventKey: e.eventKey })}>
                  <span className="text-[15px] text-bone">
                    <span className="num">{formatQusdc(e.remaining)}</span> QUSDC left on{" "}
                    <code translate="no" className="font-mono text-[12.5px] underline decoration-white/30 underline-offset-4">
                      {shortHex(e.txHash, 6, 4)}
                    </code>
                  </span>
                  <span className="text-[13px] text-muted">Amount and supplier wallet fit. That is not proof.</span>
                </button>
                <button type="button" className={SECONDARY_SM} onClick={() => onAllocate({ invoiceKey: inv.invoiceKey, eventKey: e.eventKey })}>
                  Allocate
                </button>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
    </>
  );
}

function EventBody({ ev, view, info, onOpen, onAllocate, onWithdraw }: { ev: EventView; view: LedgerView; info: DrawerInfo; onOpen: Props["onOpen"]; onAllocate: Props["onAllocate"]; onWithdraw?: Props["onWithdraw"] }) {
  const st = eventStatusInfo(ev);
  const { chainId, token } = splitEventKey(ev.eventKey);
  const allocs = view.invoices.flatMap((i) => i.allocations.filter((a) => a.eventKey === ev.eventKey));
  const hints = view.invoices.filter((i) => ev.candidateInvoices.includes(i.invoiceKey));
  const refInv = ev.refUetr ? view.invoices.find((i) => i.uetr.toLowerCase() === ev.refUetr?.toLowerCase()) : undefined;
  return (
    <>
      <Summary>
        <DotChip dot={st.tone === "ambiguous" ? "bg-hint" : st.tone === "none" ? "bg-current opacity-40" : "bg-chain"} className={st.tone === "ambiguous" ? "text-hint" : ""}>
          {st.label}
        </DotChip>
        <p className="text-sm text-muted">
          <span className="num text-bone">{formatQusdc(ev.allocated)}</span> of <span className="num text-bone">{formatQusdc(ev.value)}</span> QUSDC assigned
          {BigInt(ev.remaining) > 0n ? (
            <>
              , <span className="num text-bone">{formatQusdc(ev.remaining)}</span> unassigned
            </>
          ) : null}
        </p>
        {ev.ambiguous ? <p className="text-[15px] leading-relaxed text-bone">It fits {ev.candidateInvoices.length} invoices equally. The chain can't say which one it paid.</p> : null}
      </Summary>

      <Section title="What the chain says" aside={<EvidenceChip kind="CHAIN" />} note="A QUSDC Transfer log. Anyone can re-read it by transaction hash.">
        <dl className={ROWS}>
          <Fact k="Chain">
            QIE mainnet, id {chainId || CHAIN_ID}
            {info.mode === "local-fixture" ? <span className="text-xs font-bold text-hint">Local fixture</span> : null}
          </Fact>
          <Fact k="Token contract">
            <Hash value={checksum(token || QUSDC)} label="token contract" />
          </Fact>
          <Fact k="Transaction">
            <Hash value={ev.txHash} label="transaction hash" tx={info.mode !== "local-fixture"} />
          </Fact>
          <Fact k="Log index">
            <span className="num">{ev.logIndex}</span>
          </Fact>
          <Fact k="Block">
            <span className="num">{ev.blockNumber.toLocaleString("en-US")}</span>
          </Fact>
          <Fact k="From">
            <Hash value={checksum(ev.from)} label="sender" />
          </Fact>
          <Fact k="To">
            <Hash value={checksum(ev.to)} label="recipient" />
          </Fact>
          <Fact k="Amount">
            <Amount units={ev.value} />
          </Fact>
          <Fact k="Reference in calldata">
            {ev.refUetr ? (
              <>
                <Hash value={ev.refUetr} label="reference" head={10} tail={6} />
                <span className="text-[13px] text-muted">{refInv ? `matches ${refInv.endToEndId}` : "matches no known invoice"}</span>
              </>
            ) : (
              <span className="text-sm text-muted">None. A plain transfer says nothing about which invoice it is for.</span>
            )}
          </Fact>
        </dl>
        {info.mode === "local-fixture" ? (
          <Notice tone="hint" icon="alert">
            A fixture transaction: made up on a local chain, so the QIE explorer has no page for it.
          </Notice>
        ) : null}
      </Section>

      <Section title="Where it's assigned">
        {allocs.length === 0 ? (
          <p className="text-sm text-muted">Nowhere yet.</p>
        ) : (
          <ul className="grid grid-cols-1 gap-3">
            {allocs.map((a, i) => (
              <AllocationCard key={i} a={a} view={view} info={info} onWithdraw={onWithdraw} />
            ))}
          </ul>
        )}
      </Section>

      {hints.length > 0 ? (
        <Section title="Could be for" aside={<HintTag />}>
          <ul className="grid grid-cols-1 gap-2">
            {hints.map((i) => (
              <li key={i.invoiceKey} className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-dashed border-hint/50 p-4 pl-6">
                <button type="button" className="grid grid-cols-1 gap-1 text-left" onClick={() => onOpen({ kind: "invoice", invoiceKey: i.invoiceKey })}>
                  <span className="text-[15px] text-bone">
                    <span className="underline decoration-white/30 underline-offset-4">{i.endToEndId}</span>, <span className="num">{formatQusdc(i.remaining)}</span> still owed
                  </span>
                  <span className="text-[13px] text-muted">The supplier's wallet matches. That is not proof.</span>
                </button>
                <button type="button" className={SECONDARY_SM} onClick={() => onAllocate({ invoiceKey: i.invoiceKey, eventKey: ev.eventKey })}>
                  Allocate
                </button>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
    </>
  );
}

function PairBody({ inv, ev, view, info, onOpen, onAllocate, onWithdraw }: { inv: InvoiceView; ev: EventView; view: LedgerView; info: DrawerInfo; onOpen: Props["onOpen"]; onAllocate: Props["onAllocate"]; onWithdraw?: Props["onWithdraw"] }) {
  const cs = cellState(inv, ev);
  const walletOk = inv.creditorWallet.toLowerCase() === ev.to.toLowerCase();
  const side = `${INNER} grid grid-cols-1 content-start justify-items-start gap-2 p-4 text-left transition-colors duration-300 hover:border-white/30 motion-reduce:transition-none`;
  return (
    <>
      <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-stretch gap-2">
        <button type="button" className={side} onClick={() => onOpen({ kind: "invoice", invoiceKey: inv.invoiceKey })}>
          <span className={MICRO}>Invoice</span>
          <span className="text-lg leading-tight font-bold tracking-tight text-bone">{inv.endToEndId}</span>
          <span className="text-[15px] text-bone">
            <Amount units={inv.amount} />
          </span>
          <StatusChip status={inv.status} evidence={invoiceEvidenceLabel(inv)} compact />
        </button>
        <span aria-hidden="true" className="self-center text-muted">
          <Icon name="cross" size={12} />
        </span>
        <button type="button" className={side} onClick={() => onOpen({ kind: "event", eventKey: ev.eventKey })}>
          <span className={MICRO}>Transfer</span>
          <code translate="no" className="max-w-full truncate font-mono text-sm leading-[1.6] text-bone">
            {shortHex(ev.txHash, 6, 4)}
          </code>
          <span className="text-[15px] text-bone">
            <Amount units={ev.value} />
          </span>
          <EvidenceChip kind="CHAIN" quiet />
        </button>
      </div>

      {cs.kind === "allocated" ? (
        <Section title="This crossing is evidenced">
          <ul className="grid grid-cols-1 gap-3">
            {cs.allocations.map((a, i) => (
              <AllocationCard key={i} a={a} view={view} info={info} onWithdraw={onWithdraw} />
            ))}
          </ul>
        </Section>
      ) : null}
      {cs.displaced.length > 0 ? (
        <Section title={uncountedTitle(cs.displaced)} aside={<DisplacedChip count={cs.displaced.length} kind={conflictOf(cs.displaced[0] ?? {}) ?? "other"} />}>
          <ul className="grid grid-cols-1 gap-3">
            {cs.displaced.map((a, i) => (
              <AllocationCard key={i} a={a} view={view} info={info} onWithdraw={onWithdraw} />
            ))}
          </ul>
        </Section>
      ) : null}
      {cs.kind === "hint" ? (
        <Section title="Only a hint" aside={<HintTag />}>
          <p className="text-[15px] leading-relaxed text-muted">
            The amount fits and the transfer went to {inv.creditorName}'s wallet. That is a coincidence of numbers, not proof it was meant for {inv.endToEndId}. It isn't counted.
          </p>
        </Section>
      ) : null}
      {cs.kind === "empty" ? (
        <Section title="No link">
          <p className="text-[15px] leading-relaxed text-muted">
            {!walletOk
              ? `This transfer went to a different wallet than ${inv.creditorName}'s, so it can't pay ${inv.endToEndId}.`
              : BigInt(ev.remaining) === 0n
                ? "This transfer is already fully assigned."
                : BigInt(inv.remaining) === 0n
                  ? `${inv.endToEndId} is already fully covered.`
                  : "Nothing ties this transfer to this invoice."}
          </p>
        </Section>
      ) : null}
      <div>
        <button type="button" className={`${cs.displaced.length > 0 ? SECONDARY : PRIMARY} w-full`} onClick={() => onAllocate({ invoiceKey: inv.invoiceKey, eventKey: ev.eventKey })}>
          <Icon name="pen" size={14} />
          Allocate
        </button>
      </div>
    </>
  );
}

/** The evidence behind an invoice, a transfer, or one crossing of the two, in a drawer from the right. */
export function EvidenceDrawer({ view, info, target, onClose, onOpen, onAllocate, onWithdraw }: Props) {
  const ref = useDialog(target !== null, onClose);
  const inv = target && "invoiceKey" in target ? view.invoices.find((i) => i.invoiceKey === target.invoiceKey) : undefined;
  const ev = target && "eventKey" in target ? view.events.find((e) => e.eventKey === target.eventKey) : undefined;

  let title: ReactNode = "";
  let kicker = "";
  if (target?.kind === "invoice" && inv) [kicker, title] = ["Invoice", inv.endToEndId];
  if (target?.kind === "event" && ev)
    [kicker, title] = [
      "Transfer",
      <span key="t" translate="no" className="font-mono text-xl font-medium tracking-normal">
        {shortHex(ev.txHash, 8, 6)}
      </span>,
    ];
  if (target?.kind === "pair" && inv && ev)
    [kicker, title] = [
      "Crossing",
      <span key="p">
        {inv.endToEndId} <span className="text-muted">×</span>{" "}
        <span translate="no" className="font-mono text-lg font-medium tracking-normal">
          {shortHex(ev.txHash, 6, 4)}
        </span>
      </span>,
    ];

  return (
    <dialog ref={ref} className="drawer" aria-labelledby="drawer-title">
      {target ? (
        <div data-testid="evidence-drawer" className={SHEET_DRAWER}>
          <DialogHead kicker={kicker} title={title} titleId="drawer-title" onClose={onClose} closeLabel="Close evidence" />
          <div className="grid flex-1 grid-cols-1 content-start gap-8 overflow-y-auto px-6 py-6 sm:px-8 sm:py-8">
            {target.kind === "invoice" && inv ? <InvoiceBody inv={inv} view={view} info={info} onOpen={onOpen} onAllocate={onAllocate} onWithdraw={onWithdraw} /> : null}
            {target.kind === "event" && ev ? <EventBody ev={ev} view={view} info={info} onOpen={onOpen} onAllocate={onAllocate} onWithdraw={onWithdraw} /> : null}
            {target.kind === "pair" && inv && ev ? <PairBody inv={inv} ev={ev} view={view} info={info} onOpen={onOpen} onAllocate={onAllocate} onWithdraw={onWithdraw} /> : null}
          </div>
        </div>
      ) : null}
    </dialog>
  );
}
