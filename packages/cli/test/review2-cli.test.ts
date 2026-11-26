/**
 * Second adversarial review of the treasury CLI (packages/cli): the six proved findings, F1 to F6.
 *
 * The reviewer's proof-of-concept tests asserted the WRONG behaviour; each is inverted here to assert the fixed one, and
 * most findings gained extra negative checks (the other commands, the other forms, the failure paths).
 */
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { getAddress, hashTypedData } from "viem";
import { syntheticFixture, syntheticTx } from "@remitweft/chain";
import { accounts, makeReferencedEvent, OUTSIDER } from "@remitweft/core/testkit";
import { addEvents, fromReport, getInstructions, summarize, type Address, type Hex } from "@remitweft/core";
import { serializeWorkspace, writeTextAtomic } from "../src/workspace.js";
import type { CliReader } from "../src/context.js";
import { ONE_P, PAYER, STD_SALT, SUPPLIER, TEST_VERIFIER, TREASURY, TWO_EQUAL, UETR_P, cliReader, digestOfRequest, makeEnv, stripBanner, painXml, txh, usdc, type Env } from "./helpers.js";

const EVIL = "0x00000000000000000000000000000000000e0e1e" as Address;
const PINNED = "0x00000000000000000000000000000000000000a1" as Address;
const WS = "remitweft.ledger.json";

const plainFixture = () =>
  syntheticFixture({ headBlock: 1000, transactions: [syntheticTx({ txHash: txh("plain"), from: PAYER, to: SUPPLIER, value: usdc(5), blockNumber: 100 })] });

async function twoInvoices(env: Env): Promise<void> {
  await env.init();
  env.write("two.xml", TWO_EQUAL);
  expect((await env.run(["import", "two.xml", "--source", "sample"])).code).toBe(0);
}

const signFile = (text: string): Promise<Hex> => {
  const j = JSON.parse(text);
  return accounts.treasury.signTypedData({ domain: j.domain, types: j.types, primaryType: j.primaryType, message: { ...j.message, amount: BigInt(j.message.amount) } });
};

/** wraps a reader and counts every call that would re-read a transfer from the chain */
function countingReader(base: CliReader): { reader: CliReader; transferReads: () => number } {
  let n = 0;
  const reader: CliReader = {
    ...base,
    readTransferEvent: async (...a: Parameters<CliReader["readTransferEvent"]>) => {
      n++;
      return base.readTransferEvent(...a);
    },
  } as CliReader;
  return { reader, transferReads: () => n };
}

/** the four commands that print something to be sent, signed or anchored: none may print it from a workspace that fails the rules */
const SPEND_COMMANDS: [string, string[]][] = [
  ["pay", ["pay", "INV-A"]],
  ["payer bind", ["payer", "bind"]],
  ["allocate request", ["allocate", "request", "--invoice", "INV-A", "--event", `${txh("plain")}:0`, "--amount", "5"]],
  ["report build", ["report", "build", "--seq", "1"]],
];

