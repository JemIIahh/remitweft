/**
 * checkReportRules and fromReport validate a report with the SAME strict validators the engine applies on import
 * (REVIEW R6, R7, R8): no coercion, canonical numbers, lowercase hex of exact length, logIndex a uint32 NUMBER,
 * every problem reported as `malformed_report` with its path, an unparseable number never read as zero.
 */
import { describe, expect, it } from "vitest";
import {
  LedgerInputError, MAX_AMOUNT_BASE_UNITS, addEvents, checkReportRules, fromReport, importBatch, summarize, toReport,
  type Address, type Batch, type Hex32, type Instruction, type LedgerState, type Report, type TransferEvent,
} from "../src/index.js";
import { TEST_META, freshLedger, makeBatch, makeEvent, makeReferencedEvent, mustSign, signFor, usdc } from "../src/testkit.js";

const must = <T>(x: T | undefined | null): T => {
  if (x === undefined || x === null) throw new Error("unexpected undefined");
  return x;
};
const META = TEST_META;
const copy = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const upper = (h: string) => h.toUpperCase().replace("0X", "0x");
const MAX_UINT256 = (1n << 256n) - 1n;

/** a small but complete ledger: two invoices, a referenced transfer, a plain transfer, one signature */
async function fixture() {
  const base = freshLedger();
  const batch = makeBatch(base.cfg.ledger.id, "MSG-STRICT", [{ endToEndId: "A", amount: usdc(50) }, { endToEndId: "B", amount: usdc(50) }]);
  const [A, B] = batch.instructions as [Instruction, Instruction];
  const ref = makeReferencedEvent({ id: "ref", value: usdc(50), instruction: A, blockNumber: 10 });
  const plain = makeEvent({ id: "plain", value: usdc(50), blockNumber: 11 });
  let state: LedgerState = addEvents(importBatch(base, batch).state, [ref, plain]);
  state = await mustSign(state, await signFor(state, B.invoiceKey, plain, usdc(50)));
  return { base, state, batch, A, B, ref, plain, report: toReport(state, META) };
}

const failuresOf = async (r: unknown) => (await checkReportRules(r as Report)).failures;
const malformed = async (r: unknown) => (await failuresOf(r)).filter((f) => f.code === "malformed_report").map((f) => f.message);

describe("a clean report", () => {
  it("passes, loads, and round-trips; nothing the engine builds is ever malformed", async () => {
    const { report, state } = await fixture();
    expect(await checkReportRules(report)).toEqual({ ok: true, failures: [] });
    expect(toReport(fromReport(report), META)).toEqual(report);
    expect(summarize(fromReport(report))).toEqual(summarize(state));
  });
});

describe("the engine's import validators and checkReportRules refuse the same instruction mutations", () => {
  const cases: [string, (i: Record<string, unknown>) => void][] = [
    ["amount zero", (i) => void (i.amount = "0")],
    ["amount with a leading zero", (i) => void (i.amount = "050000000")],
    ["amount negative", (i) => void (i.amount = "-5")],
    ["amount with whitespace", (i) => void (i.amount = " 5")],
    ["amount as a number", (i) => void (i.amount = 50_000_000)],
    ["amount with a decimal point", (i) => void (i.amount = "5.0")],
    ["amount with an exponent", (i) => void (i.amount = "1e7")],
    ["amount hex", (i) => void (i.amount = "0x10")],
    ["amount empty", (i) => void (i.amount = "")],
    ["amount above uint256", (i) => void (i.amount = (MAX_UINT256 + 1n).toString())],
    ["currency", (i) => void (i.currency = "USDC")],
    ["uetr too short", (i) => void (i.uetr = "0x1234")],
    ["uetr not hex", (i) => void (i.uetr = "0x" + "zz".repeat(16))],
    ["debtor wallet too short", (i) => void (i.debtorWallet = "0x12")],
    ["creditor wallet as a number", (i) => void (i.creditorWallet = 5)],
    ["uetrOrigin", (i) => void (i.uetrOrigin = "guessed")],
    ["instrId as a number", (i) => void (i.instrId = 5)],
    ["empty creditorName", (i) => void (i.creditorName = "")],
    ["unknown field", (i) => void (i.note = "x")],
    ["invoiceKey not hex", (i) => void (i.invoiceKey = "0xnothex")],
    ["instructionHash missing", (i) => void delete i.instructionHash],
  ];

  for (const [name, mutate] of cases) {
    it(name, async () => {
      const { base, state, batch } = await fixture();
      // engine side: the batch carrying the mutated instruction is refused on import
      const bad = copy(batch);
      mutate(bad.instructions[0] as unknown as Record<string, unknown>);
      expect(() => importBatch(base, bad), "import").toThrow(LedgerInputError);
      // report side: the same instruction in a report is malformed, at its exact path
      const rep = copy(toReport(state, META));
      const target = must(rep.batches.find((b) => b.msgId === "MSG-STRICT"));
      const idx = target.instructions.findIndex((i) => i.endToEndId === "A");
      mutate(target.instructions[idx] as unknown as Record<string, unknown>);
      const path = `batches[${rep.batches.indexOf(target)}].instructions[${idx}]:`;
      expect((await malformed(rep)).some((m) => m.startsWith(path)), `report path ${path}`).toBe(true);
      expect((await checkReportRules(rep)).ok).toBe(false);
      expect(() => fromReport(rep)).toThrow(LedgerInputError);
    });
  }

  it("the same instruction msgId rule: an instruction that disagrees with its batch is malformed but is still judged by the key and hash rules", async () => {
    const { state } = await fixture();
    const rep = copy(toReport(state, META));
    must(rep.batches[0]).instructions[0]!.msgId = "OTHER";
    const f = await failuresOf(rep);
    expect(f.map((x) => x.code)).toEqual(expect.arrayContaining(["malformed_report", "invoice_key_mismatch", "instruction_hash_mismatch"]));
    expect(f.some((x) => x.message.includes("differs from batch.msgId"))).toBe(true);
  });
});

