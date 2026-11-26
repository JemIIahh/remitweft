/**
 * SPEC §6.2: a signature that the payment's own reference displaces (`reference_displaced`), a signature that simply
 * does not fit (`over_cap`), withdrawing either with `allocate remove`, and a UETR that is unique per ledger
 * (`duplicate_uetr`). The wording is tested directly and the flows end to end against the real engine.
 */
import { describe, expect, it } from "vitest";
import { syntheticFixture, syntheticTx } from "@remitweft/chain";
import { accounts } from "@remitweft/core/testkit";
import * as core from "@remitweft/core";
import { fromReport, getInstructions, parsePain001, type EventView, type Hex, type InvoiceView } from "@remitweft/core";
import { displacedNotes } from "../src/commands/status.js";
import { parseAllocationRequest, signedAllocationFrom } from "../src/allocation.js";
import { serializeWorkspace } from "../src/workspace.js";
import { explainImportConflict } from "../src/explain.js";
import { ONE_P, PAYER, SUPPLIER, TWO_EQUAL, UETR_P, digestOfRequest, makeEnv, painXml, txh, usdc, type Env } from "./helpers.js";

const signJson = (file: string): Promise<Hex> => {
  const j = JSON.parse(file);
  return accounts.treasury.signTypedData({ domain: j.domain, types: j.types, primaryType: j.primaryType, message: { ...j.message, amount: BigInt(j.message.amount) } });
};

describe("displaced signatures: the words", () => {
  const A = "0x" + "aa".repeat(32);
  const P = "0x" + "bb".repeat(32);
  const ev = { eventKey: "k1", txHash: txh("ref1"), logIndex: 0, referencedInvoice: P } as unknown as EventView;
  const inv = (conflict?: "reference_displaced") =>
    ({ invoiceKey: A, allocations: [{ kind: "treasury-decision", label: "SIGNER", invoiceKey: A, eventKey: "k1", amount: "2500000", ...(conflict ? { conflict } : {}) }] }) as unknown as InvoiceView;
  const label = (k: string) => (k === A ? "INV-A" : k === P ? "INV-P" : k);

  it("says whose reference the payment carries and the exact command that withdraws the signature", () => {
    expect(displacedNotes(inv("reference_displaced"), [ev], label)).toEqual([
      `Signature for INV-A is displaced: this payment carries INV-P's reference. Withdraw it with \`remitweft allocate remove --invoice-key ${A} --event ${txh("ref1")}:0\`.`,
    ]);
  });

  it("says nothing for a normal allocation", () => {
    expect(displacedNotes(inv(), [ev], label)).toEqual([]);
  });

  it("still gives the command when the event has gone missing from the view", () => {
    const [note] = displacedNotes(inv("reference_displaced"), [], label);
    expect(note).toContain("another invoice's reference");
    expect(note).toContain(`allocate remove --invoice-key ${A} --event <txHash>:<logIndex>`);
  });
});