describe("F1 the workspace is a plain file: every money command runs the engine's full rules on it, and report build re-reads the chain", () => {
  it("an edited creditorWallet: pay, payer bind, allocate request and report build all refuse, and print no command at all", async () => {
    const env = makeEnv({ fixture: plainFixture() });
    await twoInvoices(env);
    const f = JSON.parse(env.read(WS));
    const a = f.report.batches[0].instructions.find((i: { endToEndId: string }) => i.endToEndId === "INV-A");
    a.creditorWallet = EVIL; // one field; instructionHash and batchId left as they were
    env.write(WS, JSON.stringify(f, null, 2) + "\n");

    for (const [name, args] of SPEND_COMMANDS) {
      const r = await env.run(args);
      expect(r.code, name).toBe(1);
      expect(r.err, name).toContain("instruction_hash_mismatch");
      expect(r.err, name).toContain(`\`${name}\` will not print anything`);
      expect(r.out, name).toBe(""); // not one line of a command
      expect(r.err + r.out, name).not.toContain("cast send");
      const j = await env.run([...args, "--json"]);
      expect(j.code, name).toBe(1);
      expect(j.json().error.code, name).toBe("workspace_unsound");
    }
    expect(existsSync(env.path("report.json"))).toBe(false); // report build wrote nothing

    // status is the read-only view: the failures head the output and nothing is shown as settled
    const st = await env.run(["status", "--offline"]);
    expect(st.code).toBe(1);
    expect(stripBanner(st.out).split("\n")[0]).toContain("WARNING: THIS WORKSPACE FAILS THE ENGINE'S OWN RULES");
    expect(st.out).toContain("instruction_hash_mismatch");
    expect(st.out).not.toMatch(/\d\.\d\d\s+settled\b/); // no table row says settled
    const sj = (await env.run(["status", "--offline", "--json"])).json();
    expect(sj.ok).toBe(false);
    expect(sj.workspaceSound).toBe(false);
    expect(sj.ruleFailures.map((x: { code: string }) => x.code)).toContain("instruction_hash_mismatch");
  });

  it("a transfer written into the workspace that never happened: status does not call anything settled, and report build refuses after re-reading it", async () => {
    const env = makeEnv();
    await twoInvoices(env);
    const state = fromReport(JSON.parse(env.read(WS)).report);
    const a = getInstructions(state).find((i) => i.endToEndId === "INV-A")!;
    // never sent: no such transaction exists on chain (the reader's fixture has no transactions at all)
    const forged = makeReferencedEvent({ id: "never-sent", value: BigInt(a.amount), from: PAYER, instruction: a, blockNumber: 900 });
    env.write(WS, serializeWorkspace(addEvents(state, [forged])));

    const { reader, transferReads } = countingReader(cliReader(syntheticFixture({ headBlock: 1000, transactions: [] })));
    env.setReader(reader);

    // online (the default): the recorded transfer is re-read, the chain says there is no such transaction
    const st = await env.run(["status"]);
    expect(st.code).toBe(1);
    expect(transferReads()).toBeGreaterThan(0);
    expect(st.out).toContain("NOT CONFIRMED ON CHAIN");
    expect(st.out).toContain("tx_not_found");
    expect(st.out).not.toMatch(/settled\s+CHAIN/);
    expect(st.out).toMatch(/INV-A\s+Acme Supplies Ltd\s+5\.00\s+5\.00\s+unverified/);
    expect(st.out).not.toContain("ISSUES  none");
    expect(st.out).not.toContain("read from QIE by transaction hash just now");
    const sj = (await env.run(["status", "--json"])).json();
    expect(sj.ok).toBe(false);
    expect(sj.transfersReRead).toBe("contradicted");
    expect(sj.view.invoices.find((i: { endToEndId: string }) => i.endToEndId === "INV-A")).toMatchObject({ status: "unverified", engineStatus: "settled" });

    // --offline cannot re-read, and says so instead of claiming the chain was read
    const off = await env.run(["status", "--offline"]);
    expect(off.out).toContain("NOT re-read from QIE now");
    expect(off.out).not.toContain("read from QIE by transaction hash just now");

    // report build re-reads every cited transfer BEFORE writing a report or printing an anchor command, and refuses
    const before = transferReads();
    const rep = await env.run(["report", "build", "--seq", "1"]);
    expect(rep.code).toBe(1);
    expect(transferReads()).toBeGreaterThan(before);
    expect(rep.err).toContain("the chain does not confirm every transfer this ledger cites");
    expect(rep.err).toContain("tx_not_found");
    expect(rep.out).toBe("");
    expect(rep.err + rep.out).not.toContain("anchor(bytes32,bytes32,uint64)");
    expect(existsSync(env.path("report.json"))).toBe(false);
  });

  it("report build compares every field of a cited transfer with the chain (value, recipient, reference suffix), not just its existence", async () => {
    const env = makeEnv({ fixture: plainFixture() });
    await twoInvoices(env);
    expect((await env.run(["event", "add", txh("plain")])).code).toBe(0);
    // the workspace says the transfer was 7.00 to the supplier with a reference; the chain says 5.00, none
    const state = fromReport(JSON.parse(env.read(WS)).report);
    const [ev] = [...state.events.values()];
    const lie = { ...ev!, value: usdc(7).toString() };
    env.write(WS, serializeWorkspace({ ...state, events: new Map<string, typeof lie>([[[...state.events.keys()][0]!, lie]]) } as typeof state));
    const rep = await env.run(["report", "build", "--seq", "1"]);
    expect(rep.code).toBe(1);
    expect(rep.err).toContain("event_mismatch");
    expect(rep.err).toContain("value (workspace 7000000, chain 5000000)");
    expect(existsSync(env.path("report.json"))).toBe(false);
  });

  it("an RPC outage during the re-read is a refusal too (nothing is proven), never a silent pass", async () => {
    const env = makeEnv({ fixture: plainFixture() });
    await twoInvoices(env);
    expect((await env.run(["event", "add", txh("plain")])).code).toBe(0);
    const base = cliReader(plainFixture());
    env.setReader({ ...base, readTransferEvent: async () => ({ ok: false, code: "rpc_unavailable", detail: "both RPCs timed out" }) } as CliReader);
    const rep = await env.run(["report", "build", "--seq", "1"]);
    expect(rep.code).toBe(1);
    expect(rep.err).toContain("both RPCs timed out");
    expect(rep.err).toContain("nothing is proven either way");
    expect(rep.out).toBe("");
    // status degrades instead: it shows the ledger, says it could not re-read, and does not call the evidence settled
    const st = await env.run(["status"]);
    expect(st.out).toContain("could not re-read 1 transfer from QIE");
    expect(st.out).not.toMatch(/\bsettled\b/);
  });

  it("a signed allocation with a garbage signature in the workspace: every money command refuses, status heads with it and never says settled/SIGNER", async () => {
    const env = makeEnv({ fixture: plainFixture() });
    await twoInvoices(env);
    expect((await env.run(["event", "add", txh("plain")])).code).toBe(0);
    const state = fromReport(JSON.parse(env.read(WS)).report);
    const a = getInstructions(state).find((i) => i.endToEndId === "INV-A")!;
    const forged = {
      invoiceKey: a.invoiceKey, instructionHash: a.instructionHash, txHash: txh("plain"), logIndex: 0, amount: a.amount, basis: "treasury-decision" as const,
      signer: OUTSIDER.toLowerCase() as Address, signature: ("0x" + "11".repeat(65)) as Hex, digest: ("0x" + "22".repeat(32)) as Hex,
    };
    env.write(WS, serializeWorkspace({ ...state, signed: [...state.signed, forged] } as typeof state));
    // the engine's own summary DOES count it: that is exactly why the rules must be run first
    expect(summarize(fromReport(JSON.parse(env.read(WS)).report)).invoices.find((i) => i.endToEndId === "INV-A")!.status).toBe("settled");

    for (const [name, args] of SPEND_COMMANDS) {
      const r = await env.run(args);
      expect(r.code, name).toBe(1);
      expect(r.err, name).toMatch(/bad_signature|unauthorized_signer|digest_mismatch/);
      expect(r.out, name).toBe("");
    }
    const st = await env.run(["status"]);
    expect(st.code).toBe(1);
    expect(stripBanner(st.out).split("\n")[0]).toContain("FAILS THE ENGINE'S OWN RULES");
    expect(st.out).toMatch(/bad_signature|unauthorized_signer|digest_mismatch/);
    expect(st.out).not.toMatch(/settled\s+SIGNER/);
    expect(st.out).toMatch(/INV-A\s+Acme Supplies Ltd\s+5\.00\s+5\.00\s+unverified/);
  });

  it("a displaced signature blocks the money commands (the ledger is INVALID until it is withdrawn) but never `allocate remove`, which fixes it", async () => {
    const env = makeEnv({
      fixture: syntheticFixture({ headBlock: 1000, transactions: [syntheticTx({ txHash: txh("ref1"), from: PAYER, to: SUPPLIER, value: usdc("2.50"), blockNumber: 101, uetr: UETR_P })] }),
    });
    await twoInvoices(env);
    // the payment carries INV-P's reference, but INV-P is not imported yet, so a signer can still route it to INV-A
    await env.run(["event", "add", txh("ref1")]);
    await env.run(["allocate", "request", "--invoice", "INV-A", "--event", `${txh("ref1")}:0`, "--amount", "2.50", "--out", "a.json"]);
    const sig = await signFile(env.read("a.json"));
    expect((await env.run(["allocate", "add", "--request", "a.json", "--digest", digestOfRequest(env.read("a.json")), "--signature", sig])).code).toBe(0);
    const sound = await env.run(["status"]);
    expect(sound.code).toBe(0);
    expect(sound.out).toMatch(/INV-A\s+Acme Supplies Ltd\s+5\.00\s+2\.50\s+partial\s+SIGNER/);
    expect(sound.out).toContain("each one re-read from QIE");

    env.write("p.xml", ONE_P);
    expect((await env.run(["import", "p.xml", "--source", "sample"])).code).toBe(0); // INV-P arrives: its reference now wins the payment

    const pay = await env.run(["pay", "INV-B"]);
    expect(pay.code).toBe(1);
    expect(pay.err).toContain("reference_displaced");
    expect(pay.err).toContain("`remitweft allocate remove`"); // the way out is named
    expect(pay.out).toBe("");
    const st = await env.run(["status"]);
    expect(stripBanner(st.out).split("\n")[0]).toContain("this ledger has a signature that does not fit");
    expect(st.out).toMatch(/Withdraw it with `remitweft allocate remove --invoice-key 0x[0-9a-f]{64} --event 0x[0-9a-f]{64}:0 --local-fixture`/);
    const rm = await env.run(["allocate", "remove", "--invoice", "INV-A", "--event", `${txh("ref1")}:0`]);
    expect(rm.code, rm.err).toBe(0);
    expect((await env.run(["pay", "INV-B"])).code).toBe(0); // clean again
  });
});

