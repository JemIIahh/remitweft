/**
 * REVIEW2 N2 part 2, with a registry pinned in the build (REPORT_ANCHOR replaced by the testkit registry, as trust-pinned.test.ts does):
 * the one pass that earns exit 0 and a bare VALID, and `--anchor <other>` no longer replaces the pin (the reviewer's
 * review2-pin-override.test.ts proof, inverted).
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("@remitweft/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@remitweft/core")>();
  return { ...real, REPORT_ANCHOR: "0x00000000000000000000000000000000000000aa" as const };
});

import { REPORT_ANCHOR, type Address } from "@remitweft/core";
import { OTHER_VERIFIER, TEST_VERIFIER } from "@remitweft/core/testkit";
import { EXIT, runCli } from "../src/cli-main.js";
import { LOCAL_DIR } from "./helpers.js";
import { mainnetSmokeReport } from "./mainnet-report.js";
import { mainnetReader } from "./trust-scenarios.js";

const work = mkdtempSync(join(tmpdir(), "remitweft-n2-pinned-"));
const put = (name: string, text: string) => {
  const p = join(work, name);
  writeFileSync(p, text);
  return p;
};
const lastLine = (s: string) => s.trimEnd().split("\n").pop() ?? "";
const fx = (n: string) => [join(LOCAL_DIR, `${n}.report.json`), "--fixture", join(LOCAL_DIR, `${n}.chain.json`)];

async function cli(args: string[], live = true, report = mainnetSmokeReport()) {
  const out: string[] = [];
  const err: string[] = [];
  const reads: string[][] = [];
  const reader = mainnetReader(report);
  const code = await runCli(args, {
    stdout: (s) => void out.push(s),
    stderr: (s) => void err.push(s),
    env: {},
    stdoutIsTTY: false,
    makeLiveReader: (urls) => {
      reads.push(urls);
      if (!live) throw new Error("a live reader was built");
      return reader;
    },
  });
  return { code, out: out.join(""), err: err.join(""), reads, reader };
}
const smoke = (verifier?: Address) => put(`m-${verifier ?? "own"}.report.json`, JSON.stringify(mainnetSmokeReport(verifier)));
const json = (o: { out: string }) => JSON.parse(o.out) as { verdict: string; trust: { anchor: string | null; source: string | null; basis: string; pinned: boolean; simulated: boolean; localChain: boolean } };
const LOOPBACK = ["http://127.0.0.1:8545", "http://localhost:8545/", "http://[::1]:8545", "HTTP://LOCALHOST:1", "https://127.0.0.1", "http://127.1:8545", "http://localhost"];
/** hosts that look local to a careless parser and are not */
const NOT_LOOPBACK = [
  "https://rpc1mainnet.qie.digital", "https://evm-rpc.qie.digital", "http://127.0.0.1.evil.example", "http://localhost.evil.example", "http://127.0.0.1@evil.example",
  "http://evil.example#@127.0.0.1", "http://evil.example/127.0.0.1", "http://evil.example?h=localhost", "http://0.0.0.0:8545", "http://192.168.1.10:8545", "http://10.0.0.1",
  "http://[::ffff:127.0.0.1]:8545", "http://[::2]",
];

