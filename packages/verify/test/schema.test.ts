import { describe, expect, it } from "vitest";
import { fixtureReader } from "@remitweft/chain";
import { ReportJsonError, findDuplicateKeys, parseReportJson, verifyReport, verifyReportText } from "../src/index.js";
import { check, fakeReader, loadChain, loadReport, statuses } from "./helpers.js";

const chain = loadChain("s3-signed");
const base = () => JSON.parse(JSON.stringify(loadReport("s3-signed"))) as Record<string, any>;
const run = (input: unknown) => {
  const reader = fakeReader(chain);
  return verifyReport(input, { reader }).then((r) => ({ r, reader }));
};

describe("C1 schema: untrusted JSON", () => {
  it("accepts the real report and computes its hash", async () => {
    const { r } = await run(base());
    expect(check(r, "schema").status).toBe("pass");
    expect(r.reportHash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(check(r, "schema").plain).toContain(r.reportHash!);
  });

  const bad: [string, (r: Record<string, any>) => void][] = [
    ["an unknown top-level field", (r) => { r.status = "settled"; }],
    ["an unknown field on an invoice", (r) => { r.batches[0].instructions[0].paid = true; }],
    ["an unknown field on an event", (r) => { r.events[0].note = "x"; }],
    ["an unknown field on an allocation", (r) => { r.allocations[0].memo = "x"; }],
    ["an unknown field on the ledger", (r) => { r.ledger.admin = "0x" + "00".repeat(20); }],
    ["a missing top-level field", (r) => { delete r.nonce; }],
    ["a missing instruction field", (r) => { delete r.batches[0].instructions[0].creditorName; }],
    ["the wrong schema name", (r) => { r.schema = "remitweft.report/v2"; }],
    ["an unknown mode", (r) => { r.mode = "testnet"; }],
    ["chainId 1", (r) => { r.chainId = 1; }],
    ["chainId as a string", (r) => { r.chainId = "1990"; }],
    ["another token", (r) => { r.token = "0x" + "11".repeat(20); }],
    ["an event on another chain", (r) => { r.events[0].chainId = 1; }],
    ["an event for another token", (r) => { r.events[0].token = "0x" + "11".repeat(20); }],
    ["an uppercase address", (r) => { r.verifier = r.verifier.replace("0x", "0x").toUpperCase().replace("0X", "0x"); }],
    ["a mixed-case hash", (r) => { r.nonce = r.nonce.slice(0, 10) + r.nonce.slice(10, 12).toUpperCase() + r.nonce.slice(12); }],
    ["a short address", (r) => { r.ledger.owner = r.ledger.owner.slice(0, -2); }],
    ["a hash that is not hex", (r) => { r.events[0].txHash = "0x" + "zz".repeat(32); }],
    ["a hash without 0x", (r) => { r.events[0].blockHash = r.events[0].blockHash.slice(2); }],
    ["a 64-byte signature", (r) => { r.allocations[0].signature = r.allocations[0].signature.slice(0, -2); }],
    ["an amount as a JSON number", (r) => { r.events[0].value = 50000000; }],
    ["an amount with a decimal point", (r) => { r.events[0].value = "50.5"; }],
    ["an amount with a leading zero", (r) => { r.events[0].value = "050000000"; }],
    ["an amount in exponent form", (r) => { r.events[0].value = "5e7"; }],
    ["a negative amount", (r) => { r.allocations[0].amount = "-1"; }],
    ["a zero invoice amount", (r) => { r.batches[0].instructions[0].amount = "0"; }],
    ["an amount above uint256", (r) => { r.events[0].value = "9".repeat(80); }],
    ["a float block number", (r) => { r.events[0].blockNumber = 5000000.5; }],
    ["an unsafe integer block number", (r) => { r.events[0].blockNumber = 2 ** 60; }],
    ["a negative log index", (r) => { r.events[0].logIndex = -1; }],
    ["a log index above uint32", (r) => { r.events[0].logIndex = 2 ** 32; }],
    ["seq 0", (r) => { r.seq = 0; }],
    ["a fractional seq", (r) => { r.seq = 1.5; }],
    ["a createdAt that is not a timestamp", (r) => { r.createdAt = "yesterday"; }],
    ["an impossible createdAt", (r) => { r.createdAt = "2026-13-45T25:61:61Z"; }],
    ["a bad currency", (r) => { r.batches[0].instructions[0].currency = "USD"; }],
    ["a bad batch version", (r) => { r.batches[0].version = "pain.001.001.03"; }],
    ["source gateway without a record id", (r) => { r.batches[0].source = "gateway"; }],
    ["a gateway record id on a sample batch", (r) => { r.batches[0].gatewayRecordId = "gw-1"; }],
    ["a basis other than treasury-decision", (r) => { r.allocations[0].basis = "auto"; }],
    ["a refSuffix of the wrong length", (r) => { r.events[0].refSuffix = "0x5257"; }],
    ["a duplicate payer", (r) => { r.ledger.payers.push(r.ledger.payers[0]); }],
    ["an empty invoice id", (r) => { r.batches[0].instructions[0].endToEndId = ""; }],
    ["events as an object", (r) => { r.events = {}; }],
    ["a null prevReportHash replaced by an empty string", (r) => { r.prevReportHash = ""; }],
  ];
  it.each(bad)("rejects %s, names it, and skips everything else without touching the chain", async (_name, mutate) => {
    const input = base();
    mutate(input);
    const { r, reader } = await run(input);
    expect(r.verdict).toBe("invalid");
    expect(check(r, "schema")).toMatchObject({ status: "fail", codes: ["malformed_report"] });
    expect(r.reportHash).toBeNull();
    expect(statuses(r)).toBe("schema:fail ledger:skip events:skip references:skip signatures:skip accounting:skip anchor:skip result:skip");
    expect(reader.calls).toEqual([]);
    expect(r.view).toBeNull();
  });

  it.each([
    [null], [42], ["a string"], [true], [[]], [{}], [[{}]], [Object.create(null)], [new Map()], [undefined],
  ])("%j is not a report, and verifying it does not throw", async (junk) => {
    const { r, reader } = await run(junk);
    expect(r.verdict).toBe("invalid");
    expect(check(r, "schema").status).toBe("fail");
    expect(reader.calls).toEqual([]);
  });

  it("a prototype-polluting key is an unknown field, not a crash", async () => {
    const input = JSON.parse(JSON.stringify(base()).replace("{", '{"__proto__":{"polluted":true},'));
    const { r } = await run(input);
    expect(r.verdict).toBe("invalid");
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("an extremely long list of problems is capped, not unbounded", async () => {
    const input = base();
    input.events = Array.from({ length: 500 }, () => ({}));
    const { r } = await run(input);
    const f = (check(r, "schema").details as { failures: unknown[] }).failures;
    expect(f.length).toBeLessThanOrEqual(62);
  });

  it("does not modify the caller's object", async () => {
    const input = base();
    const before = JSON.stringify(input);
    await run(input);
    expect(JSON.stringify(input)).toBe(before);
  });

  it("reports the mode even when the schema fails, so a caller can show the right banner", async () => {
    const input = base();
    input.extra = 1;
    expect((await run(input)).r.mode).toBe("local-fixture");
    input.mode = "bogus";
    expect((await run(input)).r.mode).toBeNull();
  });
});

describe("strict JSON text", () => {
  const text = JSON.stringify(loadReport("s3-signed"));

  it("finds duplicate keys by path", () => {
    expect(findDuplicateKeys('{"a":1,"a":2}')).toEqual(["$.a"]);
    expect(findDuplicateKeys('{"a":{"b":1,"b":2},"c":[{"d":1,"d":1}]}')).toEqual(["$.a.b", "$.c[0].d"]);
    expect(findDuplicateKeys('{"a":"x\\"y","a":"\\u0061"}')).toEqual(["$.a"]);
    expect(findDuplicateKeys('{"a\\u0062":1,"ab":2}')).toEqual(["$.ab"]);
    expect(findDuplicateKeys('{"a":{"x":1},"b":{"x":2}}')).toEqual([]);
    expect(findDuplicateKeys("[1,2,[3,{}],{}]")).toEqual([]);
  });

  it("a report with a repeated key is a schema failure: JSON.parse would silently keep the last one", async () => {
    const dup = text.replace('"seq":1', '"seq":1,"seq":1');
    expect(dup).not.toBe(text);
    const r = await verifyReportText(dup, { reader: fixtureReader(chain) });
    expect(r.verdict).toBe("invalid");
    expect(check(r, "schema").status).toBe("fail");
    expect((check(r, "schema").details as { failures: { message: string }[] }).failures[0]!.message).toMatch(/\$\.seq: this key appears more than once/);
  });

  it("the same report as text (any whitespace, any key order) verifies and hashes like the object", async () => {
    const reordered = JSON.stringify(Object.fromEntries(Object.entries(loadReport("s3-signed")).reverse()), null, "\t");
    const a = await verifyReportText("﻿" + reordered, { reader: fixtureReader(chain) });
    const b = await verifyReport(loadReport("s3-signed"), { reader: fixtureReader(chain) });
    expect(a.verdict).toBe("valid");
    expect(a.reportHash).toBe(b.reportHash);
  });

  it("text that is not JSON throws ReportJsonError (the CLI turns that into a readable message)", async () => {
    await expect(verifyReportText("{nope", { reader: fixtureReader(chain) })).rejects.toBeInstanceOf(ReportJsonError);
    expect(() => parseReportJson("")).toThrow(/not valid JSON/);
  });
});
