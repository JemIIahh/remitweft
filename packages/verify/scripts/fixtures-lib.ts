/**
 * Builds the LOCAL fixtures (fixtures/local/<name>.report.json + <name>.chain.json) from the core testkit scenarios and the
 * chain package's synthetic builders. Everything is deterministic (fixed keys, nonces, timestamps, hashes; RFC 6979 signatures),
 * so a rebuild is byte-identical and a test can compare the committed files against a fresh build.
 *
 * ALL OF THIS IS TEST MATERIAL: public test keys, synthetic chain data, a made-up ReportAnchor address. Never mainnet.
 */
import { keccak256, toBytes } from "viem";
import {
  addEvents, decodeRefSuffix, importBatch, ledgerIdOf, reportHash, toReport,
  type Address, type Hex16, type Hex32, type Instruction, type LedgerState, type Report, type TransferEvent,
} from "@remitweft/core";
import { OTHER_SALT, OTHER_VERIFIER, TEST_META, TEST_VERIFIER, freshLedger, makeBatch, makeEvent, makeReferencedEvent, mustSign, scenario, signFor, tamper, usdc } from "@remitweft/core/testkit";
import { syntheticFixture, syntheticTx, type ChainFixture, type FixtureAnchor, type FixturePayerBinding } from "@remitweft/chain";

export interface FixtureFile {
  report: Report;
  chain: ChainFixture;
}

const meta = (name: string, over: { seq?: number; prevReportHash?: Hex32 | null } = {}) => ({
  ...TEST_META,
  seq: over.seq ?? 1,
  prevReportHash: over.prevReportHash ?? null,
  nonce: keccak256(toBytes(`remitweft-fixture/nonce/${name}`)) as Hex32,
});

/** What an honest treasury has on chain: every wallet in `report.ledger.payers` called bindPayer(report.ledger.id) on the report's own registry. */
export const bindingsOf = (report: Report): FixturePayerBinding[] =>
  report.ledger.payers.map((payer) => ({ verifier: report.verifier, payer, ledgerId: report.ledger.id }));

/**
 * A synthetic chain that serves exactly `events` (each as a direct QUSDC transfer, with its RWFT suffix if it had one), the
 * given anchors and the given payer bindings. Every chain file names the simulated registry it trusts (`trustedAnchor`, the
 * testkit's TEST_VERIFIER): the verifier believes THAT address, never the one a report names, so a report on any other
 * registry (the `wrong-verifier` fixture) is invalid with nothing but `--fixture`.
 */
export function chainOf(events: TransferEvent[], anchors: FixtureAnchor[], payerBindings: FixturePayerBinding[] = []): ChainFixture & { trustedAnchor: Address } {
  const head = Math.max(...events.map((e) => e.blockNumber), 5_000_000) + 10;
  const fixture = syntheticFixture({
    headBlock: head,
    anchors,
    payerBindings,
    transactions: events.map((e) =>
      syntheticTx({
        txHash: e.txHash, from: e.from, to: e.to, value: BigInt(e.value), blockNumber: e.blockNumber, blockHash: e.blockHash, logIndex: e.logIndex,
        ...(e.refSuffix ? { uetr: decodeRefSuffix(e.refSuffix) as Hex32 } : {}),
        label: `synthetic local fixture transfer (${e.txHash.slice(0, 10)})`,
      }),
    ),
  });
  return { ...fixture, trustedAnchor: TEST_VERIFIER };
}

export const anchorOf = (report: Report, hashes: Record<string, Hex32>, latestSeq: number): FixtureAnchor => ({
  verifier: report.verifier, ledgerId: report.ledger.id, hashes, latestSeq,
});

const eventsOf = (r: Report) => r.events;

export interface BuiltFixtures {
  /** name -> report + chain, in a stable order */
  fixtures: Record<string, FixtureFile>;
  /** a valid, anchored S6-based report (3 invoices, 3 events + 1 spare, 2 signatures, 1 reference) used by the mutation sweep */
  s6Base: FixtureFile;
}

