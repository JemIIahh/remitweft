import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { reportHash, type Hex32, type Report } from "@remitweft/core";
import { ChainError, fixtureReader, parseChainFixture, type AnchorRead, type ChainFixture, type ChainReader } from "@remitweft/chain";
import { verifyReport, type Check, type VerifyResult } from "../src/index.js";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
export const LOCAL_DIR = resolve(REPO_ROOT, "fixtures/local");

export const loadReport = (name: string): Report => JSON.parse(readFileSync(resolve(LOCAL_DIR, `${name}.report.json`), "utf8")) as Report;
export const loadChain = (name: string): ChainFixture => parseChainFixture(JSON.parse(readFileSync(resolve(LOCAL_DIR, `${name}.chain.json`), "utf8")));

export const verifyFixture = (name: string, report: unknown = loadReport(name)): Promise<VerifyResult> =>
  verifyReport(report, { reader: fixtureReader(loadChain(name)) });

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

/** a reader backed by a fixture, with any method replaceable and every call recorded */
export function fakeReader(base: ChainFixture, over: Partial<ChainReader> = {}): ChainReader & { calls: string[] } {
  const real = fixtureReader(base);
  const calls: string[] = [];
  return {
    calls,
    chainId: over.chainId ?? (() => real.chainId()),
    headBlock: over.headBlock ?? (() => real.headBlock()),
    readTransferEvent: async (tx, i) => {
      calls.push(`event:${tx.slice(0, 10)}#${i}`);
      return (over.readTransferEvent ?? ((t, n) => real.readTransferEvent(t, n)))(tx, i);
    },
    readAnchor: async (v, l, s) => {
      calls.push(`anchor:${s}`);
      return (over.readAnchor ?? ((a, b, c) => real.readAnchor(a, b, c)))(v, l, s);
    },
  };
}

export const anchorRead = (o: Partial<AnchorRead> = {}): AnchorRead => ({ hasCode: true, hash: null, latestSeq: 0, sources: 1, atBlock: 5_000_009, ...o });

/** an anchor reader that says: the hash of exactly the report being verified is anchored (an owner who anchors whatever they disclose) */
export function selfAnchoredReader(chain: ChainFixture, report: Report): ChainReader {
  const h = reportHash(report);
  return fakeReader(chain, {
    readAnchor: async () => anchorRead({ hash: h as Hex32, latestSeq: report.seq }),
  });
}

export const rpcDown = (detail = "connection refused"): ChainError => new ChainError("rpc_unavailable", detail);
