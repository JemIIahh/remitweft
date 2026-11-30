import { vi } from "vitest";

// These tests exercise the UNPINNED build's behaviour (the real build now pins the deployed ReportAnchor).
vi.mock("@remitweft/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@remitweft/core")>();
  return { ...real, REPORT_ANCHOR: null };
});
import { execFile, execFileSync } from "node:child_process";
import { accessSync, constants, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { fixtureReader, type ChainReader } from "@remitweft/chain";
import { REPORT_ANCHOR } from "@remitweft/core";
import { OTHER_VERIFIER, TEST_VERIFIER } from "@remitweft/core/testkit";
import { EXIT, NO_PINNED_ANCHOR, runCli } from "../src/cli-main.js";
import { LIMITS } from "../src/index.js";
import { LOCAL_DIR } from "./helpers.js";
const REAL_PIN = /export const REPORT_ANCHOR: `0x\$\{string\}` \| null = (null|"0x[0-9a-f]{40}");/.exec(
  readFileSync(new URL("../../core/src/constants.ts", import.meta.url), "utf8"),
)?.[1] === "null" ? null : "pinned";
import { mainnetSmokeReport } from "./mainnet-report.js";
import { mainnetReader } from "./trust-scenarios.js";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(PKG, "dist/cli.mjs");
const BANNER = "LOCAL FIXTURE — chain facts below come from a recorded/synthetic file, not QIE mainnet.";

const report = (n: string) => join(LOCAL_DIR, `${n}.report.json`);
const chain = (n: string) => join(LOCAL_DIR, `${n}.chain.json`);
const work = mkdtempSync(join(tmpdir(), "remitweft-verify-cli-"));
const put = (name: string, text: string) => {
  const p = join(work, name);
  writeFileSync(p, text);
  return p;
};

interface Run { code: number; stdout: string; stderr: string }
const run = (args: string[], opts: { cwd?: string; timeout?: number } = {}): Promise<Run> =>
  new Promise((res) => {
    execFile("node", [CLI, ...args], { cwd: opts.cwd ?? work, timeout: opts.timeout ?? 60_000, env: { ...process.env, NO_COLOR: "" } }, (err, stdout, stderr) => {
      const code: unknown = err ? (err as { code?: unknown }).code : 0;
      res({ code: typeof code === "number" ? code : 99, stdout, stderr });
    });
  });
const lastLine = (s: string) => s.trimEnd().split("\n").pop() ?? "";

beforeAll(() => {
  // the tests exercise the BUILT single-file bundle, exactly what `npx remitweft-verify` runs
  execFileSync("node", [join(PKG, "scripts/build.mjs")], { cwd: PKG, stdio: "pipe" });
});

describe("built bundle", () => {
  it("is one file with a shebang, executable, and imports only node: built-ins (no workspace or npm dependency left)", () => {
    const text = readFileSync(CLI, "utf8");
    expect(text.startsWith("#!/usr/bin/env node\n")).toBe(true);
    expect(() => accessSync(CLI, constants.X_OK)).not.toThrow();
    // static `import ... from "x"` / `import "x"` at the start of a line, plus any import("x") / require("x") call
    const specifiers = [
      ...text.matchAll(/^(?:import|export)\b[^"'\n]*?(?:from\s*)?["']([^"']+)["'];?$/gm),
      ...text.matchAll(/\b(?:import|require)\(\s*["']([^"']+)["']\s*\)/g),
    ].map((m) => m[1] as string);
    expect(specifiers.sort()).toEqual(["node:crypto", "node:fs/promises"]);
    for (const s of specifiers) expect(s.startsWith("node:"), s).toBe(true);
    expect(text).not.toMatch(/@remitweft\/(core|chain)["']/);
    const pkg = JSON.parse(readFileSync(join(PKG, "package.json"), "utf8"));
    expect(pkg.dependencies).toBeUndefined();
    expect(pkg.bin).toEqual({ "remitweft-verify": "dist/cli.mjs" });
    expect(pkg.name).toBe("remitweft-verify");
    expect(pkg.files).toEqual(["dist/cli.mjs", "README.md"]);
  });

  it("runs directly as an executable from any directory", () => {
    const out = execFileSync(CLI, ["--version"], { cwd: work, encoding: "utf8" });
    expect(out.trim()).toBe(JSON.parse(readFileSync(join(PKG, "package.json"), "utf8")).version);
  });
});

describe("CLI: exit codes and human output", () => {
  it("VALID (simulated): exit 3, the fixture banner first, nine PASS lines, the registry line, the invoice table, the limits verbatim, the basis on the last line", async () => {
    const r = await run([report("s3-signed"), "--fixture", chain("s3-signed")]);
    expect(r.code).toBe(3);
    expect(r.stdout.trimEnd().split("\n").pop()).toBe("VALID (SIMULATED: local fixture, registry named by the chain file)");
    expect(r.stderr).toBe("");
    const lines = r.stdout.split("\n");
    expect(lines.slice(0, 4).join("\n")).toContain(BANNER);
    expect(lines[2]).toBe(`The registry trusted here is a SIMULATED contract, ${TEST_VERIFIER} (named by the chain file).`);
    expect(lines.filter((l) => l.startsWith("PASS  "))).toHaveLength(9);
    expect(r.stdout).toContain(`Registry     ${TEST_VERIFIER}  named by the chain file as the registry it trusts: simulated, not a pinned registry`);
    expect(r.stdout).toMatch(/INV-A\s+Acme Supplies Ltd\s+50\.00\s+50\.00\s+settled\s+IMPORTED \+ SIGNER/);
    expect(r.stdout).toMatch(/INV-B\s+Acme Supplies Ltd\s+50\.00\s+0\.00\s+outstanding\s+IMPORTED$/m);
    for (const b of [...LIMITS.proves, ...LIMITS.cannotProve]) expect(r.stdout).toContain(b);
    expect(lastLine(r.stdout)).toBe("VALID (SIMULATED: local fixture, registry named by the chain file)");
  });

  it("INVALID: exit 1, FAIL lines with codes and plain reasons, and the last line names the failed checks", async () => {
    const r = await run([report("s6-tampered-amount"), "--fixture", chain("s6-tampered-amount")]);
    expect(r.code).toBe(1);
    expect(r.stdout).toContain(BANNER);
    expect(r.stdout).toMatch(/^FAIL {2}Signed allocations \[SIGNER\] — 2 problems: /m);
    expect(r.stdout).toMatch(/^ {8}bad_signature {2}.*signature does not recover to the declared signer/m);
    expect(r.stdout).toMatch(/^ {8}report_hash_mismatch {2}the chain holds 0x[0-9a-f]{64} at seq 1, but this report hashes to 0x[0-9a-f]{64}/m);
    expect(r.stdout).toMatch(/^SKIP {2}Invoice result — Not checked: /m);
    expect(r.stdout).not.toMatch(/^Invoices$/m);
    expect(lastLine(r.stdout)).toBe("INVALID — 2 check(s) failed: signatures, anchor");
  });

  it("every named invalid fixture exits 1 with an INVALID last line", async () => {
    const names = ["s2-double-allocation", "s6-tampered-txhash", "s6-tampered-signer", "s6-extra-allocation", "s6-invoice-amount", "not-anchored", "event-not-on-chain", "payer-not-bound", "displaced-signature", "duplicate-uetr"];
    for (const n of names) {
      const r = await run([report(n), "--fixture", chain(n)]);
      expect(r.code, n).toBe(1);
      expect(lastLine(r.stdout), n).toMatch(/^INVALID — \d check\(s\) failed: /);
    }
  });

  it("UNDETERMINED: exit 2 when a chain read cannot be completed (here: a recorded receipt that is unreadable)", async () => {
    const fx = JSON.parse(readFileSync(chain("s3-signed"), "utf8"));
    fx.transactions[0].receipt.blockHash = "0x12";
    const r = await run([report("s3-signed"), "--fixture", put("broken.chain.json", JSON.stringify(fx))]);
    expect(r.code).toBe(2);
    expect(r.stdout).toMatch(/^\?\?\?\? {2}Transfers re-read from QIE \[CHAIN\] — could not be checked/m);
    expect(lastLine(r.stdout)).toMatch(/^UNDETERMINED — events could not be completed \(/);
  });

  it("UNDETERMINED: a mainnet report with an unreachable RPC exits 2, never 0", async () => {
    const p = put("mainnet.report.json", JSON.stringify(mainnetSmokeReport()));
    const r = await run([p, "--rpc", "http://127.0.0.1:9", "--anchor", TEST_VERIFIER], { timeout: 90_000 });
    expect(r.code).toBe(2);
    expect(r.stdout).not.toContain("LOCAL FIXTURE");
    expect(r.stdout).toContain(`Registry     ${TEST_VERIFIER}  supplied by the person running this verifier (not pinned)`);
    expect(r.stdout).toMatch(/^\?\?\?\? {2}Paying wallets bound on chain/m);
    expect(r.stdout).toMatch(/^\?\?\?\? {2}Transfers re-read from QIE/m);
    expect(r.stdout).toMatch(/^\?\?\?\? {2}On-chain anchor/m);
    expect(lastLine(r.stdout)).toBe("UNDETERMINED — payers, events, anchor could not be completed (the QIE RPC could not be reached, or its sources disagreed)");
    expect(r.stdout).not.toMatch(/^VALID$/m);
  }, 120_000);

  it("never prints colour codes when piped, with or without --no-color", async () => {
    for (const extra of [[], ["--no-color"]]) {
      const r = await run([report("s3-signed"), "--fixture", chain("s3-signed"), ...extra]);
      expect(r.stdout).not.toContain("\u001b");
    }
  });

  it("accepts --flag=value forms", async () => {
    const r = await run([report("s1-ambiguous"), `--fixture=${chain("s1-ambiguous")}`]);
    expect(r.code).toBe(3); // valid, but only against the simulated registry the chain file names
  });
});

describe("CLI: --json", () => {
  it("prints exactly the VerifyResult as JSON (and nothing else on stdout)", async () => {
    const r = await run([report("s3-signed"), "--fixture", chain("s3-signed"), "--json"]);
    expect(r.code).toBe(3);
    const j = JSON.parse(r.stdout);
    expect(Object.keys(j).sort()).toEqual(["checks", "contractPayers", "limits", "mode", "reportHash", "sources", "trust", "verdict", "view"]);
    expect(j.trust).toEqual({ anchor: TEST_VERIFIER, source: null, basis: "fixture-declared", pinned: false, simulated: true, localChain: false });
    expect(j.verdict).toBe("valid");
    expect(j.mode).toBe("local-fixture");
    expect(j.reportHash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(j.sources).toEqual({ min: 1, max: 1 });
    expect(j.checks.map((c: { id: string; status: string }) => `${c.id}:${c.status}`)).toEqual([
      "schema:pass", "ledger:pass", "payers:pass", "events:pass", "references:pass", "signatures:pass", "accounting:pass", "anchor:pass", "result:pass",
    ]);
    for (const c of j.checks) expect(Object.keys(c)).toEqual(expect.arrayContaining(["id", "title", "status", "plain", "codes"]));
    expect(j.view.invoices).toHaveLength(2);
    expect(j.limits).toEqual(LIMITS);
  });

  it("an invalid report: exit 1, view null, failing codes in the checks", async () => {
    const r = await run([report("not-anchored"), "--fixture", chain("not-anchored"), "--json"]);
    expect(r.code).toBe(1);
    const j = JSON.parse(r.stdout);
    expect(j.verdict).toBe("invalid");
    expect(j.view).toBeNull();
    expect(j.checks.find((c: { id: string }) => c.id === "anchor")).toMatchObject({ status: "fail", codes: ["not_anchored"], label: "CHAIN" });
  });
});

describe("CLI: mode and flag rules", () => {
  it("a mainnet report REFUSES --fixture (exit 2, nothing on stdout, no network touched)", async () => {
    const p = put("mainnet.report.json", JSON.stringify(mainnetSmokeReport()));
    const r = await run([p, "--fixture", chain("s3-signed")]);
    expect(r.code).toBe(2);
    expect(r.stdout).toBe("");
    expect(r.stderr).toMatch(/^remitweft-verify: refusing --fixture: a mainnet report is only ever checked against live QIE RPC/);
  });

  it("a local-fixture report REQUIRES --fixture", async () => {
    const r = await run([report("s3-signed")]);
    expect(r.code).toBe(2);
    expect(r.stdout).toBe("");
    expect(r.stderr).toMatch(/needs --fixture <chain\.json>/);
  });

  it("a local-fixture report refuses --rpc", async () => {
    const r = await run([report("s3-signed"), "--fixture", chain("s3-signed"), "--rpc", "https://rpc.example"]);
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/--rpc applies to mainnet reports only/);
  });

  it("rejects bad flags and values readably", async () => {
    expect((await run(["--bogus"])).stderr).toMatch(/unknown option --bogus/);
    expect((await run([report("s3-signed"), "--rpc"])).stderr).toMatch(/--rpc needs a value/);
    expect((await run([report("s3-signed"), "--rpc", "ftp://x"])).stderr).toMatch(/--rpc needs an http\(s\) URL/);
    expect((await run([report("s3-signed"), report("s1-ambiguous")])).stderr).toMatch(/only one report file/);
    for (const args of [["--bogus"], []]) expect((await run(args)).code).toBe(2);
  });

  it("--help prints usage with the exit codes and exits 0", async () => {
    const r = await run(["--help"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/Usage: remitweft-verify <report\.json>/);
    expect(r.stdout).toMatch(/the exit code is the machine-readable truth/);
    expect(r.stdout).toMatch(/^ {2}0 {2}valid, against the registry pinned in this build/m);
    expect(r.stdout).toMatch(/^ {2}3 {2}valid, but only against a simulated \(local-fixture\) registry, a registry that is supplied or configured \(not pinned\),/m);
    expect(r.stdout).toMatch(/or read from a node on this machine/);
    expect(r.stdout).toMatch(/^ {2}1 {2}invalid/m);
    expect(r.stdout).toMatch(/^ {2}2 {2}undetermined/m);
  });
});

describe("CLI: bad input is a readable message, never a stack trace", () => {
  const noStack = (s: string) => {
    expect(s).not.toMatch(/\n\s+at /);
    expect(s).not.toMatch(/Error:/);
    expect(s.trim().split("\n")).toHaveLength(1);
  };

  it("missing file", async () => {
    const r = await run([join(work, "nope.json")]);
    expect(r.code).toBe(2);
    expect(r.stdout).toBe("");
    expect(r.stderr).toMatch(/^remitweft-verify: cannot read report file ".*nope\.json": no such file\n$/);
    noStack(r.stderr);
  });

  it("a directory", async () => {
    const r = await run([work]);
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/is not a file/);
    noStack(r.stderr);
  });

  it("not JSON", async () => {
    const r = await run([put("garbage.json", "{ this is not json")]);
    expect(r.code).toBe(2);
    expect(r.stdout).toBe("");
    expect(r.stderr).toMatch(/garbage\.json" not valid JSON: /);
    noStack(r.stderr);
  });

  it("empty file", async () => {
    const r = await run([put("empty.json", "")]);
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/not valid JSON/);
  });

  it("missing or garbage fixture file", async () => {
    const a = await run([report("s3-signed"), "--fixture", join(work, "nope.chain.json")]);
    expect(a.code).toBe(2);
    expect(a.stderr).toMatch(/cannot read fixture file/);
    const b = await run([report("s3-signed"), "--fixture", put("x.chain.json", "[1,2]")]);
    expect(b.code).toBe(2);
    expect(b.stderr).toMatch(/is not a chain fixture/);
    noStack(b.stderr);
    const c = await run([report("s3-signed"), "--fixture", put("y.chain.json", "{{")]);
    expect(c.code).toBe(2);
    expect(c.stderr).toMatch(/fixture ".*y\.chain\.json" is not valid JSON/);
  });

  it("valid JSON that is not a report is INVALID (exit 1), decided without any network or fixture", async () => {
    const r = await run([put("obj.json", "{}")]);
    expect(r.code).toBe(1);
    expect(r.stdout).toMatch(/^FAIL {2}Report format — /m);
    expect(lastLine(r.stdout)).toBe("INVALID — 1 check(s) failed: schema");
    const arr = await run([put("arr.json", "[]")]);
    expect(arr.code).toBe(1);
    const num = await run([put("num.json", "42")]);
    expect(num.code).toBe(1);
  });

  it("a key repeated in the JSON text is INVALID, not silently resolved", async () => {
    const text = readFileSync(report("s3-signed"), "utf8").replace('"seq": 1,', '"seq": 1,\n  "seq": 1,');
    const r = await run([put("dup.json", text), "--fixture", chain("s3-signed")]);
    expect(r.code).toBe(1);
    expect(r.stdout).toMatch(/report\.seq: this key appears more than once/);
  });
});

describe("runCli in-process: which reader is used", () => {
  const io = (over: Partial<Parameters<typeof runCli>[1]> = {}) => {
    const out: string[] = [];
    const errs: string[] = [];
    return { out, errs, io: { stdout: (s: string) => void out.push(s), stderr: (s: string) => void errs.push(s), env: {}, stdoutIsTTY: false, ...over } };
  };
  const mainnetPath = () => put("m.report.json", JSON.stringify(mainnetSmokeReport()));
  const downReader = (calls: string[][]): ((urls: string[]) => ChainReader) => (urls) => {
    calls.push(urls);
    const nope = async (): Promise<never> => { throw new Error("offline"); };
    const down = { kind: "live" as const, trustedAnchor: null, chainId: nope, headBlock: nope, readTransferEvent: nope, readAnchor: nope, readLatestSeq: nope, readPayerLedger: nope };
    return down;
  };

  it("a mainnet report always goes to the live reader: the pinned RPCs by default, --rpc overrides", async () => {
    const calls: string[][] = [];
    const a = io({ makeLiveReader: downReader(calls) });
    expect(await runCli([mainnetPath(), "--anchor", TEST_VERIFIER], a.io)).toBe(EXIT.undetermined);
    const b = io({ makeLiveReader: downReader(calls) });
    await runCli([mainnetPath(), "--anchor", TEST_VERIFIER, "--rpc", "https://a.example", "--rpc=https://b.example"], b.io);
    expect(calls).toEqual([[], ["https://a.example", "https://b.example"]]);
  });

  it("a mainnet report never touches the live reader when --fixture is present", async () => {
    const calls: string[][] = [];
    const a = io({ makeLiveReader: downReader(calls) });
    expect(await runCli([mainnetPath(), "--fixture", chain("s3-signed")], a.io)).toBe(EXIT.usage);
    expect(calls).toEqual([]);
  });

  it("a local-fixture report never builds a live reader", async () => {
    const calls: string[][] = [];
    const a = io({ makeLiveReader: downReader(calls) });
    expect(await runCli([report("s3-signed"), "--fixture", chain("s3-signed")], a.io)).toBe(EXIT.validNotPinned);
    expect(calls).toEqual([]);
    expect(a.out.join("")).toContain(BANNER);
  });

  it("colour is used only on a TTY without NO_COLOR", async () => {
    const tty = io({ stdoutIsTTY: true });
    await runCli([report("s3-signed"), "--fixture", chain("s3-signed")], tty.io);
    expect(tty.out.join("")).toContain("\u001b[");
    const noColorEnv = io({ stdoutIsTTY: true, env: { NO_COLOR: "1" } });
    await runCli([report("s3-signed"), "--fixture", chain("s3-signed")], noColorEnv.io);
    expect(noColorEnv.out.join("")).not.toContain("\u001b");
    const flag = io({ stdoutIsTTY: true });
    await runCli([report("s3-signed"), "--fixture", chain("s3-signed"), "--no-color"], flag.io);
    expect(flag.out.join("")).not.toContain("\u001b");
    void fixtureReader;
  });
});

describe("CLI: the registry a mainnet report is checked against (R1)", () => {
  const io = (over: Partial<Parameters<typeof runCli>[1]> = {}) => {
    const out: string[] = [];
    const errs: string[] = [];
    return { out, errs, io: { stdout: (s: string) => void out.push(s), stderr: (s: string) => void errs.push(s), env: {}, stdoutIsTTY: false, ...over } };
  };
  const mainnetPath = () => put("m.report.json", JSON.stringify(mainnetSmokeReport()));

  it.skipIf(REPORT_ANCHOR !== null)("with no pinned address and no --anchor a mainnet report exits 2 with exactly the pinned-address sentence, and nothing else happens", async () => {
    const built: string[][] = [];
    const a = io({ makeLiveReader: (urls) => { built.push(urls); return mainnetReader(mainnetSmokeReport()); } });
    expect(await runCli([mainnetPath()], a.io)).toBe(EXIT.usage);
    expect(a.errs.join("")).toBe(NO_PINNED_ANCHOR + "\n");
    expect(NO_PINNED_ANCHOR).toBe("This build pins no ReportAnchor address yet. Pass --anchor <address> to name the registry you trust.");
    expect(a.out.join("")).toBe("");
    expect(built).toEqual([]);
  });

  // The BUILT bundle carries the real constant (no vi.mock reaches a child process): once the deployed ReportAnchor is
  // pinned, a mainnet report with no --anchor goes to live QIE instead, so this unpinned-build check no longer applies.
  it.skipIf(REAL_PIN !== null)("the built bundle says the same, as one plain line", async () => {
    if (REPORT_ANCHOR !== null) return;
    const r = await run([mainnetPath()]);
    expect(r.code).toBe(2);
    expect(r.stdout).toBe("");
    expect(r.stderr).toBe(NO_PINNED_ANCHOR + "\n");
  });

  it("--anchor names the trusted registry: the output says it was supplied, not pinned, and the live reader reads only that address", async () => {
    const report = mainnetSmokeReport();
    const reader = mainnetReader(report);
    const a = io({ makeLiveReader: () => reader });
    expect(await runCli([mainnetPath(), "--anchor", TEST_VERIFIER.toUpperCase().replace("0X", "0x")], a.io)).toBe(EXIT.validNotPinned);
    const out = a.out.join("");
    expect(out).toContain(`Registry     ${TEST_VERIFIER}  supplied by the person running this verifier (not pinned)`);
    expect(lastLine(out)).toBe("VALID (registry supplied by you, not pinned)");
    expect(reader.registries.length).toBeGreaterThan(0);
    expect(reader.registries.every((r) => r === TEST_VERIFIER)).toBe(true);
  });

  it("a mainnet report naming another registry than the one --anchor trusts is INVALID, and that registry is never read", async () => {
    const report = mainnetSmokeReport();
    const reader = mainnetReader(report);
    const a = io({ makeLiveReader: () => reader });
    expect(await runCli([mainnetPath(), "--anchor", OTHER_VERIFIER], a.io)).toBe(EXIT.invalid);
    const out = a.out.join("");
    expect(out).toMatch(/^FAIL {2}Ledger identity and registry \[?.*wrong_verifier/ms);
    expect(lastLine(out)).toBe("INVALID — 1 check(s) failed: ledger");
    expect(reader.calls.filter((c) => c.startsWith("anchor:") || c.startsWith("payer:"))).toEqual([]);
  });

  it("--json says which registry was trusted and on what basis", async () => {
    const a = io({ makeLiveReader: () => mainnetReader(mainnetSmokeReport()) });
    await runCli([mainnetPath(), "--anchor", TEST_VERIFIER, "--json"], a.io);
    expect(JSON.parse(a.out.join("")).trust).toEqual({ anchor: TEST_VERIFIER, source: "user-supplied", basis: "supplied", pinned: false, simulated: false, localChain: false });
  });

  it("--anchor must be a 20-byte address", async () => {
    for (const bad of ["0x1234", "nope", "0x" + "g".repeat(40)]) {
      const a = io();
      expect(await runCli([mainnetPath(), "--anchor", bad], a.io)).toBe(EXIT.usage);
      expect(a.errs.join("")).toMatch(/--anchor needs a 20-byte 0x address/);
    }
    const missing = io();
    expect(await runCli([mainnetPath(), "--anchor"], missing.io)).toBe(EXIT.usage);
    expect(missing.errs.join("")).toMatch(/--anchor needs a value/);
  });

  // Runs the BUILT bundle with --anchor on a fixture: valid only in an unpinned build (a pinned build refuses an --anchor that
  // is not the pin, exit 2). The same rules are covered in-process for both builds by trust.test.ts and n2-pinned.test.ts.
  it.skipIf(REAL_PIN !== null)("a local-fixture report is checked against the registry its chain file trusts (the banner names it); an --anchor must agree with it", async () => {
    const own = await run([report("wrong-verifier"), "--fixture", chain("wrong-verifier")]);
    expect(own.code).toBe(1); // no flag needed: the chain file trusts 0x..aa and this report names 0x..bb
    expect(own.stdout).toContain(`The registry trusted here is a SIMULATED contract, ${TEST_VERIFIER} (named by the chain file).`);
    expect(own.stdout).toMatch(/wrong_verifier {2}the report names 0x0+bb as its ReportAnchor, but the registry this chain file trusts is 0x0+aa/);
    expect(lastLine(own.stdout)).toBe("INVALID — 1 check(s) failed: ledger");
    const pinned = await run([report("wrong-verifier"), "--fixture", chain("wrong-verifier"), "--anchor", TEST_VERIFIER]);
    expect(pinned.code).toBe(1);
    expect(pinned.stdout).toMatch(/wrong_verifier {2}the report names 0x0+bb as its ReportAnchor, but the registry this verifier trusts is 0x0+aa/);
    expect(pinned.stdout).toContain(`Registry     ${TEST_VERIFIER}  supplied by the person running this verifier (not pinned)`);
    expect(lastLine(pinned.stdout)).toBe("INVALID — 1 check(s) failed: ledger");
    // a different --anchor is not believed over the chain file's: UNDETERMINED, with a plain reason (REVIEW2 N2.4)
    const told = await run([report("wrong-verifier"), "--fixture", chain("wrong-verifier"), "--anchor", OTHER_VERIFIER]);
    expect(told.code).toBe(2);
    expect(told.stdout).toMatch(/trust_conflict {2}the registry you named is 0x0+bb, but this chain file says it trusts 0x0+aa: they must be the same address/);
    expect(lastLine(told.stdout)).toMatch(/^UNDETERMINED — ledger could not be completed \(the registry you named and the registry the chain file trusts are different/);
    // the same address named twice is fine; the pass is still simulated, so exit 3
    const same = await run([report("s3-signed"), "--fixture", chain("s3-signed"), "--anchor", TEST_VERIFIER]);
    expect(same.code).toBe(3);
    expect(lastLine(same.stdout)).toBe("VALID (SIMULATED: local fixture, registry supplied by you)");
  });

  // Runs the BUILT bundle with --anchor on a fixture: valid only in an unpinned build (a pinned build refuses an --anchor that
  // is not the pin, exit 2). The same rules are covered in-process for both builds by trust.test.ts and n2-pinned.test.ts.
  it.skipIf(REAL_PIN !== null)("a chain file that names no trusted registry leaves the verdict UNDETERMINED, with the banner saying so; --anchor supplies one", async () => {
    const stripped = JSON.parse(readFileSync(chain("s3-signed"), "utf8")) as Record<string, unknown>;
    delete stripped.trustedAnchor;
    const file = put("no-trust.chain.json", JSON.stringify(stripped));
    const r = await run([report("s3-signed"), "--fixture", file]);
    expect(r.code).toBe(2);
    expect(r.stdout).toContain("No registry is trusted for this run: the chain file names none");
    expect(r.stdout).toContain("(none: this chain file names no trusted registry; pass --anchor <address> to name one)");
    expect(r.stdout).toMatch(/^\?{4} {2}Ledger identity and registry/m);
    expect(lastLine(r.stdout)).toMatch(/^UNDETERMINED/);
    const supplied = await run([report("s3-signed"), "--fixture", file, "--anchor", TEST_VERIFIER]);
    expect(supplied.code).toBe(3);
    expect(lastLine(supplied.stdout)).toBe("VALID (SIMULATED: local fixture, registry supplied by you)");
    // with no registry named by the chain file, a different --anchor is simply the one trusted: the report names another, so it is invalid
    const other = await run([report("s3-signed"), "--fixture", file, "--anchor", OTHER_VERIFIER]);
    expect(other.code).toBe(1);
  });
});

describe("CLI: the report text is parsed strictly (R9)", () => {
  it("a __proto__ key, a non-finite number and an inexact integer in the file are INVALID (exit 1), naming the path", async () => {
    const text = readFileSync(report("s3-signed"), "utf8");
    const cases: [string, string, RegExp][] = [
      ['"seq": 1,', '"seq": 1,\n  "__proto__": {"x": 1},', /report\.__proto__: the key "__proto__" is not allowed/],
      ['"seq": 1,', '"seq": 1e999,\n  "x": 0,', /report\.seq: this number is not finite/],
      [/"blockNumber": \d+/.source, '"blockNumber": 9007199254740993', /too large to be read exactly/],
    ];
    for (const [from, to, want] of cases) {
      const bad = text.replace(new RegExp(from), to);
      expect(bad).not.toBe(text);
      const r = await run([put("strict.json", bad), "--fixture", chain("s3-signed")]);
      expect(r.code, to).toBe(1);
      expect(r.stdout, to).toMatch(want);
      expect(lastLine(r.stdout)).toBe("INVALID — 1 check(s) failed: schema");
    }
  });

  it("the CLI never goes through JSON.parse then verifyReport: first-wins and last-wins duplicates are both INVALID", async () => {
    const text = readFileSync(report("s3-signed"), "utf8");
    for (const [a, b] of [["50000000", "999000000"], ["999000000", "50000000"]]) {
      const dup = text.replace('"amount": "50000000"', `"amount": "${a}",\n  "amount": "${b}"`);
      expect(dup).not.toBe(text);
      const r = await run([put("dup-amount.json", dup), "--fixture", chain("s3-signed")]);
      expect(r.code).toBe(1);
      expect(r.stdout).toMatch(/\.amount: this key appears more than once/);
    }
  });
});
