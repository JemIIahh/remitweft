import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkReportRules, fromReport, ledgerIdOf, parseReport } from "@remitweft/core";
import { PAYER, TEST_VERIFIER, TREASURY, TWO_EQUAL, ONE_P, makeEnv } from "./helpers.js";

describe("init", () => {
  it("writes a workspace holding a draft remitweft.report/v1 and prints the ledgerId", async () => {
    const env = makeEnv();
    const r = await env.init(["--json"]);
    expect(r.code).toBe(0);
    const j = r.json();
    expect(j.ledgerId).toBe(ledgerIdOf(TREASURY, j.salt));
    const file = JSON.parse(env.read("remitweft.ledger.json"));
    expect(file.schema).toBe("remitweft.workspace/v1");
    expect(file.report.schema).toBe("remitweft.report/v1");
    expect(file.report.mode).toBe("local-fixture");
    expect(file.report.ledger).toEqual({ id: j.ledgerId, owner: TREASURY, salt: j.salt, payers: [PAYER], signers: [TREASURY] });
    expect(file.report.verifier).toBe(TEST_VERIFIER);
    // the draft is a real report: the engine's own parser and rules accept it
    const report = parseReport(JSON.stringify(file.report));
    expect((await checkReportRules(report)).ok).toBe(true);
    expect(fromReport(report).cfg.ledger.id).toBe(j.ledgerId);
  });

  it("human output shows the ledger id and the fixture banner", async () => {
    const env = makeEnv();
    const r = await env.init();
    expect(r.out).toMatch(/ledgerId\s+0x[0-9a-f]{64}/);
    expect(r.out).toContain("LOCAL FIXTURE MODE");
  });

  it("uses a random salt (from deps) when --salt is omitted, and records it", async () => {
    const env = makeEnv();
    const r = await env.run(["init", "--owner", TREASURY, "--payer", PAYER, "--signer", TREASURY, "--verifier", TEST_VERIFIER, "--json"]);
    expect(r.code).toBe(0);
    const j = r.json();
    expect(j.salt).toMatch(/^0x[0-9a-f]{64}$/);
    expect(j.mode).toBe("mainnet");
    expect(JSON.parse(env.read("remitweft.ledger.json")).report.ledger.salt).toBe(j.salt);
  });

  it("refuses to overwrite a workspace without --force", async () => {
    const env = makeEnv();
    await env.init();
    const again = await env.init();
    expect(again.code).toBe(1);
    expect(again.err).toContain("already exists");
    expect((await env.init(["--force"])).code).toBe(0);
  });

  it("--ledger-file puts the workspace elsewhere", async () => {
    const env = makeEnv();
    expect((await env.init(["--ledger-file", "other.json"])).code).toBe(0);
    expect(env.read("other.json")).toContain("remitweft.workspace/v1");
    expect((await env.run(["status", "--ledger-file", "other.json"])).code).toBe(0);
    expect((await env.run(["status"])).err).toContain("no ledger workspace");
  });

  it.each([
    [["--owner", "0x123"], /not a valid address/],
    [["--owner", "0x" + "0".repeat(40)], /not a valid address/],
    [["--payer", "nope"], /not a valid address/],
    [["--verifier", "0xF39FD6E51AAD88F6F4CE6AB8827279CFFFB92266"], /checksum/], // wrong mixed case is refused
    [["--salt", "0x1234"], /32 bytes/],
    [["--mode", "testnet"], /mainnet or local-fixture/],
  ])("rejects bad input %j", async (override, why) => {
    const env = makeEnv();
    const base: Record<string, string> = { "--owner": TREASURY, "--payer": PAYER, "--signer": TREASURY, "--verifier": TEST_VERIFIER };
    for (let i = 0; i < override.length; i += 2) base[override[i] as string] = override[i + 1] as string;
    const r = await env.run(["init", ...Object.entries(base).flat()]);
    expect(r.code).toBeGreaterThan(0);
    expect(r.err).toMatch(why);
  });

  it("needs owner, verifier, a payer and a signer (usage error, exit 2)", async () => {
    const env = makeEnv();
    for (const args of [
      ["init", "--payer", PAYER, "--signer", TREASURY, "--verifier", TEST_VERIFIER],
      ["init", "--owner", TREASURY, "--payer", PAYER, "--signer", TREASURY],
      ["init", "--owner", TREASURY, "--signer", TREASURY, "--verifier", TEST_VERIFIER],
      ["init", "--owner", TREASURY, "--payer", PAYER, "--verifier", TEST_VERIFIER],
    ]) {
      const r = await env.run(args);
      expect(r.code).toBe(2);
    }
  });

  it("accepts several payers/signers, repeated or comma-separated", async () => {
    const env = makeEnv();
    const p2 = "0x00000000000000000000000000000000000000b2";
    const r = await env.run(["init", "--owner", TREASURY, "--payer", PAYER, "--payer", p2, "--signer", `${TREASURY},${p2}`, "--verifier", TEST_VERIFIER, "--json"]);
    expect(r.code).toBe(0);
    expect(r.json().payers).toEqual([PAYER, p2].sort());
    expect(r.json().signers).toEqual([TREASURY, p2].sort());
  });
});

