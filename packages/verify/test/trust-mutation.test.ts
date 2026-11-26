/**
 * Mutation check for the registry pin and the payer-binding check (REVIEW R1, R2, R3): break any one of them in a copy of
 * src/verify.ts and the scenario set (trust-scenarios.ts) must notice. Each mutant is a real bundle built from the mutated
 * source (the files on disk are never touched). The unmutated bundle must come out clean, so "killed" means the scenarios
 * noticed, not that they always complain.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build, type Plugin } from "esbuild";
import { describe, expect, it } from "vitest";
import type { VerifyOptions, VerifyResult } from "../src/index.js";
import { trustProblems } from "./trust-scenarios.js";

const PKG = resolve(fileURLToPath(new URL("..", import.meta.url)));
const OUT = mkdtempSync(join(tmpdir(), "rwv-trust-mutants-"));

interface Mutation {
  name: string;
  from: string;
  to: string;
}

let n = 0;
async function load(m: Mutation | null): Promise<(input: unknown, opts: VerifyOptions) => Promise<VerifyResult>> {
  const plugin: Plugin = {
    name: "mutate",
    setup(b) {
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
  { name: "local-fixture: an explicit pin is not compared", from: 'if (info.basis !== "fixture-declared" && info.anchor !== null && lc(rep.verifier) !== info.anchor) {', to: "if (false) {" },
  { name: "the pin comparison is case sensitive", from: "(lc(opts.trustedAnchor) as Address)", to: "(opts.trustedAnchor as Address)" },
  { name: "a mainnet report is treated like a local fixture (self-declared registry)", from: 'if (rep.mode === "mainnet") {', to: "if (false) {" },
  { name: "a missing trusted anchor is a definite failure instead of unknown", from: '"verifier_error", "no_trusted_anchor", "reader_not_live"', to: '"verifier_error", "reader_not_live"' },
  { name: "a recorded reader is accepted for a mainnet report", from: 'if (opts.reader.kind !== "live") {', to: "if (false) {" },
  { name: "events are read from a recorded reader for a mainnet report", from: 'if (!trust.ok && trust.code === "reader_not_live") return skip("events"', to: 'if (false) return skip("events"' },
  { name: "the ledger check ignores a failed pin", from: "if (!trust.ok) failures.push({ code: trust.code,", to: "if (false) failures.push({ code: trust.code," },
  { name: "the anchor is read although the pin failed", from: 'if (!trust.ok) return skip("anchor",', to: 'if (false) return skip("anchor",' },
  { name: "payer bindings are read although the pin failed", from: 'if (!trust.ok) return skip("payers",', to: 'if (false) return skip("payers",' },
  // the payer binding
  { name: "a wallet bound to another ledger counts as bound", from: "lc(read.ledgerId) === lc(rep.ledger.id)", to: "true" },
  { name: "an unbound wallet counts as bound", from: "if (read.ledgerId !== null && lc(read.ledgerId) === lc(rep.ledger.id)) {", to: "if (read.ledgerId === null || lc(read.ledgerId) === lc(rep.ledger.id)) {" },
  { name: "no payer is ever read", from: "for (let i = 0; i < payers.length; i++) {", to: "for (let i = 0; i < 0; i++) {" },
  { name: "a registry without code is not noticed", from: "if (!read.hasCode) {", to: "if (false) {" },
  { name: "an outage does not stop the payer reads", from: "if (UNKNOWN_CODES.has(code)) {\n          unread = payers.length - i - 1;", to: "if (false) {\n          unread = payers.length - i - 1;" },
  { name: "a junk payer read is believed", from: "if (!isPayerRead(r)) throw new Error(", to: "if (false) throw new Error(" },
];

describe("registry pin and payer binding mutation check", () => {
  it("the unmutated bundle passes every scenario (so a failure below is the mutation's doing)", async () => {
    expect(await trustProblems(await load(null))).toEqual([]);
  }, 60_000);

  it.each(MUTATIONS.map((m) => [m.name, m] as const))("is killed: %s", async (_name, m) => {
    const problems = await trustProblems(await load(m));
    expect(problems.length, `mutation "${m.name}" survived: no scenario noticed`).toBeGreaterThan(0);
  }, 60_000);
});
