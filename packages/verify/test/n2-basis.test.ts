/**
 * REVIEW2 N2: a VALID verdict carries its trust basis. Exit 0 means valid against the PINNED registry and the live chain, and
 * nothing else; a pass against a simulated (local-fixture) or a supplied registry is exit 3, says so on its last line, and says
 * so in the JSON (`pinned`, `simulated`). These are the reviewer's proofs of concept (review2-trust.test.ts), inverted.
 * This file runs against the real constants (nothing pinned yet); n2-pinned.test.ts runs the same questions with a pin.
 */
import { vi } from "vitest";

// These tests exercise the UNPINNED build's behaviour (the real build now pins the deployed ReportAnchor).
vi.mock("@remitweft/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@remitweft/core")>();
  return { ...real, REPORT_ANCHOR: null };
});
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { REPORT_ANCHOR } from "@remitweft/core";
import { OTHER_VERIFIER, TEST_VERIFIER } from "@remitweft/core/testkit";
import { EXIT, isLoopbackUrl, runCli } from "../src/cli-main.js";
import { LOCAL_DIR } from "./helpers.js";
import { mainnetSmokeReport } from "./mainnet-report.js";
import { mainnetReader } from "./trust-scenarios.js";

const work = mkdtempSync(join(tmpdir(), "remitweft-n2-"));
const put = (name: string, text: string) => {
  const p = join(work, name);
  writeFileSync(p, text);
  return p;
};
const report = (n: string) => join(LOCAL_DIR, `${n}.report.json`);
const chain = (n: string) => join(LOCAL_DIR, `${n}.chain.json`);
const lastLine = (s: string) => s.trimEnd().split("\n").pop() ?? "";
const noTrustChain = () => {
  const c = JSON.parse(readFileSync(chain("s3-signed"), "utf8")) as Record<string, unknown>;
  delete c.trustedAnchor;
  return put("no-trust.chain.json", JSON.stringify(c));
};

interface Out { code: number; out: string; err: string; built: string[][] }
async function cli(args: string[], reader?: () => ReturnType<typeof mainnetReader>): Promise<Out> {
  const out: string[] = [];
  const err: string[] = [];
  const built: string[][] = [];
  const code = await runCli(args, {
    stdout: (s) => void out.push(s),
    stderr: (s) => void err.push(s),
    env: {},
    stdoutIsTTY: false,
    makeLiveReader: (urls) => {
      built.push(urls);
      if (!reader) throw new Error("a live reader was built");
      return reader();
    },
  });
  return { code, out: out.join(""), err: err.join(""), built };
}
const json = (o: Out) => JSON.parse(o.out) as { verdict: string; mode: string; trust: { anchor: string | null; source: string | null; basis: string; pinned: boolean; simulated: boolean } };

describe("the build under test pins nothing (so every pass below is a weaker one)", () => {
  it("REPORT_ANCHOR is null here", () => expect(REPORT_ANCHOR).toBeNull());
});

