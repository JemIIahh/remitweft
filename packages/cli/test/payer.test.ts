import { describe, expect, it } from "vitest";
import { getAddress } from "viem";
import { syntheticFixture } from "@remitweft/chain";
import { ledgerIdOf, type Address, type Hex32 } from "@remitweft/core";
import { PAYER, TEST_VERIFIER, TREASURY, TWO_EQUAL, STD_LEDGER_ID, cliReader, defaultPayerLedger, makeEnv, type Env, type PayerLedgerFn } from "./helpers.js";
import type { CliReader } from "../src/context.js";

const SECOND = "0x00000000000000000000000000000000000000b2" as Address;
const OTHER_LEDGER = ledgerIdOf(TREASURY, ("0x" + "cd".repeat(32)) as Hex32);
const fx = () => syntheticFixture({ headBlock: 1000, transactions: [], anchors: [{ verifier: TEST_VERIFIER, ledgerId: STD_LEDGER_ID, hashes: {}, latestSeq: 0 }] });

/** a reader that fails the test the moment anything touches the chain */
const noChain = (): CliReader => new Proxy({}, { get: (_t, k) => { throw new Error(`the chain was touched (${String(k)})`); } }) as CliReader;

const withBindings = (env: Env, fn: PayerLedgerFn) => env.setReader(cliReader(fx(), fn));

async function twoPayerLedger(): Promise<Env> {
  const env = makeEnv();
  await env.init(["--payer", SECOND]);
  return env;
}

describe("payer bind (prints, never sends)", () => {
  it("prints one exact cast send per payer: bindPayer(bytes32) <ledgerId> on the verifier, signed by the payer's own keystore", async () => {
    const env = await twoPayerLedger();
    env.setReader(noChain());
    const r = await env.run(["payer", "bind", "--account", "qie-treasury", "--rpc", "http://127.0.0.1:8545"]);
    expect(r.code).toBe(0);
    const lines = r.out.split("\n").filter((l) => l.startsWith("  cast send"));
    expect(lines).toHaveLength(2);
    for (const l of lines) {
      expect(l).toMatch(new RegExp(`^  cast send 0x[0-9a-fA-F]{40} "bindPayer\\(bytes32\\)" ${STD_LEDGER_ID} --rpc-url http://127\\.0\\.0\\.1:8545 --from 0x[0-9a-fA-F]{40} --account qie-treasury$`));
      expect(l.split(" ")[4]!.toLowerCase()).toBe(TEST_VERIFIER.toLowerCase());
    }
    // F2: each command names the payer that must send it (--from), the two commands differ, and the text above each names the same wallet
    const froms = lines.map((l) => /--from (0x[0-9a-fA-F]{40})/.exec(l)![1]!);
    expect(new Set(froms.map((f) => f.toLowerCase())).size).toBe(2);
    expect(froms.map((f) => f.toLowerCase()).sort()).toEqual([PAYER.toLowerCase(), SECOND.toLowerCase()].sort());
    for (const f of froms) expect(r.out).toContain(`Send it FROM ${f} (`);
    expect(r.out).toContain(`FROM 0x`);
    expect(r.out).toContain("PERMANENT");
    expect(r.out).toContain("can never belong to any other ledger");
    expect(r.out).toContain("remitweft payer status");
  });

  it("--payer narrows to one wallet, rejects a stranger, and the other signer forms and --legacy are carried through", async () => {
    const env = await twoPayerLedger();
    env.setReader(noChain());
    const one = await env.run(["payer", "bind", "--payer", SECOND, "--cast-signer=--ledger", "--legacy"]);
    expect(one.out.split("\n").filter((l) => l.startsWith("  cast send"))).toHaveLength(1);
    expect(one.out).toContain("--ledger --legacy");
    expect(one.out).toContain(SECOND.replace("0x", "0x").slice(0, 6));
    const bad = await env.run(["payer", "bind", "--payer", "0x00000000000000000000000000000000000000ee"]);
    expect(bad.code).toBe(1);
    expect(bad.err).toContain("not a payer of this ledger");
  });

  it("--json lists each command and says it is permanent", async () => {
    const env = await twoPayerLedger();
    env.setReader(noChain());
    const j = (await env.run(["payer", "bind", "--json"])).json();
    expect(j).toMatchObject({ ok: true, ledgerId: STD_LEDGER_ID, permanent: true });
    expect(j.commands).toHaveLength(2);
    expect(j.commands[0].castCommand).toContain(`"bindPayer(bytes32)" ${STD_LEDGER_ID}`);
    expect(j.commands[0].castCommand).toContain("--account <keystore>");
    for (const c of j.commands as { from: string; castCommand: string }[]) expect(c.castCommand).toContain(`--from ${getAddress(c.from)} `);
    expect(j.commands[0].castCommand).not.toBe(j.commands[1].castCommand);
    expect(j.readBackCommands).toHaveLength(2);
    for (const c of j.readBackCommands as string[]) expect(c).toMatch(/^cast call 0x[0-9a-fA-F]{40} "ledgerOfPayer\(address\)\(bytes32\)" 0x[0-9a-fA-F]{40} --rpc-url /);
  });
});