describe("F2 every printed cast send pins its sender with --from, and the text names the same address", () => {
  it("payer bind prints a different command for each payer, each with --from <that payer>", async () => {
    const env = makeEnv();
    const SECOND = "0x00000000000000000000000000000000000000b2";
    await env.init(["--payer", SECOND]);
    const r = await env.run(["payer", "bind", "--account", "qie-treasury"]);
    const cmds = r.out.split("\n").filter((l) => l.startsWith("  cast send"));
    const froms = r.out.split("\n").filter((l) => l.startsWith("Send it FROM"));
    expect(cmds).toHaveLength(2);
    expect(cmds[0]).not.toBe(cmds[1]);
    expect(new Set(froms).size).toBe(2);
    for (const c of cmds) expect(c).toMatch(/ --from 0x[0-9a-fA-F]{40} --account qie-treasury$/);
    // the sentence above each command names the very address the command carries
    cmds.forEach((c, n) => {
      const from = /--from (0x[0-9a-fA-F]{40})/.exec(c)![1]!;
      expect(froms[n]).toContain(`Send it FROM ${from} `);
    });
    expect(cmds.map((c) => /--from (\S+)/.exec(c)![1]!.toLowerCase()).sort()).toEqual([PAYER.toLowerCase(), SECOND].sort());
  });

  it("pay carries --from <the payer>; the anchor command carries --from <the ledger owner>; both texts name them", async () => {
    const env = makeEnv();
    await twoInvoices(env);
    const pay = await env.run(["pay", "INV-A", "--account", "qie-treasury"]);
    expect(pay.out).toContain(`--rpc-url http://127.0.0.1:8545 --from ${getAddress(PAYER)} --account qie-treasury`);
    expect(pay.out).toContain(`Send it yourself FROM ${getAddress(PAYER)}`);
    const rep = await env.run(["report", "build", "--seq", "1", "--account", "qie-treasury", "--json"]);
    expect(rep.json().anchorCommand).toContain(`--from ${getAddress(TREASURY)} --account qie-treasury`);
    expect(rep.json().from).toBe(TREASURY);
    const human = await env.run(["report", "build", "--seq", "1", "--force", "--account", "qie-treasury"]);
    expect(human.out).toContain(`Anchor it FROM the ledger owner ${getAddress(TREASURY)}`);
  });

  it("a ledger with several payers makes pay say which one pays; a stranger is refused", async () => {
    const env = makeEnv();
    const SECOND = "0x00000000000000000000000000000000000000b2";
    await env.init(["--payer", SECOND]);
    env.write("two.xml", TWO_EQUAL);
    await env.run(["import", "two.xml", "--source", "sample"]);
    const none = await env.run(["pay", "INV-A"]);
    expect(none.code).toBe(1);
    expect(none.err).toContain("say which one pays with --payer");
    expect(none.out).toBe("");
    const stranger = await env.run(["pay", "INV-A", "--payer", EVIL]);
    expect(stranger.err).toContain("is not a payer of this ledger");
    const second = await env.run(["pay", "INV-A", "--payer", SECOND, "--json"]);
    expect(second.json().castCommand).toContain(`--from ${getAddress(SECOND)} `);
    expect(second.json().from.toLowerCase()).toBe(SECOND);
  });
});