describe("the same for events", () => {
  const cases: [string, (e: Record<string, unknown>) => void][] = [
    ["logIndex string", (e) => void (e.logIndex = "0")],
    ["logIndex '00'", (e) => void (e.logIndex = "00")],
    ["logIndex float", (e) => void (e.logIndex = 1.5)],
    ["logIndex negative", (e) => void (e.logIndex = -1)],
    ["logIndex above uint32", (e) => void (e.logIndex = 2 ** 32)],
    ["blockNumber negative", (e) => void (e.blockNumber = -1)],
    ["value leading zero", (e) => void (e.value = "0050")],
    ["value above uint256", (e) => void (e.value = (MAX_UINT256 + 1n).toString())],
    ["value number", (e) => void (e.value = 50)],
    ["chain", (e) => void (e.chainId = 1)],
    ["token", (e) => void (e.token = "0x" + "11".repeat(20))],
    ["txHash short", (e) => void (e.txHash = "0x12")],
    ["from not an address", (e) => void (e.from = "nobody")],
    ["refSuffix not hex", (e) => void (e.refSuffix = "0xnothex")],
    ["unknown field", (e) => void (e.memo = "x")],
  ];
  for (const [name, mutate] of cases) {
    it(name, async () => {
      const { state, base, ref } = await fixture();
      const bad = copy(ref) as unknown as Record<string, unknown>;
      mutate(bad);
      expect(() => addEvents(base, [bad as unknown as TransferEvent]), "addEvents").toThrow(LedgerInputError);
      const rep = copy(toReport(state, META));
      const idx = rep.events.findIndex((e) => e.txHash === ref.txHash);
      mutate(rep.events[idx] as unknown as Record<string, unknown>);
      expect((await malformed(rep)).some((m) => m.startsWith(`events[${idx}]:`)), "report path").toBe(true);
      expect(() => fromReport(rep)).toThrow(LedgerInputError);
    });
  }
});

describe("a batch header", () => {
  const cases: [string, (b: Record<string, unknown>) => void][] = [
    ["unsupported version", (b) => void (b.version = "pain.001.001.03")],
    ["unknown source", (b) => void (b.source = "bank")],
    ['source "gateway" without a record id', (b) => void (b.source = "gateway")],
    ["a record id without source gateway", (b) => void (b.gatewayRecordId = "rec-1")],
    ["an empty record id", (b) => void ((b.source = "gateway"), (b.gatewayRecordId = ""))],
    ["empty msgId", (b) => void (b.msgId = "")],
    ["batchId short", (b) => void (b.batchId = "0x12")],
    ["instructions not an array", (b) => void (b.instructions = null)],
    ["unknown field", (b) => void (b.extra = 1)],
  ];
  for (const [name, mutate] of cases) {
    it(name, async () => {
      const { state, base, batch } = await fixture();
      const bad = copy(batch) as unknown as Record<string, unknown>;
      mutate(bad);
      expect(() => importBatch(base, bad as unknown as Batch), "import").toThrow(LedgerInputError);
      const rep = copy(toReport(state, META));
      const idx = rep.batches.findIndex((b) => b.msgId === "MSG-STRICT");
      mutate(rep.batches[idx] as unknown as Record<string, unknown>);
      expect((await malformed(rep)).some((m) => m.startsWith(`batches[${idx}]`)), "report path").toBe(true);
    });
  }

  it("a batchId that is not keccak(msgId, instructionHashes) is malformed; a valid gateway batch with a record id is fine", async () => {
    const { report, state } = await fixture();
    const wrong = copy(report);
    must(wrong.batches[0]).batchId = ("0x" + "ab".repeat(32)) as Hex32;
    expect((await malformed(wrong)).some((m) => m.includes("batchId does not match"))).toBe(true);
    const gw = copy(toReport(state, META));
    must(gw.batches[0]).source = "gateway";
    must(gw.batches[0]).gatewayRecordId = "rec-9";
    expect((await checkReportRules(gw)).ok).toBe(true);
  });
});

