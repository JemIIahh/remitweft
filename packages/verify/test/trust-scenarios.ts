/**
 * The registry-pin and payer-binding scenarios (REVIEW R1, R2, R3) as ONE function that takes a `verifyReport` and returns
 * everything it got wrong. The real module must return []; the mutation test (trust-mutation.test.ts) builds copies of
 * src/verify.ts with the pin or the binding check broken and requires each to return something.
 */
import { reportHash, type Address, type Hex32, type Report } from "@remitweft/core";
import { OTHER_VERIFIER, TEST_VERIFIER } from "@remitweft/core/testkit";
import type { VerifyOptions, VerifyResult } from "../src/index.js";
import { anchorRead, fakeReader, loadChain, loadReport, payerRead } from "./helpers.js";
import { mainnetSmokeReport, realEvent } from "./mainnet-report.js";

type VerifyFn = (input: unknown, opts: VerifyOptions) => Promise<VerifyResult>;

const status = (r: VerifyResult, id: string): string => r.checks.find((c) => c.id === id)?.status ?? "(absent)";
const codes = (r: VerifyResult, id: string): string[] => r.checks.find((c) => c.id === id)?.codes ?? [];
/** the details of one check as text ("" when the check has none: a mutant that skips it must produce a problem, not a crash) */
const detailsText = (r: VerifyResult, id: string): string => JSON.stringify(r.checks.find((c) => c.id === id)?.details) ?? "";
/** the same report with one more paying wallet; `ledger.payers` must stay sorted and free of duplicates (the engine refuses a report that is not) */
const withExtraPayer = (report: Report): Report => ({
  ...report,
  ledger: { ...report.ledger, payers: [...report.ledger.payers, "0x00000000000000000000000000000000000000cc" as Address].sort() },
});
const ledgerPlain = (r: VerifyResult): string => r.checks.find((c) => c.id === "ledger")?.plain ?? "";
/** the name of what `f` throws ("" when it does not throw) */
const thrownName = async (f: () => Promise<unknown>): Promise<string> => {
  try {
    await f();
    return "";
  } catch (e) {
    return e instanceof Error ? e.name : String(e);
  }
};
const registryReads = (calls: string[]): string[] => calls.filter((c) => c.startsWith("anchor:") || c.startsWith("payer:") || c === "latestSeq");

/** a scripted LIVE reader that answers for the (made-up-verifier) mainnet smoke report: transfer real, payer bound, report anchored */
export function mainnetReader(report: Report, over: Parameters<typeof fakeReader>[1] = {}) {
  return fakeReader(loadChain("s3-signed"), {
    kind: "live",
    readTransferEvent: async () => ({ ok: true, event: realEvent(), callKind: "direct-transfer", confirmations: 10, sources: 2 }),
    readPayerLedger: async () => payerRead({ ledgerId: report.ledger.id, sources: 2 }),
    readAnchor: async () => anchorRead({ hash: reportHash(report) as Hex32, latestSeq: 1, sources: 2 }),
    ...over,
  });
}