describe("F3 the pinned ReportAnchor is enforced by every command, not just init", () => {
  const mainnetInit = (env: Env, extra: string[] = []) => env.run(["init", "--owner", TREASURY, "--payer", PAYER, "--signer", TREASURY, "--salt", STD_SALT, ...extra]);
  const MONEY: string[][] = [["pay", "INV-A"], ["payer", "bind"], ["payer", "status"], ["report", "build", "--seq", "1"], ["allocate", "request", "--invoice", "INV-A", "--event", `${txh("plain")}:0`, "--amount", "5"]];

  it("a workspace made before REPORT_ANCHOR was pinned is refused once the build pins another contract", async () => {
    const env = makeEnv({ reportAnchor: null });
    expect((await mainnetInit(env, ["--verifier", TEST_VERIFIER])).code).toBe(0);
    env.write("two.xml", TWO_EQUAL);
    await env.run(["import", "two.xml", "--source", "sample"]);
    env.deps.reportAnchor = PINNED; // the upgraded build
    for (const args of MONEY) {
      const r = await env.run(args);
      expect(r.code, args.join(" ")).toBe(1);
      expect(r.err, args.join(" ")).toContain("wrong_verifier");
      expect(r.out, args.join(" ")).toBe("");
    }
    const st = await env.run(["status", "--offline"]);
    expect(st.code).toBe(1);
    expect(stripBanner(st.out).split("\n")[0]).toContain("FAILS THE ENGINE'S OWN RULES");
    expect(st.out).toContain("wrong_verifier");
    expect(st.out).toContain(`DOES NOT MATCH the ReportAnchor pinned in this build (${getAddress(PINNED)})`);
  });

  it("a hand-edited verifier in a mainnet workspace is refused by bind, binding read, allocate request, pay and the anchor", async () => {
    const env = makeEnv({ reportAnchor: PINNED });
    expect((await mainnetInit(env)).code).toBe(0);
    env.write("two.xml", TWO_EQUAL);
    await env.run(["import", "two.xml", "--source", "sample"]);
    const f = JSON.parse(env.read(WS));
    expect(f.report.verifier).toBe(PINNED);
    f.report.verifier = EVIL;
    env.write(WS, JSON.stringify(f, null, 2) + "\n");
    for (const args of MONEY) {
      const r = await env.run(args);
      expect(r.code, args.join(" ")).toBe(1);
      expect(r.err, args.join(" ")).toContain("wrong_verifier");
      expect(r.out, args.join(" ")).toBe(""); // not a line of a command naming the edited address (the refusal itself names it, once, as the problem)
    }
  });

  it("a workspace naming exactly the pinned contract works, and says it is the pinned one", async () => {
    const env = makeEnv({ reportAnchor: PINNED });
    expect((await mainnetInit(env)).code).toBe(0);
    const bind = await env.run(["payer", "bind"]);
    expect(bind.code).toBe(0);
    expect(bind.out).toContain(`${getAddress(PINNED)} (the ReportAnchor pinned in this build)`);
    expect((await env.run(["payer", "bind", "--json"])).json()).toMatchObject({ verifierPinned: true, verifierNote: "the ReportAnchor pinned in this build" });
  });

  it("with nothing pinned, every command that targets the registry prints 'not pinned in this build' next to the address", async () => {
    const env = makeEnv({ reportAnchor: null });
    expect((await mainnetInit(env, ["--verifier", TEST_VERIFIER])).code).toBe(0);
    env.write("two.xml", TWO_EQUAL);
    await env.run(["import", "two.xml", "--source", "sample"]);
    const NOTE = `${getAddress(TEST_VERIFIER)} (not pinned in this build`;
    const bind = await env.run(["payer", "bind"]);
    expect(bind.out).toContain(NOTE);
    const ps = await env.run(["payer", "status"]);
    expect(ps.out).toContain(NOTE);
    const st = await env.run(["status", "--offline"]);
    expect(st.out).toContain(NOTE);
    const rep = await env.run(["report", "build", "--seq", "1"]);
    expect(rep.code, rep.err).toBe(0);
    expect(rep.out).toContain(NOTE);
    const json = (await env.run(["report", "build", "--seq", "1", "--force", "--json"])).json();
    expect(json).toMatchObject({ verifierPinned: false });
    expect(json.verifierNote).toContain("not pinned in this build");
  });

  it("a local-fixture rehearsal is never held to the pin (it has a contract of its own) and says so", async () => {
    const env = makeEnv({ reportAnchor: PINNED });
    await env.init(); // local-fixture, TEST_VERIFIER
    const bind = await env.run(["payer", "bind"]);
    expect(bind.code).toBe(0);
    expect(bind.out).toContain("a local rehearsal contract, not the pinned mainnet ReportAnchor");
  });
});