export async function buildFixtureData(): Promise<BuiltFixtures> {
  const fixtures: Record<string, FixtureFile> = {};
  const anchoredOwn = (name: string, state: LedgerState): FixtureFile => {
    const report = toReport(state, meta(name));
    return { report, chain: chainOf(eventsOf(report), [anchorOf(report, { "1": reportHash(report) }, 1)], bindingsOf(report)) };
  };

  // ---- valid -----------------------------------------------------------------------------------------------
  fixtures["s1-ambiguous"] = anchoredOwn("s1-ambiguous", (await scenario.S1()).state);
  fixtures["s3-signed"] = anchoredOwn("s3-signed", (await scenario.S3()).state);
  fixtures["s4-partial-referenced"] = anchoredOwn("s4-partial-referenced", (await scenario.S4()).state);

  {
    // seq 1 is anchored, and a genuine seq 2 (same ledger, linked by prevReportHash) was anchored after it
    const s3 = await scenario.S3();
    const r1 = toReport(s3.state, meta("superseded"));
    const r2 = toReport(s3.state, meta("superseded-next", { seq: 2, prevReportHash: reportHash(r1) }));
    fixtures["superseded"] = { report: r1, chain: chainOf(eventsOf(r1), [anchorOf(r1, { "1": reportHash(r1), "2": reportHash(r2) }, 2)], bindingsOf(r1)) };
  }

  // ---- invalid: the report breaks a rule, and the owner anchored exactly this report ------------------------
  {
    const s2 = await scenario.S2();
    const r = tamper.addAllocation(toReport(s2.state, meta("s2-double-allocation")), s2.allocations.toB!);
    fixtures["s2-double-allocation"] = { report: r, chain: chainOf(eventsOf(r), [anchorOf(r, { "1": reportHash(r) }, 1)], bindingsOf(r)) };
  }

  // ---- invalid: a valid, anchored report was edited afterwards -----------------------------------------------
  const s6 = await scenario.S6();
  const base = toReport(s6.state, meta("s6"));
  const baseChain = chainOf(eventsOf(base), [anchorOf(base, { "1": reportHash(base) }, 1)], bindingsOf(base));
  const idxOf = (r: Report, invoiceKey: Hex32) => r.allocations.findIndex((a) => a.invoiceKey === invoiceKey);
  const bIdx = idxOf(base, s6.B.invoiceKey);
  fixtures["s6-tampered-amount"] = { report: tamper.allocationAmount(base, bIdx, usdc(50)), chain: baseChain };
  fixtures["s6-tampered-txhash"] = {
    report: tamper.allocationTxHash(base, bIdx, keccak256(toBytes("remitweft-fixture/not-a-real-tx"))),
    chain: baseChain,
  };
  fixtures["s6-tampered-signer"] = { report: tamper.allocationSigner(base, bIdx), chain: baseChain };
  fixtures["s6-invoice-amount"] = { report: tamper.instructionAmount(base, s6.B.invoiceKey, usdc(30)), chain: baseChain };

  // a spare, unallocated 20 transfer lets us add a perfectly valid signed allocation AFTER anchoring: consistent in every
  // way except that it is not the report the owner anchored
  const E4 = makeEvent({ id: "S6-E4", value: usdc(20), blockNumber: 5_000_004 });
  const s6x = addEvents(s6.state, [E4]);
  const s6xBase = toReport(s6x, meta("s6-extra-allocation"));
  const s6xChain = chainOf(eventsOf(s6xBase), [anchorOf(s6xBase, { "1": reportHash(s6xBase) }, 1)], bindingsOf(s6xBase));
  const extra = await signFor(s6x, s6.B.invoiceKey, E4, usdc(20));
  await mustSign(s6x, extra); // the engine itself accepts it: only the anchor can tell
  fixtures["s6-extra-allocation"] = { report: tamper.addAllocation(s6xBase, extra), chain: s6xChain };

  // ---- invalid: the anchor is missing, or the transfer is not on chain ----------------------------------------
  {
    const r = toReport((await scenario.S3()).state, meta("not-anchored"));
    fixtures["not-anchored"] = { report: r, chain: chainOf(eventsOf(r), [anchorOf(r, {}, 0)], bindingsOf(r)) };
  }
  {
    const r = toReport((await scenario.S3()).state, meta("event-not-on-chain"));
    fixtures["event-not-on-chain"] = { report: r, chain: { ...chainOf([], [anchorOf(r, { "1": reportHash(r) }, 1)], bindingsOf(r)) } };
  }

  // ---- invalid: a signed allocation takes money a chain reference is entitled to (references win) -------------------
  // INV-REF's payment carries its UETR, so that transfer belongs to INV-REF by a reference anyone can verify. The report also
  // discloses a signature that sends the SAME transfer to INV-SIGNED: the owner anchored it as disclosed, the transfer is real
  // and the signature is genuine, but the signature is displaced by the reference until it is withdrawn.
  {
    const base = freshLedger();
    const batch = makeBatch(base.cfg.ledger.id, "MSG-D", [{ endToEndId: "INV-REF", amount: usdc(50) }, { endToEndId: "INV-SIGNED", amount: usdc(50) }]);
    const [ref, signedTo] = batch.instructions as [Instruction, Instruction];
    const E = makeReferencedEvent({ id: "D-carries-INV-REF", value: usdc(50), instruction: ref });
    const state = addEvents(importBatch(base, batch).state, [E]);
    const sig = await signFor(state, signedTo.invoiceKey, E, usdc(50));
    const r: Report = { ...toReport(state, meta("displaced-signature")), allocations: [sig] };
    fixtures["displaced-signature"] = { report: r, chain: chainOf(eventsOf(r), [anchorOf(r, { "1": reportHash(r) }, 1)], bindingsOf(r)) };
  }

  // ---- invalid: two different invoices share one UETR, so a payment's reference would be ambiguous -------------------
  {
    const empty = freshLedger();
    const specs = [{ endToEndId: "INV-A", amount: usdc(50) }, { endToEndId: "INV-B", amount: usdc(50) }];
    const clean = toReport(addEvents(importBatch(empty, makeBatch(empty.cfg.ledger.id, "MSG-U", specs)).state, [makeEvent({ id: "U1-plain-50", value: usdc(50) })]), meta("duplicate-uetr"));
    // the same two invoices, but both carry one UETR (the engine refuses to import this, so the report is assembled directly)
    const shared = ("0x" + "ab".repeat(16)) as Hex16;
    const order = (clean.batches[0] as { instructions: { endToEndId: string }[] }).instructions.map((i) => i.endToEndId);
    const dup = makeBatch(empty.cfg.ledger.id, "MSG-U", order.map((endToEndId) => ({ endToEndId, amount: usdc(50), uetr: shared })));
    const r: Report = { ...clean, batches: [dup] };
    fixtures["duplicate-uetr"] = { report: r, chain: chainOf(eventsOf(r), [anchorOf(r, { "1": reportHash(r) }, 1)], bindingsOf(r)) };
  }

  // ---- invalid: a wallet the ledger lists as a payer never bound itself to THIS ledger ------------------------
  {
    const r = toReport((await scenario.S3()).state, meta("payer-not-bound"));
    // the payer bound itself to ANOTHER ledger of the same owner (another salt); a wallet belongs to exactly one ledger
    const elsewhere = ledgerIdOf(r.ledger.owner, OTHER_SALT);
    fixtures["payer-not-bound"] = {
      report: r,
      chain: chainOf(eventsOf(r), [anchorOf(r, { "1": reportHash(r) }, 1)], r.ledger.payers.map((payer) => ({ verifier: r.verifier, payer, ledgerId: elsewhere }))),
    };
  }

  // ---- valid, with a note: the paying wallet is a contract ----------------------------------------------------------
  // The binding is real, so the payers check passes. But a binding is written by whoever calls bindPayer, and a contract
  // that relays arbitrary calls can be bound by anyone: the verifier says what a contract payer's binding is worth.
  {
    const r = toReport((await scenario.S3()).state, meta("contract-payer"));
    fixtures["contract-payer"] = {
      report: r,
      chain: chainOf(eventsOf(r), [anchorOf(r, { "1": reportHash(r) }, 1)], bindingsOf(r).map((b) => ({ ...b, payerHasCode: true }))),
    };
  }

  // ---- invalid: a perfectly self-consistent report on a registry that is not the trusted one ----------------------
  // Everything the report cites is real or well-formed, signed for ITS OWN registry, anchored there, and every payer is bound
  // there: the only thing wrong is that the registry is OTHER_VERIFIER, not the one the verifier is told to trust (TEST_VERIFIER).
  {
    const empty = freshLedger({ verifier: OTHER_VERIFIER });
    const batch = makeBatch(empty.cfg.ledger.id, "MSG-S", [{ endToEndId: "INV-A", amount: usdc(50) }, { endToEndId: "INV-B", amount: usdc(50) }]);
    const E1 = makeEvent({ id: "S1-plain-50", value: usdc(50) });
    let state = addEvents(importBatch(empty, batch).state, [E1]);
    const toA = await signFor(state, (batch.instructions[0] as { invoiceKey: Hex32 }).invoiceKey, E1, usdc(50));
    state = await mustSign(state, toA);
    const r = toReport(state, meta("wrong-verifier"));
    fixtures["wrong-verifier"] = { report: r, chain: chainOf(eventsOf(r), [anchorOf(r, { "1": reportHash(r) }, 1)], bindingsOf(r)) };
  }

  return { fixtures, s6Base: { report: s6xBase, chain: s6xChain } };
}

const json = (x: unknown) => JSON.stringify(x, null, 2) + "\n";

/** file name -> exact file text */
export async function buildFixtureFiles(): Promise<Record<string, string>> {
  const { fixtures } = await buildFixtureData();
  const files: Record<string, string> = {};
  for (const [name, f] of Object.entries(fixtures)) {
    files[`${name}.report.json`] = json(f.report);
    files[`${name}.chain.json`] = json(f.chain);
  }
  return files;
}

export { TEST_VERIFIER };
