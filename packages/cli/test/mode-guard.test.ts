// The decision to skip the registry pin comes from the OPERATOR (--local-fixture on this invocation) and the BUILD
// (does it pin a ReportAnchor), never from the `mode` field of the workspace file, which anyone who can edit the file can flip.
import { describe, expect, it } from "vitest";
import { getAddress } from "viem";
import { syntheticFixture, syntheticTx } from "@remitweft/chain";
import type { Address } from "@remitweft/core";
import { isLoopbackUrl } from "../src/guard.js";
import { LOOPBACK_RPC, PAYER, STD_SALT, SUPPLIER, TEST_VERIFIER, TREASURY, TWO_EQUAL, makeEnv, txh, usdc, type Env, type Result } from "./helpers.js";

const EVIL = "0x00000000000000000000000000000000000e0e1e" as Address;
const PINNED = "0x00000000000000000000000000000000000000a1" as Address;
const WS = "remitweft.ledger.json";
const QIE_RPC = "https://rpc1mainnet.qie.digital";
const TX = `${txh("plain")}:0`;

const fixture = () => syntheticFixture({ headBlock: 1000, transactions: [syntheticTx({ txHash: txh("plain"), from: PAYER, to: SUPPLIER, value: usdc(5), blockNumber: 100 })] });

/** every command that reads or writes the workspace; [name, argv, does it talk to a node] */
const ALL: [string, string[], boolean][] = [
  ["import", ["import", "two.xml", "--source", "sample"], false],
  ["event add", ["event", "add", txh("plain")], true],
  ["pay", ["pay", "INV-A"], true],
  ["payer bind", ["payer", "bind"], true],
  ["payer status", ["payer", "status"], true],
  ["status", ["status"], true],
  ["status --offline", ["status", "--offline"], false],
  ["allocate request", ["allocate", "request", "--invoice", "INV-A", "--event", TX, "--amount", "5"], false],
  ["allocate add", ["allocate", "add", "--request", "req.json", "--digest", "0x" + "11".repeat(32), "--signature", "0x" + "22".repeat(65)], false],
  ["allocate remove", ["allocate", "remove", "--invoice", "INV-A", "--event", TX], false],
  ["report build", ["report", "build", "--seq", "1"], true],
];

/** a MAINNET workspace made by a build that pins `pin` (or nothing), with the two invoices imported */
async function mainnetLedger(pin: Address | null): Promise<Env> {
  const env = makeEnv({ reportAnchor: pin, fixture: fixture() });
  const args = ["init", "--owner", TREASURY, "--payer", PAYER, "--signer", TREASURY, "--salt", STD_SALT];
  expect((await env.runRaw(pin === null ? [...args, "--verifier", TEST_VERIFIER] : args)).code).toBe(0);
  env.write("two.xml", TWO_EQUAL);
  expect((await env.runRaw(["import", "two.xml", "--source", "sample"])).code).toBe(0);
  return env;
}

/** the attack: the file's own `mode` flipped to local-fixture, and a registry of the attacker's choosing */
function flip(env: Env, verifier: Address = EVIL): void {
  const f = JSON.parse(env.read(WS));
  f.report.mode = "local-fixture";
  f.report.verifier = verifier;
  env.write(WS, JSON.stringify(f, null, 2) + "\n");
}

const code = (r: Result): string => r.json().error?.code;