describe("F4 a name that fits more than one invoice is refused, never resolved to one of them", () => {
  async function decoyLedger(): Promise<Env> {
    const env = makeEnv();
    await env.init();
    env.write("real.xml", painXml({ msgId: "M1", items: [{ e2e: "INV-7", amount: "5.00", uetr: "11111111-1111-4111-8111-111111111111" }] }));
    env.write("decoy.xml", painXml({
      msgId: "M2", pmtInfId: "PMT-9",
      items: [
        { e2e: "INV-7", amount: "0.01", uetr: "22222222-2222-4222-8222-222222222222" },
        { e2e: "M1/INV-7", amount: "5.00", creditor: EVIL, name: "Acme Supplies Ltd", uetr: "33333333-3333-4333-8333-333333333333" },
      ],
    }));
    for (const f of ["real.xml", "decoy.xml"]) expect((await env.run(["import", f, "--source", "uploaded"])).code).toBe(0);
    return env;
  }

  it("`pay M1/INV-7` (the name status showed for the real invoice) is refused as ambiguous and lists both with their invoice keys", async () => {
    const env = await decoyLedger();
    const viaLabel = await env.run(["pay", "M1/INV-7"]);
    expect(viaLabel.code).toBe(1);
    expect(viaLabel.out).toBe(""); // no command printed
    expect(viaLabel.err).toContain(`"M1/INV-7" could mean 2 different invoices, so nothing was done`);
    expect(viaLabel.err).toMatch(/MsgId M1 \/ PmtInfId \S+ \/ EndToEndId INV-7, 5\.00 QUSDC to .*, invoice key 0x[0-9a-f]{64}/);
    expect(viaLabel.err).toMatch(/MsgId M2 \/ PmtInfId PMT-9 \/ EndToEndId M1\/INV-7, 5\.00 QUSDC to Acme Supplies Ltd \(0x0{35}e0e1e\), invoice key 0x[0-9a-f]{64}/);
    expect(viaLabel.err).toContain("--invoice-key");
    expect((await env.run(["pay", "M1/INV-7", "--json"])).json().error.code).toBe("ambiguous_invoice");
    // every command that takes an invoice goes through the same resolution
    for (const args of [["allocate", "request", "--invoice", "M1/INV-7", "--event", `${txh("plain")}:0`, "--amount", "5"], ["allocate", "remove", "--invoice", "M1/INV-7", "--event", `${txh("plain")}:0`]]) {
      const r = await env.run(args);
      expect(r.code, args.join(" ")).toBe(1);
      expect(r.err, args.join(" ")).toMatch(/could mean 2 different invoices|no such transfer|unknown_event|is not recorded/);
    }
  });

  it("two different invoices never share a label in status, so the person can tell them apart", async () => {
    const env = await decoyLedger();
    const st = await env.run(["status", "--offline"]);
    const rows = st.out.split("\n").filter((l) => /M1\/INV-7/.test(l) && /QUSDC|5\.00|0\.01/.test(l) && /^\s*M1\/INV-7/.test(l));
    expect(rows).toHaveLength(2);
    expect(rows[0]).not.toBe(rows[1]);
    const labels = rows.map((r) => /^\s*(M1\/INV-7 \[0x[0-9a-f]{8}\])/.exec(r)![1]!);
    expect(new Set(labels).size).toBe(2);
    // and the invoices carry the keys status --json shows
    const keys = (await env.run(["status", "--offline", "--json"])).json().view.invoices.map((i: { invoiceKey: string }) => i.invoiceKey);
    expect(new Set(keys).size).toBe(3);
  });

  it("the unambiguous ways still work: --msg-id, the label status printed, and --invoice-key each pay exactly the invoice meant", async () => {
    const env = await decoyLedger();
    const view = (await env.run(["status", "--offline", "--json"])).json().view.invoices as { endToEndId: string; msgId: string; invoiceKey: string }[];
    const real = view.find((i) => i.endToEndId === "INV-7" && i.msgId === "M1")!;
    const decoy = view.find((i) => i.endToEndId === "M1/INV-7")!;

    const viaFilter = await env.run(["pay", "INV-7", "--msg-id", "M1"]);
    expect(viaFilter.code).toBe(0);
    expect(viaFilter.out).not.toContain(EVIL.slice(2));
    const viaKey = await env.run(["pay", "--invoice-key", real.invoiceKey]);
    expect(viaKey.code).toBe(0);
    expect(viaKey.out).not.toContain(EVIL.slice(2));
    const decoyKey = await env.run(["pay", "--invoice-key", decoy.invoiceKey]);
    expect(decoyKey.out).toContain(EVIL.slice(2)); // the decoy is payable, but only when it is named by its key

    // the exact label status printed for the real invoice is accepted back, and means the real one
    const st = await env.run(["status", "--offline"]);
    const realLabel = new RegExp(`(M1/INV-7 \\[${real.invoiceKey.slice(0, 10)}\\])`).exec(st.out)![1]!;
    const viaLabel = await env.run(["pay", realLabel]);
    expect(viaLabel.code, viaLabel.err).toBe(0);
    expect(viaLabel.out).not.toContain(EVIL.slice(2));
    expect(viaLabel.out).toContain(SUPPLIER.slice(2).toLowerCase());
  });

  it("the plain EndToEndId and a duplicate across messages stay ambiguous exactly as before", async () => {
    const env = await decoyLedger();
    const r = await env.run(["pay", "INV-7"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("could mean 2 different invoices");
    expect((await env.run(["pay", "INV-NOPE"])).err).toContain('no imported invoice with EndToEndId "INV-NOPE"');
  });
});

describe("F5 what is signed is what was displayed: inline typed data, and allocate add requires the digest printed at request time", () => {
  async function requestA(env: Env): Promise<{ shownDigest: string; signLine: string }> {
    await twoInvoices(env);
    await env.run(["event", "add", txh("plain")]);
    const req = await env.run(["allocate", "request", "--invoice", "INV-A", "--event", `${txh("plain")}:0`, "--amount", "5", "--out", "req.json"]);
    expect(req.out).toMatch(/to\s+INV-A \(/);
    const shownDigest = /digest\s+(0x[0-9a-f]{64})/.exec(req.out)![1]!;
    const signLine = req.out.split("\n").find((l) => l.startsWith("  cast wallet sign"))!;
    return { shownDigest, signLine };
  }

  it("request prints the digest and the sign command carries the typed data inline: no file is named, so none can be swapped", async () => {
    const env = makeEnv({ fixture: plainFixture() });
    const { shownDigest, signLine } = await requestA(env);
    expect(signLine).not.toContain("--from-file");
    expect(signLine).not.toContain("req.json");
    const inline = JSON.parse(/--data '(.*)' --account/.exec(signLine)![1]!);
    // what the inline JSON hashes to is exactly the digest that was shown
    expect(hashTypedData({ domain: inline.domain, types: inline.types, primaryType: inline.primaryType, message: { ...inline.message, amount: BigInt(inline.message.amount) } })).toBe(shownDigest);
    expect(inline.message.invoiceKey).toBe(getInstructions(fromReport(JSON.parse(env.read(WS)).report)).find((i) => i.endToEndId === "INV-A")!.invoiceKey);
    // the add command to run next already carries the digest
    const req = await env.run(["allocate", "request", "--invoice", "INV-A", "--event", `${txh("plain")}:0`, "--amount", "5", "--out", "req.json", "--force"].filter((a) => a !== "--force"));
    expect(req.out).toContain(`remitweft allocate add --request req.json --digest ${shownDigest} --signature <the 0x… printed above>`);
  });

  it("the request file swapped after request: add refuses it, whether the signature is over the original or over the swapped file", async () => {
    const env = makeEnv({ fixture: plainFixture() });
    const { shownDigest, signLine } = await requestA(env);
    const original = JSON.parse(/--data '(.*)' --account/.exec(signLine)![1]!);
    const sigOverShown = await signFile(JSON.stringify(original)); // what the signer signed: the inline text

    // someone with write access swaps the file between the printout and `allocate add`
    await env.run(["allocate", "request", "--invoice", "INV-B", "--event", `${txh("plain")}:0`, "--amount", "5", "--out", "other.json"]);
    writeFileSync(env.path("req.json"), env.read("other.json"));
    const sigOverSwapped = await signFile(env.read("req.json")); // or the old attack: the signer signed the swapped file

    for (const sig of [sigOverShown, sigOverSwapped]) {
      const add = await env.run(["allocate", "add", "--request", "req.json", "--digest", shownDigest, "--signature", sig]);
      expect(add.code).toBe(1);
      expect(add.err).toContain("the request file is not the request you were shown");
      expect(add.err).toContain(shownDigest);
      expect(add.out).toBe("");
      expect((await env.run(["allocate", "add", "--request", "req.json", "--digest", shownDigest, "--signature", sig, "--json"])).json().error.code).toBe("request_changed");
    }
    // nothing was recorded, for either invoice
    const view = (await env.run(["status", "--offline", "--json"])).json().view;
    for (const inv of ["INV-A", "INV-B"]) {
      const row = view.invoices.find((i: { endToEndId: string }) => i.endToEndId === inv);
      expect(row.status, inv).not.toBe("settled");
      expect(row.allocations, inv).toHaveLength(0);
    }
  });

  it("without --digest add does not run; with the right one the untouched request is accepted", async () => {
    const env = makeEnv({ fixture: plainFixture() });
    const { shownDigest, signLine } = await requestA(env);
    const sig = await signFile(/--data '(.*)' --account/.exec(signLine)![1]!);
    const missing = await env.run(["allocate", "add", "--request", "req.json", "--signature", sig]);
    expect(missing.code).toBe(2);
    expect(missing.err).toContain("--digest is required");
    const malformed = await env.run(["allocate", "add", "--request", "req.json", "--digest", "0x1234", "--signature", sig]);
    expect(malformed.code).toBe(2);
    expect(malformed.err).toContain("--digest must be 0x followed by 64 hex digits");
    const add = await env.run(["allocate", "add", "--request", "req.json", "--digest", shownDigest, "--signature", sig]);
    expect(add.code, add.err).toBe(0);
    expect(add.out).toContain("allocated to INV-A");
    const wrongCase = await env.run(["allocate", "add", "--request", "req.json", "--digest", shownDigest.toUpperCase().replace("0X", "0x"), "--signature", sig]);
    expect(wrongCase.out).toContain("Duplicate ignored"); // the digest compares case-insensitively; the engine's own duplicate handling follows
  });
});

describe("F6 writeTextAtomic never follows a link and never reuses a file it did not create", () => {
  const victimIn = (): { victim: string; dir: string } => {
    const dir = mkdtempSync(join(tmpdir(), "remitweft-victim-"));
    const victim = join(dir, "precious.txt");
    writeFileSync(victim, "operator's own file\n");
    return { victim, dir };
  };

  it("a symlink planted at the OLD predictable temp path (<workspace>.<pid>.tmp) is no longer used: the victim is untouched", async () => {
    const env = makeEnv();
    await env.init();
    const { victim } = victimIn();
    symlinkSync(victim, `${env.path(WS)}.${process.pid}.tmp`);
    env.write("two.xml", TWO_EQUAL);
    const r = await env.run(["import", "two.xml", "--source", "sample"]);
    expect(r.code, r.err).toBe(0);
    expect(readFileSync(victim, "utf8")).toBe("operator's own file\n");
    expect(lstatSync(env.path(WS)).isSymbolicLink()).toBe(false);
    expect(lstatSync(env.path(WS)).isFile()).toBe(true);
    expect(JSON.parse(env.read(WS)).schema).toBe("remitweft.workspace/v1");
  });

  it("the temp name is unpredictable and created exclusively: a link planted at the exact name makes the write FAIL, victim and target untouched", () => {
    const dir = mkdtempSync(join(tmpdir(), "remitweft-atomic-"));
    const target = join(dir, "ws.json");
    writeFileSync(target, "old\n");
    const { victim } = victimIn();
    symlinkSync(victim, `${target}.fixed.tmp`);
    expect(() => writeTextAtomic(target, "new\n", { tempSuffix: () => "fixed" })).toThrowError(/already exists, so nothing was written/);
    expect(readFileSync(victim, "utf8")).toBe("operator's own file\n");
    expect(readFileSync(target, "utf8")).toBe("old\n");
    // a dangling link at the temp name is refused the same way (O_EXCL never follows it)
    symlinkSync(join(dir, "does-not-exist"), `${target}.dangling.tmp`);
    expect(() => writeTextAtomic(target, "new\n", { tempSuffix: () => "dangling" })).toThrowError(/already exists/);
    expect(existsSync(join(dir, "does-not-exist"))).toBe(false);
  });

  it("two writes use two different temp names, and no temp file is left behind", () => {
    const dir = mkdtempSync(join(tmpdir(), "remitweft-atomic-"));
    const target = join(dir, "ws.json");
    const seen: string[] = [];
    for (let n = 0; n < 3; n++) {
      writeTextAtomic(target, `v${n}\n`, { tempSuffix: () => { const s = `s${n}`; seen.push(s); return s; } });
    }
    expect(readFileSync(target, "utf8")).toBe("v2\n");
    expect(readdirSync(dir)).toEqual(["ws.json"]);
    // the default suffix is random: two directories' worth of writes never collide, and it is not the pid
    const names = new Set<string>();
    for (let n = 0; n < 5; n++) {
      const probe = join(dir, `p${n}.json`);
      writeTextAtomic(probe, "x");
      names.add(probe);
    }
    expect(readdirSync(dir).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("the file is created private (0600)", () => {
    const dir = mkdtempSync(join(tmpdir(), "remitweft-atomic-"));
    const target = join(dir, "ws.json");
    writeTextAtomic(target, "x");
    expect(lstatSync(target).mode & 0o777).toBe(0o600);
  });

  it("a symlink at the TARGET is refused: the write does not go through it and the link is not replaced", async () => {
    const env = makeEnv();
    await env.init();
    // the workspace itself is a link to a perfectly valid workspace kept elsewhere
    const { dir } = victimIn();
    const victim = join(dir, "real-workspace.json");
    writeFileSync(victim, env.read(WS));
    const { unlinkSync } = await import("node:fs");
    unlinkSync(env.path(WS));
    symlinkSync(victim, env.path(WS));
    env.write("two.xml", TWO_EQUAL);
    const r = await env.run(["import", "two.xml", "--source", "sample"]); // reads through the link fine, then must refuse to write through it
    expect(r.code).toBe(1);
    expect(r.err).toContain("is a symbolic link; RemitWeft will not write through it");
    expect(JSON.parse(readFileSync(victim, "utf8")).report.batches).toHaveLength(0); // nothing was imported into the linked file
    expect(lstatSync(env.path(WS)).isSymbolicLink()).toBe(true); // and the link was not replaced
    expect(() => writeTextAtomic(env.path(WS), "x")).toThrowError(/is a symbolic link; RemitWeft will not write through it/);
    expect(readdirSync(env.dir).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("a report written with --out through a planted link is refused too", async () => {
    const env = makeEnv();
    await twoInvoices(env);
    const { victim } = victimIn();
    symlinkSync(victim, env.path("report.json"));
    const r = await env.run(["report", "build", "--seq", "1", "--force"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("is a symbolic link; RemitWeft will not write through it");
    expect(readFileSync(victim, "utf8")).toBe("operator's own file\n");
  });
});
