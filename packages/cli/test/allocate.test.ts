import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { hashTypedData } from "viem";
import { syntheticFixture, syntheticTx } from "@remitweft/chain";
import { accounts, OUTSIDER, SUPPLIER2, signFor } from "@remitweft/core/testkit";
import {
  allocationDigest, allocationMessage, allocationTypes, domainFor, fromReport, getInstructions, QUSDC, summarize, type Hex, type Instruction,
} from "@remitweft/core";
import { ONE_P, PAYER, SUPPLIER, TEST_VERIFIER, TREASURY, TWO_EQUAL, digestOfRequest, makeEnv, stripBanner, txh, usdc, type Env } from "./helpers.js";

const fixture = () =>
  syntheticFixture({
    headBlock: 1000,
    transactions: [
      syntheticTx({ txHash: txh("plain"), from: PAYER, to: SUPPLIER, value: usdc(5), blockNumber: 100 }),
      syntheticTx({ txHash: txh("big"), from: PAYER, to: SUPPLIER, value: usdc(8), blockNumber: 101 }),
      syntheticTx({ txHash: txh("elsewhere"), from: PAYER, to: SUPPLIER2, value: usdc(5), blockNumber: 102 }),
      syntheticTx({ txHash: txh("stranger"), from: "0x00000000000000000000000000000000000000c3", to: SUPPLIER, value: usdc(5), blockNumber: 103 }),
    ],
  });

async function ledger(): Promise<Env> {
  const env = makeEnv({ fixture: fixture() });
  await env.init();
  env.write("two.xml", TWO_EQUAL);
  env.write("p.xml", ONE_P);
  await env.run(["import", "two.xml", "--source", "sample"]);
  await env.run(["import", "p.xml", "--source", "sample"]);
  for (const t of ["plain", "big", "elsewhere", "stranger"]) await env.run(["event", "add", txh(t)]);
  return env;
}

const workspaceState = (env: Env) => fromReport(JSON.parse(env.read("remitweft.ledger.json")).report);
const invoice = (env: Env, e2e: string): Instruction => getInstructions(workspaceState(env)).find((i) => i.endToEndId === e2e) as Instruction;

/** what a wallet does with the file: viem signs the JSON as-is (amount as bigint, as a wallet's uint256 parser would). */
const signJson = (file: string, account = accounts.treasury): Promise<Hex> => {
  const j = JSON.parse(file);
  return account.signTypedData({ domain: j.domain, types: j.types, primaryType: j.primaryType, message: { ...j.message, amount: BigInt(j.message.amount) } });
};