describe("report-only canonical form (the engine normalises case on import, a report may not rely on that)", () => {
  it("uppercase hex anywhere is malformed, and the piece still takes part in the rule checks after normalisation", async () => {
    const { report } = await fixture();
    const edits: [string, (r: Report) => void, string][] = [
      ["event txHash", (r) => void (must(r.events[0]).txHash = upper(must(r.events[0]).txHash) as Hex32), "events[0]:"],
      ["instruction uetr", (r) => void (must(r.batches[0]).instructions[0]!.uetr = upper(must(r.batches[0]).instructions[0]!.uetr) as Hex32), "batches[0].instructions[0]:"],
      ["allocation invoiceKey", (r) => void (must(r.allocations[0]).invoiceKey = upper(must(r.allocations[0]).invoiceKey) as Hex32), "allocations[0]:"],
      ["reference txHash", (r) => void (must(r.references[0]).txHash = upper(must(r.references[0]).txHash) as Hex32), "references[0]:"],
      ["ledger id", (r) => void (r.ledger.id = upper(r.ledger.id) as Hex32), "ledger.id:"],
      ["verifier", (r) => void (r.verifier = upper(r.verifier) as Address), "verifier:"],
      ["batchId", (r) => void (must(r.batches[0]).batchId = upper(must(r.batches[0]).batchId) as Hex32), "batches[0].batchId:"],
    ];
    for (const [name, edit, path] of edits) {
      const r = copy(report);
      edit(r);
      const m = await malformed(r);
      expect(m.some((x) => x.startsWith(path)), `${name}: ${path} in ${JSON.stringify(m)}`).toBe(true);
    }
  });

  it("an unsorted or duplicated ledger list, an unknown ledger or top-level field, a wrong mode: all malformed", async () => {
    const { report } = await fixture();
    const twoSigners = copy(report);
    twoSigners.ledger.signers = [("0x" + "bb".repeat(20)) as Address, ("0x" + "aa".repeat(20)) as Address];
    expect((await malformed(twoSigners)).some((m) => m.startsWith("ledger.signers:"))).toBe(true);
    const dup = copy(report);
    dup.ledger.payers = [must(report.ledger.payers[0]), must(report.ledger.payers[0])];
    expect((await malformed(dup)).some((m) => m.startsWith("ledger.payers:"))).toBe(true);
    const extraLedger = copy(report) as unknown as { ledger: Record<string, unknown> };
    extraLedger.ledger.owner2 = "x";
    expect((await malformed(extraLedger)).some((m) => m.startsWith("ledger:"))).toBe(true);
    expect((await malformed({ ...copy(report), extra: 1 })).some((m) => m.startsWith("extra:"))).toBe(true);
    expect((await malformed({ ...copy(report), mode: "testnet" })).some((m) => m.startsWith("mode:"))).toBe(true);
    expect((await malformed({ ...copy(report), token: upper(report.token) })).some((m) => m.startsWith("token:"))).toBe(true);
  });
});

