/**
 * Mutation check for the registry pin and the payer-binding check (REVIEW R1, R2, R3): break any one of them in a copy of
 * src/verify.ts and the scenario set (trust-scenarios.ts) must notice. Each mutant is a real bundle built from the mutated
 * source (the files on disk are never touched). The unmutated bundle must come out clean, so "killed" means the scenarios
 * noticed, not that they always complain.
 */
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build, type Plugin } from "esbuild";
import { afterAll, describe, expect, it } from "vitest";
import type { Address } from "@remitweft/core";
import type { VerifyOptions, VerifyResult } from "../src/index.js";
import { pinnedProblems, trustProblems } from "./trust-scenarios.js";

const PKG = resolve(fileURLToPath(new URL("..", import.meta.url)));
const OUT = mkdtempSync(join(tmpdir(), "rwv-trust-mutants-"));
/** the bundles are tens of megabytes each: never leave them behind */
afterAll(() => rmSync(OUT, { recursive: true, force: true }));

interface Mutation {
  name: string;
  from: string;
  to: string;
}

let n = 0;
/** the address the build pins in the "pinned" bundles (the testkit registry, which is also the verifier of the mainnet scenario report) */
const PINNED = "0x00000000000000000000000000000000000000aa" as Address;

async function load(m: Mutation | null, pinned: Address | null = null): Promise<(input: unknown, opts: VerifyOptions) => Promise<VerifyResult>> {
  const plugin: Plugin = {
    name: "mutate",
    setup(b) {
      // a bundle that was built with an address pinned (the real constant is null until the contract is deployed)
      b.onLoad({ filter: /[\\/]core[\\/]src[\\/]constants\.ts$/ }, (args) => {
        const text = readFileSync(args.path, "utf8");
        const re = /export const REPORT_ANCHOR: `0x\$\{string\}` \| null = (?:null|"0x[0-9a-f]{40}");/;
        if (!re.test(text)) throw new Error("the REPORT_ANCHOR line in core's constants.ts changed: update the trust mutation harness");
        // the harness decides the pin explicitly (the real build pins the deployed ReportAnchor)
        return { contents: text.replace(re, `export const REPORT_ANCHOR: \`0x\${string}\` | null = ${pinned === null ? "null" : JSON.stringify(pinned)};`), loader: "ts" };
      });
      b.onLoad({ filter: /[\\/]src[\\/]verify\.ts$/ }, (args) => {
        let text = readFileSync(args.path, "utf8");
        if (m) {
          const at = text.indexOf(m.from);
          if (at < 0) throw new Error(`mutation "${m.name}": the text to mutate is no longer in src/verify.ts:\n${m.from}`);
          if (text.indexOf(m.from, at + 1) >= 0) throw new Error(`mutation "${m.name}": the text to mutate occurs more than once; make it unique:\n${m.from}`);
          text = text.slice(0, at) + m.to + text.slice(at + m.from.length);
        }
        return { contents: text, loader: "ts" };
      });
    },
  };
  const out = await build({
    entryPoints: [resolve(PKG, "src/verify.ts")],
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
    absWorkingDir: PKG,
    logLevel: "silent",
    plugins: [plugin],
  });
  const file = join(OUT, `mutant-${n++}.mjs`);
  writeFileSync(file, (out.outputFiles[0] as { text: string }).text);
  return ((await import(file)) as { verifyReport: (input: unknown, opts: VerifyOptions) => Promise<VerifyResult> }).verifyReport;
}

