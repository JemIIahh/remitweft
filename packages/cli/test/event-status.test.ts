import { describe, expect, it } from "vitest";
import { syntheticFixture, syntheticTx, transferLog, type ChainFixture } from "@remitweft/chain";
import { QUSDC, uuidToHex16 } from "@remitweft/core";
import { ONE_P, PAYER, SUPPLIER, TWO_EQUAL, UETR_P, makeEnv, cliReader, txh, usdc, type Env } from "./helpers.js";

const OTHER = "0x00000000000000000000000000000000000000c3" as const;

function fixture(): ChainFixture {
  return syntheticFixture({
    headBlock: 1000,
    transactions: [
      syntheticTx({ txHash: txh("plain"), from: PAYER, to: SUPPLIER, value: usdc(5), blockNumber: 100 }),
      syntheticTx({ txHash: txh("ref1"), from: PAYER, to: SUPPLIER, value: usdc("2.50"), blockNumber: 101, uetr: UETR_P }),
      syntheticTx({ txHash: txh("ref2"), from: PAYER, to: SUPPLIER, value: usdc("2.50"), blockNumber: 102, uetr: UETR_P }),
      syntheticTx({ txHash: txh("stranger"), from: OTHER, to: SUPPLIER, value: usdc(5), blockNumber: 103 }),
      syntheticTx({ txHash: txh("wrapped"), from: PAYER, to: SUPPLIER, value: usdc(5), blockNumber: 104, callTo: "0x00000000000000000000000000000000000000dd" }),
      syntheticTx({ txHash: txh("fresh"), from: PAYER, to: SUPPLIER, value: usdc(5), blockNumber: 1000 }),
      syntheticTx({
        txHash: txh("two-logs"), from: PAYER, to: SUPPLIER, value: usdc(5), blockNumber: 105, logIndex: 3,
        extraLogs: [transferLog({ from: PAYER, to: OTHER, value: usdc(1), logIndex: 4 })],
      }),
      syntheticTx({ txHash: txh("reverted"), from: PAYER, to: SUPPLIER, value: usdc(5), blockNumber: 106, failed: true }),
    ],
  });
}

async function ledger(): Promise<Env> {
  const env = makeEnv({ fixture: fixture() });
  await env.init();
  env.write("two.xml", TWO_EQUAL);
  env.write("p.xml", ONE_P);
  await env.run(["import", "two.xml", "--source", "sample"]);
  await env.run(["import", "p.xml", "--source", "sample"]);
  return env;
}

describe("event add", () => {
  it("reads a plain transfer: CHAIN fields, no reference, ambiguous between the invoices", async () => {
    const env = await ledger();
    const r = await env.run(["event", "add", txh("plain"), "--json"]);
    expect(r.code).toBe(0);
    const j = r.json();
    expect(j).toMatchObject({
      ok: true, alreadyRecorded: false, txHash: txh("plain"), logIndex: 0, from: PAYER, to: SUPPLIER, value: "5000000", confirmations: 901,
      sources: 1, callKind: "direct-transfer", fromIsLedgerPayer: true, reference: null, ambiguous: true,
    });
    expect(j.candidateInvoices).toEqual(["INV-A", "INV-B", "INV-P"]);
    const human = await env.run(["event", "add", txh("plain")]);
    expect(human.out).toContain("Already recorded (unchanged)");
    expect(human.out).toContain("(a plain transfer");
  });

  it("reads a referenced transfer and names the invoice it settles", async () => {
    const env = await ledger();
    const r = await env.run(["event", "add", txh("ref1")]);
    expect(r.out).toContain("Recorded:");
    expect(r.out).toContain("reference     YES");
    expect(r.out).toContain("-> invoice INV-P");
    expect(r.out).toContain("no signature needed");
    expect((await env.run(["event", "add", txh("ref1"), "--json"])).json().reference).toEqual({ uetr: UETR_P, invoice: "INV-P" });
  });

  it("a reference matching no invoice is shown but ignored", async () => {
    const env = makeEnv({
      fixture: syntheticFixture({ headBlock: 1000, transactions: [syntheticTx({ txHash: txh("x"), from: PAYER, to: SUPPLIER, value: usdc(1), blockNumber: 100, uetr: uuidToHex16("aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee")! })] }),
    });
    await env.init();
    env.write("two.xml", TWO_EQUAL);
    await env.run(["import", "two.xml", "--source", "sample"]);
    const r = await env.run(["event", "add", txh("x")]);
    expect(r.out).toMatch(/carries UETR aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee but it matches no imported invoice/);
  });

  it("warns when the sender is not a ledger payer, and ignores calldata sent through another contract", async () => {
    const env = await ledger();
    expect((await env.run(["event", "add", txh("stranger")])).out).toContain("NOT a ledger payer");
    const w = await env.run(["event", "add", txh("wrapped"), "--json"]);
    expect(w.json().callKind).toBe("contract-call");
    expect((await env.run(["event", "add", txh("wrapped")])).out).toContain("through another contract");
  });

  it("takes <txHash>:<logIndex>, and needs it when the transaction has several QUSDC transfers", async () => {
    const env = await ledger();
    const none = await env.run(["event", "add", txh("two-logs")]);
    expect(none.code).toBe(1);
    expect(none.err).toContain("has 2 QUSDC transfers; say which");
    expect(none.err).toContain(`${txh("two-logs")}:3`);
    const ok = await env.run(["event", "add", `${txh("two-logs")}:3`, "--json"]);
    expect(ok.code).toBe(0);
    expect(ok.json().logIndex).toBe(3);
  });

  it("finds the log index itself when the transaction has exactly one transfer", async () => {
    const env = await ledger();
    const r = await env.run(["event", "add", txh("ref2"), "--json"]);
    expect(r.json().logIndex).toBe(0);
  });

  it("is idempotent: re-adding changes nothing in the workspace", async () => {
    const env = await ledger();
    await env.run(["event", "add", txh("plain")]);
    const before = env.read("remitweft.ledger.json");
    const again = await env.run(["event", "add", `${txh("plain")}:0`, "--json"]);
    expect(again.json()).toMatchObject({ alreadyRecorded: true, changed: false });
    expect(env.read("remitweft.ledger.json")).toBe(before);
  });

  it.each([
    ["fresh", /Not final yet: 1 confirmation\(s\), need 2.*\[not_enough_confirmations\]/],
    ["reverted", /reverted.*moved no QUSDC.*\[tx_failed\]/],
  ])("explains chain failure for %s in plain words and records nothing", async (name, why) => {
    const env = await ledger();
    const before = env.read("remitweft.ledger.json");
    const r = await env.run(["event", "add", txh(name)]);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(why);
    expect(env.read("remitweft.ledger.json")).toBe(before);
  });

  it("unknown transaction, bad references, wrong log index", async () => {
    const env = await ledger();
    expect((await env.run(["event", "add", txh("nope")])).err).toMatch(/no such transaction.*\[tx_not_found\]/);
    expect((await env.run(["event", "add", "0x1234"])).err).toContain("not a transfer reference");
    expect((await env.run(["event", "add", `${txh("plain")}:9`])).err).toMatch(/no log at that index.*\[log_not_found\]/);
  });

  it("never records a log that is not a QUSDC transfer", async () => {
    const fx = syntheticFixture({
      headBlock: 1000,
      transactions: [
        syntheticTx({
          txHash: txh("foreign"), from: PAYER, to: SUPPLIER, value: usdc(5), blockNumber: 100,
          extraLogs: [{ ...transferLog({ from: PAYER, to: SUPPLIER, value: usdc(5), logIndex: 1 }), address: "0x00000000000000000000000000000000000000ee" }],
        }),
      ],
    });
    const env = makeEnv({ fixture: fx });
    await env.init();
    const r = await env.run(["event", "add", `${txh("foreign")}:1`]);
    expect(r.err).toMatch(/not a QUSDC Transfer/);
  });

  it("works with a reader that cannot list logs (defaults to log 0)", async () => {
    const env = await ledger();
    const r0 = cliReader(fixture());
    delete (r0 as { fetchRaw?: unknown }).fetchRaw;
    env.setReader(r0);
    expect((await env.run(["event", "add", txh("plain"), "--json"])).json().logIndex).toBe(0);
  });

  it("uses the token pinned in core, not anything the chain says", async () => {
    const env = await ledger();
    const j = (await env.run(["event", "add", txh("plain"), "--json"])).json();
    expect(j.eventKey).toBe(`1990:${QUSDC}:${txh("plain")}:0`);
  });
});

