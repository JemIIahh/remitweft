import { describe, expect, it } from "vitest";
import { getAddress } from "viem";
import { QUSDC, decodeRefSuffix, hex16ToUuid, parseTransferCalldata } from "@remitweft/core";
import { ONE_P, PAYER, SUPPLIER, TWO_EQUAL, UETR_P, painXml, makeEnv, type Env } from "./helpers.js";

async function ledger(): Promise<Env> {
  const env = makeEnv();
  await env.init();
  env.write("two.xml", TWO_EQUAL);
  env.write("p.xml", ONE_P);
  return env;
}

describe("import", () => {
  it("adds instructions, prints each, and labels the data IMPORTED", async () => {
    const env = await ledger();
    const r = await env.run(["import", "two.xml", "--source", "sample"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("2 added, 0 already imported (ignored), 0 conflicts");
    expect(r.out).toContain("+ INV-A  5.00 QUSDC  Acme Supplies Ltd");
    expect(r.out).toContain("IMPORTED");
    expect(r.out).not.toMatch(/gateway processed|processed by the QIE/i);
  });

  it("is idempotent: the second run adds nothing and says so", async () => {
    const env = await ledger();
    await env.run(["import", "two.xml", "--source", "sample"]);
    const r = await env.run(["import", "two.xml", "--source", "sample", "--json"]);
    expect(r.code).toBe(0);
    expect(r.json()).toMatchObject({ added: [], ignored: ["INV-A", "INV-B"], conflicts: [], changed: false });
  });

  it("a changed instruction under the same ids is a conflict: exit 1 and NOT applied", async () => {
    const env = await ledger();
    await env.run(["import", "two.xml", "--source", "sample"]);
    env.write("changed.xml", painXml({ msgId: "MSG-1", items: [{ e2e: "INV-A", amount: "9.00", uetr: "3f1b6a52-8c0e-4d7a-9b21-5e4c7d0a1f10" }, { e2e: "INV-B", amount: "5.00", uetr: "9d2e4c71-1a6b-4f38-8e05-7b3a2c9d4e21" }] }));
    const before = env.read("remitweft.ledger.json");
    const r = await env.run(["import", "changed.xml", "--source", "sample"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("instruction_conflict");
    expect(r.out).toContain("1 already imported");
    expect(env.read("remitweft.ledger.json")).toBe(before);
    const s = (await env.run(["status", "--json"])).json();
    expect(s.view.invoices.find((i: { endToEndId: string }) => i.endToEndId === "INV-A").amount).toBe("5000000");
  });

  it("prints parser warnings (a derived UETR is labeled as such)", async () => {
    const env = await ledger();
    env.write("nouetr.xml", painXml({ msgId: "MSG-3", items: [{ e2e: "INV-Z", amount: "1.00", uetr: null, instrId: "INSTR-Z" }] }));
    const r = await env.run(["import", "nouetr.xml", "--source", "uploaded"]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/note: .*derived one from InstrId "INSTR-Z"/);
  });

  it("requires a source and never accepts gateway", async () => {
    const env = await ledger();
    expect((await env.run(["import", "two.xml"])).code).toBe(2);
    const gw = await env.run(["import", "two.xml", "--source", "gateway"]);
    expect(gw.code).toBe(1);
    expect(gw.err).toContain("gateway");
    expect((await env.run(["import", "two.xml", "--source", "bank"])).code).toBe(2);
  });

  it("reports a malformed file plainly, and a missing file", async () => {
    const env = await ledger();
    env.write("bad.xml", "<Document>");
    const r = await env.run(["import", "bad.xml", "--source", "uploaded"]);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/cannot import bad\.xml: .*\[xml_malformed\]/);
    expect((await env.run(["import", "missing.xml", "--source", "uploaded"])).err).toContain("cannot read");
  });

  it("refuses a DOCTYPE (XXE) file", async () => {
    const env = await ledger();
    env.write("xxe.xml", `<?xml version="1.0"?><!DOCTYPE d [<!ENTITY x "y">]>` + TWO_EQUAL);
    expect((await env.run(["import", "xxe.xml", "--source", "uploaded"])).err).toContain("doctype_forbidden");
  });

  it("the repository's own sample files import cleanly", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve, dirname } = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const dir = resolve(dirname(fileURLToPath(import.meta.url)), "../../../fixtures/sample");
    const env = await ledger();
    for (const f of ["two-equal-invoices.xml", "partial-payments.xml"]) {
      env.write(f, readFileSync(resolve(dir, f), "utf8"));
      const r = await env.run(["import", f, "--source", "sample", "--json"]);
      expect(r.code).toBe(0);
    }
    expect((await env.run(["status", "--json"])).json().view.invoices.map((i: { endToEndId: string }) => i.endToEndId)).toEqual(["INV-A", "INV-B", "INV-P"]);
  });
});

describe("pay", () => {
  it("prints 88 bytes of calldata carrying the invoice's UETR, and a cast send for it", async () => {
    const env = await ledger();
    await env.run(["import", "p.xml", "--source", "sample"]);
    const r = await env.run(["pay", "INV-P", "--amount", "2.50", "--json"]);
    expect(r.code).toBe(0);
    const j = r.json();
    expect(j.calldataBytes).toBe(88);
    expect(j.calldata).toHaveLength(2 + 88 * 2);
    const parsed = parseTransferCalldata(j.calldata);
    expect(parsed).toEqual({ to: SUPPLIER, amount: 2_500_000n, suffix: "0x52574654" + UETR_P.slice(2) });
    expect(decodeRefSuffix(parsed!.suffix!)).toBe(UETR_P);
    expect(j.reference).toEqual({ tag: "RWFT", uetr: UETR_P, uetrOrigin: "file" });
    expect(j.castCommand).toBe(`cast send 0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5 ${j.calldata} --rpc-url https://rpc1mainnet.qie.digital --from ${getAddress(PAYER)} --account <keystore>`);
    expect(j.from).toBe(PAYER.toLowerCase());
    expect(j.payers).toEqual([PAYER]);
  });

  it("--plain prints a bare 68-byte transfer with no reference, and warns it settles nothing by itself", async () => {
    const env = await ledger();
    await env.run(["import", "two.xml", "--source", "sample"]);
    const r = await env.run(["pay", "INV-A", "--plain", "--json"]);
    const j = r.json();
    expect(j.calldataBytes).toBe(68);
    expect(j.reference).toBeNull();
    expect(parseTransferCalldata(j.calldata)).toEqual({ to: SUPPLIER, amount: 5_000_000n });
    expect(j.warnings.join(" ")).toMatch(/no reference.*INV-B.*unresolved/);
    const human = await env.run(["pay", "INV-A", "--plain"]);
    expect(human.out).toContain("(68 bytes)");
    expect(human.out).toContain("reference  none (--plain)");
  });

  it("shows the UETR as a UUID and says whether it came from the file", async () => {
    const env = await ledger();
    await env.run(["import", "p.xml", "--source", "sample"]);
    const r = await env.run(["pay", "INV-P"]);
    expect(r.out).toContain(hex16ToUuid(UETR_P));
    expect(r.out).toContain("(88 bytes)");
    expect(r.out).toContain("RemitWeft never sends anything");
    expect(r.out).toContain("This spends QUSDC and gas");
  });

  it("amount defaults to what is still open and warns about more", async () => {
    const env = await ledger();
    await env.run(["import", "p.xml", "--source", "sample"]);
    expect((await env.run(["pay", "INV-P", "--json"])).json().amountQusdc).toBe("5.00");
    const over = (await env.run(["pay", "INV-P", "--amount", "6", "--json"])).json();
    expect(over.warnings[0]).toMatch(/more than the 5\.00 still open/);
  });

  it("builds the cast line with the operator's signer, rpc and --legacy", async () => {
    const env = await ledger();
    await env.run(["import", "p.xml", "--source", "sample"]);
    const j = (await env.run(["pay", "INV-P", "--amount", "1", "--rpc", "http://127.0.0.1:8545", "--account", "qie-treasury", "--legacy", "--json"])).json();
    expect(j.castCommand.endsWith(`--rpc-url http://127.0.0.1:8545 --from ${getAddress(PAYER)} --account qie-treasury --legacy`)).toBe(true);
    const k = (await env.run(["pay", "INV-P", "--amount", "1", '--cast-signer=--private-key $KEY', "--json"])).json();
    expect(k.castCommand.endsWith("--private-key $KEY")).toBe(true);
    expect((await env.run(["pay", "INV-P", "--account", "a", '--cast-signer=--ledger'])).code).toBe(2);
  });

  it("rejects bad amounts and unknown or ambiguous invoices in plain words", async () => {
    const env = await ledger();
    await env.run(["import", "p.xml", "--source", "sample"]);
    expect((await env.run(["pay", "INV-P", "--amount", "1e3"])).err).toContain("not a QUSDC amount");
    expect((await env.run(["pay", "INV-P", "--amount", "0"])).err).toContain("greater than zero");
    expect((await env.run(["pay", "INV-NOPE"])).err).toMatch(/no imported invoice with EndToEndId "INV-NOPE"\. Known: INV-P/);
    // the same EndToEndId in two messages is ambiguous until --msg-id says which
    env.write("dup.xml", painXml({ msgId: "MSG-9", items: [{ e2e: "INV-P", amount: "1.00", uetr: "11111111-2222-4333-8444-555555555555" }] }));
    await env.run(["import", "dup.xml", "--source", "sample"]);
    const amb = await env.run(["pay", "INV-P"]);
    expect(amb.code).toBe(1);
    expect(amb.err).toMatch(/could mean 2 different invoices[\s\S]*MsgId MSG-2[\s\S]*MsgId MSG-9[\s\S]*invoice key 0x[0-9a-f]{64}[\s\S]*--invoice-key[\s\S]*--msg-id/);
    expect((await env.run(["pay", "INV-P", "--msg-id", "MSG-9", "--json"])).json().amountQusdc).toBe("1.00");
  });

  it("pays to the creditor wallet from the imported instruction, QUSDC token pinned", async () => {
    const env = await ledger();
    await env.run(["import", "p.xml", "--source", "sample"]);
    const j = (await env.run(["pay", "INV-P", "--json"])).json();
    expect(j.token).toBe(QUSDC);
    expect(j.to).toBe(SUPPLIER);
  });
});
