// What a ledger put back from this browser's storage brings with it, and what the page must not
// take on trust: transfers the chain has not confirmed again, and a registry address that nothing
// vouches for but the storage itself. Neither is ever drawn as a CHAIN fact.

import { useState, type ReactNode } from "react";
import { checksum, explorerTx, plural } from "../../lib/format";
import type { Outcome, UnverifiedTransfer, WorkspaceState } from "../../workspace/api";
import { Amount, CARD, CodePill, FIELD, Hash, Icon, MICRO, Notice, PRIMARY_SM, SECONDARY_SM, type IconName } from "../ui";

type SavedStatus = UnverifiedTransfer["status"];

/** How each state of a saved transfer is named and marked. None of them is jade: nothing here is a chain fact. */
export const SAVED_STATUS: Record<SavedStatus, { word: string; icon: IconName; ink: string; edge: string }> = {
  checking: { word: "Re-reading from QIE", icon: "replay", ink: "text-muted", edge: "border-dashed border-current/40" },
  unreachable: { word: "QIE not reached", icon: "alert", ink: "text-hint", edge: "border-dashed border-hint/60" },
  not_found: { word: "Not confirmed by the chain", icon: "question", ink: "text-hint", edge: "border-dashed border-hint/60" },
  differs: { word: "Discarded: the chain differs", icon: "cross", ink: "text-bad", edge: "border-bad/55" },
  rejected: { word: "Discarded: not a transfer", icon: "cross", ink: "text-bad", edge: "border-bad/55" },
};

/** Saved transfers that can still come to count: being read, or waiting for QIE to be reachable or to know them. */
export const stillOpen = (t: Pick<UnverifiedTransfer, "status">) => t.status === "checking" || t.status === "unreachable" || t.status === "not_found";

function SavedChip({ status }: { status: SavedStatus }) {
  const s = SAVED_STATUS[status];
  return (
    <span data-testid="saved-status" data-status={status} className={`inline-flex w-fit shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-[5px] font-mono text-[10.5px] leading-none tracking-[0.12em] whitespace-nowrap uppercase ${s.ink} ${s.edge}`}>
      <Icon name={s.icon} size={11} className={status === "checking" ? "animate-spin motion-reduce:animate-none" : ""} />
      {s.word}
      {status === "checking" ? "…" : ""}
    </span>
  );
}

/**
 * Transfers a saved draft carried that QIE has not confirmed. They are on no ledger: they settle
 * nothing, appear in no report, and the board shows none of them. Each says, in the workspace's
 * sentence, where it stands; the whole list can be read again from the chain.
 */