describe("allocate request", () => {
  it("writes typed data that viem's hashTypedData hashes to exactly the engine's allocationDigest", async () => {
    const env = await ledger();
    const r = await env.run(["allocate", "request", "--invoice", "INV-A", "--event", `${txh("plain")}:0`, "--amount", "5.00", "--out", "req.json", "--json"]);
    expect(r.code).toBe(0);
    const j = JSON.parse(env.read("req.json"));

    // the request file as an eth_signTypedData_v4 / cast payload
    expect(Object.keys(j).sort()).toEqual(["domain", "message", "primaryType", "types"]);
    expect(j.primaryType).toBe("Allocation");
    expect(j.types.EIP712Domain.map((f: { name: string }) => f.name)).toEqual(["name", "version", "chainId", "verifyingContract"]);
    expect(j.types.Allocation).toEqual(allocationTypes.Allocation);
    expect(j.domain.chainId).toBe(1990);
    expect(j.message.amount).toBe("5000000");

    const a = invoice(env, "INV-A");
    const expected = allocationDigest(
      TEST_VERIFIER,
      allocationMessage({ ledgerId: workspaceState(env).cfg.ledger.id, invoiceKey: a.invoiceKey, instructionHash: a.instructionHash, token: QUSDC, txHash: txh("plain"), logIndex: 0, amount: 5_000_000n }),
    );
    const viaViem = hashTypedData({ domain: j.domain, types: j.types, primaryType: j.primaryType, message: { ...j.message, amount: BigInt(j.message.amount) } });
    expect(viaViem).toBe(expected);
    expect(r.json().digest).toBe(expected);
    // and the same digest the engine itself computes from its domain
    expect(domainFor(TEST_VERIFIER).verifyingContract.toLowerCase()).toBe(j.domain.verifyingContract.toLowerCase());
  });

  it("matches the testkit's own signing path: a signature over the file equals signFor's", async () => {
    const env = await ledger();
    await env.run(["allocate", "request", "--invoice", "INV-A", "--event", `${txh("plain")}:0`, "--amount", "5", "--out", "req.json"]);
    const state = workspaceState(env);
    const a = invoice(env, "INV-A");
    const viaTestkit = await signFor(state, a.invoiceKey, { txHash: txh("plain"), logIndex: 0 }, usdc(5));
    expect(await signJson(env.read("req.json"))).toBe(viaTestkit.signature);
  });

  it("prints the cast wallet sign command (signer placeholder by default, operator's flags when given)", async () => {
    const env = await ledger();
    const a = await env.run(["allocate", "request", "--invoice", "INV-A", "--event", txh("plain"), "--amount", "5", "--out", "req.json"]);
    // the typed data is INLINE (one single-quoted argument), so what is signed is exactly what was printed; the file is not read at signing time
    const written = JSON.parse(env.read("req.json"));
    const signLine = a.out.split("\n").find((l) => l.startsWith("  cast wallet sign --data ")) as string;
    expect(signLine.endsWith(" --account <keystore>")).toBe(true);
    expect(signLine).not.toContain("--from-file");
    const inline = JSON.parse(signLine.slice("  cast wallet sign --data '".length, signLine.length - "' --account <keystore>".length));
    expect(inline).toEqual(written);
    expect(a.out).toContain("Signing moves no money and costs no gas");
    expect(a.out).toContain("it would be settled");
    const b = await env.run(["allocate", "request", "--invoice", "INV-A", "--event", txh("plain"), "--amount", "5", "--out", "req.json", "--account", "qie-treasury", "--json"]);
    expect(b.json().signCommand).toBe(`cast wallet sign --data '${JSON.stringify(b.json().typedData)}' --account qie-treasury`);
    expect(b.json().addCommand).toBe(`remitweft allocate add --request req.json --digest ${b.json().digest} --signature <the 0x… printed above> --local-fixture`);
  });

  it("infers the log index when the transaction has exactly one recorded transfer", async () => {
    const env = await ledger();
    const r = await env.run(["allocate", "request", "--invoice", "INV-A", "--event", txh("plain"), "--amount", "5", "--json"]);
    expect(r.code).toBe(0);
    expect(r.json().event).toBe(`${txh("plain")}:0`);
    expect(readFileSync(env.path("allocation-request.json"), "utf8")).toContain('"primaryType": "Allocation"');
  });

  it("a partial allocation says the invoice would be partial", async () => {
    const env = await ledger();
    const r = await env.run(["allocate", "request", "--invoice", "INV-A", "--event", txh("plain"), "--amount", "2.50", "--json"]);
    expect(r.json().invoiceAfter).toBe("partial");
  });

  describe("pre-check rejections are the engine's, in plain words", () => {
    async function allocateA(env: Env) {
      await env.run(["allocate", "request", "--invoice", "INV-A", "--event", `${txh("plain")}:0`, "--amount", "5", "--out", "a.json"]);
      const sig = await signJson(env.read("a.json"));
      const r = await env.run(["allocate", "add", "--request", "a.json", "--digest", digestOfRequest(env.read("a.json")), "--signature", sig]);
      expect(r.code).toBe(0);
    }

    it("event_overallocated: a transfer cannot settle two invoices beyond its value", async () => {
      const env = await ledger();
      await allocateA(env);
      const r = await env.run(["allocate", "request", "--invoice", "INV-B", "--event", `${txh("plain")}:0`, "--amount", "5.00", "--out", "b.json"]);
      expect(r.code).toBe(1);
      expect(r.err).toContain("cannot allocate: That transfer cannot cover this");
      expect(r.err).toContain("It moved 5.00 QUSDC and 5.00 of it is already allocated (5.00 to INV-A (SIGNER)), leaving 0.00, but 5.00 was asked");
      expect(r.err).toContain("[event_overallocated]");
      expect(() => env.read("b.json")).toThrow(); // no request file was written
    });

    it("invoice_overallocated: an invoice cannot take more than it is worth", async () => {
      const env = await ledger();
      const r = await env.run(["allocate", "request", "--invoice", "INV-A", "--event", `${txh("big")}:0`, "--amount", "6", "--out", "x.json"]);
      expect(r.err).toContain("INV-A is worth 5.00 QUSDC and already has 0.00 allocated, leaving 5.00, but 6.00 was asked");
      expect(r.err).toContain("[invoice_overallocated]");
    });

    it("counterparty_mismatch: the transfer must go to that invoice's supplier, from a ledger payer", async () => {
      const env = await ledger();
      const wrongTo = await env.run(["allocate", "request", "--invoice", "INV-A", "--event", txh("elsewhere"), "--amount", "5", "--out", "x.json"]);
      expect(wrongTo.err).toContain("[counterparty_mismatch]");
      expect(wrongTo.err).toMatch(/the invoice's creditor is 0x/);
      const wrongFrom = await env.run(["allocate", "request", "--invoice", "INV-A", "--event", txh("stranger"), "--amount", "5", "--out", "x.json"]);
      expect(wrongFrom.err).toMatch(/is not one of the ledger's payers/);
    });

    it("unknown transfer, unknown invoice, zero or malformed amount", async () => {
      const env = await ledger();
      expect((await env.run(["allocate", "request", "--invoice", "INV-A", "--event", txh("never-added"), "--amount", "1"])).err).toMatch(/not in this workspace\. Run `remitweft event add/);
      expect((await env.run(["allocate", "request", "--invoice", "INV-A", "--event", `${txh("never-added")}:0`, "--amount", "1"])).err).toContain("[unknown_event]");
      expect((await env.run(["allocate", "request", "--invoice", "INV-ZZZ", "--event", txh("plain"), "--amount", "1"])).err).toContain("no imported invoice");
      expect((await env.run(["allocate", "request", "--invoice", "INV-A", "--event", txh("plain"), "--amount", "0"])).err).toContain("greater than zero");
      expect((await env.run(["allocate", "request", "--invoice", "INV-A", "--event", txh("plain"), "--amount", "1.5.5"])).err).toContain("not a QUSDC amount");
    });

    it("an identical allocation already recorded is not requested twice", async () => {
      const env = await ledger();
      await allocateA(env);
      const r = await env.run(["allocate", "request", "--invoice", "INV-A", "--event", `${txh("plain")}:0`, "--amount", "5", "--out", "x.json"]);
      expect(r.code).toBe(1);
      // INV-A is full now: the engine says so before duplicate detection
      expect(r.err).toMatch(/\[(event|invoice)_overallocated\]|already signed/);
    });

    it("the dry run never records anything", async () => {
      const env = await ledger();
      const before = env.read("remitweft.ledger.json");
      await env.run(["allocate", "request", "--invoice", "INV-A", "--event", `${txh("plain")}:0`, "--amount", "5", "--out", "a.json"]);
      expect(env.read("remitweft.ledger.json")).toBe(before);
    });
  });
});

describe("allocate add", () => {
  async function request(env: Env, inv: string, amount: string, out = "req.json", tx = "plain") {
    const r = await env.run(["allocate", "request", "--invoice", inv, "--event", `${txh(tx)}:0`, "--amount", amount, "--out", out]);
    expect(r.code).toBe(0);
    return signJson(env.read(out));
  }

  it("accepts a signature from an authorized signer and the invoice becomes settled by SIGNER", async () => {
    const env = await ledger();
    const sig = await request(env, "INV-A", "5.00");
    const r = await env.run(["allocate", "add", "--request", "req.json", "--digest", digestOfRequest(env.read("req.json")), "--signature", sig, "--json"]);
    expect(r.code).toBe(0);
    expect(r.json()).toMatchObject({ ok: true, status: "accepted", invoice: "INV-A", signer: TREASURY, invoiceStatus: "settled" });
    const view = summarize(workspaceState(env));
    const a = view.invoices.find((i) => i.endToEndId === "INV-A")!;
    expect(a.status).toBe("settled");
    expect(a.allocations.map((x) => [x.label, x.signer])).toEqual([["SIGNER", TREASURY]]);
    // INV-B got nothing from this transfer (the 8.00 transfer is still a candidate, so it is "unresolved", not paid)
    expect(view.invoices.find((i) => i.endToEndId === "INV-B")!.allocated).toBe("0");
    expect(view.invoices.find((i) => i.endToEndId === "INV-B")!.status).toBe("unresolved");
    const status = await env.run(["status"]);
    expect(status.out).toMatch(/INV-A\s+Acme Supplies Ltd\s+5\.00\s+5\.00\s+settled\s+SIGNER/);
  });

  it("human output says who signed and that it is SIGNER evidence", async () => {
    const env = await ledger();
    const sig = await request(env, "INV-A", "5.00");
    const r = await env.run(["allocate", "add", "--request", "req.json", "--digest", digestOfRequest(env.read("req.json")), "--signature", sig]);
    expect(stripBanner(r.out)).toMatch(/^Accepted: 5\.00 QUSDC of 0x[0-9a-f…]+#0 allocated to INV-A, signed by 0x[0-9a-fA-F]{40} \(SIGNER\)\./);
    expect(r.out).toContain("INV-A is now settled (5.00 of 5.00 allocated).");
  });

  it("the same signed allocation twice is duplicate-ignored and changes nothing", async () => {
    const env = await ledger();
    const sig = await request(env, "INV-A", "5.00");
    await env.run(["allocate", "add", "--request", "req.json", "--digest", digestOfRequest(env.read("req.json")), "--signature", sig]);
    const before = env.read("remitweft.ledger.json");
    const r = await env.run(["allocate", "add", "--request", "req.json", "--digest", digestOfRequest(env.read("req.json")), "--signature", sig, "--json"]);
    expect(r.code).toBe(0);
    expect(r.json()).toMatchObject({ ok: true, status: "duplicate_ignored", changed: false });
    expect(env.read("remitweft.ledger.json")).toBe(before);
    expect((await env.run(["allocate", "add", "--request", "req.json", "--digest", digestOfRequest(env.read("req.json")), "--signature", sig])).out).toContain("Duplicate ignored");
  });

  it("S2: the same full transfer signed to both invoices, the second is rejected event_overallocated", async () => {
    const env = await ledger();
    const sigA = await request(env, "INV-A", "5.00", "a.json");
    const sigB = await request(env, "INV-B", "5.00", "b.json"); // both pass the pre-check: nothing is allocated yet
    expect((await env.run(["allocate", "add", "--request", "a.json", "--digest", digestOfRequest(env.read("a.json")), "--signature", sigA])).code).toBe(0);
    const r = await env.run(["allocate", "add", "--request", "b.json", "--digest", digestOfRequest(env.read("b.json")), "--signature", sigB, "--json"]);
    expect(r.code).toBe(1);
    expect(r.json()).toMatchObject({ ok: false, error: { code: "event_overallocated" } });
    expect(r.json().error.message).toContain("That transfer cannot cover this");
    const human = await env.run(["allocate", "add", "--request", "b.json", "--digest", digestOfRequest(env.read("b.json")), "--signature", sigB]);
    expect(human.err).toContain("rejected: That transfer cannot cover this");
    expect(summarize(workspaceState(env)).invoices.find((i) => i.endToEndId === "INV-B")!.allocated).toBe("0");
  });

  it("a different amount for the same invoice and transfer is duplicate_pair_conflict", async () => {
    const env = await ledger();
    const sig = await request(env, "INV-A", "2.00", "a.json", "big");
    await env.run(["allocate", "add", "--request", "a.json", "--digest", digestOfRequest(env.read("a.json")), "--signature", sig]);
    // `allocate request` would already refuse this pair (the engine says duplicate_pair_conflict), so hand-edit the
    // amount in a copy of the request file and sign that: `allocate add` must still catch it.
    const pre = await env.run(["allocate", "request", "--invoice", "INV-A", "--event", `${txh("big")}:0`, "--amount", "3.00", "--out", "no.json"]);
    expect(pre.err).toContain("[duplicate_pair_conflict]");
    const j = JSON.parse(env.read("a.json"));
    j.message.amount = "3000000";
    env.write("a2.json", JSON.stringify(j));
    const sig2 = await signJson(env.read("a2.json"));
    const r = await env.run(["allocate", "add", "--request", "a2.json", "--digest", digestOfRequest(env.read("a2.json")), "--signature", sig2]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("[duplicate_pair_conflict]");
    expect(r.err).toContain("There can be only one per invoice and transfer");
  });

  it("an unauthorized signer is rejected by name", async () => {
    const env = await ledger();
    await env.run(["allocate", "request", "--invoice", "INV-A", "--event", txh("plain"), "--amount", "5", "--out", "req.json"]);
    const sig = await signJson(env.read("req.json"), accounts.outsider);
    const r = await env.run(["allocate", "add", "--request", "req.json", "--digest", digestOfRequest(env.read("req.json")), "--signature", sig]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("[unauthorized_signer]");
    expect(r.err.toLowerCase()).toContain(OUTSIDER);
    expect(r.err).toContain("Authorized:");
  });

  it("a request edited after signing is rejected (the digest no longer matches the signature)", async () => {
    const env = await ledger();
    const sig = await request(env, "INV-A", "2.00");
    const j = JSON.parse(env.read("req.json"));
    j.message.amount = "5000000";
    env.write("req.json", JSON.stringify(j));
    const r = await env.run(["allocate", "add", "--request", "req.json", "--digest", digestOfRequest(env.read("req.json")), "--signature", sig]);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/\[(wrong_ledger|bad_signature|unauthorized_signer)\]/);
    expect(summarize(workspaceState(env)).invoices.find((i) => i.endToEndId === "INV-A")!.allocated).toBe("0");
  });

  it("--signer must agree with the signature", async () => {
    const env = await ledger();
    const sig = await request(env, "INV-A", "5.00");
    const r = await env.run(["allocate", "add", "--request", "req.json", "--digest", digestOfRequest(env.read("req.json")), "--signature", sig, "--signer", OUTSIDER]);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/\[(bad_signature|wrong_ledger|unauthorized_signer)\]/);
    expect((await env.run(["allocate", "add", "--request", "req.json", "--digest", digestOfRequest(env.read("req.json")), "--signature", sig, "--signer", TREASURY])).code).toBe(0);
  });

  it("refuses a request made for another ledger or verifier, and malformed request files", async () => {
    const env = await ledger();
    const sig = await request(env, "INV-A", "5.00");
    const j = JSON.parse(env.read("req.json"));

    const otherLedger = structuredClone(j);
    otherLedger.message.ledgerId = "0x" + "ab".repeat(32);
    env.write("l.json", JSON.stringify(otherLedger));
    expect((await env.run(["allocate", "add", "--request", "l.json", "--digest", digestOfRequest(env.read("l.json")), "--signature", sig])).err).toContain("made for a different ledger");

    const otherVerifier = structuredClone(j);
    otherVerifier.domain.verifyingContract = "0x00000000000000000000000000000000000000bb";
    env.write("v.json", JSON.stringify(otherVerifier));
    expect((await env.run(["allocate", "add", "--request", "v.json", "--digest", digestOfRequest(env.read("v.json")), "--signature", sig])).err).toContain("this ledger's verifier");

    const otherChain = structuredClone(j);
    otherChain.domain.chainId = 1;
    env.write("c.json", JSON.stringify(otherChain));
    expect((await env.run(["allocate", "add", "--request", "c.json", "--digest", digestOfRequest(env.read("c.json")), "--signature", sig])).err).toContain("chain 1990");

    const otherToken = structuredClone(j);
    otherToken.message.token = "0x00000000000000000000000000000000000000ee";
    env.write("t.json", JSON.stringify(otherToken));
    expect((await env.run(["allocate", "add", "--request", "t.json", "--digest", digestOfRequest(env.read("t.json")), "--signature", sig])).err).toContain("token must be the QUSDC contract");

    const extra = structuredClone(j);
    extra.message.note = "x";
    env.write("x.json", JSON.stringify(extra));
    expect((await env.run(["allocate", "add", "--request", "x.json", "--digest", digestOfRequest(env.read("x.json")), "--signature", sig])).err).toContain("exactly the fields");

    env.write("n.json", "[1,2]");
    expect((await env.run(["allocate", "add", "--request", "n.json", "--digest", digestOfRequest(env.read("n.json")), "--signature", sig])).err).toContain("not a JSON object");
    env.write("g.json", "garbage");
    expect((await env.run(["allocate", "add", "--request", "g.json", "--digest", digestOfRequest(env.read("g.json")), "--signature", sig])).err).toContain("cannot read the request file");
  });

  it("the signature must be 65 bytes of hex", async () => {
    const env = await ledger();
    await request(env, "INV-A", "5.00");
    for (const bad of ["0x1234", "nothex", "0x" + "z".repeat(130)]) {
      const r = await env.run(["allocate", "add", "--request", "req.json", "--digest", digestOfRequest(env.read("req.json")), "--signature", bad]);
      expect(r.code).toBe(1);
      expect(r.err).toContain("65 bytes");
    }
  });

  it("a request for a different instruction version is refused (instruction hash is bound)", async () => {
    const env = await ledger();
    const sig = await request(env, "INV-A", "5.00");
    const j = JSON.parse(env.read("req.json"));
    j.message.instructionHash = "0x" + "cd".repeat(32);
    env.write("req.json", JSON.stringify(j));
    const r = await env.run(["allocate", "add", "--request", "req.json", "--digest", digestOfRequest(env.read("req.json")), "--signature", sig]);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/\[(instruction_hash_mismatch|wrong_ledger|bad_signature|unauthorized_signer)\]/);
  });
});