const MUTATIONS: Mutation[] = [
  // the registry pin
  { name: "mainnet: the report's registry is not compared with the trusted one", from: "if (lc(rep.verifier) !== info.anchor) {", to: "if (false) {" },
  { name: "wrong_verifier is only checked for a mainnet report", from: "if (lc(rep.verifier) !== info.anchor) {", to: 'if (rep.mode === "mainnet" && lc(rep.verifier) !== info.anchor) {' },
  { name: "the pin comparison is case sensitive", from: "(lc(opts.trustedAnchor) as Address)", to: "(opts.trustedAnchor as Address)" },
  { name: "the registry the report names is trusted when nothing else is", from: "const info = trustInfoOf(rep.mode, opts, source);", to: 'const info0 = trustInfoOf(rep.mode, opts, source); const info: TrustInfo = info0.anchor === null ? { anchor: lc(rep.verifier) as Address, source: null, basis: "fixture-declared" } : info0;' },
  { name: "an explicit trusted anchor is ignored in favour of the chain file", from: "if (given !== null) return {", to: "if (false) return {" },
  { name: "the chain file's trusted registry is ignored", from: 'if (recorded !== null) return { anchor: recorded, source: null, basis: "fixture-declared", pinned: false, simulated, localChain };', to: "" },
  { name: "a live reader's trusted registry is believed for a mainnet report", from: 'const recorded = simulated ? fixtureTrustedAnchor(opts.reader) : null;', to: "const recorded = ((opts.reader as { trustedAnchor?: Address | null }).trustedAnchor ?? null) as Address | null;" },
  { name: "an unusable trusted anchor is silently replaced by the chain file's", from: 'if (passed !== undefined && passed !== null && !(typeof passed === "string" && ADDRESS.test(passed))) {', to: "if (false) {" },
  { name: "a missing trusted anchor is a definite failure instead of unknown", from: '"verifier_error", "no_trusted_anchor", "reader_not_fixture", "trust_conflict"]', to: '"verifier_error", "reader_not_fixture", "trust_conflict"]' },
  { name: "a recorded reader is accepted for a mainnet report", from: '=== "mainnet" && reader.kind !== "live") {', to: '=== "mainnet" && false) {' },
  { name: "only a reader that says \"fixture\" is refused (one that says nothing is let through)", from: 'reader.kind !== "live") {\n    throw new ReaderNotLiveError', to: 'reader.kind === "fixture") {\n    throw new ReaderNotLiveError' },
  { name: "the ledger check ignores a failed pin", from: "if (!trust.ok) failures.push({ code: trust.code,", to: "if (false) failures.push({ code: trust.code," },
  { name: "the anchor is read although the pin failed", from: 'if (!trust.ok) return skip("anchor",', to: 'if (false) return skip("anchor",' },
  { name: "payer bindings are read although the pin failed", from: 'if (!trust.ok) return skip("payers",', to: 'if (false) return skip("payers",' },
  // mode and reader agree in both directions
  { name: "a live reader is accepted for a local-fixture report", from: 'if (rep.mode === "local-fixture" && opts.reader.kind !== "fixture") {', to: "if (false) {" },
  { name: "only a reader that says \"live\" is refused for a local-fixture report (one that says nothing is let through)", from: 'if (rep.mode === "local-fixture" && opts.reader.kind !== "fixture") {', to: 'if (rep.mode === "local-fixture" && opts.reader.kind === "live") {' },
  { name: "transfers are read although the reader is not a recorded file", from: 'if (!trust.ok && trust.code === "reader_not_fixture") return skip("events",', to: 'if (false) return skip("events",' },
  { name: "a reader/mode mismatch is a definite failure instead of unknown", from: '"no_trusted_anchor", "reader_not_fixture", "trust_conflict"]', to: '"no_trusted_anchor", "trust_conflict"]' },
  // N2: what the pass rests on, and two registries named for one recorded run
  { name: "a --anchor that disagrees with the chain file's registry is believed over it", from: "if (recorded !== null && recorded !== lc(passed)) {", to: "if (false) {" },
  { name: "the registry conflict is only noticed when the chain file's address is the larger", from: "recorded !== lc(passed)) {", to: "recorded > lc(passed)) {" },
  { name: "a trust conflict is a definite failure instead of unknown", from: '"reader_not_fixture", "trust_conflict"]', to: '"reader_not_fixture"]' },
  { name: "a trust conflict still reads from the chain file's registry", from: 'code: "trust_conflict", info: { anchor: null, source: null, basis: "none", pinned: false, simulated: true, localChain: false },', to: 'code: "trust_conflict", info: { anchor: recorded, source: null, basis: "fixture-declared", pinned: false, simulated: true, localChain: false },' },
  { name: "a recorded run is not marked simulated", from: "const simulated = mode === \"local-fixture\";", to: "const simulated = false;" },
  { name: "a recorded run with the pinned address counts as pinned", from: 'pinned: source === "pinned" && !simulated && !localChain, simulated, localChain }', to: 'pinned: source === "pinned" && !localChain, simulated, localChain }' },
  { name: "a local chain counts as pinned", from: 'pinned: source === "pinned" && !simulated && !localChain, simulated, localChain }', to: 'pinned: source === "pinned" && !simulated, simulated, localChain }' },
  { name: "a supplied registry counts as pinned", from: 'pinned: source === "pinned" && !simulated && !localChain, simulated, localChain }', to: 'pinned: !simulated && !localChain, simulated, localChain }' },
  // the rule engine: handed the trusted registry, and its findings routed to the right check
  { name: "the rule engine is not handed the trusted registry", from: "trust.info.anchor !== null ? { expectedVerifier: trust.info.anchor } : {}", to: "{}" },
  { name: "reference_displaced is counted as an accounting failure", from: 'f.code === "references_mismatch" || f.code === "reference_displaced"', to: 'f.code === "references_mismatch"' },
  { name: "the engine's format findings do not fail the format check", from: "if (engineMalformed.length > 0) {", to: "if (false) {" },
  // where the trusted address came from
  { name: "a false claim of \"pinned\" is accepted", from: 'if (claimed === "pinned" && (given === null || pinned === null || given !== pinned)) {', to: "if (false) {" },
  { name: "\"pinned\" is accepted for any address once something is pinned", from: "(given === null || pinned === null || given !== pinned)", to: "(given === null || pinned === null)" },
  { name: "an address that is not pinned defaults to \"pinned\"", from: '(given === pinned ? "pinned" : "user-supplied")', to: '"pinned"' },
  { name: "the pinned address does not default to \"pinned\"", from: '(given === pinned ? "pinned" : "user-supplied")', to: '"user-supplied"' },
  { name: "the legacy basis alias skips the pinned check", from: "    claimed = mapped;", to: '    claimed = mapped === "pinned" ? undefined : mapped;' },
  { name: "an unknown trust source is accepted", from: '(typeof claimed !== "string" || !TRUST_SOURCES.includes(claimed))', to: "false" },
  { name: "the claimed source is replaced by user-supplied", from: "(claimed as TrustSource | undefined) ??", to: "" },
  // the payer binding
  { name: "a wallet bound to another ledger counts as bound", from: "lc(read.ledgerId) === lc(rep.ledger.id)", to: "true" },
  { name: "an unbound wallet counts as bound", from: "if (read.ledgerId !== null && lc(read.ledgerId) === lc(rep.ledger.id)) {", to: "if (read.ledgerId === null || lc(read.ledgerId) === lc(rep.ledger.id)) {" },
  { name: "no payer is ever read", from: "for (let i = 0; i < payers.length; i++) {", to: "for (let i = 0; i < 0; i++) {" },
  { name: "a registry without code is not noticed", from: "if (!read.hasCode) {", to: "if (false) {" },
  { name: "an outage does not stop the payer reads", from: "if (UNKNOWN_CODES.has(code)) {\n          unread = payers.length - i - 1;", to: "if (false) {\n          unread = payers.length - i - 1;" },
  // N1: a contract payer is noted, never failed, and never assumed to be an ordinary wallet
  { name: "a payer read that does not say whether the payer is a contract is believed", from: 'typeof a.payerHasCode === "boolean" && ', to: "" },
  { name: "a bound contract payer is not noted", from: "if (read.payerHasCode) {", to: "if (false) {" },
  { name: "every bound payer is noted as a contract", from: "if (read.payerHasCode) {", to: "if (true) {" },
  { name: "a contract payer fails the payers check", from: "contractPayers.push(lc(payer) as Address);", to: 'contractPayers.push(lc(payer) as Address); failures.push({ code: "payer_not_bound", message: "contract" });' },
  { name: "the contract payers are not exposed on the result", from: "contractPayers: [...contractPayers],\n      view:", to: "contractPayers: [],\n      view:" },
  { name: "the note is attached without its text", from: "notes.push(`${lc(payer)} is a contract:", to: "notes.push(`${lc(payer)} is a wallet:" },
  { name: "the notes are dropped from the check", from: "const withNotes = (c: Check): Check => (notes.length > 0 ? { ...c, notes } : c);", to: "const withNotes = (c: Check): Check => c;" },
  { name: "a junk payer read is believed", from: "if (!isPayerRead(r)) throw new Error(", to: "if (false) throw new Error(" },
];

describe("registry pin and payer binding mutation check", () => {
  const allProblems = async (m: Mutation | null) => [...(await trustProblems(await load(m))), ...(await pinnedProblems(await load(m, PINNED), PINNED))];

  it("the unmutated bundles (nothing pinned, and TEST_VERIFIER pinned) pass every scenario (so a failure below is the mutation's doing)", async () => {
    expect(await allProblems(null)).toEqual([]);
  }, 60_000);

  it.each(MUTATIONS.map((m) => [m.name, m] as const))("is killed: %s", async (_name, m) => {
    const problems = await allProblems(m);
    expect(problems.length, `mutation "${m.name}" survived: no scenario noticed`).toBeGreaterThan(0);
  }, 60_000);
});
