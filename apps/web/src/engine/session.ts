/**
 * The ledger session: `Session` (the UI's view of one ledger) implemented on the real engine in packages/core.
 *
 * One implementation serves every mode. What differs is only where the chain comes from:
 *   - local-fixture scenarios: an in-memory synthetic chain plus a SIMULATED anchor for the current report hash;
 *   - "Your ledger" and "Mainnet evidence": the live QIE reader.
 * All rules (caps, duplicates, signatures, derived references) are the engine's own; this file only adapts them to
 * plain sentences, EIP-712 signing through an `AllocationSigner`, and the verifier adapter.
 */
import {
  CHAIN_ID,
  LedgerInputError,
  Pain001Error,
  QUSDC,
  addEvents,
  addSignedAllocation,
  allocationDigest,
  allocationMessage,
  eventKey,
  hashReport,
  importBatch,
  keccakUtf8,
  parsePain001,
  precheckAllocation,
  removeSignedAllocation,
  signAllocation,
  summarize,
  toReport,
  type Address,
  type Hex32,
  type LedgerState,
  type Report,
  type SignedAllocation,
  type TransferEvent,
} from "@remitweft/core";
import { fixtureReader, type ChainFixture } from "@remitweft/chain";
import { formatQusdc, shortHex, splitEventKey } from "../lib/format";
import { plainWalletError, type AllocationSigner } from "../wallet/signer";
import type { AllocateResult, ImportResult, Session, SessionInfo, TamperKind, VerifyOptions, VerifyReport } from "./api";
import { fixtureFromEvents, observed, type ChainPort } from "./chain";
import { DEMO_ACCOUNT, OTHER_SIGNER } from "./fixtures";
import { importConflictPlain, inputPlain, pain001Plain, rejectPlain, type RejectCtx } from "./messages";
import { toVerifyReport, verifyReport } from "./verifier";
import type { TrustedAnchorInfo } from "./anchor";

/** "no ReportAnchor address yet" */
export const NO_VERIFIER = "0x0000000000000000000000000000000000000000" as Address;

export interface ReportMeta {
  seq: number;
  prevReportHash: Hex32 | null;
  nonce: Hex32;
  createdAt: string;
}

export type SessionChain =
  | {
      kind: "fixture";
      /** what the fixture chain holds. The UI never changes this. */
      truth: readonly TransferEvent[];
    }
  | {
      kind: "port";
      port(): ChainPort | Promise<ChainPort>;
      /** how many RPCs could be used from this browser */
      rpc?(): VerifyReport["rpc"] | undefined;
    };

export interface LedgerSessionOpts {
  initial: LedgerState;
  meta: ReportMeta;
  chain: SessionChain;
  /** a published report: its exact bytes are what `report()` returns, and nothing can change */
  fixedReport?: Report;
  /**
   * The ReportAnchor this session's mainnet reports are verified against. Default: the pinned / configured one. A ledger whose
   * verifier the person typed in (nothing pinned) passes it here, flagged "user-supplied", because they chose to trust it.
   */
  trustedAnchor?: TrustedAnchorInfo;
  onChange?(state: LedgerState): void;
}

/** the extra surface the "Your ledger" workspace needs beyond the UI's `Session` */
export interface LedgerSession extends Session {
  state(): LedgerState;
  meta(): ReportMeta;
  setMeta(m: Partial<ReportMeta>): void;
  recordEvents(events: TransferEvent[]): { ok: true; added: number } | { ok: false; plain: string };
  /**
   * Puts back signed allocations a saved draft carried, once the transfers they name are on the ledger. Each one goes through the
   * same checks as a fresh signature (signer, ledger, contract, caps); ones that fail are returned, not recorded.
   */
  restoreSigned(allocations: SignedAllocation[]): Promise<{ added: number; refused: Array<{ allocation: SignedAllocation; plain: string }> }>;
  /**
   * The report as it would be SAVED: the ledger plus facts that are held back from it (saved transfers QIE has not confirmed, and
   * the signed allocations that name them). For the browser's draft only; never anchored or verified.
   */
  draftWith(held: { events: TransferEvent[]; signed: SignedAllocation[] }): Report;
  setVerifier(v: Address): { ok: true } | { ok: false; plain: string };
  /** which ReportAnchor mainnet reports are verified against (see `LedgerSessionOpts.trustedAnchor`) */
  setTrustedAnchor(t: TrustedAnchorInfo): void;
  /** Takes a signed allocation off the ledger by its digest (the treasury's way out of a displaced allocation). */
  withdraw(digest: Hex32): { ok: true } | { ok: false; plain: string };
  /** verify any report (for example a copy) with this session's chain, optionally flagged as tampered */
  verifyOther(report: Report, opts?: VerifyOptions, tampered?: VerifyReport["tampered"]): Promise<VerifyReport>;
}