export function SavedTransfers({ transfers, busy, onRecheck }: { transfers: readonly UnverifiedTransfer[]; busy: boolean; onRecheck(): void }) {
  if (transfers.length === 0) return null;
  const open = transfers.filter(stillOpen).length;
  const checking = transfers.some((t) => t.status === "checking");
  return (
    <div data-testid="saved-transfers" className="grid grid-cols-1 gap-4 rounded-2xl border border-dashed border-dim bg-ink p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="grid grid-cols-1 gap-1.5">
          <p className={MICRO}>Saved in this browser · counted for nothing</p>
          <p className="max-w-2xl text-[14px] leading-relaxed text-bone/90">
            {open > 0
              ? `${plural(open, "transfer")} came back with this ledger's saved draft. A saved copy is not a chain fact: each counts only once QIE shows the very same transfer.`
              : "These came back with this ledger's saved draft and were not kept: what QIE shows is not what was saved."}
          </p>
        </div>
        {open > 0 ? (
          <button type="button" className={SECONDARY_SM} disabled={busy || checking} onClick={onRecheck} data-testid="recheck-saved">
            <Icon name="replay" size={13} />
            {checking ? "Reading…" : "Read them again from QIE"}
          </button>
        ) : null}
      </div>
      <ul className="grid grid-cols-1 gap-2.5">
        {transfers.map((t) => {
          const gone = !stillOpen(t);
          return (
            <li key={t.eventKey} data-testid="saved-transfer" data-status={t.status} className="grid grid-cols-1 gap-2.5 rounded-xl border border-line bg-panel p-4">
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
                  <SavedChip status={t.status} />
                  <Hash value={t.txHash} label="the transaction hash" head={10} tail={6} />
                  <a href={explorerTx(t.txHash)} target="_blank" rel="noreferrer" className="text-[12.5px] text-muted underline decoration-bone/30 underline-offset-4 hover:text-bone">
                    explorer
                  </a>
                </span>
                {/* the amount is what the saved copy says, so it is not set in the ledger's ink */}
                <span className={`text-[15px] ${gone ? "text-muted line-through decoration-bad" : "text-muted"}`}>
                  <Amount units={t.amount} />
                </span>
              </div>
              <p className="text-[13.5px] leading-relaxed text-bone/85">{t.plain}</p>
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-muted">
                <span>The saved copy says: from</span>
                <Hash value={checksum(t.from)} label="the sender in the saved copy" />
                <span>to</span>
                <Hash value={checksum(t.to)} label="the receiver in the saved copy" />
              </p>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** What putting the draft back did that the person should know: one sentence each, as the workspace wrote them. */
export function DraftNotes({ notes }: { notes: readonly string[] | undefined }) {
  if (!notes || notes.length === 0) return null;
  return (
    <Notice tone="hint" icon="alert">
      <div data-testid="draft-notes" className="grid grid-cols-1 gap-2">
        <p className="font-mono text-[10.5px] tracking-[0.14em] text-hint uppercase">Put back from this browser, with changes</p>
        <ul className="grid grid-cols-1 gap-1.5">
          {notes.map((note, i) => (
            <li key={i} className="flex gap-2.5 text-[14px] leading-relaxed text-bone">
              <span aria-hidden="true" className="mt-[0.62em] size-1 shrink-0 rounded-full bg-bone/60" />
              <span className="min-w-0 wrap-anywhere">{note}</span>
            </li>
          ))}
        </ul>
      </div>
    </Notice>
  );
}

export const CONFIRM_REGISTRY_ID = "confirm-registry";

/** Is this ledger's registry one that only this browser's storage vouches for? (Absent means confirmed.) */
export const registryUnconfirmed = (ledger: WorkspaceState["ledger"]): boolean => ledger !== null && ledger.verifier !== null && ledger.anchorConfirmed === false;

/**
 * A ledger put back from storage names a ReportAnchor address that nothing pinned or configured
 * vouches for. Storage is not proof the person chose it, so nothing is sent to it, signed for it or
 * verified against it until they enter the address again. It is shown for comparison and never
 * filled in for them: typing it is the confirmation.
 */
export function ConfirmRegistry({ address, onConfirm }: { address: string; onConfirm(address: string): Outcome }) {
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<{ plain: string; code: string } | null>(null);
  const matches = typed.trim().toLowerCase() === address.toLowerCase();
  let hint: ReactNode = "Type the address above, all 42 characters.";
  if (typed.trim() !== "" && !matches) hint = "That is not the address this ledger was saved with.";
  if (matches) hint = "It matches.";
  return (
    <section id={CONFIRM_REGISTRY_ID} aria-labelledby="confirm-registry-title" data-testid="confirm-registry" className={`${CARD} grid scroll-mt-24 grid-cols-1 gap-5 border-dashed border-hint/60 bg-hint/[0.04] p-5 sm:p-7`}>
      <div className="grid grid-cols-1 gap-2.5">
        <p className="flex items-center gap-2 font-mono text-[10.5px] tracking-[0.14em] text-hint uppercase">
          <Icon name="question" size={14} />
          Registry not confirmed
        </p>
        <h2 id="confirm-registry-title" className="text-[1.35rem] leading-tight font-semibold tracking-[-0.02em] text-bone">
          Confirm this ledger's registry.
        </h2>
        <p className="max-w-3xl text-[14.5px] leading-relaxed text-bone/90">
          Its ReportAnchor address was typed in, and came back from this browser's storage. A saved draft is not proof that you chose that address, so nothing is sent to it, signed for it or verified against it until you enter it again.
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-line bg-ink px-4 py-3">
        <span className={MICRO}>Saved address</span>
        <code translate="no" data-testid="saved-registry" className="min-w-0 font-mono text-[12.5px] break-all text-bone">
          {checksum(address)}
        </code>
      </div>
      <form
        className="grid grid-cols-1 gap-2.5"
        onSubmit={(e) => {
          e.preventDefault();
          const r = onConfirm(typed.trim());
          setError(r.ok ? null : { plain: r.plain, code: r.code });
          if (r.ok) setTyped("");
        }}
      >
        <label htmlFor="confirm-registry-input" className={MICRO}>
          Enter that address again
        </label>
        <div className="flex flex-wrap gap-2">
          <input
            id="confirm-registry-input"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            spellCheck={false}
            autoComplete="off"
            placeholder="0x…"
            data-testid="confirm-registry-input"
            className={`${FIELD} min-w-0 flex-1 basis-72 font-mono text-[12.5px]`}
          />
          <button type="submit" className={`${PRIMARY_SM} min-h-11!`} disabled={!matches} data-testid="confirm-registry-go">
            Confirm this registry
          </button>
        </div>
        <p className={`text-[12.5px] leading-relaxed ${typed.trim() !== "" && !matches ? "text-hint" : "text-muted"}`}>{hint}</p>
        {error ? (
          <p role="alert" className="text-[13.5px] leading-relaxed text-bad">
            {error.plain} <CodePill>{error.code}</CodePill>
          </p>
        ) : null}
      </form>
    </section>
  );
}