describe("duplicate_uetr: the words", () => {
  it("names the invoice that already owns the UETR and says why it must be unique", async () => {
    const env = makeEnv();
    await env.init();
    env.write("x.xml", painXml({ msgId: "MSG-X", items: [{ e2e: "INV-X", amount: "1.00", uetr: "3f1b6a52-8c0e-4d7a-9b21-5e4c7d0a1f10" }] }));
    await env.run(["import", "x.xml", "--source", "sample"]);
    const state = fromReport(JSON.parse(env.read("remitweft.ledger.json")).report);
    const { batch } = parsePain001(painXml({ msgId: "MSG-Y", items: [{ e2e: "INV-Y", amount: "1.00", uetr: "3f1b6a52-8c0e-4d7a-9b21-5e4c7d0a1f10" }] }), { ledgerId: state.cfg.ledger.id, source: "sample" });
    const text = explainImportConflict("duplicate_uetr", batch.instructions[0], state);
    expect(text).toContain("duplicate_uetr");
    expect(text).toContain("3f1b6a52-8c0e-4d7a-9b21-5e4c7d0a1f10");
    expect(text).toContain("already belongs to INV-X (MsgId MSG-X)");
    expect(text).toContain("unique per ledger");
    expect(text).toContain("NOT imported");
  });

  it("keeps the old wording for an instruction conflict", () => {
    const env = makeEnv();
    void env;
    expect(explainImportConflict("instruction_conflict", undefined, {} as core.LedgerState)).toContain("instruction_conflict: same id as an imported instruction but different content; NOT imported");
  });

  it("the import command prints it: a UETR already used by an earlier batch is a conflict, and nothing is imported", async () => {
    const env = makeEnv();
    await env.init();
    env.write("x.xml", painXml({ msgId: "MSG-X", items: [{ e2e: "INV-X", amount: "1.00", uetr: "3f1b6a52-8c0e-4d7a-9b21-5e4c7d0a1f10" }] }));
    env.write("y.xml", painXml({ msgId: "MSG-Y", items: [{ e2e: "INV-Y", amount: "1.00", uetr: "3f1b6a52-8c0e-4d7a-9b21-5e4c7d0a1f10" }] }));
    await env.run(["import", "x.xml", "--source", "sample"]);
    const r = await env.run(["import", "y.xml", "--source", "sample"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("! INV-Y");
    expect(r.out).toContain("duplicate_uetr: its UETR 3f1b6a52-8c0e-4d7a-9b21-5e4c7d0a1f10 already belongs to INV-X");
    const j = (await env.run(["import", "y.xml", "--source", "sample", "--json"])).json();
    expect(j.conflicts[0]).toMatchObject({ endToEndId: "INV-Y", code: "duplicate_uetr" });
    expect(j.conflicts[0].message).toContain("already belongs to INV-X");
  });
});

describe("allocate remove", () => {
  const fixture = () =>
    syntheticFixture({ headBlock: 1000, transactions: [syntheticTx({ txHash: txh("ref1"), from: PAYER, to: SUPPLIER, value: usdc("2.50"), blockNumber: 101, uetr: UETR_P })] });

  async function ledgerWithSignature(): Promise<Env> {
    const env = makeEnv({ fixture: fixture() });
    await env.init();
    env.write("two.xml", TWO_EQUAL);
    env.write("p.xml", ONE_P);
    await env.run(["import", "two.xml", "--source", "sample"]);
    // the payment carries INV-P's reference, but INV-P is not imported yet, so a signer can still route it to INV-A
    await env.run(["event", "add", txh("ref1")]);
    await env.run(["allocate", "request", "--invoice", "INV-A", "--event", `${txh("ref1")}:0`, "--amount", "2.50", "--out", "a.json"]);
    const sig = await signJson(env.read("a.json"));
    const add = await env.run(["allocate", "add", "--request", "a.json", "--digest", digestOfRequest(env.read("a.json")), "--signature", sig]);
    expect(add.code, add.err).toBe(0);
    return env;
  }

  it("says there is nothing to withdraw when no such signature exists (and never reaches the engine)", async () => {
    const env = await ledgerWithSignature();
    const r = await env.run(["allocate", "remove", "--invoice", "INV-B", "--event", `${txh("ref1")}:0`]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("there is no signed allocation of INV-B");
    expect(r.err).toContain("derived from the chain");
    expect((await env.run(["allocate", "remove", "--invoice", "INV-B", "--event", `${txh("ref1")}:0`, "--json"])).json().error.code).toBe("no_such_allocation");
  });

  it("needs --invoice and --event, and refuses a transfer the workspace does not know", async () => {
    const env = await ledgerWithSignature();
    expect((await env.run(["allocate", "remove", "--invoice", "INV-A"])).code).toBe(2);
    const r = await env.run(["allocate", "remove", "--invoice", "INV-A", "--event", txh("plain")]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("is not in this workspace");
  });

  it("the whole story: import AFTER signing displaces the signature; status says so; remove cleans it", async () => {
    const env = await ledgerWithSignature();
    expect((await env.run(["status", "--offline"])).out).toContain("ISSUES  none");

    // INV-P arrives late: its reference now wins the payment, so the signature to INV-A no longer fits
    expect((await env.run(["import", "p.xml", "--source", "sample"])).code).toBe(0);
    const st = await env.run(["status", "--offline"]);
    expect(st.code).toBe(1);
    expect(st.out).toContain("Signature for INV-A is displaced: this payment carries INV-P's reference. Withdraw it with `remitweft allocate remove --invoice-key 0x");
    expect(st.out).toMatch(new RegExp(`allocate remove --invoice-key 0x[0-9a-f]{64} --event ${txh("ref1")}:0 --local-fixture\``));
    expect(st.out).toContain("reference_displaced");
    const refused = await env.run(["report", "build", "--seq", "1"]);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("reference_displaced");

    // each problem is listed once, although the engine reports reference_displaced both as an issue and as a rule failure
    expect(st.out.match(/- reference_displaced:/g)).toHaveLength(1);
    // run exactly what status printed (the invoice key, never the free-text id)
    const printed = /`(remitweft allocate remove [^`]+)`/.exec(st.out)?.[1] as string;
    expect(printed).toMatch(/^remitweft allocate remove --invoice-key 0x[0-9a-f]{64} --event 0x[0-9a-f]{64}:0 --local-fixture$/);
    const rm = await env.run(printed.split(" ").slice(1));
    expect(rm.code, rm.err).toBe(0);
    expect(rm.out).toContain("Withdrawn: the signed allocation of 2.50 QUSDC");
    expect(rm.out).toContain("already anchored is unaffected");
    const after = await env.run(["status", "--offline"]);
    expect(after.code).toBe(0);
    expect(after.out).toContain("ISSUES  none");
    expect(after.out).not.toContain("displaced");

    const again = await env.run(["allocate", "remove", "--invoice", "INV-A", "--event", `${txh("ref1")}:0`]);
    expect(again.code).toBe(1);
    expect(again.err).toContain("there is no signed allocation");
  });

  it("after the withdrawal the report builds (no displaced signature, nothing to block it)", async () => {
    const env = await ledgerWithSignature();
    await env.run(["import", "p.xml", "--source", "sample"]);
    expect((await env.run(["report", "build", "--seq", "1", "--out", "r.json"])).code).toBe(1);
    expect((await env.run(["allocate", "remove", "--invoice", "INV-A", "--event", `${txh("ref1")}:0`])).code).toBe(0);
    const built = await env.run(["report", "build", "--seq", "1", "--out", "r.json"]);
    expect(built.code, built.err).toBe(0);
    expect(built.out).toContain("0 signed allocations, 1 chain reference");
  });

  it("--json reports the withdrawal", async () => {
    const env = await ledgerWithSignature();
    const j = (await env.run(["allocate", "remove", "--invoice", "INV-A", "--event", txh("ref1"), "--json"])).json();
    expect(j).toMatchObject({ ok: true, status: "withdrawn", invoice: "INV-A", amount: "2500000", changed: true });
  });
});

describe("over_cap: a signature that does not fit and has no reference behind it", () => {
  const fixture = () => syntheticFixture({ headBlock: 1000, transactions: [syntheticTx({ txHash: txh("plain"), from: PAYER, to: SUPPLIER, value: usdc(5), blockNumber: 100 })] });

  /** The CLI refuses to record a second signature on a fully allocated transfer, so build the state by hand (the way a hand-edited workspace would arrive). */
  async function handEditedLedger(): Promise<Env> {
    const env = makeEnv({ fixture: fixture() });
    await env.init();
    env.write("two.xml", TWO_EQUAL);
    await env.run(["import", "two.xml", "--source", "sample"]);
    await env.run(["event", "add", txh("plain")]);
    // two valid signatures, each for the whole 5.00 transfer, to two different invoices
    for (const [inv, out] of [["INV-A", "a.json"], ["INV-B", "b.json"]] as const) {
      await env.run(["allocate", "request", "--invoice", inv, "--event", `${txh("plain")}:0`, "--amount", "5.00", "--out", out]);
    }
    const sigA = await signJson(env.read("a.json"));
    const sigB = await signJson(env.read("b.json"));
    expect((await env.run(["allocate", "add", "--request", "a.json", "--digest", digestOfRequest(env.read("a.json")), "--signature", sigA])).code).toBe(0);
    const refused = await env.run(["allocate", "add", "--request", "b.json", "--digest", digestOfRequest(env.read("b.json")), "--signature", sigB]);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("event_overallocated"); // the CLI never records it ...
    // ... so write it into the workspace file directly, in the engine's own canonical form
    const state = fromReport(JSON.parse(env.read("remitweft.ledger.json")).report);
    const second = signedAllocationFrom(state, parseAllocationRequest(JSON.parse(env.read("b.json")), state), sigB, accounts.treasury.address);
    env.write("remitweft.ledger.json", serializeWorkspace({ ...state, signed: [...state.signed, second] }));
    return env;
  }

  it("status says plainly that it does not fit, that no reference is involved, and prints the withdraw command (by key)", async () => {
    const env = await handEditedLedger();
    const st = await env.run(["status", "--offline"]);
    expect(st.code).toBe(1);
    expect(st.out).toMatch(/Signature for INV-[AB] does not fit: it asks for 5\.00 QUSDC, more than 0x[0-9a-f]+….*#0 has left or INV-[AB] is still owed\. No payment reference is involved; it counts for nothing\. Withdraw it with `remitweft allocate remove --invoice-key 0x[0-9a-f]{64} --event 0x[0-9a-f]{64}:0 --local-fixture`\./);
    expect(st.out).not.toContain("is displaced"); // that is the other case
    expect(st.out).not.toContain("reference_displaced");
    expect(st.out).toMatch(/event_overallocated|invoice_overallocated/); // the engine's cap code is in the issue list
    // the printed command withdraws it and the ledger is clean again
    const printed = /`(remitweft allocate remove [^`]+)`/.exec(st.out)?.[1] as string;
    const rm = await env.run(printed.split(" ").slice(1));
    expect(rm.code, rm.err).toBe(0);
    const after = await env.run(["status", "--offline"]);
    expect(after.code).toBe(0);
    expect(after.out).toContain("ISSUES  none");
  });
});