const lc = <T extends string>(s: T): T => s.toLowerCase() as T;
const sourcesOf = (s: LedgerState) => [...new Set([...s.batches.values()].map((b) => b.source))];

function rejectCtx(state: LedgerState, invoiceKey: string, eventKey: string, amount?: string, signer?: string): RejectCtx {
  const v = summarize(state);
  const iv = v.invoices.find((i) => i.invoiceKey === lc(invoiceKey));
  const ev = v.events.find((e) => e.eventKey === eventKey);
  const existing = state.signed.find((s) => lc(s.invoiceKey) === lc(invoiceKey) && `${CHAIN_ID}:${QUSDC}:${lc(s.txHash)}:${s.logIndex}` === eventKey);
  const holders = ev ? v.invoices.filter((i) => i.allocations.some((a) => a.eventKey === eventKey)).map((i) => i.endToEndId) : [];
  return {
    ...(iv ? { invoice: { name: iv.endToEndId, amount: iv.amount, allocated: iv.allocated, creditorName: iv.creditorName, creditorWallet: iv.creditorWallet } } : {}),
    ...(ev ? { event: { name: shortHex(ev.txHash, 6, 4), value: ev.value, allocated: ev.allocated, from: ev.from, to: ev.to, holders } } : {}),
    ...(amount ? { amount } : {}),
    ...(existing ? { existing: existing.amount } : {}),
    ...(signer ? { signer } : {}),
    mode: state.cfg.mode,
  };
}

const placeholderAllocation = (invoiceKey: Hex32, ev: { txHash: Hex32; logIndex: number }, amount: bigint): SignedAllocation => ({
  invoiceKey,
  instructionHash: ("0x" + "00".repeat(32)) as Hex32,
  txHash: ev.txHash,
  logIndex: ev.logIndex,
  amount: amount.toString(),
  basis: "treasury-decision",
  signer: NO_VERIFIER,
  signature: "0x",
  digest: ("0x" + "00".repeat(32)) as Hex32,
});

