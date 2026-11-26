/**
 * Verify ANY report: one dropped on the "Verify a report" page, a bundled fixture, or the published mainnet report.
 *
 * The input is untrusted. Nothing here throws on garbage: text that is not JSON, JSON that is not a report, a chain file that
 * does not parse all come back as an `invalid` (or, when a chain file is simply missing, `undetermined`) VerifyReport.
 *
 *   mode "mainnet"        -> the live QIE reader (probed once; the pinned / configured ReportAnchor is the only trusted one)
 *   mode "local-fixture"  -> needs the recorded chain file that goes with it, read through `fixtureReader`
 *   anything else         -> a neutral empty chain: the report fails its format check and everything else is skipped
 */
import { ChainError, fixtureReader, parseChainFixture, syntheticFixture, type ChainReader } from "@remitweft/chain";
import { ReportJsonError, parseStrictJson } from "remitweft-verify";
import type { VerifyReport } from "./api";
import { sharedLiveChain, type LiveChain } from "./rpc";
import { toVerifyReport, verifyReport, verifyReportText } from "./verifier";
import type { TrustedAnchorInfo } from "./anchor";

export interface VerifyAnyOptions {
  /** the recorded chain for a local-fixture report: parsed JSON, or its text */
  chainFixture?: unknown;
  chainFixtureText?: string;
}

export interface VerifyAnyDeps {
  chain?: LiveChain;
  trustedAnchor?: TrustedAnchorInfo;
}

const NEUTRAL = (): ChainReader => fixtureReader(syntheticFixture({ headBlock: 1, transactions: [] }));

const NO_CHAIN_FILE =
  "A local-fixture report can only be checked against the recorded chain file that goes with it (the .chain.json next to it), and none was provided, so the transfers weren't re-read.";

/** a reader that says, for everything: nobody can answer (so every chain check is "unknown", never "pass") */
const NO_ANSWER = (): ChainReader => {
  const nobody = () => {
    throw new ChainError("rpc_unavailable", "no chain file was provided");
  };
  return { kind: "fixture", trustedAnchor: null, chainId: nobody, headBlock: nobody, readTransferEvent: nobody, readAnchor: nobody, readLatestSeq: nobody, readPayerLedger: nobody } as unknown as ChainReader;
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const modeOf = (v: unknown) => (isObj(v) && (v.mode === "mainnet" || v.mode === "local-fixture") ? (v.mode as "mainnet" | "local-fixture") : null);

type Chosen =
  | { ok: true; reader: ChainReader; rpc?: VerifyReport["rpc"]; missingChainFile?: boolean; badChainFile?: string }
  | { ok: false };

async function chooseReader(mode: "mainnet" | "local-fixture" | null, o: VerifyAnyOptions, deps: VerifyAnyDeps): Promise<Chosen & { ok: true }> {
  if (mode === "mainnet") {
    const chain = deps.chain ?? defaultChain();
    const reader = await chain.port();
    const rpc = chain.rpc();
    return { ok: true, reader, ...(rpc ? { rpc } : {}) };
  }
  if (mode === "local-fixture") {
    let raw: unknown = o.chainFixture;
    if (raw === undefined && o.chainFixtureText !== undefined) {
      try {
        raw = JSON.parse(o.chainFixtureText);
      } catch {
        return { ok: true, reader: NO_ANSWER(), badChainFile: "The chain file isn't valid JSON, so the transfers weren't re-read." };
      }
    }
    if (raw === undefined) return { ok: true, reader: NO_ANSWER(), missingChainFile: true };
    try {
      return { ok: true, reader: fixtureReader(parseChainFixture(raw)) };
    } catch (e) {
      return { ok: true, reader: NO_ANSWER(), badChainFile: `The chain file couldn't be used (${e instanceof Error ? e.message : "unreadable"}), so the transfers weren't re-read.` };
    }
  }
  return { ok: true, reader: NEUTRAL() };
}

const defaultChain = (): LiveChain => sharedLiveChain();

/** After a verification that could not read the chain for want of a (good) chain file, say so instead of "RPC unreachable". */
function explainMissingChain(r: VerifyReport, why: string): VerifyReport {
  const checks = r.checks.map((c) => (c.status === "unknown" ? { ...c, plain: why } : c));
  const summary = r.verdict === "undetermined" ? `${why} That is not a pass.` : r.summary;
  return { ...r, checks, summary };
}

export async function verifyAnyReport(input: unknown, o: VerifyAnyOptions = {}, deps: VerifyAnyDeps = {}): Promise<VerifyReport> {
  const c = await chooseReader(modeOf(input), o, deps);
  const result = await verifyReport(input, { reader: c.reader, localChain: c.rpc?.localChain === true, ...(deps.trustedAnchor ? { trustedAnchor: deps.trustedAnchor } : {}) });
  const out = toVerifyReport(result, { report: input, ...(c.rpc ? { rpc: c.rpc } : {}) });
  return c.missingChainFile ? explainMissingChain(out, NO_CHAIN_FILE) : c.badChainFile ? explainMissingChain(out, c.badChainFile) : out;
}

export async function verifyAnyReportText(text: string, o: VerifyAnyOptions = {}, deps: VerifyAnyDeps = {}): Promise<VerifyReport> {
  // ONE reading of the text: the verifier's own strict reader (it accepts a leading byte-order mark, JSON.parse does not). The
  // mode that picks the chain reader and the trust, and the value the explanations read, come from it, so this adapter and the
  // verifier can never disagree about what the file says.
  let parsed: unknown;
  try {
    parsed = parseStrictJson(text).value;
  } catch (e) {
    if (!(e instanceof ReportJsonError)) throw e;
    parsed = undefined; // not JSON at all: the verifier says so below
  }
  const c = await chooseReader(modeOf(parsed), o, deps);
  const result = await verifyReportText(text, { reader: c.reader, localChain: c.rpc?.localChain === true, ...(deps.trustedAnchor ? { trustedAnchor: deps.trustedAnchor } : {}) });
  const out = toVerifyReport(result, { report: parsed, ...(c.rpc ? { rpc: c.rpc } : {}) });
  return c.missingChainFile ? explainMissingChain(out, NO_CHAIN_FILE) : c.badChainFile ? explainMissingChain(out, c.badChainFile) : out;
}
