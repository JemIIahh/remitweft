/**
 * In-memory MOCK of the engine behind `EngineApi`. Reproduces SPEC §9 S1–S6 with the real rules
 * (event cap, invoice cap, duplicate pair, signature recovery, anchored hash) so the UI behaves like the
 * real thing. Replaced by `real.ts` when the lead wires packages/core + chain reader + verifier.
 */
import {
  CHAIN_ID,
  allocationDigest,
  allocationMessage,
  keccakUtf8,
  reportHash,
  type Hex32,
  type Report,
  type SignedAllocation,
  type TransferEvent,
} from "@remitweft/core";
import { shortHex } from "../lib/format";
import { DEMO_SIGNER_ADDRESS, demoSigner, plainWalletError, type AllocationSigner } from "../wallet/signer";
import type { AllocateResult, EngineApi, ImportResult, ScenarioId, ScenarioMeta, Session, SessionInfo, TamperKind, VerifyReport } from "./api";
import { OTHER_SIGNER, mkBatch, s1State, s4State } from "./fixtures";
import { parsePain001 } from "./mock-import";
import { buildReport, keyOf, precheck, summarize, verifyReport, type MockState } from "./mock-rules";
import { SAMPLE_PAIN001 } from "./sample-pain001";
import { formatQusdc } from "../lib/format";

const SCENARIOS: ScenarioMeta[] = [
  { id: "S1", title: "Two invoices, one payment", start: "INV-A and INV-B, 50.00 QUSDC each, and one plain 50.00 transfer to the same supplier." },
  { id: "S2", title: "Try to count it twice", start: "Same as S1. The UI tries to assign the full amount to both invoices." },
  { id: "S3", title: "Sign one allocation", start: "Same as S1. A treasury signer assigns the transfer to INV-A." },
  { id: "S4", title: "Two partial payments", start: "INV-P is paid by two 25.00 transfers that each carry its reference. INV-Q is untouched." },
  { id: "S5", title: "Replay a signature", start: "S1 with INV-A already signed. Signing the same pair again, or with another amount." },
  { id: "S6", title: "Tamper with the report", start: "S1 with INV-A already signed, ready to be modified and verified." },
];

const clone = <T,>(v: T): T => structuredClone(v);

async function signAllocationFor(state: MockState, signer: AllocationSigner, invoiceKey: Hex32, ev: TransferEvent, amount: bigint): Promise<SignedAllocation> {
  const inst = state.batches.flatMap((b) => b.instructions).find((i) => i.invoiceKey === invoiceKey)!;
  const message = allocationMessage({
    ledgerId: state.ledger.id,
    invoiceKey,
    instructionHash: inst.instructionHash,
    token: state.token,
    txHash: ev.txHash,
    logIndex: ev.logIndex,
    amount,
  });
  const { signer: who, signature } = await signer.signAllocation({ verifier: state.verifier, message });
  return {
    invoiceKey,
    instructionHash: inst.instructionHash,
    txHash: ev.txHash,
    logIndex: ev.logIndex,
    amount: amount.toString(),
    basis: "treasury-decision",
    signer: who,
    signature,
    digest: allocationDigest(state.verifier, message),
  };
}