export function createLedgerSession(opts: LedgerSessionOpts): LedgerSession {
  let state = opts.initial;
  let meta = opts.meta;
  let trusted = opts.trustedAnchor;
  const readOnly = opts.fixedReport !== undefined;

  const commit = (next: LedgerState) => {
    state = next;
    opts.onChange?.(state);
  };
  const draftReport = (): Report => opts.fixedReport ?? toReport(state, meta);

  const info = (): SessionInfo => {
    const report = draftReport();
    return {
      mode: state.cfg.mode,
      chainId: CHAIN_ID,
      token: QUSDC,
      verifier: state.cfg.verifier,
      ledgerId: state.cfg.ledger.id,
      owner: state.cfg.ledger.owner,
      payers: [...state.cfg.ledger.payers],
      authorizedSigners: [...state.cfg.ledger.signers],
      sources: sourcesOf(state),
      seq: report.seq,
      reportHash: hashReport(report),
      ...(readOnly ? { readOnly: true } : {}),
    };
  };

  const frozen = (): { ok: false; code: "unknown"; plain: string } | null =>
    readOnly ? { ok: false, code: "unknown", plain: "This is a published report. It can't be changed." } : null;

  const tryAllocate: Session["tryAllocate"] = async (invoiceKey, eventKey, amount): Promise<AllocateResult> => {
    const f = frozen();
    if (f) return f;
    const { txHash, logIndex } = splitEventKey(eventKey);
    const c = precheckAllocation(state, { invoiceKey, txHash: txHash as Hex32, logIndex, amount });
    if (!c.ok) return { ok: false, code: c.code, plain: rejectPlain(c.code, rejectCtx(state, invoiceKey, eventKey, amount)) };
    if (c.duplicate) {
      return { ok: true, view: summarize(state), note: "duplicate_ignored", plain: "Already recorded for this pair and amount. Signing it again changes nothing." };
    }
    const next = { ...state, signed: [...state.signed, placeholderAllocation(lc(invoiceKey) as Hex32, { txHash: txHash as Hex32, logIndex }, BigInt(amount))] };
    return { ok: true, view: summarize(next) };
  };

  const allocateWith: Session["allocateWith"] = async (signer: AllocationSigner, invoiceKey, eventKey, amount): Promise<AllocateResult> => {
    const f = frozen();
    if (f) return f;
    if (lc(state.cfg.verifier) === NO_VERIFIER) {
      return { ok: false, code: "unknown", plain: "Signing is off until this ledger has a ReportAnchor address. A signature is bound to that contract, so it can't be made without one." };
    }
    const { txHash, logIndex } = splitEventKey(eventKey);
    const c = precheckAllocation(state, { invoiceKey, txHash: txHash as Hex32, logIndex, amount });
    if (!c.ok) return { ok: false, code: c.code, plain: rejectPlain(c.code, rejectCtx(state, invoiceKey, eventKey, amount)) };
    if (c.duplicate) return { ok: true, view: summarize(state), note: "duplicate_ignored", plain: "An identical signed allocation is already recorded. Nothing changed." };

    const ins = state.instructions.get(lc(invoiceKey) as Hex32);
    if (!ins) return { ok: false, code: "unknown_invoice", plain: rejectPlain("unknown_invoice") };
    const message = allocationMessage({
      ledgerId: state.cfg.ledger.id,
      invoiceKey: ins.invoiceKey,
      instructionHash: ins.instructionHash,
      token: QUSDC,
      txHash: txHash as Hex32,
      logIndex,
      amount: BigInt(amount),
    });
    let alloc: SignedAllocation;
    try {
      const { signer: who, signature } = await signer.signAllocation({ verifier: state.cfg.verifier, message });
      alloc = {
        invoiceKey: ins.invoiceKey,
        instructionHash: ins.instructionHash,
        txHash: txHash as Hex32,
        logIndex,
        amount: BigInt(amount).toString(),
        basis: "treasury-decision",
        signer: lc(who),
        signature,
        digest: allocationDigest(state.cfg.verifier, message),
      };
    } catch (e) {
      return { ok: false, code: "wallet_error", plain: plainWalletError(e) };
    }
    const r = await addSignedAllocation(state, alloc);
    if (!r.ok) return { ok: false, code: r.code, plain: rejectPlain(r.code, rejectCtx(state, invoiceKey, eventKey, amount, alloc.signer)) };
    if (r.duplicate) return { ok: true, view: summarize(state), note: "duplicate_ignored", plain: "An identical signed allocation is already recorded. Nothing changed." };
    commit(r.state);
    return { ok: true, view: summarize(state) };
  };

  // ---- verification --------------------------------------------------------------------------------------------

  /** the recorded chain for the CURRENT report (transfers, its simulated anchor and payer bindings, its trust root); null on a live chain */
  const currentFixture = () => {
    if (opts.chain.kind !== "fixture") return null;
    const current = draftReport();
    return fixtureFromEvents(opts.chain.truth, { verifier: state.cfg.verifier, ledgerId: state.cfg.ledger.id, seq: current.seq, hash: hashReport(current), payers: state.cfg.ledger.payers });
  };

  /** the chain the verifier reads for `report`: a fixture (with a simulated anchor for the CURRENT report) or the live reader */
  const readerFor = async () => (opts.chain.kind === "fixture" ? fixtureReader(currentFixture() as ChainFixture) : opts.chain.port());

  const verifyOther: LedgerSession["verifyOther"] = async (report, o, tampered) => {
    const reader = await readerFor();
    const total = Array.isArray(report?.events) ? report.events.length : 0;
    const watched = observed(reader, (done) => o?.onProgress?.({ done, total }));
    const rpc = opts.chain.kind === "port" ? opts.chain.rpc?.() : undefined;
    const result = await verifyReport(report, { reader: watched, localChain: rpc?.localChain === true, ...(trusted ? { trustedAnchor: trusted } : {}) });
    return toVerifyReport(result, { report, ...(tampered ? { tampered } : {}), ...(rpc ? { rpc } : {}) });
  };

  const verify: Session["verify"] = (o) => verifyOther(draftReport(), o);

  const tamper: Session["tamper"] = async (kind: TamperKind, o): Promise<VerifyReport> => {
    const { report, what } = await tamperedCopy(kind, draftReport());
    return verifyOther(report, o, { kind, what });
  };

  // ---- import --------------------------------------------------------------------------------------------------

  const importXml: Session["importXml"] = async (xml, o): Promise<ImportResult> => {
    if (readOnly) return { ok: false, error: "This is a published report. Nothing can be imported into it.", code: "read_only" };
    let batch;
    try {
      batch = parsePain001(xml, { ledgerId: state.cfg.ledger.id, source: o?.source ?? "uploaded" }).batch;
    } catch (e) {
      if (e instanceof Pain001Error) return { ok: false, error: pain001Plain(e), code: e.code };
      return { ok: false, error: "That file couldn't be read as pain.001.", code: "pain001_unreadable" };
    }
    let r;
    try {
      r = importBatch(state, batch);
    } catch (e) {
      if (e instanceof LedgerInputError) return { ok: false, error: inputPlain(e), code: e.code };
      return { ok: false, error: "That file couldn't be imported.", code: "import_failed" };
    }
    const nameOf = (k: string) => batch.instructions.find((i) => lc(i.invoiceKey) === lc(k))?.endToEndId ?? shortHex(k);
    const conflictDetails = r.conflicts.map((c) => ({ code: c.code, plain: importConflictPlain(c.code, nameOf(c.invoiceKey)) }));
    const conflicts = r.conflicts.map((c) => nameOf(c.invoiceKey));
    if (r.added.length === 0 && conflicts.length > 0) {
      // nothing could be added: say why, every conflicting invoice by name, under the first conflict's code
      return { ok: false, error: conflictDetails.map((d) => d.plain).join(" "), code: conflictDetails[0]!.code };
    }
    if (r.added.length > 0) commit(r.state);
    return { ok: true, view: summarize(state), summary: { added: r.added.length, unchanged: r.ignored.length, conflicts, conflictDetails } };
  };

  return {
    mode: state.cfg.mode,
    info,
    view: () => summarize(state),
    tryAllocate,
    allocateWith,
    verify,
    tamper,
    importXml,
    report: draftReport,
    chainFixtureText: () => {
      const f = currentFixture();
      return f ? `${JSON.stringify(f, null, 2)}\n` : null;
    },
    state: () => state,
    meta: () => meta,
    setMeta: (m) => {
      meta = { ...meta, ...m };
    },
    recordEvents(events) {
      if (readOnly) return { ok: false, plain: "This is a published report. Nothing can be added to it." };
      const before = state.events.size;
      try {
        const next = addEvents(state, events);
        commit(next);
        return { ok: true, added: next.events.size - before };
      } catch (e) {
        if (e instanceof LedgerInputError) return { ok: false, plain: inputPlain(e) };
        return { ok: false, plain: "That transfer couldn't be recorded." };
      }
    },
    async restoreSigned(allocations) {
      let added = 0;
      const refused: Array<{ allocation: SignedAllocation; plain: string }> = [];
      if (readOnly) return { added, refused: allocations.map((allocation) => ({ allocation, plain: "This is a published report. Nothing can be added to it." })) };
      for (const a of allocations) {
        const r = await addSignedAllocation(state, a);
        if (!r.ok) {
          refused.push({ allocation: a, plain: rejectPlain(r.code, rejectCtx(state, a.invoiceKey, `${CHAIN_ID}:${QUSDC}:${lc(a.txHash)}:${a.logIndex}`, a.amount, a.signer)) });
          continue;
        }
        if (!r.duplicate) {
          added += 1;
          commit(r.state);
        }
      }
      return { added, refused };
    },
    draftWith(held) {
      if (opts.fixedReport) return opts.fixedReport;
      const events = new Map(state.events);
      for (const e of held.events) {
        const k = eventKey(e.chainId, e.token, lc(e.txHash) as Hex32, e.logIndex);
        if (!events.has(k)) events.set(k, e);
      }
      const seen = new Set(state.signed.map((x) => lc(x.digest)));
      const signed = [...state.signed, ...held.signed.filter((x) => !seen.has(lc(x.digest)))];
      return toReport({ ...state, events, signed }, meta);
    },
    setVerifier(v) {
      if (readOnly) return { ok: false, plain: "This is a published report. It can't be changed." };
      if (state.signed.length > 0) return { ok: false, plain: "Signed allocations are bound to the current ReportAnchor address, so it can't change now." };
      if (!/^0x[0-9a-fA-F]{40}$/.test(v)) return { ok: false, plain: "That isn't a valid address. Use 0x followed by 40 hex characters." };
      commit({ ...state, cfg: { ...state.cfg, verifier: lc(v) } });
      return { ok: true };
    },
    setTrustedAnchor(t) {
      trusted = t;
    },
    withdraw(digest) {
      if (readOnly) return { ok: false, plain: "This is a published report. Nothing can be withdrawn from it." };
      const r = removeSignedAllocation(state, typeof digest === "string" ? (digest as Hex32) : ("0x" as Hex32));
      if (!r.removed) return { ok: false, plain: "That signed allocation isn't on this ledger (it may already have been withdrawn)." };
      commit(r.state);
      return { ok: true };
    },
    verifyOther,
  };
}