describe("N2(a): a local-fixture pass handed to --anchor is not a live mainnet pass", () => {
  it("the reviewer's proof, inverted: the same --anchor gives different exit codes, `simulated` and last lines for a fixture run and a mainnet run", async () => {
    const fx = await cli([report("s3-signed"), "--fixture", chain("s3-signed"), "--anchor", TEST_VERIFIER, "--json"]);
    const live = mainnetSmokeReport();
    const mn = await cli([put("m.report.json", JSON.stringify(live)), "--anchor", TEST_VERIFIER, "--json"], () => mainnetReader(live));
    expect(fx.code).toBe(EXIT.validNotPinned);
    expect(mn.code).toBe(EXIT.validNotPinned);
    expect(fx.code).toBe(3);
    // neither is exit 0, and the two runs are no longer byte-identical in their trust block
    expect(json(fx).trust).toEqual({ anchor: TEST_VERIFIER, source: "user-supplied", basis: "supplied", pinned: false, simulated: true, localChain: false });
    expect(json(mn).trust).toEqual({ anchor: TEST_VERIFIER, source: "user-supplied", basis: "supplied", pinned: false, simulated: false, localChain: false });
    expect(json(fx).trust).not.toEqual(json(mn).trust);
    expect(json(fx).verdict).toBe("valid");
    expect(json(mn).verdict).toBe("valid");
  });

  it("the human output names the basis on its last line", async () => {
    const fx = await cli([report("s3-signed"), "--fixture", chain("s3-signed")]);
    expect(fx.code).toBe(3);
    expect(lastLine(fx.out)).toBe("VALID (SIMULATED: local fixture, registry named by the chain file)");
    const fxAnchor = await cli([report("s3-signed"), "--fixture", chain("s3-signed"), "--anchor", TEST_VERIFIER]);
    expect(lastLine(fxAnchor.out)).toBe("VALID (SIMULATED: local fixture, registry supplied by you)");
    const live = mainnetSmokeReport();
    const mn = await cli([put("m2.report.json", JSON.stringify(live)), "--anchor", TEST_VERIFIER], () => mainnetReader(live));
    expect(mn.code).toBe(3);
    expect(lastLine(mn.out)).toBe("VALID (registry supplied by you, not pinned)");
  });

  it("a bare VALID line never appears in a build that pins nothing", async () => {
    for (const args of [[report("s3-signed"), "--fixture", chain("s3-signed")], [report("s4-partial-referenced"), "--fixture", chain("s4-partial-referenced")], [report("s1-ambiguous"), "--fixture", chain("s1-ambiguous")]]) {
      const r = await cli(args);
      expect(r.code, args[0]).toBe(3);
      expect(lastLine(r.out), args[0]).not.toBe("VALID");
      expect(lastLine(r.out), args[0]).toMatch(/^VALID \(SIMULATED: /);
    }
  });
});

describe("the exit codes: 0 pinned, 3 valid but weaker, 1 invalid, 2 undetermined", () => {
  it("1 and 2 are unchanged", async () => {
    expect((await cli([report("s6-tampered-amount"), "--fixture", chain("s6-tampered-amount")])).code).toBe(1);
    expect((await cli([report("wrong-verifier"), "--fixture", chain("wrong-verifier")])).code).toBe(1);
    expect((await cli([report("s3-signed"), "--fixture", noTrustChain()])).code).toBe(2); // no registry named anywhere
    expect((await cli([report("s3-signed")])).code).toBe(2); // usage: a local-fixture report needs --fixture
  });

  it("the codes are distinct and documented in the usage text", async () => {
    expect(new Set([EXIT.valid, EXIT.invalid, EXIT.undetermined, EXIT.validNotPinned]).size).toBe(4);
    const help = await cli(["--help"]);
    expect(help.out).toContain("the exit code is the machine-readable truth");
    expect(help.out).toMatch(/^ {2}3 {2}valid, but only against a simulated/m);
  });

  it("a mainnet report with no pinned build and no --anchor is refused before anything is built or read", async () => {
    const r = await cli([put("m3.report.json", JSON.stringify(mainnetSmokeReport()))]);
    expect(r.code).toBe(2);
    expect(r.built).toEqual([]);
  });
});

describe("N2.4: two registries named for one recorded run must be the same one", () => {
  it("a --anchor that differs from the chain file's registry is UNDETERMINED with a plain reason, and nothing is read", async () => {
    const r = await cli([report("s3-signed"), "--fixture", chain("s3-signed"), "--anchor", OTHER_VERIFIER, "--json"]);
    expect(r.code).toBe(EXIT.undetermined);
    const j = json(r);
    expect(j.verdict).toBe("undetermined");
    expect(j.trust).toEqual({ anchor: null, source: null, basis: "none", pinned: false, simulated: true, localChain: false });
    const human = await cli([report("s3-signed"), "--fixture", chain("s3-signed"), "--anchor", OTHER_VERIFIER]);
    expect(human.out).toContain(`trust_conflict  the registry you named is ${OTHER_VERIFIER}, but this chain file says it trusts ${TEST_VERIFIER}: they must be the same address`);
    expect(lastLine(human.out)).toMatch(/^UNDETERMINED — ledger could not be completed \(the registry you named and the registry the chain file trusts are different/);
  });

  it("the same address (in any letter case) is fine, and it is still a simulated pass", async () => {
    for (const form of [TEST_VERIFIER, "0x" + TEST_VERIFIER.slice(2).toUpperCase()]) {
      const r = await cli([report("s3-signed"), "--fixture", chain("s3-signed"), "--anchor", form]);
      expect(r.code, form).toBe(3);
      expect(lastLine(r.out), form).toBe("VALID (SIMULATED: local fixture, registry supplied by you)");
    }
  });

  it("with a chain file that names no registry, --anchor is the registry (a report that names another one is then INVALID)", async () => {
    const ok = await cli([report("s3-signed"), "--fixture", noTrustChain(), "--anchor", TEST_VERIFIER]);
    expect(ok.code).toBe(3);
    const bad = await cli([report("s3-signed"), "--fixture", noTrustChain(), "--anchor", OTHER_VERIFIER]);
    expect(bad.code).toBe(1);
  });

  it("the usage text and the comments say what the code does", async () => {
    const help = (await cli(["--help"])).out;
    expect(help).toContain("if you also pass");
    expect(help).toContain("--anchor, the two must be the same address, otherwise the result is UNDETERMINED");
    expect(help).not.toContain("additionally demands");
  });
});

describe("a rehearsal on a node on this machine says so (this build pins nothing, so --anchor names the registry as before)", () => {
  const live = () => mainnetSmokeReport();
  const run = (rpcs: string[]) => {
    const report = live();
    return cli([put("local.report.json", JSON.stringify(report)), "--anchor", TEST_VERIFIER, ...rpcs.flatMap((u) => ["--rpc", u])], () => mainnetReader(report));
  };

  it("every RPC on this machine: exit 3 and the last line ends 'local chain'", async () => {
    for (const rpcs of [["http://127.0.0.1:8545"], ["http://localhost:8545"], ["http://[::1]:8545"], ["http://127.0.0.1:8545", "http://localhost:8546"]]) {
      const r = await run(rpcs);
      expect(r.code, rpcs.join(" ")).toBe(3);
      expect(lastLine(r.out), rpcs.join(" ")).toBe("VALID (registry supplied by you, not pinned; local chain)");
    }
  });

  it("a mixed list (a node on this machine and a remote one) is refused: it is neither a rehearsal nor a live check", async () => {
    for (const rpcs of [["http://127.0.0.1:8545", "https://my.rpc.example"], ["https://my.rpc.example", "http://localhost:8545"]]) {
      const r = await run(rpcs);
      expect(r.code, rpcs.join(" ")).toBe(2);
      expect(r.out, rpcs.join(" ")).toBe("");
      expect(r.built, rpcs.join(" ")).toEqual([]);
      expect(r.err, rpcs.join(" ")).toContain("--rpc mixes a node on this machine with a remote one");
    }
  });

  it("any RPC that is not on this machine, or none given, leaves the line as it was", async () => {
    for (const rpcs of [["https://my.rpc.example"], ["http://127.0.0.1.evil.example"], ["http://0.0.0.0:8545"], []]) {
      const r = await run(rpcs);
      expect(r.code, rpcs.join(" ")).toBe(3);
      expect(lastLine(r.out), rpcs.join(" ")).toBe("VALID (registry supplied by you, not pinned)");
    }
  });

  it("--json carries it as trust.localChain (false for a recorded file, which reads no chain)", async () => {
    const r = await cli([put("local2.report.json", JSON.stringify(live())), "--anchor", TEST_VERIFIER, "--rpc", "http://127.0.0.1:8545", "--json"], () => mainnetReader(live()));
    expect((JSON.parse(r.out) as { trust: { localChain: boolean } }).trust.localChain).toBe(true);
    const fx = await cli([report("s3-signed"), "--fixture", chain("s3-signed"), "--json"]);
    expect((JSON.parse(fx.out) as { trust: { localChain: boolean } }).trust.localChain).toBe(false);
  });
});

describe("isLoopbackUrl: only this machine (the treasury CLI's rule, so the two tools agree)", () => {
  it.each(["http://127.0.0.1:8545", "http://localhost:8545/", "http://[::1]:8545", "HTTP://LOCALHOST:1", "https://127.0.0.1", "http://127.1:8545", "http://localhost"])("accepts %s", (u) => {
    expect(isLoopbackUrl(u)).toBe(true);
  });
  it.each([
    "https://rpc1mainnet.qie.digital", "https://evm-rpc.qie.digital", "http://127.0.0.1.evil.example", "http://localhost.evil.example", "http://127.0.0.1@evil.example",
    "http://evil.example#@127.0.0.1", "http://evil.example/127.0.0.1", "http://evil.example?h=localhost", "http://0.0.0.0:8545", "http://192.168.1.10:8545", "http://10.0.0.1",
    "http://[::ffff:127.0.0.1]:8545", "http://[::2]", "ftp://127.0.0.1", "ws://127.0.0.1:8546", "file:///etc/hosts", "127.0.0.1:8545", "nonsense", "",
  ])("refuses %s", (u) => {
    expect(isLoopbackUrl(u)).toBe(false);
  });
});