describe("status", () => {
  it("reads like the brief: 5.00 received, 5.00 still owed, allocation unresolved", async () => {
    const env = await ledger();
    await env.run(["event", "add", txh("plain")]);
    const r = await env.run(["status"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("5.00 received, 5.00 still owed, allocation unresolved");
    expect(r.out).toContain("AMBIGUOUS");
    expect(r.out).toMatch(/INV-A\s+Acme Supplies Ltd\s+5\.00\s+0\.00\s+unresolved\s+-/);
    expect(r.out).toContain("To resolve an ambiguous transfer a signer must choose the invoice");
  });

  it("an invoice settled by a chain reference shows CHAIN evidence and zero signatures", async () => {
    const env = await ledger();
    for (const t of ["plain", "ref1", "ref2"]) await env.run(["event", "add", txh(t)]);
    const r = await env.run(["status"]);
    expect(r.out).toMatch(/INV-P\s+Acme Supplies Ltd\s+5\.00\s+5\.00\s+settled\s+CHAIN/);
    expect(r.out).toContain("carries reference -> INV-P");
    expect(r.out).toMatch(/INV-A .*unresolved/);
    const j = (await env.run(["status", "--json"])).json();
    const p = j.view.invoices.find((i: { endToEndId: string }) => i.endToEndId === "INV-P");
    expect(p.status).toBe("settled");
    expect(p.allocations.map((a: { label: string }) => a.label)).toEqual(["CHAIN", "CHAIN"]);
    expect(j.view.totals).toMatchObject({ due: "15000000", allocated: "5000000", outstanding: "10000000", transferred: "10000000", unallocatedOnChain: "5000000" });
  });

  it("with nothing recorded, invoices are outstanding and it says what to do", async () => {
    const env = await ledger();
    const r = await env.run(["status"]);
    expect(r.out).toContain("nothing received that could settle it, 5.00 still owed");
    expect(r.out).toContain("TRANSFERS: none recorded yet");
    expect(r.out).toContain("ISSUES  none");
  });

  it("an empty ledger and the fixture banner", async () => {
    const env = makeEnv();
    await env.init();
    const r = await env.run(["status"]);
    expect(r.out).toContain("INVOICES: none imported yet");
    expect(r.out).toContain("LOCAL FIXTURE MODE");
  });

  it("surplus on an already covered reference is reported as an issue", async () => {
    const env = await ledger();
    for (const t of ["ref1", "ref2"]) await env.run(["event", "add", txh(t)]);
    // a third referenced transfer for INV-P that is not needed
    const fx = fixture();
    fx.transactions.push(syntheticTx({ txHash: txh("ref3"), from: PAYER, to: SUPPLIER, value: usdc("1"), blockNumber: 107, uetr: UETR_P }));
    env.setReader(cliReader(fx));
    await env.run(["event", "add", txh("ref3")]);
    const r = await env.run(["status"]);
    expect(r.out).toContain("overpaid_surplus");
  });
});