describe("workspace file", () => {
  it("a damaged or foreign file is refused with a plain message", async () => {
    const env = makeEnv();
    await env.init();
    writeFileSync(env.path("remitweft.ledger.json"), "not json");
    expect((await env.run(["status"])).err).toContain("not valid JSON");
    writeFileSync(env.path("remitweft.ledger.json"), JSON.stringify({ schema: "remitweft.report/v1" }));
    expect((await env.run(["status"])).err).toContain("not a RemitWeft workspace");
  });

  it("a hand-edited ledger id is caught on load", async () => {
    const env = makeEnv();
    await env.init();
    const f = JSON.parse(readFileSync(env.path("remitweft.ledger.json"), "utf8"));
    f.report.ledger.id = "0x" + "ab".repeat(32);
    writeFileSync(env.path("remitweft.ledger.json"), JSON.stringify(f));
    const r = await env.run(["status"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("damaged");
  });

  it("any way of damaging the report ends in one plain 'damaged' line, never a stack trace (the engine refuses by throwing)", async () => {
    const edits: Array<[string, (f: any) => void]> = [ // eslint-disable-line @typescript-eslint/no-explicit-any
      ["report is null", (f) => void (f.report = null)],
      ["report is a string", (f) => void (f.report = "x")],
      ["ledger id is another value", (f) => void (f.report.ledger.id = "0x" + "ab".repeat(32))],
      ["ledger is missing", (f) => void delete f.report.ledger],
      ["payers is not a list", (f) => void (f.report.ledger.payers = "nope")],
      ["schema inside the report is wrong", (f) => void (f.report.schema = "remitweft.report/v0")],
      ["a stray field in the report", (f) => void (f.report.surprise = { a: 1 })],
    ];
    for (const [name, edit] of edits) {
      const env = makeEnv();
      await env.init();
      env.write("a.xml", TWO_EQUAL);
      await env.run(["import", "a.xml", "--source", "sample"]);
      const f = JSON.parse(env.read("remitweft.ledger.json"));
      edit(f);
      env.write("remitweft.ledger.json", JSON.stringify(f));
      for (const args of [["status"], ["status", "--offline", "--json"], ["pay", "INV-A"], ["report", "build", "--seq", "1"]]) {
        const r = await env.run(args);
        // today the engine may accept a harmless edit (a stray field); what must never happen is a crash dressed as an error
        expect(r.err, `${name}: ${args.join(" ")}`).not.toMatch(/\n\s+at |unexpected failure|TypeError|RangeError|Cannot read/);
        if (r.code !== 0 && args.includes("--json")) {
          // --json reports the same plain message as JSON on stdout
          const j = r.json();
          expect(j.ok, `${name}: ${args.join(" ")}`).toBe(false);
          expect(j.error.message, `${name}: ${args.join(" ")}`).toMatch(/(damaged|not a RemitWeft workspace)/);
        } else if (r.code !== 0) {
          expect(r.err.trim().split("\n"), `${name}: ${args.join(" ")}`).toHaveLength(1);
          expect(r.err, `${name}: ${args.join(" ")}`).toMatch(/^error: .*(damaged|not a RemitWeft workspace)/);
        }
      }
    }
  });

  it("imports and re-imports leave the file byte-identical (idempotent, no timestamps in the draft)", async () => {
    const env = makeEnv();
    await env.init();
    env.write("a.xml", TWO_EQUAL);
    await env.run(["import", "a.xml", "--source", "sample"]);
    const once = env.read("remitweft.ledger.json");
    const again = await env.run(["import", "a.xml", "--source", "sample"]);
    expect(again.code).toBe(0);
    expect(env.read("remitweft.ledger.json")).toBe(once);
    env.write("b.xml", ONE_P);
    await env.run(["import", "b.xml", "--source", "sample"]);
    expect(env.read("remitweft.ledger.json")).not.toBe(once);
  });
});