export async function trustProblems(verifyReport: VerifyFn): Promise<string[]> {
  const problems: string[] = [];
  const expect = (cond: boolean, what: string) => {
    if (!cond) problems.push(what);
  };

  // ---- R1: a forged registry (self-consistent on ITS OWN address) ---------------------------------------------------------
  {
    const report = loadReport("wrong-verifier");
    // the chain file names the simulated registry it trusts (TEST_VERIFIER): that alone rejects the report, no flag needed
    const reader = fakeReader(loadChain("wrong-verifier"));
    const r = await verifyReport(report, { reader });
    expect(r.verdict === "invalid", `forged registry: verdict is ${r.verdict}, expected invalid`);
    expect(status(r, "ledger") === "fail" && codes(r, "ledger").join() === "wrong_verifier", "forged registry: the ledger check must fail with wrong_verifier");
    expect(registryReads(reader.calls).length === 0, `forged registry: the registry was read (${registryReads(reader.calls).join(", ")}) although it is not the trusted one`);
    expect(!reader.registries.includes(OTHER_VERIFIER), "forged registry: something was read from the report's own, untrusted address");
    expect(status(r, "payers") === "skip" && status(r, "anchor") === "skip", "forged registry: payers and anchor must be skipped, not passed");
    expect(r.view === null, "forged registry: no invoice statuses may be shown");
    expect(r.trust.basis === "fixture-declared" && r.trust.anchor === TEST_VERIFIER, "forged registry: the result must say the chain file's registry was trusted");
    // an explicit pin gives the same answer
    const pinned = await verifyReport(report, { reader: fakeReader(loadChain("wrong-verifier")), trustedAnchor: TEST_VERIFIER });
    expect(pinned.verdict === "invalid" && codes(pinned, "ledger").join() === "wrong_verifier", "forged registry with an explicit pin: must be invalid/wrong_verifier");
    // the same report is valid when the chain file (or the person) trusts ITS registry: the trust root is the only thing that rejects it
    const trusting = await verifyReport(report, { reader: fakeReader(loadChain("wrong-verifier"), { trustedAnchor: OTHER_VERIFIER }) });
    expect(trusting.verdict === "valid", `forged registry, chain file trusting that registry: expected valid, got ${trusting.verdict}`);
    const told = await verifyReport(report, { reader: fakeReader(loadChain("wrong-verifier"), { trustedAnchor: null }), trustedAnchor: OTHER_VERIFIER });
    expect(told.verdict === "valid" && told.trust.basis === "supplied", `forged registry, --anchor naming that registry: expected valid/supplied, got ${told.verdict}/${told.trust.basis}`);
    expect(told.trust.simulated === true && told.trust.pinned === false, "a recorded-file pass against a supplied registry must say simulated and not pinned");
  }

  // ---- a recorded chain file that names no trusted registry: nothing is believed ---------------------------------------------
  {
    for (const [label, name] of [["its own", "s3-signed"], ["a forged", "wrong-verifier"]] as const) {
      const reader = fakeReader(loadChain(name), { trustedAnchor: null });
      const r = await verifyReport(loadReport(name), { reader });
      expect(r.verdict === "undetermined", `chain file without a trusted registry (${label} report): verdict ${r.verdict}, expected undetermined`);
      expect(status(r, "ledger") === "unknown" && codes(r, "ledger").join() === "no_trusted_anchor", `chain file without a trusted registry (${label} report): ledger must be unknown/no_trusted_anchor`);
      expect(registryReads(reader.calls).length === 0, `chain file without a trusted registry (${label} report): the registry was read`);
      expect(r.trust.basis === "none" && r.trust.anchor === null, `chain file without a trusted registry (${label} report): trust must say none`);
    }
    // a passed-in address that is unusable is never replaced by the chain file's: unknown, nothing read
    const reader = fakeReader(loadChain("s3-signed"));
    const bad = await verifyReport(loadReport("s3-signed"), { reader, trustedAnchor: "0x1234" as Address });
    expect(bad.verdict === "undetermined" && codes(bad, "ledger").join() === "no_trusted_anchor", `a malformed trusted anchor next to a chain-file one: verdict ${bad.verdict}, ledger ${codes(bad, "ledger").join()}`);
    expect(registryReads(reader.calls).length === 0 && bad.trust.anchor === null, "a malformed trusted anchor next to a chain-file one: nothing may be read or trusted");
    // N2.4: an explicit address does NOT override the chain file's: two registries named for one recorded run must be the same one
    const over = fakeReader(loadChain("s3-signed"));
    const o = await verifyReport(loadReport("s3-signed"), { reader: over, trustedAnchor: OTHER_VERIFIER });
    expect(o.verdict === "undetermined" && status(o, "ledger") === "unknown" && codes(o, "ledger").join() === "trust_conflict", `a --anchor that disagrees with the chain file's registry: verdict ${o.verdict}, ledger ${codes(o, "ledger").join()}; expected undetermined/trust_conflict`);
    expect(o.trust.anchor === null && o.trust.basis === "none" && o.trust.pinned === false, "a trust conflict must leave no registry trusted");
    expect(registryReads(over.calls).length === 0, "a trust conflict: nothing may be read from either registry");
    expect(o.checks.filter((c) => c.status === "fail").length === 0, "a trust conflict must not produce a definite failure (it is a refusal to choose, not a finding)");
    // the same address in both places is fine, and the run is still simulated
    const agree = await verifyReport(loadReport("s3-signed"), { reader: fakeReader(loadChain("s3-signed")), trustedAnchor: TEST_VERIFIER });
    expect(agree.verdict === "valid" && agree.trust.anchor === TEST_VERIFIER && agree.trust.simulated === true && agree.trust.pinned === false, "an --anchor equal to the chain file's registry: valid, simulated, not pinned");
    // case does not matter for agreement
    const mixed = await verifyReport(loadReport("s3-signed"), { reader: fakeReader(loadChain("s3-signed")), trustedAnchor: TEST_VERIFIER.toUpperCase().replace("0X", "0x") as Address });
    expect(mixed.verdict === "valid", `agreement is case-insensitive: verdict ${mixed.verdict}`);
    // an explicit address is used on its own when the chain file names none
    const alone = await verifyReport(loadReport("s3-signed"), { reader: fakeReader(loadChain("s3-signed"), { trustedAnchor: null }), trustedAnchor: OTHER_VERIFIER });
    expect(alone.verdict === "invalid" && codes(alone, "ledger").join() === "wrong_verifier" && alone.trust.anchor === OTHER_VERIFIER && alone.trust.basis === "supplied", "an explicit trusted anchor with a chain file that names none is used as given");
  }

  // ---- the pin compares case-insensitively and reads only the trusted address ---------------------------------------------
  {
    const reader = fakeReader(loadChain("s3-signed"));
    const upper = ("0x" + TEST_VERIFIER.slice(2).toUpperCase()) as Address;
    const r = await verifyReport(loadReport("s3-signed"), { reader, trustedAnchor: upper, trustSource: "configured" });
    expect(r.verdict === "valid", `pin in another letter case: verdict ${r.verdict}`);
    expect(reader.registries.length > 0 && reader.registries.every((a) => a === TEST_VERIFIER), "pin: every registry read must go to the trusted address");
    expect(r.trust.basis === "supplied" && r.trust.source === "configured" && r.trust.anchor === TEST_VERIFIER, "pin: the result must say which address was trusted and where it came from");
  }

  // ---- mainnet-mode reports ---------------------------------------------------------------------------------------------
  {
    const report = mainnetSmokeReport();
    const happy = await verifyReport(report, { reader: mainnetReader(report), trustedAnchor: report.verifier });
    expect(happy.verdict === "valid", `mainnet report with the right pin and a live reader: verdict ${happy.verdict} (${happy.checks.map((c) => c.id + ":" + c.status).join(" ")})`);

    const noPin = mainnetReader(report);
    const a = await verifyReport(report, { reader: noPin });
    expect(a.verdict === "undetermined", `mainnet without a trusted anchor: verdict ${a.verdict}, expected undetermined`);
    expect(status(a, "ledger") === "unknown" && codes(a, "ledger").join() === "no_trusted_anchor", "mainnet without a trusted anchor: ledger must be unknown/no_trusted_anchor");
    expect(registryReads(noPin.calls).length === 0, "mainnet without a trusted anchor: the registry must not be read");
    expect(a.trust.basis === "none" && a.trust.anchor === null, "mainnet without a trusted anchor: trust must say none");

    const other = mainnetReader(report);
    const b = await verifyReport(report, { reader: other, trustedAnchor: OTHER_VERIFIER });
    expect(b.verdict === "invalid" && codes(b, "ledger").join() === "wrong_verifier", "mainnet with another trusted anchor: must be invalid/wrong_verifier");
    expect(registryReads(other.calls).length === 0, "mainnet with another trusted anchor: the report's registry must not be read");

    // a live reader never tells you whom to trust: a trustedAnchor on it (a lying or buggy reader) counts for nothing
    const lying = mainnetReader(report, { trustedAnchor: report.verifier });
    const l = await verifyReport(report, { reader: lying });
    expect(l.verdict === "undetermined" && codes(l, "ledger").join() === "no_trusted_anchor" && l.trust.anchor === null, `mainnet report, live reader claiming a trusted registry: verdict ${l.verdict}, ledger ${codes(l, "ledger").join()}`);
    expect(registryReads(lying.calls).length === 0, "mainnet report, live reader claiming a trusted registry: the registry was read");

    const junk = await verifyReport(report, { reader: mainnetReader(report), trustedAnchor: "0x1234" as Address });
    expect(junk.verdict === "undetermined" && codes(junk, "ledger").join() === "no_trusted_anchor", "a malformed trusted anchor must leave the ledger check unknown");

    // recorded data can never confirm a mainnet report: a typed error, never a verdict, and nothing is read
    for (const kind of ["fixture", undefined] as const) {
      const recorded = mainnetReader(report, { kind: kind as never });
      if (kind === undefined) delete (recorded as { kind?: string }).kind;
      let thrown: unknown = null;
      let verdict: string | null = null;
      try {
        verdict = (await verifyReport(report, { reader: recorded, trustedAnchor: report.verifier })).verdict;
      } catch (e) {
        thrown = e;
      }
      expect((thrown as Error | null)?.name === "ReaderNotLiveError", `mainnet report with a ${String(kind)} reader: expected a ReaderNotLiveError, got ${thrown === null ? `verdict ${verdict}` : String(thrown)}`);
      expect(recorded.calls.length === 0, `mainnet report with a ${String(kind)} reader: the reader was called (${recorded.calls.join(", ")})`);
    }
    // ...while a local-fixture report with a fixture reader is the normal case
    expect((await verifyReport(loadReport("s3-signed"), { reader: fakeReader(loadChain("s3-signed"), { kind: "fixture" }) })).verdict === "valid", "a local-fixture report with a fixture reader must be verifiable");
  }

  // ---- mode and reader must agree in BOTH directions: the mode is read from the report, which is attacker-controlled ---------
  {
    // a local-fixture report (here self-consistent on its own registry, as a forged one would be) with a LIVE reader
    for (const [label, kind] of [["live", "live"], ["unnamed", undefined]] as const) {
      for (const pin of [undefined, TEST_VERIFIER] as const) {
        const live = fakeReader(loadChain("s3-signed"), { kind: kind as never });
        if (kind === undefined) delete (live as { kind?: string }).kind;
        const r = await verifyReport(loadReport("s3-signed"), pin === undefined ? { reader: live } : { reader: live, trustedAnchor: pin });
        const tag = `local-fixture report, ${label} reader${pin === undefined ? "" : ", explicit pin"}`;
        expect(r.verdict === "undetermined", `${tag}: verdict ${r.verdict}, expected undetermined`);
        expect(status(r, "ledger") === "unknown" && codes(r, "ledger").join() === "reader_not_fixture", `${tag}: ledger must be unknown/reader_not_fixture, got ${status(r, "ledger")}/${codes(r, "ledger").join()}`);
        expect(live.calls.length === 0, `${tag}: the reader was called (${live.calls.join(", ")})`);
        expect(status(r, "events") === "skip" && status(r, "payers") === "skip" && status(r, "anchor") === "skip", `${tag}: events, payers and anchor must be skipped (${r.checks.map((c) => c.id + ":" + c.status).join(" ")})`);
        expect(r.view === null, `${tag}: no invoice statuses may be shown`);
      }
    }
    // a mainnet report relabelled "local-fixture" gets no lenient rule either: still unknown, still no read
    const mainnet = mainnetSmokeReport();
    const relabelled = { ...mainnet, mode: "local-fixture" } as unknown as Report;
    const forged = mainnetReader(relabelled);
    const f = await verifyReport(relabelled, { reader: forged });
    expect(f.verdict === "undetermined" && codes(f, "ledger").join() === "reader_not_fixture", `relabelled mainnet report with a live reader: verdict ${f.verdict}, ledger ${codes(f, "ledger").join()}`);
    expect(forged.calls.length === 0, `relabelled mainnet report with a live reader: the reader was called (${forged.calls.join(", ")})`);
    // ...and the normal case still works: a local-fixture report with a recorded reader
    expect((await verifyReport(loadReport("s3-signed"), { reader: fakeReader(loadChain("s3-signed"), { kind: "fixture" }) })).verdict === "valid", "a local-fixture report with a recorded reader must be verifiable");
  }

  // ---- a local-fixture report with an explicit pin that differs --------------------------------------------------------
  {
    const reader = fakeReader(loadChain("s3-signed"), { trustedAnchor: null });
    const r = await verifyReport(loadReport("s3-signed"), { reader, trustedAnchor: OTHER_VERIFIER });
    expect(r.verdict === "invalid" && codes(r, "ledger").join() === "wrong_verifier", "local-fixture with a different pin: must be invalid/wrong_verifier");
    expect(registryReads(reader.calls).length === 0, "local-fixture with a different pin: the registry must not be read");
  }

  // ---- the rule engine's findings reach the right check ---------------------------------------------------------------------
  {
    const d = await verifyReport(loadReport("displaced-signature"), { reader: fakeReader(loadChain("displaced-signature")) });
    expect(d.verdict === "invalid" && codes(d, "references").join() === "reference_displaced", `displaced signature: verdict ${d.verdict}, references codes ${codes(d, "references").join()}`);
    expect(!codes(d, "accounting").includes("reference_displaced") && codes(d, "accounting").join() === "event_overallocated", `displaced signature: accounting codes ${codes(d, "accounting").join()}`);
    const u = await verifyReport(loadReport("duplicate-uetr"), { reader: fakeReader(loadChain("duplicate-uetr")) });
    expect(u.verdict === "invalid" && codes(u, "accounting").join() === "duplicate_uetr", `duplicate UETR: verdict ${u.verdict}, accounting codes ${codes(u, "accounting").join()}`);
    // a report the engine's format check refuses (payers out of order) is a FORMAT failure: nothing else is judged, nothing is read
    const base = loadReport("s3-signed");
    const unsorted: Report = { ...base, ledger: { ...base.ledger, payers: [...base.ledger.payers, "0x00000000000000000000000000000000000000cc" as Address].sort().reverse() } };
    const reader = fakeReader(loadChain("s3-signed"));
    const m = await verifyReport(unsorted, { reader });
    expect(m.verdict === "invalid" && status(m, "schema") === "fail" && codes(m, "schema").join() === "malformed_report", `unsorted payers: verdict ${m.verdict}, schema ${status(m, "schema")}/${codes(m, "schema").join()}`);
    expect(m.checks.filter((c) => c.id !== "schema").every((c) => c.status === "skip"), "unsorted payers: every other check must be skipped");
    expect(reader.calls.length === 0, `unsorted payers: the reader was called (${reader.calls.join(", ")})`);
  }

  // ---- where the trusted address came from: the word "pinned" must mean pinned ------------------------------------------------
  {
    const report = mainnetSmokeReport();
    const run = (o: Partial<VerifyOptions>) => verifyReport(report, { reader: mainnetReader(report), trustedAnchor: report.verifier, ...o });
    // nothing is pinned in this build (REPORT_ANCHOR is null): an arbitrary address is user-supplied by default
    const d = await run({});
    expect(d.verdict === "valid" && d.trust.source === "user-supplied" && d.trust.basis === "supplied", `default source of an arbitrary address: ${d.trust.source}/${d.trust.basis}`);
    expect(ledgerPlain(d).includes("supplied by the person running this verifier (not pinned)"), `user-supplied wording: ${ledgerPlain(d)}`);
    const c = await run({ trustSource: "configured" });
    expect(c.verdict === "valid" && c.trust.source === "configured" && c.trust.basis === "supplied", `configured: ${c.trust.source}/${c.trust.basis}`);
    expect(ledgerPlain(c).includes("configured by whoever deployed this copy of the verifier (not pinned in the code)"), `configured wording: ${ledgerPlain(c)}`);
    const u = await run({ trustSource: "user-supplied" });
    expect(u.trust.source === "user-supplied", "an explicit user-supplied claim is kept");
    // a false claim of "pinned" is refused before anything is read, whatever the route
    const claims: [string, Partial<VerifyOptions>][] = [
      ['trustSource "pinned" for an address that is not pinned', { trustSource: "pinned" }],
      ['trustedAnchorBasis "pinned" for an address that is not pinned', { trustedAnchorBasis: "pinned" }],
      ['trustSource "pinned" with no address at all', { trustSource: "pinned", trustedAnchor: null }],
      ['trustSource "pinned" with a malformed address', { trustSource: "pinned", trustedAnchor: "0x1234" as Address }],
      ["an unknown source", { trustSource: "gateway" as never }],
      ["a trustSource that contradicts trustedAnchorBasis", { trustSource: "configured", trustedAnchorBasis: "pinned" }],
    ];
    for (const [what, o] of claims) {
      const reader = mainnetReader(report);
      const name = await thrownName(() => verifyReport(report, { reader, trustedAnchor: report.verifier, ...o }));
      expect(name === "TrustSourceError", `${what}: expected a TrustSourceError, got ${name === "" ? "a result" : name}`);
      expect(reader.calls.length === 0, `${what}: the reader was called (${reader.calls.join(", ")})`);
    }
    // the same for a local-fixture report, and for text
    const fx = fakeReader(loadChain("s3-signed"));
    expect((await thrownName(() => verifyReport(loadReport("s3-signed"), { reader: fx, trustedAnchor: TEST_VERIFIER, trustSource: "pinned" }))) === "TrustSourceError", "local-fixture report with a false pinned claim: expected a TrustSourceError");
    expect(fx.calls.length === 0, "local-fixture report with a false pinned claim: the reader was called");
    expect((await thrownName(() => verifyReport({}, { reader: fx, trustSource: "pinned" }))) === "TrustSourceError", "a false pinned claim is refused even for a report that is not well-formed");
    // the legacy alias still means what it said
    const legacy = await run({ trustedAnchorBasis: "supplied" });
    expect(legacy.trust.source === "user-supplied", "trustedAnchorBasis supplied is user-supplied");
  }

  // ---- R2 / R3: payer binding -----------------------------------------------------------------------------------------------
  {
    const report = loadReport("payer-not-bound");
    const reader = fakeReader(loadChain("payer-not-bound"));
    const r = await verifyReport(report, { reader });
    expect(r.verdict === "invalid" && codes(r, "payers").join() === "payer_not_bound", `payer bound elsewhere: verdict ${r.verdict}, codes ${codes(r, "payers").join()}`);
    const msg = detailsText(r, "payers");
    expect(msg.includes(report.ledger.payers[0] as string) && msg.includes("is bound to ledger"), "payer bound elsewhere: the failure must name the wallet and what it is bound to");
  }
  {
    const chain = { ...loadChain("s3-signed"), payerBindings: [] };
    const report = loadReport("s3-signed");
    const r = await verifyReport(report, { reader: fakeReader(chain) });
    expect(r.verdict === "invalid" && codes(r, "payers").join() === "payer_not_bound", `unbound payer: verdict ${r.verdict}, codes ${codes(r, "payers").join()}`);
    expect(detailsText(r, "payers").includes("is unbound"), "unbound payer: the failure must say the wallet is unbound");
    // a binding that exists, but on another registry, is no binding here
    const elsewhere = { ...loadChain("s3-signed"), payerBindings: loadChain("s3-signed").payerBindings?.map((b) => ({ ...b, verifier: OTHER_VERIFIER })) ?? [] };
    const e = await verifyReport(report, { reader: fakeReader(elsewhere) });
    expect(e.verdict === "invalid" && codes(e, "payers").join() === "payer_not_bound", "a binding on another registry must not count");
  }
  {
    const report = loadReport("s3-signed");
    const ok = await verifyReport(report, { reader: fakeReader(loadChain("s3-signed")) });
    expect(status(ok, "payers") === "pass", "bound payer: the payers check must pass");
    // two payers, one unbound: the unbound one is named, and each wallet is read once at the trusted registry
    const two = withExtraPayer(report);
    const reader = fakeReader(loadChain("s3-signed"));
    const t = await verifyReport(two, { reader });
    expect(t.verdict === "invalid" && codes(t, "payers").join() === "payer_not_bound", "two payers, one unbound: payer_not_bound");
    expect(detailsText(t, "payers").includes("0x00000000000000000000000000000000000000cc"), "two payers: the unbound wallet must be named");
    expect(reader.calls.filter((c) => c.startsWith("payer:")).length === 2, "two payers: each wallet must be read exactly once");
  }
  {
    const report = loadReport("s3-signed");
    // outage: unknown, never valid, and the reader is not hammered after the first failure
    const two = withExtraPayer(report);
    const reader = fakeReader(loadChain("s3-signed"), {
      readPayerLedger: async () => { throw new Error("connection refused"); },
      readAnchor: async () => anchorRead({ hash: reportHash(two) as Hex32, latestSeq: 1 }), // so that only the outage keeps this from being valid
    });
    const r = await verifyReport(two, { reader });
    expect(r.verdict === "undetermined" && status(r, "payers") === "unknown", `payer read outage: verdict ${r.verdict}, payers ${status(r, "payers")}`);
    expect(reader.calls.filter((c) => c.startsWith("payer:")).length === 1, "payer read outage: must stop after the first failed read");
    // a registry with no code cannot have bound anybody
    const nocode = fakeReader(loadChain("s3-signed"), { readPayerLedger: async () => payerRead({ hasCode: false }) });
    const n = await verifyReport(report, { reader: nocode });
    expect(n.verdict === "invalid" && codes(n, "payers").join() === "no_contract", `no contract at the registry: codes ${codes(n, "payers").join()}`);
    // a reader that returns junk is not believed
    const junk = fakeReader(loadChain("s3-signed"), { readPayerLedger: (async () => ({ nonsense: true })) as never });
    const j = await verifyReport(report, { reader: junk });
    expect(j.verdict === "undetermined" && status(j, "payers") === "unknown", `junk payer read: verdict ${j.verdict}`);
    // a result that leaves out whether the payer is a contract is not believed either: there is no silent default
    for (const bad of [undefined, null, "yes", 1, 0]) {
      const r = fakeReader(loadChain("s3-signed"), {
        readPayerLedger: (async () => ({ hasCode: true, ledgerId: report.ledger.id, payerHasCode: bad, sources: 1, atBlock: 5_000_009 })) as never,
      });
      const v = await verifyReport(report, { reader: r });
      expect(v.verdict === "undetermined" && status(v, "payers") === "unknown" && v.contractPayers.length === 0, `payerHasCode ${String(bad)}: verdict ${v.verdict}, payers ${status(v, "payers")}; expected undetermined/unknown`);
    }
    // N1: a bound payer that is a contract is noted and listed, and the check still passes (a guarded multisig is a legitimate payer)
    {
      const payer = (report.ledger.payers[0] as Address).toLowerCase();
      const noteOf = (a: string) => `${a} is a contract: its binding is only as strong as the contract's own call policy (an open relay can be bound by anyone).`;
      const notesOf = (r: VerifyResult) => JSON.stringify(r.checks.find((c) => c.id === "payers")?.notes ?? null);
      const cp = await verifyReport(report, { reader: fakeReader(loadChain("s3-signed"), { readPayerLedger: async () => payerRead({ ledgerId: report.ledger.id, payerHasCode: true }) }) });
      expect(cp.verdict === "valid" && status(cp, "payers") === "pass", `a bound contract payer: verdict ${cp.verdict}, payers ${status(cp, "payers")}; expected valid/pass`);
      expect(JSON.stringify(cp.contractPayers) === JSON.stringify([payer]), `a bound contract payer: contractPayers ${JSON.stringify(cp.contractPayers)}`);
      expect(notesOf(cp) === JSON.stringify([noteOf(payer)]), `a bound contract payer: notes ${notesOf(cp)}`);
      expect(detailsText(cp, "payers").includes(`"contractPayers":["${payer}"]`), "a bound contract payer: the payers details must list it");
      expect(cp.checks.every((c) => c.id === "payers" || c.notes === undefined), "a note belongs to the payers check only");
      // an ordinary wallet: no note, no list entry
      const eoa = await verifyReport(report, { reader: fakeReader(loadChain("s3-signed")) });
      expect(eoa.contractPayers.length === 0 && notesOf(eoa) === "null", `an ordinary payer: contractPayers ${JSON.stringify(eoa.contractPayers)}, notes ${notesOf(eoa)}`);
      // two payers, only one a contract: only that one is named
      const two = withExtraPayer(report);
      const cc = "0x00000000000000000000000000000000000000cc";
      const mixed = await verifyReport(two, {
        reader: fakeReader(loadChain("s3-signed"), {
          readPayerLedger: async (_v, p) => payerRead({ ledgerId: two.ledger.id, payerHasCode: p.toLowerCase() === cc }),
          readAnchor: async () => anchorRead({ hash: reportHash(two) as Hex32, latestSeq: 1 }),
        }),
      });
      expect(mixed.verdict === "valid" && JSON.stringify(mixed.contractPayers) === JSON.stringify([cc]) && notesOf(mixed) === JSON.stringify([noteOf(cc)]), `two payers, one a contract: verdict ${mixed.verdict}, ${JSON.stringify(mixed.contractPayers)}, ${notesOf(mixed)}`);
      // a contract that never bound itself is still payer_not_bound, and is not listed as a bound contract payer
      const ub = await verifyReport(report, { reader: fakeReader(loadChain("s3-signed"), { readPayerLedger: async () => payerRead({ ledgerId: null, payerHasCode: true }) }) });
      expect(ub.verdict === "invalid" && codes(ub, "payers").join() === "payer_not_bound" && ub.contractPayers.length === 0, `an unbound contract payer: verdict ${ub.verdict}, ${codes(ub, "payers").join()}`);
    }
    // case-insensitive comparison of the bound ledger id
    const up = fakeReader(loadChain("s3-signed"), { readPayerLedger: async () => payerRead({ ledgerId: ("0x" + report.ledger.id.slice(2).toUpperCase()) as Hex32 }) });
    expect(status(await verifyReport(report, { reader: up }), "payers") === "pass", "a bound ledger id in another letter case must still match");
    // nobody to bind
    const none: Report = { ...report, ledger: { ...report.ledger, payers: [] } };
    const z = fakeReader(loadChain("s3-signed"));
    const nz = await verifyReport(none, { reader: z });
    expect(status(nz, "payers") === "pass" && z.calls.filter((c) => c.startsWith("payer:")).length === 0, "no payers listed: pass without a read");
  }
  return problems;
}