describe("a build that pins a registry", () => {
  it("the mock is in effect", () => expect(REPORT_ANCHOR).toBe(TEST_VERIFIER));

  it("a live pass against the pinned registry is exit 0, a bare VALID, pinned: true and simulated: false", async () => {
    const r = await cli([smoke(), "--json"]);
    expect(r.code).toBe(EXIT.valid);
    expect(json(r).trust).toEqual({ anchor: TEST_VERIFIER, source: "pinned", basis: "pinned", pinned: true, simulated: false, localChain: false });
    const human = await cli([smoke()]);
    expect(human.code).toBe(0);
    expect(lastLine(human.out)).toBe("VALID");
  });

  it("naming the pinned address with --anchor (in any letter case) changes nothing: it is still the pin", async () => {
    for (const form of [TEST_VERIFIER, "0x" + TEST_VERIFIER.slice(2).toUpperCase()]) {
      const r = await cli([smoke(), "--anchor", form, "--json"]);
      expect(r.code, form).toBe(0);
      expect(json(r).trust.source, form).toBe("pinned");
      expect(json(r).trust.pinned, form).toBe(true);
    }
  });

  it("the reviewer's proof, inverted: --anchor <other> no longer replaces the pin; it is refused (exit 2) before anything is read", async () => {
    const r = await cli([smoke(), "--anchor", OTHER_VERIFIER, "--json"]);
    expect(r.code).toBe(EXIT.usage);
    expect(r.out).toBe("");
    expect(r.reads).toEqual([]); // no live reader was even built
    expect(r.err).toBe(
      `remitweft-verify: --anchor ${OTHER_VERIFIER} is not the registry pinned in this build (${TEST_VERIFIER}). A build that pins a registry does not accept a different one; drop --anchor, or name the pinned address. ` +
        "(A different registry is accepted only for a rehearsal, when every --rpc is a node on this machine: http://127.0.0.1:<port>, localhost or [::1].)\n",
    );
  });

  // exit 0 means: the pinned registry, read from the live QIE chain. A local node can fake the pinned address (anvil_setCode) and report chain id 1990.
  it.each(LOOPBACK)("the PINNED registry read from the loopback RPC %s is exit 3, never 0", async (rpc) => {
    const r = await cli([smoke(), "--rpc", rpc, "--json"]);
    expect(r.code).toBe(EXIT.validNotPinned);
    expect(json(r).verdict).toBe("valid");
    expect(json(r).trust).toEqual({ anchor: TEST_VERIFIER, source: "pinned", basis: "pinned", pinned: false, simulated: false, localChain: true });
    const human = await cli([smoke(), "--rpc", rpc]);
    expect(human.code).toBe(3);
    expect(lastLine(human.out)).toBe("VALID (pinned registry, but read from a local chain, not QIE mainnet)");
  });

  it("naming the pinned address with --anchor next to a loopback RPC is the same: exit 3", async () => {
    for (const form of [TEST_VERIFIER, "0x" + TEST_VERIFIER.slice(2).toUpperCase()]) {
      const r = await cli([smoke(), "--anchor", form, "--rpc", "http://127.0.0.1:8545", "--json"]);
      expect(r.code, form).toBe(3);
      expect(json(r).trust.source, form).toBe("pinned");
      expect(json(r).trust.pinned, form).toBe(false);
      expect(json(r).trust.localChain, form).toBe(true);
    }
  });

  it("the only exit-0 path is the pinned registry read from remote RPCs: the default QIE endpoints, or ones you name", async () => {
    const dflt = await cli([smoke(), "--json"]);
    expect(dflt.code).toBe(EXIT.valid);
    expect(dflt.reads).toEqual([[]]); // no --rpc: the pinned QIE endpoints
    expect(json(dflt).trust.localChain).toBe(false);
    for (const rpc of ["https://my.rpc.example", "https://evm-rpc.qie.digital", "http://127.0.0.1.evil.example", "http://0.0.0.0:8545"]) {
      const r = await cli([smoke(), "--rpc", rpc, "--json"]);
      expect(r.code, rpc).toBe(EXIT.valid);
      expect(json(r).trust, rpc).toEqual({ anchor: TEST_VERIFIER, source: "pinned", basis: "pinned", pinned: true, simulated: false, localChain: false });
      const human = await cli([smoke(), "--rpc", rpc]);
      expect(lastLine(human.out), rpc).toBe("VALID");
    }
  });

  it("a MIXED list (one node on this machine, one remote) is neither: exit 2 with a plain sentence, nothing built, with or without --anchor", async () => {
    const lists = [["http://127.0.0.1:8545", "https://evm-rpc.qie.digital"], ["https://evm-rpc.qie.digital", "http://localhost:8545"], ["http://[::1]:8545", "http://127.0.0.1.evil.example"]];
    for (const rpcs of lists) {
      for (const extra of [[], ["--anchor", TEST_VERIFIER]]) {
        const r = await cli([smoke(), ...extra, ...rpcs.flatMap((u) => ["--rpc", u])], false);
        const label = `${rpcs.join(" + ")} ${extra.join(" ")}`;
        expect(r.code, label).toBe(EXIT.usage);
        expect(r.out, label).toBe("");
        expect(r.reads, label).toEqual([]);
        expect(r.err, label).toBe(
          "remitweft-verify: --rpc mixes a node on this machine with a remote one. Use only nodes on this machine (a rehearsal on a local chain) or only remote ones (QIE's); a result read partly from a local node is neither\n",
        );
      }
    }
  });

  // the one exception: a rehearsal on a node on this machine deploys a ReportAnchor of its own
  it.each(NOT_LOOPBACK)("a different --anchor next to the RPC %s is refused (exit 2, nothing built)", async (rpc) => {
    const r = await cli([smoke(OTHER_VERIFIER), "--anchor", OTHER_VERIFIER, "--rpc", rpc], false);
    expect(r.code).toBe(EXIT.usage);
    expect(r.out).toBe("");
    expect(r.reads).toEqual([]);
    expect(r.err).toMatch(/is not the registry pinned in this build/);
  });

  it("a different --anchor is refused when only SOME of the RPCs are on this machine, or when none is given (the default QIE endpoints are not)", async () => {
    for (const rpcs of [["http://127.0.0.1:8545", "https://evm-rpc.qie.digital"], ["https://evm-rpc.qie.digital", "http://localhost:8545"], ["http://127.0.0.1:8545", "http://127.0.0.1.evil.example"], []]) {
      const args = [smoke(OTHER_VERIFIER), "--anchor", OTHER_VERIFIER, ...rpcs.flatMap((u) => ["--rpc", u])];
      const r = await cli(args, false);
      expect(r.code, rpcs.join(" ")).toBe(EXIT.usage);
      expect(r.reads, rpcs.join(" ")).toEqual([]);
    }
  });

  it.each(LOOPBACK)("a different --anchor with the loopback RPC %s is allowed, and is exit 3, never 0", async (rpc) => {
    const report = mainnetSmokeReport(OTHER_VERIFIER);
    const r = await cli([smoke(OTHER_VERIFIER), "--anchor", OTHER_VERIFIER, "--rpc", rpc, "--json"], true, report);
    expect(r.code).toBe(EXIT.validNotPinned);
    expect(r.reads).toEqual([[rpc]]);
    expect(json(r).verdict).toBe("valid");
    expect(json(r).trust).toEqual({ anchor: OTHER_VERIFIER, source: "user-supplied", basis: "supplied", pinned: false, simulated: false, localChain: true });
    const human = await cli([smoke(OTHER_VERIFIER), "--anchor", OTHER_VERIFIER, "--rpc", rpc], true, report);
    expect(human.code).toBe(3);
    expect(lastLine(human.out)).toBe("VALID (registry supplied by you, not pinned; local chain)");
  });

  it("several loopback RPCs together are fine", async () => {
    const report = mainnetSmokeReport(OTHER_VERIFIER);
    const r = await cli([smoke(OTHER_VERIFIER), "--anchor", OTHER_VERIFIER, "--rpc", "http://127.0.0.1:8545", "--rpc", "http://localhost:8546"], true, report);
    expect(r.code).toBe(3);
  });

  it("a wrong registry on a loopback chain is still INVALID (exit 1, wrong_verifier): the report names the pinned registry, the override trusts another", async () => {
    // the browser e2e's case: --anchor 0x..ee on the local chain, a report that names another registry
    const ee = "0x00000000000000000000000000000000000000ee";
    const r = await cli([smoke(), "--anchor", ee, "--rpc", "http://127.0.0.1:8545", "--json"]);
    expect(r.code).toBe(EXIT.invalid);
    expect(json(r).verdict).toBe("invalid");
    expect(r.reader.calls.filter((c) => c.startsWith("anchor:") || c.startsWith("payer:"))).toEqual([]); // nothing read from either registry
    const human = await cli([smoke(), "--anchor", ee, "--rpc", "http://127.0.0.1:8545"]);
    expect(human.out).toMatch(/wrong_verifier/);
    expect(lastLine(human.out)).toMatch(/^INVALID — 1 check\(s\) failed: ledger$/);
  });

  it("a loopback RPC does not turn the pin off for a local fixture: --rpc is still refused for those", async () => {
    const r = await cli([...fx("s3-signed"), "--anchor", OTHER_VERIFIER, "--rpc", "http://127.0.0.1:8545"], false);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/--rpc applies to mainnet reports only/);
  });

  it("the refusal also stops a different --anchor next to a local fixture, and a report that does not exist yet", async () => {
    const a = await cli([...fx("s3-signed"), "--anchor", OTHER_VERIFIER], false);
    expect(a.code).toBe(2);
    expect(a.err).toMatch(/is not the registry pinned in this build/);
    const b = await cli([join(work, "does-not-exist.json"), "--anchor", OTHER_VERIFIER], false);
    expect(b.err).toMatch(/is not the registry pinned in this build/);
  });

  it("a local-fixture pass is still not exit 0 in a pinned build: it reads no chain", async () => {
    const r = await cli([...fx("s3-signed"), "--json"], false);
    expect(r.code).toBe(EXIT.validNotPinned);
    expect(json(r).trust).toEqual({ anchor: TEST_VERIFIER, source: null, basis: "fixture-declared", pinned: false, simulated: true, localChain: false });
    const withPin = await cli([...fx("s3-signed"), "--anchor", TEST_VERIFIER, "--json"], false);
    expect(withPin.code).toBe(3);
    expect(json(withPin).trust.pinned).toBe(false);
    expect(json(withPin).trust.simulated).toBe(true);
    const human = await cli(fx("s3-signed"), false);
    expect(lastLine(human.out)).toBe("VALID (SIMULATED: local fixture, registry named by the chain file)");
  });

  it("a report that names a different registry than the pinned one is INVALID (exit 1), not a pass", async () => {
    const forged = { ...mainnetSmokeReport(), verifier: OTHER_VERIFIER };
    const r = await cli([put("forged.report.json", JSON.stringify(forged))]);
    expect(r.code).toBe(1);
    expect(lastLine(r.out)).toMatch(/^INVALID — .*ledger/);
  });
});