// -------------------------------------------------------------------------------------------------------------------
// tampering: each edit works on a deep COPY of the report; the ledger is never touched

const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const evKey = (r: Report, e: { txHash: string; logIndex: number }) => `${CHAIN_ID}:${lc(r.token)}:${lc(e.txHash)}:${e.logIndex}`;

export async function tamperedCopy(kind: TamperKind, original: Report): Promise<{ report: Report; what: string }> {
  const r = clone(original);
  const ins = r.batches.flatMap((b) => b.instructions);
  const first = r.events[0];
  switch (kind) {
    case "amount": {
      if (!first) return { report: r, what: "This ledger has no transfer to change." };
      const before = first.value;
      first.value = (BigInt(before) + (BigInt(before) / 10n > 0n ? BigInt(before) / 10n : 1n)).toString();
      return { report: r, what: `Changed the amount of transfer ${shortHex(first.txHash)} from ${formatQusdc(before)} to ${formatQusdc(first.value)}.` };
    }
    case "txHash": {
      if (!first) return { report: r, what: "This ledger has no transfer to change." };
      const before = first.txHash;
      first.txHash = keccakUtf8(`tampered/${before}`);
      return { report: r, what: `Pointed a transfer at a different transaction: ${shortHex(before)} became ${shortHex(first.txHash)}.` };
    }
    case "signer": {
      const a = r.allocations[0];
      if (!a) return { report: r, what: "There is no signed allocation to change." };
      const before = a.signer;
      a.signer = OTHER_SIGNER;
      return { report: r, what: `Swapped the signer on an allocation from ${shortHex(before)} to ${shortHex(OTHER_SIGNER)}, keeping the old signature.` };
    }
    case "extra-allocation": {
      if (!first) return { report: r, what: "This ledger has no transfer to allocate." };
      const taken = new Set(r.allocations.filter((x) => evKey(r, x) === evKey(r, first)).map((x) => lc(x.invoiceKey)));
      const cands = ins.filter((i) => lc(i.creditorWallet) === lc(first.to));
      const target = cands.find((i) => !taken.has(lc(i.invoiceKey)) && !r.references.some((x) => lc(x.invoiceKey) === lc(i.invoiceKey) && lc(x.txHash) === lc(first.txHash))) ?? cands[0] ?? ins[0];
      if (!target) return { report: r, what: "This ledger has no invoice to allocate to." };
      const message = allocationMessage({
        ledgerId: r.ledger.id, invoiceKey: target.invoiceKey, instructionHash: target.instructionHash, token: QUSDC,
        txHash: first.txHash, logIndex: first.logIndex, amount: BigInt(first.value),
      });
      const signature = await signAllocation(DEMO_ACCOUNT, r.verifier, message);
      r.allocations.push({
        invoiceKey: target.invoiceKey, instructionHash: target.instructionHash, txHash: first.txHash, logIndex: first.logIndex, amount: first.value,
        basis: "treasury-decision", signer: lc(DEMO_ACCOUNT.address) as Address, signature, digest: allocationDigest(r.verifier, message),
      });
      const authorized = r.ledger.signers.map(lc).includes(lc(DEMO_ACCOUNT.address));
      return {
        report: r,
        what: authorized
          ? `Added a correctly signed allocation of the full ${formatQusdc(first.value)} from transfer ${shortHex(first.txHash)} to ${target.endToEndId}.`
          : `Added an allocation of the full ${formatQusdc(first.value)} from transfer ${shortHex(first.txHash)} to ${target.endToEndId}, signed with the public demo key, which is not an authorized signer of this ledger.`,
      };
    }
    case "invoice-amount": {
      const i = ins[0];
      if (!i) return { report: r, what: "This ledger has no invoice to change." };
      const before = BigInt(i.amount);
      const cut = before / 5n > 0n ? before / 5n : 1n;
      i.amount = (before > 1n ? before - cut : 2n).toString();
      return { report: r, what: `Lowered ${i.endToEndId} from ${formatQusdc(before)} to ${formatQusdc(i.amount)} in the disclosed instruction.` };
    }
  }
}