describe("the file's own `mode` field cannot switch the registry pin off", () => {
  it("pinned build, mode flipped in a mainnet workspace: every command refuses mode_not_allowed and prints nothing", async () => {
    const env = await mainnetLedger(PINNED);
    flip(env);
    for (const [name, args] of ALL) {
      const human = await env.runRaw(args);
      expect(human.code, name).toBe(1);
      expect(human.out, name).toBe("");
      expect(human.err, name).toContain("LOCAL FIXTURE");
      expect(human.err, name).toContain("--local-fixture");
      const j = await env.runRaw([...args, "--json"]);
      expect(j.code, name).toBe(1);
      expect(code(j), name).toBe("mode_not_allowed");
    }
  });

  it("the same flip with the operator's --local-fixture but no loopback node: refused rpc_not_loopback (no --rpc = the default QIE RPC; a QIE or look-alike URL)", async () => {
    const env = await mainnetLedger(PINNED);
    flip(env);
    for (const [name, args, node] of ALL) {
      if (!node) continue;
      for (const rpc of [[], [`--rpc=${QIE_RPC}`], ["--rpc=http://127.0.0.1.evil.example:8545"], ["--rpc=http://localhost.evil.example"], [`--rpc=${LOOPBACK_RPC}`, `--rpc=${QIE_RPC}`]]) {
        const j = await env.runRaw([...args, "--local-fixture", ...rpc, "--json"]);
        expect(j.code, `${name} ${rpc.join(" ")}`).toBe(1);
        expect(code(j), `${name} ${rpc.join(" ")}`).toBe("rpc_not_loopback");
        const human = await env.runRaw([...args, "--local-fixture", ...rpc]);
        expect(human.out, name).toBe(""); // no banner-less half output, and no command naming a real network
        expect(human.err, name).toContain("only works against a node on this machine");
      }
    }
  });

  it("the operator who really rehearses (--local-fixture on a loopback node) gets a banner and only loopback commands", async () => {
    const env = await mainnetLedger(PINNED);
    flip(env, TEST_VERIFIER);
    const bind = await env.runRaw(["payer", "bind", "--local-fixture", `--rpc=${LOOPBACK_RPC}`]);
    expect(bind.code, bind.err).toBe(0);
    expect(bind.out.split("\n")[0]).toMatch(/^LOCAL FIXTURE MODE:/);
    expect(bind.out).toContain("a local rehearsal contract, not the pinned mainnet ReportAnchor");
    const cmds = bind.out.split("\n").filter((l) => l.trim().startsWith("cast "));
    expect(cmds.length).toBeGreaterThan(0);
    for (const c of cmds) {
      expect(c).toContain(`--rpc-url ${LOOPBACK_RPC}`);
      expect(c).not.toContain("qie.digital");
    }
    const pay = await env.runRaw(["pay", "INV-A", "--local-fixture", `--rpc=${LOOPBACK_RPC}`]);
    expect(pay.code, pay.err).toBe(0);
    expect(pay.out).not.toContain("qie.digital");
    // and the report it builds says what it is, to the verifier too
    const rep = await env.runRaw(["report", "build", "--seq", "1", "--local-fixture", `--rpc=${LOOPBACK_RPC}`, "--allow-unbound", "--out", "rehearsal.report.json"]);
    expect(rep.code, rep.err).toBe(0);
    expect(JSON.parse(env.read("rehearsal.report.json")).mode).toBe("local-fixture");
  });

  it("a mainnet workspace is never operated as a rehearsal: --local-fixture on it is refused by every command, pinned or not", async () => {
    for (const pin of [PINNED, null]) {
      const env = await mainnetLedger(pin);
      for (const [name, args, node] of ALL) {
        const j = await env.runRaw([...args, "--local-fixture", ...(node ? [`--rpc=${LOOPBACK_RPC}`] : []), "--json"]);
        expect(j.code, `${pin} ${name}`).toBe(1);
        expect(code(j), `${pin} ${name}`).toBe("mode_not_allowed");
      }
    }
  });

  it("a hand-edited registry in a mainnet workspace (mode left alone) is refused wrong_verifier by every command that acts on it, status shows it", async () => {
    const env = await mainnetLedger(PINNED);
    const f = JSON.parse(env.read(WS));
    f.report.verifier = EVIL;
    env.write(WS, JSON.stringify(f, null, 2) + "\n");
    for (const [name, args] of ALL) {
      const j = await env.runRaw([...args, "--json"]);
      if (name.startsWith("status")) {
        expect(j.code, name).toBe(1); // read-only view: it lists the failure instead of refusing
        expect(JSON.stringify(j.json()), name).toContain("wrong_verifier");
        continue;
      }
      expect(j.code, name).toBe(1);
      expect(code(j), name).toBe("wrong_verifier");
      expect((await env.runRaw(args)).out, name).toBe("");
    }
  });
});