/**
 * The scenarios that need an address pinned in the build: the module under test must have been built with
 * REPORT_ANCHOR === `pinned`, and `pinned` must be the verifier of mainnetSmokeReport() (the testkit's TEST_VERIFIER).
 */
export async function pinnedProblems(verifyReport: VerifyFn, pinned: Address): Promise<string[]> {
  const problems: string[] = [];
  const expect = (cond: boolean, what: string) => {
    if (!cond) problems.push(what);
  };
  const report = mainnetSmokeReport();
  const run = (o: Partial<VerifyOptions>) => verifyReport(report, { reader: mainnetReader(report), ...o });

  // the pinned address is "pinned" by default, in any letter case
  for (const form of [pinned, ("0x" + pinned.slice(2).toUpperCase()) as Address]) {
    const r = await run({ trustedAnchor: form });
    expect(r.verdict === "valid" && r.trust.source === "pinned" && r.trust.basis === "pinned" && r.trust.anchor === pinned, `pinned address ${form}: verdict ${r.verdict}, ${r.trust.source}/${r.trust.basis}`);
    expect(ledgerPlain(r).includes("pinned in this build"), `pinned wording: ${ledgerPlain(r)}`);
    expect(r.trust.pinned === true && r.trust.simulated === false, `pinned address ${form} on a live run: pinned ${r.trust.pinned}, simulated ${r.trust.simulated}; expected true/false`);
  }
  // a recorded (local-fixture) run is never "pinned", even when the address it trusts IS the pinned one: it reads no chain
  {
    const fx = await verifyReport(loadReport("s3-signed"), { reader: fakeReader(loadChain("s3-signed")), trustedAnchor: pinned });
    expect(fx.verdict === "valid" && fx.trust.source === "pinned", `local-fixture, pinned address: verdict ${fx.verdict}, source ${fx.trust.source}`);
    expect(fx.trust.simulated === true && fx.trust.pinned === false, `a local-fixture pass must say simulated and not pinned (got simulated ${fx.trust.simulated}, pinned ${fx.trust.pinned})`);
    expect(fx.mode === "local-fixture", "the result must carry the report's mode");
  }
  // an explicit, true claim is accepted, through either option
  const t = await run({ trustedAnchor: pinned, trustSource: "pinned" });
  expect(t.trust.source === "pinned", "an explicit pinned claim for the pinned address must be accepted");
  const l = await run({ trustedAnchor: pinned, trustedAnchorBasis: "pinned" });
  expect(l.trust.source === "pinned", "trustedAnchorBasis pinned for the pinned address must be accepted");
  // the pinned address may also be configured or supplied (and then says so): the claim only has to be possible
  const cfg = await run({ trustedAnchor: pinned, trustSource: "configured" });
  expect(cfg.trust.source === "configured" && cfg.trust.pinned === false && cfg.trust.simulated === false, "a configured claim for the pinned address keeps its word and is not pinned");
  const usr = await run({ trustedAnchor: pinned, trustSource: "user-supplied" });
  expect(usr.trust.source === "user-supplied" && usr.trust.pinned === false && ledgerPlain(usr).includes("supplied by the person running this verifier (not pinned)"), "a user-supplied claim for the pinned address keeps its word");
  // a run read from a node on this machine is never "pinned": a local node can fake the pinned address (the caller says so with localChain)
  {
    const lc = await run({ trustedAnchor: pinned, localChain: true });
    expect(lc.verdict === "valid" && lc.trust.source === "pinned" && lc.trust.pinned === false && lc.trust.localChain === true, `pinned address on a local chain: source ${lc.trust.source}, pinned ${lc.trust.pinned}, localChain ${lc.trust.localChain}; expected pinned source, pinned false, localChain true`);
    const off = await run({ trustedAnchor: pinned, localChain: false });
    expect(off.trust.pinned === true && off.trust.localChain === false, "localChain false must not weaken a pinned run");
    const junk = await run({ trustedAnchor: pinned, localChain: "yes" as unknown as boolean });
    expect(junk.trust.pinned === true && junk.trust.localChain === false, "only localChain: true counts; a truthy non-boolean is ignored");
    // a recorded file reads no chain at all: localChain is always false there
    const fx = await verifyReport(loadReport("s3-signed"), { reader: fakeReader(loadChain("s3-signed")), trustedAnchor: pinned, localChain: true });
    expect(fx.trust.localChain === false && fx.trust.simulated === true, "a local-fixture run is simulated, never localChain");
  }
  // any other address is not pinned, however it is labelled
  const other = mainnetReader(report);
  const name = await thrownName(() => verifyReport(report, { reader: other, trustedAnchor: OTHER_VERIFIER, trustSource: "pinned" }));
  expect(name === "TrustSourceError", `another address claimed as pinned: expected a TrustSourceError, got ${name === "" ? "a result" : name}`);
  expect(other.calls.length === 0, "another address claimed as pinned: the reader was called");
  const dflt = await verifyReport(report, { reader: mainnetReader(report), trustedAnchor: OTHER_VERIFIER });
  expect(dflt.trust.source === "user-supplied" && dflt.trust.pinned === false && dflt.trust.simulated === false, `another address, no claim: source ${dflt.trust.source}, pinned ${dflt.trust.pinned}; expected user-supplied, not pinned`);
  return problems;
}
