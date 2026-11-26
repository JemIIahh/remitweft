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
const registryReads = (calls: string[]): string[] => calls.filter((c) => c.startsWith("anchor:") || c.startsWith("payer:") || c === "latestSeq");

/** a scripted LIVE reader that answers for the (made-up-verifier) mainnet smoke report: transfer real, payer bound, report anchored */
export function mainnetReader(report: Report, over: Parameters<typeof fakeReader>[1] = {}) {
  return fakeReader(loadChain("s3-signed"), {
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
    const reader = fakeReader(loadChain("wrong-verifier"));
    const r = await verifyReport(report, { reader, trustedAnchor: TEST_VERIFIER });
    expect(r.verdict === "invalid", `forged registry: verdict is ${r.verdict}, expected invalid`);
    expect(status(r, "ledger") === "fail" && codes(r, "ledger").join() === "wrong_verifier", "forged registry: the ledger check must fail with wrong_verifier");
    expect(registryReads(reader.calls).length === 0, `forged registry: the registry was read (${registryReads(reader.calls).join(", ")}) although it is not the trusted one`);
    expect(!reader.registries.includes(OTHER_VERIFIER), "forged registry: something was read from the report's own, untrusted address");
    expect(status(r, "payers") === "skip" && status(r, "anchor") === "skip", "forged registry: payers and anchor must be skipped, not passed");
    expect(r.view === null, "forged registry: no invoice statuses may be shown");
    // the same report is valid when the verifier is told to trust ITS registry: the pin is the only thing that rejects it
    const own = await verifyReport(report, { reader: fakeReader(loadChain("wrong-verifier")) });
    expect(own.verdict === "valid", `forged registry without a pin should be valid (fixture-declared trust), got ${own.verdict}`);
  }

  // ---- the pin compares case-insensitively and reads only the trusted address ---------------------------------------------
  {
    const reader = fakeReader(loadChain("s3-signed"));
    const upper = ("0x" + TEST_VERIFIER.slice(2).toUpperCase()) as Address;
    const r = await verifyReport(loadReport("s3-signed"), { reader, trustedAnchor: upper, trustedAnchorBasis: "pinned" });
    expect(r.verdict === "valid", `pin in another letter case: verdict ${r.verdict}`);
    expect(reader.registries.length > 0 && reader.registries.every((a) => a === TEST_VERIFIER), "pin: every registry read must go to the trusted address");
    expect(r.trust.basis === "pinned" && r.trust.anchor === TEST_VERIFIER, "pin: the result must say which address was trusted and that it was pinned");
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

    const junk = await verifyReport(report, { reader: mainnetReader(report), trustedAnchor: "0x1234" as Address });
    expect(junk.verdict === "undetermined" && codes(junk, "ledger").join() === "no_trusted_anchor", "a malformed trusted anchor must leave the ledger check unknown");

    const recorded = mainnetReader(report, { kind: "fixture" });
    const c = await verifyReport(report, { reader: recorded, trustedAnchor: report.verifier });
    expect(c.verdict === "undetermined" && codes(c, "ledger").join() === "reader_not_live", `mainnet report with recorded data: verdict ${c.verdict}, ledger codes ${codes(c, "ledger").join()}`);
    expect(recorded.calls.length === 0, `mainnet report with recorded data: the reader was called (${recorded.calls.join(", ")})`);
    expect(status(c, "events") === "skip", "mainnet report with recorded data: events must be skipped, not confirmed from a recording");
  }

  // ---- a local-fixture report with an explicit pin that differs --------------------------------------------------------
  {
    const reader = fakeReader(loadChain("s3-signed"));
    const r = await verifyReport(loadReport("s3-signed"), { reader, trustedAnchor: OTHER_VERIFIER });
    expect(r.verdict === "invalid" && codes(r, "ledger").join() === "wrong_verifier", "local-fixture with a different pin: must be invalid/wrong_verifier");
    expect(registryReads(reader.calls).length === 0, "local-fixture with a different pin: the registry must not be read");
  }

  // ---- R2 / R3: payer binding -----------------------------------------------------------------------------------------------
  {
    const report = loadReport("payer-not-bound");
    const reader = fakeReader(loadChain("payer-not-bound"));
    const r = await verifyReport(report, { reader });
    expect(r.verdict === "invalid" && codes(r, "payers").join() === "payer_not_bound", `payer bound elsewhere: verdict ${r.verdict}, codes ${codes(r, "payers").join()}`);
    const msg = JSON.stringify(r.checks.find((c) => c.id === "payers")?.details);
    expect(msg.includes(report.ledger.payers[0] as string) && msg.includes("is bound to ledger"), "payer bound elsewhere: the failure must name the wallet and what it is bound to");
  }
  {
    const chain = { ...loadChain("s3-signed"), payerBindings: [] };
    const report = loadReport("s3-signed");
    const r = await verifyReport(report, { reader: fakeReader(chain) });
    expect(r.verdict === "invalid" && codes(r, "payers").join() === "payer_not_bound", `unbound payer: verdict ${r.verdict}, codes ${codes(r, "payers").join()}`);
    expect(JSON.stringify(r.checks.find((c) => c.id === "payers")?.details).includes("is unbound"), "unbound payer: the failure must say the wallet is unbound");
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
    const two: Report = { ...report, ledger: { ...report.ledger, payers: [...report.ledger.payers, "0x00000000000000000000000000000000000000cc" as Address] } };
    const reader = fakeReader(loadChain("s3-signed"));
    const t = await verifyReport(two, { reader });
    expect(t.verdict === "invalid" && codes(t, "payers").join() === "payer_not_bound", "two payers, one unbound: payer_not_bound");
    expect(JSON.stringify(t.checks.find((c) => c.id === "payers")?.details).includes("0x00000000000000000000000000000000000000cc"), "two payers: the unbound wallet must be named");
    expect(reader.calls.filter((c) => c.startsWith("payer:")).length === 2, "two payers: each wallet must be read exactly once");
  }
  {
    const report = loadReport("s3-signed");
    // outage: unknown, never valid, and the reader is not hammered after the first failure
    const two: Report = { ...report, ledger: { ...report.ledger, payers: [...report.ledger.payers, "0x00000000000000000000000000000000000000cc" as Address] } };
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