describe("nothing pinned in this build (today): the line stays, and the mode cannot change silently", () => {
  it("every command that prints the registry still says it is not pinned in this build", async () => {
    const env = await mainnetLedger(null);
    for (const args of [["payer", "bind"], ["payer", "status"], ["status", "--offline"], ["report", "build", "--seq", "1"]]) {
      const r = await env.runRaw(args);
      expect(r.out, args.join(" ")).toContain("not pinned in this build");
    }
  });

  it("a mode flipped in the file is refused without the operator's flag, whatever registry it names", async () => {
    const env = await mainnetLedger(null);
    flip(env, TEST_VERIFIER);
    for (const [name, args] of ALL) {
      const j = await env.runRaw([...args, "--json"]);
      expect(code(j), name).toBe("mode_not_allowed");
    }
  });

  it("a rehearsal workspace is refused without --local-fixture and a mainnet one with it; the recorded mode is what init wrote", async () => {
    const env = makeEnv({ fixture: fixture() });
    const initArgs = ["init", "--owner", TREASURY, "--payer", PAYER, "--signer", TREASURY, "--verifier", TEST_VERIFIER, "--salt", STD_SALT];
    const ok = await env.runRaw([...initArgs, "--local-fixture"]);
    expect(ok.code, ok.err).toBe(0);
    expect(JSON.parse(env.read(WS)).report.mode).toBe("local-fixture"); // --local-fixture alone is enough, and it is recorded
    expect(ok.out.split("\n")[0]).toMatch(/^LOCAL FIXTURE MODE:/);
    expect(ok.out).toContain("remitweft import <pain001.xml> --source sample|uploaded --local-fixture"); // the pasted hint is accepted as printed
    const bare = await env.runRaw(["status", "--offline", "--json"]);
    expect(code(bare)).toBe("mode_not_allowed");
    const withFlag = await env.runRaw(["status", "--offline", "--local-fixture"]);
    expect(withFlag.code, withFlag.err).toBe(0);
  });

  it("init: --mode and --local-fixture must agree, in both directions", async () => {
    const env = makeEnv();
    const base = ["init", "--owner", TREASURY, "--payer", PAYER, "--signer", TREASURY, "--verifier", TEST_VERIFIER, "--salt", STD_SALT];
    const a = await env.runRaw([...base, "--mode", "local-fixture", "--json"]);
    expect(code(a)).toBe("mode_not_allowed");
    const b = await env.runRaw([...base, "--mode", "mainnet", "--local-fixture", "--json"]);
    expect(code(b)).toBe("mode_not_allowed");
    expect(await env.runRaw(["status", "--offline", "--json"]).then(code)).toBe("no_workspace"); // neither wrote anything
    const c = await env.runRaw([...base, "--mode", "local-fixture", "--local-fixture"]);
    expect(c.code, c.err).toBe(0);
  });

  it("a pinned build: a rehearsal is created with its own contract (--local-fixture), a mainnet workspace cannot name another", async () => {
    const env = makeEnv({ reportAnchor: PINNED });
    const base = ["init", "--owner", TREASURY, "--payer", PAYER, "--signer", TREASURY, "--verifier", TEST_VERIFIER, "--salt", STD_SALT];
    expect(await env.runRaw([...base, "--json"]).then(code)).toBe("verifier_not_pinned");
    expect((await env.runRaw([...base, "--local-fixture"])).code).toBe(0);
  });
});