describe("payer status", () => {
  it("every payer bound to this ledger: exit 0", async () => {
    const env = makeEnv();
    await env.init();
    const r = await env.run(["payer", "status"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("bound to this ledger");
    expect(r.out).toContain("Every payer is bound to this ledger.");
  });

  it("says in plain words: unbound, bound to ANOTHER ledger, no contract, could not read", async () => {
    const env = await twoPayerLedger();
    const cases: [string, PayerLedgerFn, string[]][] = [
      ["unbound", () => null, ["NOT bound", "payer_not_bound", "remitweft payer bind"]],
      ["elsewhere", (p) => (p === PAYER ? OTHER_LEDGER : STD_LEDGER_ID), ["bound to ANOTHER ledger", OTHER_LEDGER, "exactly one ledger, forever"]],
      ["no contract", () => "no-code", ["no contract at the verifier", "Deploy ReportAnchor first"]],
      ["rpc down", () => "rpc-down", ["could not check", "rpc_unavailable"]],
    ];
    for (const [name, fn, words] of cases) {
      withBindings(env, fn);
      const r = await env.run(["payer", "status"]);
      expect(r.code, name).toBe(1);
      for (const w of words) expect(r.out, name).toContain(w);
      expect(r.out, name).toContain("the verifier will reject a report built now (payer_not_bound)");
    }
  });

  it("--json gives one entry per payer with a machine state", async () => {
    const env = await twoPayerLedger();
    withBindings(env, (p) => (p === PAYER ? STD_LEDGER_ID : null));
    const r = await env.run(["payer", "status", "--json"]);
    expect(r.code).toBe(1);
    const j = r.json();
    expect(j.ok).toBe(false);
    expect(Object.fromEntries(j.payers.map((p: { payer: string; state: string }) => [p.payer, p.state]))).toEqual({ [PAYER]: "bound_here", [SECOND]: "unbound" });
  });
});

describe("status warns when a payer is not bound", () => {
  it("all bound: one calm line; unbound: a WARNING naming payer_not_bound and the fix", async () => {
    const env = makeEnv();
    await env.init();
    env.write("two.xml", TWO_EQUAL);
    await env.run(["import", "two.xml", "--source", "sample"]);
    withBindings(env, defaultPayerLedger);
    expect((await env.run(["status"])).out).toContain("payer binding: every payer is bound to this ledger");

    withBindings(env, () => null);
    const r = await env.run(["status"]);
    expect(r.out).toContain("WARNING payer binding:");
    expect(r.out).toContain("the verifier will reject this report: payer_not_bound");
    expect(r.out).toContain("remitweft payer bind");
    expect(r.code).toBe(0); // a warning, not a ledger inconsistency
  });

  describe("a failed read degrades to one plain line and never fails status or hides the ledger", () => {
    async function twoInvoiceLedger(init: string[] = []): Promise<Env> {
      const env = makeEnv();
      await env.init(init);
      env.write("two.xml", TWO_EQUAL);
      await env.run(["import", "two.xml", "--source", "sample"]);
      return env;
    }

    it("RPC down: exactly one 'could not check payer binding: <reason>' line, same exit code as --offline, tables intact", async () => {
      const env = await twoInvoiceLedger();
      const offline = await env.run(["status", "--offline"]);
      withBindings(env, () => "rpc-down");
      const r = await env.run(["status"]);
      expect(r.code).toBe(offline.code);
      expect(r.err).toBe("");
      expect(r.out.match(/could not check payer binding:/g)).toHaveLength(1);
      expect(r.out).toMatch(/could not check payer binding: .+\[rpc_unavailable\]/);
      expect(r.out).not.toContain("WARNING payer binding");
      expect(r.out).not.toContain("payer_not_bound"); // we do not know that it is unbound, so we do not say so
      for (const want of ["INVOICES", "INV-A", "INV-B", "TRANSFERS"]) expect(r.out).toContain(want);
      // everything below the binding line is the same as without the check
      expect(r.out.split("\n").slice(r.out.split("\n").findIndex((l) => l.startsWith("INVOICES")))).toEqual(
        offline.out.split("\n").slice(offline.out.split("\n").findIndex((l) => l.startsWith("INVOICES"))),
      );
    });

    it("two payers failing the same way still give one line; --json marks them unreadable and keeps the view", async () => {
      const env = await twoInvoiceLedger(["--payer", SECOND]);
      withBindings(env, () => "rpc-down");
      expect((await env.run(["status"])).out.match(/could not check payer binding:/g)).toHaveLength(1);
      const j = (await env.run(["status", "--json"])).json();
      expect(j.payerBindings.map((b: { state: string }) => b.state)).toEqual(["unreadable", "unreadable"]);
      expect(j.view.invoices).toHaveLength(2);
    });

    it("one payer unbound and one unreadable: the WARNING for the first, one plain line for the second", async () => {
      const env = await twoInvoiceLedger(["--payer", SECOND]);
      withBindings(env, (p) => (p === PAYER ? null : "rpc-down"));
      const r = await env.run(["status"]);
      expect(r.out).toContain("WARNING payer binding:");
      expect(r.out.match(/payer_not_bound/g)).toHaveLength(1);
      expect(r.out.match(/could not check payer binding:/g)).toHaveLength(1);
      expect(r.out).toContain("INVOICES");
    });

    it("a reader that cannot even be built (makeReader throws) is the same one line, not a crash", async () => {
      const env = await twoInvoiceLedger();
      env.deps.makeReader = () => {
        throw new Error("--rpc must be an http(s) URL");
      };
      const r = await env.run(["status", "--rpc", "http://127.0.0.1:1"]);
      expect(r.err).toBe("");
      expect(r.out).toContain("could not check payer binding: --rpc must be an http(s) URL");
      expect(r.out).toContain("INV-A");
    });

    it("report build still refuses on a failed read (it cannot anchor what it could not check) and says why in the same words", async () => {
      const env = await twoInvoiceLedger();
      withBindings(env, () => "rpc-down");
      const r = await env.run(["report", "build", "--seq", "1", "--out", "never.json"]);
      expect(r.code).toBe(1);
      expect(r.err).toContain("could not check payer binding:");
    });
  });

  it("--offline never touches the chain and says it did not check", async () => {
    const env = makeEnv();
    await env.init();
    env.setReader(noChain());
    const r = await env.run(["status", "--offline"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("payer binding: not checked (--offline)");
    expect((await env.run(["status", "--offline", "--json"])).json().payerBindings).toBeNull();
  });

  it("--json carries the bindings", async () => {
    const env = makeEnv();
    await env.init();
    withBindings(env, () => OTHER_LEDGER);
    const j = (await env.run(["status", "--json"])).json();
    expect(j.payerBindings[0]).toMatchObject({ payer: PAYER, state: "bound_elsewhere", boundTo: OTHER_LEDGER });
  });
});

describe("report build needs every payer bound", () => {
  async function ready(): Promise<Env> {
    const env = makeEnv();
    await env.init();
    env.write("two.xml", TWO_EQUAL);
    await env.run(["import", "two.xml", "--source", "sample"]);
    withBindings(env, defaultPayerLedger);
    return env;
  }

  it("refuses, writes nothing, and says the verifier would reject it", async () => {
    const env = await ready();
    withBindings(env, () => null);
    const r = await env.run(["report", "build"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("the verifier will reject this report: payer_not_bound");
    expect(r.err).toContain("Nothing was written");
    expect(r.err).toContain("--allow-unbound");
    expect(() => env.read("report.json")).toThrow();
    const j = (await env.run(["report", "build", "--json"])).json();
    expect(j).toMatchObject({ ok: false, error: { code: "payer_not_bound" } });
  });

  it("refuses the same way when --seq is given (no chain read for the sequence does not skip the check) and when the RPC is down", async () => {
    const env = await ready();
    withBindings(env, () => null);
    const a = await env.run(["report", "build", "--seq", "1"]);
    expect(a.code).toBe(1);
    expect(a.err).toContain("payer_not_bound");
    withBindings(env, () => "rpc-down");
    const b = await env.run(["report", "build", "--seq", "1"]);
    expect(b.code).toBe(1);
    expect(b.err).toContain("could not check payer binding:");
  });

  it("--allow-unbound builds it with a loud warning, and --json carries the warning", async () => {
    const env = await ready();
    withBindings(env, () => OTHER_LEDGER);
    const r = await env.run(["report", "build", "--allow-unbound"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("WARNING (--allow-unbound): the verifier will reject this report: payer_not_bound.");
    expect(env.read("report.json").length).toBeGreaterThan(100);
    const j = (await env.run(["report", "build", "--allow-unbound", "--force", "--json"])).json();
    expect(j.ok).toBe(true);
    expect(j.payerWarnings[0]).toContain("DIFFERENT ledger");
  });

  it("builds without a warning when every payer is bound", async () => {
    const env = await ready();
    const r = await env.run(["report", "build"]);
    expect(r.code).toBe(0);
    expect(r.out).not.toContain("WARNING");
  });
});

describe("init and the pinned ReportAnchor", () => {
  const PINNED = "0x00000000000000000000000000000000000000a1" as Address;
  const args = ["init", "--owner", TREASURY, "--payer", PAYER, "--signer", TREASURY];

  it("not pinned yet: --verifier is required and the message says why", async () => {
    const env = makeEnv();
    const r = await env.run(args);
    expect(r.code).toBe(2);
    expect(r.err).toContain("--verifier is required");
    expect(r.err).toContain("not pinned in this build yet");
  });

  it("not pinned yet, --verifier given: works and the output says the address is not pinned", async () => {
    const env = makeEnv();
    const r = await env.run([...args, "--verifier", TEST_VERIFIER]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("not pinned in this build yet");
    expect(r.out).toContain("--anchor <address>");
    expect((await env.run([...args, "--verifier", TEST_VERIFIER, "--force", "--json"])).json()).toMatchObject({ verifierPinned: false });
  });

  it("pinned: --verifier defaults to it", async () => {
    const env = makeEnv({ reportAnchor: PINNED });
    const r = await env.run([...args, "--json"]);
    expect(r.code).toBe(0);
    expect(r.json()).toMatchObject({ verifier: PINNED, verifierPinned: true });
    expect((await env.run([...args, "--force"])).out).toContain("the ReportAnchor pinned in this build (REPORT_ANCHOR)");
  });

  it("pinned: another contract is refused for mainnet but allowed for a local rehearsal", async () => {
    const env = makeEnv({ reportAnchor: PINNED });
    const bad = await env.run([...args, "--verifier", TEST_VERIFIER]);
    expect(bad.code).toBe(1);
    expect(bad.err).toContain("not the ReportAnchor pinned in this build");
    expect(bad.err).toContain("wrong_verifier");
    const ok = await env.run([...args, "--verifier", TEST_VERIFIER, "--mode", "local-fixture"]);
    expect(ok.code).toBe(0);
    expect(ok.out).toContain("a local rehearsal contract, not the pinned mainnet ReportAnchor");
  });

  it("points at the next step: bind the payer before any payment", async () => {
    const env = makeEnv();
    const r = await env.run([...args, "--verifier", TEST_VERIFIER]);
    expect(r.out).toContain("remitweft payer bind");
  });
});

describe("a payer that is a contract wallet is noted, never refused (review N1)", () => {
  const NOTE = "is a contract wallet: its binding is only as strong as the contract's own call policy. A guarded multisig (such as Safe) is fine; an open relay can be bound by anyone.";
  const contractReader = (answer: PayerLedgerFn, contractPayers: Address[]) => cliReader(fx(), answer, { contractPayers });

  it("payer status: one plain line under a contract payer, the verdict and exit code unchanged", async () => {
    const env = await twoPayerLedger(); // PAYER (bound here) + SECOND (unbound)
    env.setReader(contractReader(defaultPayerLedger, [PAYER]));
    const r = await env.run(["payer", "status"]);
    expect(r.code).toBe(1); // SECOND is unbound, exactly as without the note
    expect(r.out).toContain(`${getAddress(PAYER)} ${NOTE}`);
    expect(r.out.split(NOTE)).toHaveLength(2); // once, and only for the contract
    expect(r.out).not.toContain(`${getAddress(SECOND)} ${NOTE}`);
    expect(r.out).toContain("Not every payer is bound to this ledger");
    // a contract payer that IS bound is not refused: status stays green when it is the only payer
    const one = makeEnv();
    await one.init();
    one.setReader(contractReader(defaultPayerLedger, [PAYER]));
    const ok = await one.run(["payer", "status"]);
    expect(ok.code, ok.err).toBe(0);
    expect(ok.out).toContain(`${getAddress(PAYER)} ${NOTE}`);
    expect(ok.out).toContain("Every payer is bound to this ledger.");
  });

  it("an ordinary key wallet gets no note, and neither does a payer whose read failed", async () => {
    const env = await twoPayerLedger();
    env.setReader(contractReader(defaultPayerLedger, []));
    expect((await env.run(["payer", "status"])).out).not.toContain("contract wallet");
    env.setReader(contractReader(() => "rpc-down", [PAYER]));
    const down = await env.run(["payer", "status"]);
    expect(down.out).not.toContain("contract wallet"); // nothing was read, so nothing is claimed
  });

  it("an unbound contract payer is still reported unbound (the note does not soften it)", async () => {
    const env = makeEnv();
    await env.init();
    env.setReader(contractReader(() => null, [PAYER]));
    const r = await env.run(["payer", "status"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("NOT bound");
    expect(r.out).toContain(NOTE);
  });

  it("--json carries contractWallet and the same sentence on that payer only", async () => {
    const env = await twoPayerLedger();
    env.setReader(contractReader(defaultPayerLedger, [PAYER]));
    const j = (await env.run(["payer", "status", "--json"])).json();
    const byAddr = (a: Address) => j.payers.find((p: { payer: string }) => p.payer.toLowerCase() === a.toLowerCase());
    expect(byAddr(PAYER)).toMatchObject({ contractWallet: true, contractNote: `${getAddress(PAYER)} ${NOTE}` });
    expect(byAddr(SECOND).contractWallet).toBeUndefined();
    expect(byAddr(SECOND).contractNote).toBeUndefined();
  });

  it("status prints it too, whether the contract payer is bound or not, and never changes the exit code", async () => {
    for (const [answer, bound] of [[defaultPayerLedger, true], [() => null, false]] as const) {
      const env = makeEnv();
      await env.init();
      env.setReader(contractReader(answer, [PAYER]));
      const r = await env.run(["status"]);
      expect(r.out, String(bound)).toContain(`NOTE ${getAddress(PAYER)} ${NOTE}`);
      expect(r.out.split(NOTE), String(bound)).toHaveLength(2);
      const plain = makeEnv();
      await plain.init();
      plain.setReader(cliReader(fx(), answer));
      expect(r.code, String(bound)).toBe((await plain.run(["status"])).code);
    }
    const j = await (async () => {
      const env = makeEnv();
      await env.init();
      env.setReader(contractReader(defaultPayerLedger, [PAYER]));
      return (await env.run(["status", "--json"])).json();
    })();
    expect(j.payerBindings[0]).toMatchObject({ contractWallet: true });
  });

  it("status with two payers notes only the contract one", async () => {
    const env = await twoPayerLedger();
    env.setReader(contractReader(defaultPayerLedger, [SECOND]));
    const r = await env.run(["status"]);
    expect(r.out).toContain(`NOTE ${getAddress(SECOND)} ${NOTE}`);
    expect(r.out.split(NOTE)).toHaveLength(2);
    expect(r.out).not.toContain(`${getAddress(PAYER)} ${NOTE}`);
  });

  it("status --offline reads nothing, so it says nothing about contracts", async () => {
    const env = makeEnv();
    await env.init();
    env.setReader(noChain());
    const r = await env.run(["status", "--offline"]);
    expect(r.out).not.toContain("contract wallet");
  });
});