export function createSession(initial: MockState): Session {
  let state = initial;
  /** what the "chain" holds: never mutated by the UI */
  const truth: TransferEvent[] = clone(initial.events);

  const anchoredHash = () => reportHash(buildReport(state));

  const info = (): SessionInfo => ({
    mode: state.mode,
    chainId: CHAIN_ID,
    token: state.token,
    verifier: state.verifier,
    ledgerId: state.ledger.id,
    owner: state.ledger.owner,
    payers: state.ledger.payers,
    authorizedSigners: state.ledger.signers,
    sources: [...new Set(state.batches.map((b) => b.source))],
    seq: state.seq,
    reportHash: anchoredHash(),
  });

  const preview = (invoiceKey: Hex32, eventKey: string, amount: bigint) => {
    const ev = state.events.find((e) => keyOf(e) === eventKey)!;
    const fake: SignedAllocation = {
      invoiceKey,
      instructionHash: "0x" + "00".repeat(32) as Hex32,
      txHash: ev.txHash,
      logIndex: ev.logIndex,
      amount: amount.toString(),
      basis: "treasury-decision",
      signer: DEMO_SIGNER_ADDRESS,
      signature: "0x",
      digest: "0x" + "00".repeat(32) as Hex32,
    };
    return summarize({ ...state, signed: [...state.signed, fake] });
  };

  const tryAllocate: Session["tryAllocate"] = async (invoiceKey, eventKey, amount) => {
    const c = precheck(state, invoiceKey, eventKey, amount);
    if (!c.ok) return c;
    if (c.duplicate) {
      return { ok: true, view: summarize(state), note: "duplicate_ignored", plain: "Already recorded for this pair and amount. Signing it again changes nothing." };
    }
    return { ok: true, view: preview(invoiceKey, eventKey, c.amount) };
  };

  const allocateWith: Session["allocateWith"] = async (signer, invoiceKey, eventKey, amount): Promise<AllocateResult> => {
    const c = precheck(state, invoiceKey, eventKey, amount);
    if (!c.ok) return c;
    if (c.duplicate) return { ok: true, view: summarize(state), note: "duplicate_ignored", plain: "An identical signed allocation is already recorded. Nothing changed." };
    const ev = state.events.find((e) => keyOf(e) === eventKey)!;
    let alloc: SignedAllocation;
    try {
      alloc = await signAllocationFor(state, signer, invoiceKey, ev, c.amount);
    } catch (e) {
      return { ok: false, code: "wallet_error", plain: plainWalletError(e) };
    }
    if (!state.ledger.signers.map((s) => s.toLowerCase()).includes(alloc.signer.toLowerCase())) {
      return {
        ok: false,
        code: "unauthorized_signer",
        plain: `${shortHex(alloc.signer)} isn't an authorized signer for this ledger, so the verifier would reject it. ${state.mode === "local-fixture" ? "Use the demo signer." : "Sign with a treasury signer."}`,
      };
    }
    state = { ...state, signed: [...state.signed, alloc] };
    return { ok: true, view: summarize(state) };
  };

  const verify: Session["verify"] = () => verifyReport(buildReport(state), { truth, anchoredHash: anchoredHash() });

  const tamper: Session["tamper"] = async (kind: TamperKind): Promise<VerifyReport> => {
    const r: Report = clone(buildReport(state));
    const ins = r.batches.flatMap((b) => b.instructions);
    let what = "";
    switch (kind) {
      case "amount": {
        const e = r.events[0]!;
        const before = e.value;
        e.value = (BigInt(before) + 5_000_000n).toString();
        what = `Changed the amount of transfer ${shortHex(e.txHash)} from ${formatQusdc(before)} to ${formatQusdc(e.value)}.`;
        break;
      }
      case "txHash": {
        const e = r.events[0]!;
        const before = e.txHash;
        e.txHash = keccakUtf8(`tampered/${before}`);
        what = `Pointed a transfer at a different transaction: ${shortHex(before)} became ${shortHex(e.txHash)}.`;
        break;
      }
      case "signer": {
        let a = r.allocations[0];
        if (!a) {
          // nothing signed yet: sign one for the copy so there is a signature to tamper with
          const inv = ins[0]!;
          const ev = r.events.find((e) => state.ledger.payers.includes(e.from) && e.to === inv.creditorWallet) ?? r.events[0]!;
          a = await signAllocationFor(state, demoSigner(), inv.invoiceKey, ev, BigInt(ev.value) < BigInt(inv.amount) ? BigInt(ev.value) : BigInt(inv.amount));
          r.allocations.push(a);
        }
        const before = a.signer;
        a.signer = OTHER_SIGNER;
        what = `Swapped the signer on an allocation from ${shortHex(before)} to ${shortHex(OTHER_SIGNER)}, keeping the old signature.`;
        break;
      }
      case "extra-allocation": {
        const ev = r.events[0]!;
        const taken = new Set(r.allocations.filter((x) => keyOf({ token: r.token, txHash: x.txHash, logIndex: x.logIndex }) === keyOf(ev)).map((x) => x.invoiceKey));
        const cands = ins.filter((i) => i.creditorWallet === ev.to);
        const target = cands.find((i) => !taken.has(i.invoiceKey) && !r.references.some((x) => x.invoiceKey === i.invoiceKey && x.txHash === ev.txHash)) ?? cands[0] ?? ins[0]!;
        const added = await signAllocationFor(state, demoSigner(), target.invoiceKey, ev, BigInt(ev.value));
        r.allocations.push(added);
        what = `Added a correctly signed allocation of the full ${formatQusdc(ev.value)} from transfer ${shortHex(ev.txHash)} to ${target.endToEndId}.`;
        break;
      }
      case "invoice-amount": {
        const i = r.batches[0]!.instructions[0]!;
        const before = i.amount;
        i.amount = (BigInt(before) - 10_000_000n).toString();
        what = `Lowered ${i.endToEndId} from ${formatQusdc(before)} to ${formatQusdc(i.amount)} in the disclosed instruction.`;
        break;
      }
    }
    return verifyReport(r, { truth, anchoredHash: anchoredHash() }, { kind, what });
  };

  const importXml: Session["importXml"] = async (xml): Promise<ImportResult> => {
    const parsed = parsePain001(xml, state.ledger.id, state.ledger.payers[0]!);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    const existing = new Map(state.batches.flatMap((b) => b.instructions).map((i) => [i.invoiceKey, i]));
    const fresh = [];
    const conflicts: string[] = [];
    let unchanged = 0;
    for (const i of parsed.instructions) {
      const have = existing.get(i.invoiceKey);
      if (!have) fresh.push(i);
      else if (have.instructionHash === i.instructionHash) unchanged += 1;
      else conflicts.push(i.endToEndId);
    }
    if (conflicts.length > 0) {
      return {
        ok: false,
        error: `${conflicts.join(", ")} ${conflicts.length === 1 ? "is" : "are"} already on this ledger with different content (instruction_conflict). Nothing was imported. Change the ids to import a corrected invoice.`,
      };
    }
    if (fresh.length > 0) {
      state = { ...state, batches: [...state.batches, mkBatch(xml === SAMPLE_PAIN001 ? "sample" : "uploaded", fresh)] };
    }
    return { ok: true, view: summarize(state), summary: { added: fresh.length, unchanged, conflicts } };
  };

  return {
    mode: state.mode,
    info,
    view: () => summarize(state),
    tryAllocate,
    allocateWith,
    verify,
    tamper,
    importXml,
    report: () => buildReport(state),
  };
}

async function seedSigned(state: MockState): Promise<MockState> {
  const inv = state.batches[0]!.instructions[0]!;
  const ev = state.events[0]!;
  const a = await signAllocationFor(state, demoSigner(), inv.invoiceKey, ev, BigInt(inv.amount));
  return { ...state, signed: [a] };
}

export const mockEngine: EngineApi = {
  scenarios: () => SCENARIOS,
  async open(id: ScenarioId) {
    switch (id) {
      case "S4":
        return createSession(s4State());
      case "S5":
      case "S6":
        return createSession(await seedSigned(s1State()));
      default:
        return createSession(s1State());
    }
  },
};

