import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { reportHash, type Address, type Hex32, type Report } from "@remitweft/core";
import { ChainError, fixtureReader, parseChainFixture, type AnchorRead, type ChainFixture, type ChainReader, type PayerLedgerRead } from "@remitweft/chain";
import { verifyReport, type Check, type VerifyOptions, type VerifyResult } from "../src/index.js";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
export const LOCAL_DIR = resolve(REPO_ROOT, "fixtures/local");

export const loadReport = (name: string): Report => JSON.parse(readFileSync(resolve(LOCAL_DIR, `${name}.report.json`), "utf8")) as Report;
export const loadChain = (name: string): ChainFixture => parseChainFixture(JSON.parse(readFileSync(resolve(LOCAL_DIR, `${name}.chain.json`), "utf8")));

export const verifyFixture = (name: string, report: unknown = loadReport(name), opts: Partial<VerifyOptions> = {}): Promise<VerifyResult> =>
  verifyReport(report, { reader: fixtureReader(loadChain(name)), ...opts });

export const check = (r: VerifyResult, id: string): Check => {
  const c = r.checks.find((x) => x.id === id);
  if (!c) throw new Error(`no check ${id}`);
  return c;
};

/** `{ checkId: [codes] }` for every check that is not a pass or skip */
export const problems = (r: VerifyResult): Record<string, string[]> =>
  Object.fromEntries(r.checks.filter((c) => c.status === "fail" || c.status === "unknown").map((c) => [c.id, c.codes]));

export const statuses = (r: VerifyResult): string =>
  r.checks.map((c) => `${c.id}:${c.status}`).join(" ");

/**
 * a reader backed by a fixture, with any method replaceable and every call recorded in `calls`. It plays a recorded chain
 * file (kind "fixture") unless told otherwise; a test that needs a LIVE reader (a mainnet-mode report) passes kind "live".
 * `registries` lists the registry address of every anchor / payer-binding / latest-seq read, in order.
 */
export function fakeReader(
  base: ChainFixture,
  over: Partial<ChainReader> & { trustedAnchor?: Address | null } = {},
): ChainReader & { calls: string[]; registries: string[]; trustedAnchor: Address | null } {
  const real = fixtureReader(base);
  const calls: string[] = [];
  const registries: string[] = [];
  return {
    calls,
    registries,
    kind: over.kind ?? "fixture",
    // what the recorded chain file says it trusts (`trustedAnchor` in the JSON), unless the test says otherwise
    trustedAnchor: over.trustedAnchor !== undefined ? over.trustedAnchor : ((base as { trustedAnchor?: Address }).trustedAnchor ?? null),
    readLatestSeq: async (v, l) => {
      calls.push("latestSeq");
      registries.push(v);
      return (over.readLatestSeq ?? ((a, b) => real.readLatestSeq(a, b)))(v, l);
    },
    readPayerLedger: async (v, p) => {
      calls.push(`payer:${p.slice(0, 10)}`);
      registries.push(v);
      return (over.readPayerLedger ?? ((a, b) => real.readPayerLedger(a, b)))(v, p);
    },
    chainId: over.chainId ?? (() => real.chainId()),
    headBlock: over.headBlock ?? (() => real.headBlock()),
    readTransferEvent: async (tx, i) => {
      calls.push(`event:${tx.slice(0, 10)}#${i}`);
      return (over.readTransferEvent ?? ((t, n) => real.readTransferEvent(t, n)))(tx, i);
    },
    readAnchor: async (v, l, s) => {
      calls.push(`anchor:${s}`);
      registries.push(v);
      return (over.readAnchor ?? ((a, b, c) => real.readAnchor(a, b, c)))(v, l, s);
    },
  };
}

export const anchorRead = (o: Partial<AnchorRead> = {}): AnchorRead => ({ hasCode: true, hash: null, latestSeq: 0, sources: 1, atBlock: 5_000_009, ...o });

export const payerRead = (o: Partial<PayerLedgerRead> = {}): PayerLedgerRead => ({ hasCode: true, ledgerId: null, payerHasCode: false, sources: 1, atBlock: 5_000_009, ...o });

/** an anchor reader that says: the hash of exactly the report being verified is anchored (an owner who anchors whatever they disclose) */
export function selfAnchoredReader(chain: ChainFixture, report: Report): ChainReader {
  const h = reportHash(report);
  return fakeReader(chain, {
    readAnchor: async () => anchorRead({ hash: h as Hex32, latestSeq: report.seq }),
  });
}

export const rpcDown = (detail = "connection refused"): ChainError => new ChainError("rpc_unavailable", detail);
