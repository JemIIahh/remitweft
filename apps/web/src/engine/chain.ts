/**
 * Chain access for the app: one port type for live reads and for fixtures, plus the in-memory fixture builder that
 * backs the local-fixture scenarios. Nothing here talks to a wallet.
 */
import { MIN_CONFIRMATIONS, decodeRefSuffix, type Address, type Hex32, type TransferEvent } from "@remitweft/core";
import {
  fixtureReader,
  normalizeReceipt,
  normalizeTx,
  syntheticFixture,
  syntheticTx,
  type ChainFixture,
  type ChainReader,
  type RawFetchResult,
} from "@remitweft/chain";

/** A ChainReader that can also hand back the raw receipt (needed to find which log is the QUSDC transfer, and to count confirmations). */
export interface ChainPort extends ChainReader {
  fetchRaw?(txHash: Hex32): Promise<RawFetchResult>;
}

export interface SimulatedAnchor {
  verifier: Address;
  ledgerId: Hex32;
  seq: number;
  hash: Hex32;
  /** each of these payers is SIMULATED as bound to `ledgerId` on the fixture ReportAnchor (the real contract makes a wallet bind itself) */
  payers?: readonly Address[];
}

/**
 * A synthetic chain holding exactly `events` (each as a direct QUSDC transfer, carrying its reference when the event has
 * one), deep enough to have plenty of confirmations. With `anchor`, the ReportAnchor at `verifier` also "holds" that hash:
 * SIMULATED, local-fixture mode only.
 */
export function fixtureFromEvents(events: readonly TransferEvent[], anchor?: SimulatedAnchor): ChainFixture {
  const head = events.reduce((m, e) => Math.max(m, e.blockNumber), 0) + 12;
  return syntheticFixture({
    headBlock: head,
    transactions: events.map((e) => {
      const uetr = e.refSuffix ? decodeRefSuffix(e.refSuffix) : null;
      return syntheticTx({
        txHash: e.txHash,
        from: e.from,
        to: e.to,
        value: BigInt(e.value),
        blockNumber: e.blockNumber,
        blockHash: e.blockHash,
        logIndex: e.logIndex,
        ...(uetr ? { uetr } : {}),
        label: "local fixture transfer",
      });
    }),
    ...(anchor
      ? {
          // the simulated registry the judge-path ledgers use is this fixture's trust root; a report never names its own
          trustedAnchor: anchor.verifier,
          anchors: [{ verifier: anchor.verifier, ledgerId: anchor.ledgerId, hashes: { [String(anchor.seq)]: anchor.hash }, latestSeq: anchor.seq }],
          ...(anchor.payers && anchor.payers.length > 0 ? { payerBindings: anchor.payers.map((payer) => ({ verifier: anchor.verifier, payer, ledgerId: anchor.ledgerId })) } : {}),
        }
      : {}),
  });
}

/** fixtureReader + fetchRaw, so fixture-backed code paths behave like the live reader. */
export function fixturePort(fixture: ChainFixture, opts: { minConfirmations?: number } = {}): ChainPort {
  const base = fixtureReader(fixture, opts);
  const byHash = new Map(fixture.transactions.map((t) => [t.txHash.toLowerCase(), t]));
  return {
    ...base,
    async fetchRaw(txHash: Hex32): Promise<RawFetchResult> {
      const rec = byHash.get(txHash.toLowerCase());
      if (!rec) return { ok: false, code: "tx_not_found", detail: `no recorded receipt for ${txHash}` };
      return { ok: true, receipt: normalizeReceipt(rec.receipt), tx: normalizeTx(rec.tx), head: fixture.headBlock, sources: 1 };
    },
  };
}

/** Wraps a reader so the UI can show "re-reading transfer 2 of 4". Changes nothing about the answers. */
export function observed(reader: ChainReader, onTransferRead: (n: number) => void): ChainReader {
  let n = 0;
  return {
    chainId: () => reader.chainId(),
    headBlock: () => reader.headBlock(),
    kind: reader.kind,
    trustedAnchor: reader.trustedAnchor,
    readAnchor: (v, l, s) => reader.readAnchor(v, l, s),
    readLatestSeq: (v, l) => reader.readLatestSeq(v, l),
    readPayerLedger: (v, p) => reader.readPayerLedger(v, p),
    async readTransferEvent(txHash, logIndex) {
      try {
        return await reader.readTransferEvent(txHash, logIndex);
      } finally {
        onTransferRead(++n);
      }
    },
  };
}

export const confirmationsOf = (blockNumber: number, head: number): number => head - blockNumber + 1;
export { MIN_CONFIRMATIONS };