describe("allocations and references", () => {
  const allocCases: [string, (a: Record<string, unknown>) => void][] = [
    ["amount with a leading zero", (a) => void (a.amount = "050000000")],
    ["amount hex", (a) => void (a.amount = "0x10")],
    ["amount as a number", (a) => void (a.amount = 50)],
    ["amount above uint256", (a) => void (a.amount = (MAX_UINT256 + 1n).toString())],
    ["logIndex string", (a) => void (a.logIndex = "0")],
    ["logIndex negative", (a) => void (a.logIndex = -1)],
    ["basis", (a) => void (a.basis = "bank-decision")],
    ["signer short", (a) => void (a.signer = "0x12")],
    ["signature not hex", (a) => void (a.signature = "sig")],
    ["digest short", (a) => void (a.digest = "0x12")],
    ["unknown field", (a) => void (a.note = "x")],
  ];
  for (const [name, mutate] of allocCases) {
    it(`signed allocation: ${name}`, async () => {
      const { report } = await fixture();
      const r = copy(report);
      mutate(r.allocations[0] as unknown as Record<string, unknown>);
      expect((await malformed(r)).some((m) => m.startsWith("allocations[0]:")), "path").toBe(true);
      expect(() => fromReport(r)).toThrow(LedgerInputError);
    });
  }
  const refCases: [string, (a: Record<string, unknown>) => void][] = [
    ["amount with a leading zero", (a) => void (a.amount = "050000000")],
    ["amount as a number", (a) => void (a.amount = 50)],
    ["logIndex string", (a) => void (a.logIndex = "0")],
    ["unknown field", (a) => void (a.note = "x")],
    ["invoiceKey short", (a) => void (a.invoiceKey = "0x12")],
  ];
  for (const [name, mutate] of refCases) {
    it(`reference: ${name}`, async () => {
      const { report } = await fixture();
      const r = copy(report);
      mutate(r.references[0] as unknown as Record<string, unknown>);
      expect((await malformed(r)).some((m) => m.startsWith("references[0]:")), "path").toBe(true);
      expect(() => fromReport(r)).toThrow(LedgerInputError);
    });
  }

  it("a non-array where a list belongs is malformed (never treated as an empty list)", async () => {
    const { report } = await fixture();
    for (const k of ["batches", "events", "references", "allocations"] as const) {
      for (const v of [null, {}, "x", 5]) {
        const r = { ...copy(report), [k]: v };
        expect((await malformed(r)).some((m) => m.startsWith(`${k}:`)), `${k}=${JSON.stringify(v)}`).toBe(true);
      }
    }
  });
});

describe("numbers are never coerced and an unparseable number is never zero", () => {
  it("a mis-typed amount makes the report fail and makes fromReport throw, so no view can show it as 0", async () => {
    const { report } = await fixture();
    for (const bad of ["abc", "", "1.5", "-1", "0x1", (MAX_UINT256 + 1n).toString(), "00", " 1"]) {
      const r = copy(report);
      must(r.batches[0]).instructions[0]!.amount = bad;
      expect((await checkReportRules(r)).ok, bad).toBe(false);
      expect(() => summarize(fromReport(r)), bad).toThrow(LedgerInputError);
    }
  });

  it("uint256 max itself is a valid amount for an instruction, an event and an allocation", async () => {
    const base = freshLedger();
    const b = makeBatch(base.cfg.ledger.id, "M", [{ endToEndId: "BIG", amount: MAX_UINT256 }]);
    const BIG = must(b.instructions[0]);
    const e = makeReferencedEvent({ id: "big", value: MAX_UINT256, instruction: BIG });
    const s = addEvents(importBatch(base, b).state, [e]);
    const v = summarize(s);
    expect(v.invoices[0]).toMatchObject({ amount: MAX_UINT256.toString(), allocated: MAX_UINT256.toString(), status: "settled" });
    expect((await checkReportRules(toReport(s, META))).ok).toBe(true);
    expect(() => fromReport(toReport(s, META))).not.toThrow();
  });

  it("the parser's sanity cap is stricter than the engine's uint256 bound, so nothing the parser accepts can be refused downstream", () => {
    expect(MAX_AMOUNT_BASE_UNITS).toBeLessThanOrEqual(MAX_UINT256);
    const base = freshLedger();
    const edge = makeBatch(base.cfg.ledger.id, "M", [{ endToEndId: "EDGE", amount: MAX_AMOUNT_BASE_UNITS }]);
    expect(importBatch(base, edge).added).toHaveLength(1);
  });
});

describe("garbage never throws out of checkReportRules", () => {
  it("anything at all yields a list of failures", async () => {
    const { report } = await fixture();
    const junk: unknown[] = [undefined, null, 0, "report", [], {}, { schema: 1 }, { ...report, ledger: [] }, { ...report, batches: [null] }, { ...report, batches: [{}] },
      { ...report, batches: [{ ...must(report.batches[0]), instructions: [null, 5, "x"] }] }, { ...report, events: [null, [], "x"] }, { ...report, allocations: [[], 7] }];
    for (const j of junk) {
      const r = await checkReportRules(j as Report);
      expect(r.ok).toBe(false);
      expect(r.failures.length).toBeGreaterThan(0);
    }
  });
});