describe("a rehearsal says so on every command, and a real ledger never does", () => {
  it("human output starts with the banner on every command; --json documents carry localFixture and the banner", async () => {
    const env = makeEnv({ fixture: fixture() });
    const first = await env.run(["init", "--owner", TREASURY, "--payer", PAYER, "--signer", TREASURY, "--verifier", TEST_VERIFIER, "--salt", STD_SALT, "--mode", "local-fixture"]);
    expect(first.code, first.err).toBe(0);
    env.write("two.xml", TWO_EQUAL);
    for (const [name, args] of ALL) {
      if (name === "allocate add" || name === "allocate remove") continue; // they refuse for their own reasons here (no request / nothing signed): refusals print nothing
      const r = await env.run(args); // adds --local-fixture and a loopback --rpc
      expect(r.out.split("\n")[0], name).toMatch(/^LOCAL FIXTURE MODE:/);
      const j = await env.run([...args, "--json"]);
      const doc = j.json();
      expect(doc.localFixture, name).toBe(true);
      expect(doc.banner, name).toMatch(/^LOCAL FIXTURE MODE:/);
    }
  });

  it("a mainnet ledger's output never carries it", async () => {
    const env = await mainnetLedger(null);
    for (const args of [["status", "--offline"], ["payer", "bind"], ["pay", "INV-A"]]) {
      const r = await env.runRaw(args);
      expect(r.out, args.join(" ")).not.toContain("LOCAL FIXTURE");
    }
  });
});

describe("isLoopbackUrl: only this machine", () => {
  it.each(["http://127.0.0.1:8545", "http://localhost:8545/", "http://[::1]:8545", "HTTP://LOCALHOST:1", "https://127.0.0.1", "http://127.1:8545", "http://localhost"])("accepts %s", (u) => {
    expect(isLoopbackUrl(u)).toBe(true);
  });
  it.each([
    QIE_RPC,
    "https://evm-rpc.qie.digital",
    "http://127.0.0.1.evil.example",
    "http://localhost.evil.example",
    "http://127.0.0.1@evil.example",
    "http://evil.example#@127.0.0.1",
    "http://evil.example/127.0.0.1",
    "http://evil.example?h=localhost",
    "http://0.0.0.0:8545",
    "http://192.168.1.10:8545",
    "http://10.0.0.1",
    "http://[::ffff:127.0.0.1]:8545",
    "http://[::2]",
    "ftp://127.0.0.1",
    "ws://127.0.0.1:8546",
    "file:///etc/hosts",
    "127.0.0.1:8545",
    "nonsense",
    "",
  ])("refuses %s", (u) => {
    expect(isLoopbackUrl(u)).toBe(false);
  });
});

describe("the pin is not skipped by the flag alone on a build that pins", () => {
  it("a pinned build and a rehearsal workspace: nothing but --local-fixture + loopback gets through", async () => {
    const env = makeEnv({ reportAnchor: PINNED, fixture: fixture() });
    const r = await env.runRaw(["init", "--owner", TREASURY, "--payer", PAYER, "--signer", TREASURY, "--verifier", TEST_VERIFIER, "--salt", STD_SALT, "--local-fixture"]);
    expect(r.code, r.err).toBe(0);
    // without the flag: refused; with the flag and a real network: refused; with both: works
    expect(await env.runRaw(["payer", "bind", "--json"]).then(code)).toBe("mode_not_allowed");
    expect(await env.runRaw(["payer", "bind", "--local-fixture", `--rpc=${QIE_RPC}`, "--json"]).then(code)).toBe("rpc_not_loopback");
    const out = (await env.runRaw(["payer", "bind", "--local-fixture", `--rpc=${LOOPBACK_RPC}`])).out;
    expect(out).toContain(getAddress(TEST_VERIFIER));
    expect(out).not.toContain(`(the ReportAnchor pinned in this build)`);
  });
});
