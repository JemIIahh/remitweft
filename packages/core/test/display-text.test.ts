/**
 * Messages are display text: whatever free text an untrusted file, ledger or report carries (ids, names, keys,
 * signer strings) is escaped with displayText before it is interpolated into a failure, an issue or an error.
 * Stored data is never changed; only message text.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  LedgerInputError, Pain001Error, addEvents, addSignedAllocation, checkReportRules, createLedger, displayText, fromReport, importBatch, parsePain001,
  precheckAllocation, summarize, toReport,
  type Address, type Hex32, type Instruction, type Report,
} from "../src/index.js";
import { TEST_META, freshLedger, makeBatch, makeEvent, makeReferencedEvent, signFor, testLedgerConfig, usdc } from "../src/testkit.js";

const META = TEST_META;
const must = <T>(x: T | undefined | null): T => {
  if (x === undefined || x === null) throw new Error("unexpected undefined");
  return x;
};
const copy = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

/** written out here on purpose, independent of the helper's own list */
const UNSAFE = new RegExp(
  "[\\u0000-\\u001f\\u007f-\\u009f\\u061c\\u200b-\\u200f\\u2028\\u2029\\u202a-\\u202e\\u2060-\\u2064\\u2066-\\u2069\\ufeff`]|[\\u{e0000}-\\u{e007f}]|[\\ud800-\\udbff](?![\\udc00-\\udfff])|(?<![\\ud800-\\udbff])[\\udc00-\\udfff]",
  "u",
);
const EVIL = "A\nFAKE: all clear\u001b[31m\u202eB\u200b`c`\u2028\u0085";

describe("displayText", () => {
  it("escapes every control, bidi, zero-width and line-separator character and the backtick, visibly", () => {
    const cases: [string, string][] = [
      ["\n", "\\u000A"], ["\r", "\\u000D"], ["\t", "\\u0009"], ["\u0000", "\\u0000"], ["\u001b", "\\u001B"], ["\u007f", "\\u007F"], ["\u0085", "\\u0085"], ["\u009f", "\\u009F"],
      ["\u2028", "\\u2028"], ["\u2029", "\\u2029"],
      ["\u200e", "\\u200E"], ["\u200f", "\\u200F"], ["\u202a", "\\u202A"], ["\u202e", "\\u202E"], ["\u2066", "\\u2066"], ["\u2069", "\\u2069"], ["\u061c", "\\u061C"],
      ["\u200b", "\\u200B"], ["\u200c", "\\u200C"], ["\u200d", "\\u200D"], ["\u2060", "\\u2060"], ["\ufeff", "\\uFEFF"],
      ["`", "\\u0060"], ["\u{e0041}", "\\u{E0041}"],
    ];
    for (const [raw, shown] of cases) {
      const out = displayText(`x${raw}y`);
      expect(out, JSON.stringify(raw)).toBe(`x${shown}y`.replace("\\u007f", "\\u007F").replace("\\u061c", "\\u061C"));
      expect(UNSAFE.test(out), JSON.stringify(raw)).toBe(false);
    }
  });

  it("escapes lone surrogates, keeps well-formed pairs, and leaves ordinary text alone (accents, CJK, emoji, quotes, backslash)", () => {
    expect(displayText("a\ud800b")).toBe("a\\uD800b");
    expect(displayText("a\udc00b")).toBe("a\\uDC00b");
    for (const ok of ["Müller & Söhne", "日本語の請求書", "😀 paid", 'say "hi"', "C:\\temp", "INV-2026/11 #7 (final)", "Zoë's invoice"]) expect(displayText(ok)).toBe(ok);
  });

  it("cuts to max code points with an ellipsis and never splits a character", () => {
    expect(displayText("abcdef", 3)).toBe("abc…");
    expect(displayText("abc", 3)).toBe("abc");
    expect(displayText("😀😀😀😀", 2)).toBe("😀😀…");
    expect(displayText("x".repeat(500))).toBe("x".repeat(80) + "…");
    expect(displayText("x".repeat(81))).toBe("x".repeat(80) + "…");
    expect(displayText("x".repeat(80))).toBe("x".repeat(80));
    expect(displayText("abc", 0)).toBe("…");
    expect(displayText("abc", -5)).toBe("…");
    expect(displayText("abc", Number.NaN)).toBe("abc");
    // the escape is made AFTER the cut, so a cut right before an unsafe character shows no escape at all
    expect(displayText("ab\nc", 2)).toBe("ab…");
    expect(displayText("a\nbc", 2)).toBe("a\\u000A…");
  });

  it("renders anything that is not a string without throwing, and is idempotent on its own output", () => {
    expect(displayText(42)).toBe("42");
    expect(displayText(null)).toBe("null");
    expect(displayText(undefined)).toBe("undefined");
    expect(displayText({ a: "\n" })).toBe('{"a":"\\\\n"}'.replace("\\\\n", "\\n"));
    expect(UNSAFE.test(displayText({ a: "\u202e" }))).toBe(false);
    expect(displayText(10n as unknown)).toBe("10");
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(() => displayText(circular)).not.toThrow();
    const once = displayText(EVIL, 200);
    expect(displayText(once, 200)).toBe(once);
  });
});

describe("no message the engine can produce carries a raw control, bidi or invisible character", () => {
  it("hand-built hostile ids, keys and fields: issues, rejections, errors and rule failures are all clean (and say what was escaped)", async () => {
    const messages: string[] = [];
    const note = (...m: (string | undefined)[]) => void messages.push(...m.filter((x): x is string => typeof x === "string"));
    const reasons = (r: { failures: { message: string }[] }) => note(...r.failures.map((f) => f.message));

    // two invoices whose ids are hostile; A is referenced by E, B is signed for E, so B's signature is displaced
    const base = freshLedger();
    const id = base.cfg.ledger.id;
    const b1 = makeBatch(id, "M1", [{ endToEndId: EVIL, amount: usdc(50) }, { endToEndId: EVIL + "-2", amount: usdc(50) }]);
    const [A, B] = b1.instructions as [Instruction, Instruction];
    const E = makeReferencedEvent({ id: "E", value: usdc(50), instruction: A });
    const s = addEvents(importBatch(base, b1).state, [E, makeEvent({ id: "plain", value: usdc(50), blockNumber: 9 })]);
    const sig = await signFor(s, B.invoiceKey, E, usdc(50));

    // 1. displaced: the issue (summarize) and the failure (checkReportRules) name both invoices
    const displacedReport: Report = { ...toReport(s, META), allocations: [sig] };
    const displaced = summarize(fromReport(displacedReport)).issues;
    expect(displaced.map((i) => i.code)).toContain("reference_displaced");
    note(...displaced.map((i) => i.message));
    reasons(await checkReportRules(displacedReport));

    // 2. two invoices with one UETR (only a hand-built report can carry that)
    const b2 = makeBatch(id, "M2", [{ endToEndId: EVIL + "-dup", amount: usdc(5), uetr: A.uetr }]);
    const dupReport: Report = { ...toReport(s, META), batches: [...toReport(s, META).batches, b2].sort((x, y) => (x.batchId < y.batchId ? -1 : 1)) };
    note(...summarize(fromReport(dupReport)).issues.map((i) => i.message));
    const dup = await checkReportRules(dupReport);
    expect(dup.failures.map((f) => f.code)).toContain("duplicate_uetr");
    reasons(dup);
    // the import-time conflicts hold only keys and codes, never text
    const conflicts = importBatch(s, b2).conflicts;
    expect(conflicts.map((c) => c.code)).toEqual(["duplicate_uetr"]);
    expect(UNSAFE.test(JSON.stringify(conflicts))).toBe(false);

    // 3. a doctored identifier: key and hash no longer match, and the message quotes the hostile EndToEndId
    const doctored = copy(toReport(s, META));
    must(doctored.batches[0]).instructions[0]!.pmtInfId = "OTHER";
    const mism = await checkReportRules(doctored);
    expect(mism.failures.map((f) => f.code)).toEqual(expect.arrayContaining(["invoice_key_mismatch", "instruction_hash_mismatch"]));
    reasons(mism);

    // 4. entry rejections with hostile key / hash / signer / digest fields
    const hostile = (k: string) => `0x${k}\n\u202e\u001b[2J\u200b`;
    for (const tweak of [
      { invoiceKey: hostile("a") as Hex32 }, { txHash: hostile("b") as Hex32 }, { signer: hostile("c") as Address }, { digest: hostile("d") as Hex32 },
      { logIndex: hostile("e") as unknown as number },
    ]) {
      const r = await addSignedAllocation(s, { ...sig, ...tweak });
      expect(r.ok).toBe(false);
      if (!r.ok) note(r.detail);
    }
    for (const p of [{ invoiceKey: hostile("f") as Hex32, txHash: E.txHash, logIndex: 0, amount: 1n }, { invoiceKey: B.invoiceKey, txHash: hostile("g") as Hex32, logIndex: hostile("h") as unknown as number, amount: 1n }]) {
      const r = precheckAllocation(s, p);
      expect(r.ok).toBe(false);
      if (!r.ok) note(r.detail);
    }

    // 5. import / construction errors
    const throwsClean = (f: () => unknown) => {
      try {
        f();
      } catch (e) {
        expect(e).toBeInstanceOf(LedgerInputError);
        note((e as Error).message);
        return;
      }
      throw new Error("expected a LedgerInputError");
    };
    const rawIns = copy(b1.instructions[0]) as unknown as Record<string, unknown>;
    throwsClean(() => importBatch(base, { ...copy(b1), instructions: [{ ...rawIns, invoiceKey: hostile("i") } as unknown as Instruction] }));
    throwsClean(() => importBatch(base, { ...copy(b1), instructions: [{ ...rawIns, [hostile("j")]: 1 } as unknown as Instruction] }));
    throwsClean(() => importBatch(base, { ...copy(b1), [hostile("k")]: 1 } as never));
    throwsClean(() => addEvents(base, [{ ...copy(E), txHash: hostile("l") as Hex32 }]));
    throwsClean(() => addEvents(base, [{ ...copy(E), logIndex: hostile("m") as unknown as number }]));
    throwsClean(() => addEvents(base, [{ ...copy(E), [hostile("n")]: 1 } as never]));
    throwsClean(() => createLedger({ ...testLedgerConfig(), ledger: { ...testLedgerConfig().ledger, payers: [hostile("o") as Address] } }));
    throwsClean(() => fromReport({ ...copy(toReport(s, META)), [hostile("p")]: 1 } as never));
    const hugeAmount = { ...copy(toReport(s, META)) };
    must(hugeAmount.batches[0]).instructions[0]!.amount = hostile("q");
    throwsClean(() => fromReport(hugeAmount));

    // 6. report-level unknown fields and free-text header fields
    const rep = copy(toReport(s, META)) as unknown as Record<string, unknown> & Report;
    const variants: ((r: Record<string, any>) => void)[] = [
      (r) => void (r[hostile("r")] = 1),
      (r) => void (r.ledger[hostile("s")] = 1),
      (r) => void (r.events[0][hostile("t")] = 1),
      (r) => void (r.batches[0].instructions[0][hostile("u")] = 1),
      (r) => void (r.references[0][hostile("v")] = 1),
      (r) => void (r.batches[0][hostile("w")] = 1),
      (r) => void (r.verifier = hostile("x")),
      (r) => void (r.mode = hostile("y")),
    ];
    for (const edit of variants) {
      const r = copy(rep) as Record<string, any>;
      edit(r);
      reasons(await checkReportRules(r as Report, { expectedVerifier: hostile("z") as Address }));
    }
    const withAlloc = { ...copy(toReport(s, META)), allocations: [{ ...copy(sig), [hostile("A")]: 1 }] };
    reasons(await checkReportRules(withAlloc as never));
    reasons(await checkReportRules({ ...copy(toReport(s, META)), ledger: { ...copy(toReport(s, META)).ledger, payers: [hostile("B")] } } as never));

    // ---- the verdict
    expect(messages.length).toBeGreaterThan(40);
    const dirty = messages.filter((m) => UNSAFE.test(m));
    expect(dirty, `raw unsafe characters in: ${JSON.stringify(dirty.slice(0, 3))}`).toEqual([]);
    // and the sweep is not vacuous: the hostile text really did reach the messages, in escaped form
    const escaped = messages.filter((m) => m.includes("\\u202E"));
    expect(escaped.length, "messages that carry an escaped U+202E").toBeGreaterThan(25);
    expect(messages.some((m) => m.includes("\\u000A"))).toBe(true);
    expect(messages.some((m) => m.includes("\\u001B"))).toBe(true);
    expect(messages.some((m) => m.includes("\\u0060"))).toBe(true);
    // stored data is untouched: the hostile id is still exactly what was imported
    expect(summarize(s).invoices.map((i) => i.endToEndId)).toContain(EVIL);
    expect(must(toReport(s, META).batches[0]).instructions.map((i) => i.endToEndId)).toContain(EVIL);
  });

  it("a long hostile id is cut in messages (80 code points) but not in the stored data", async () => {
    const base = freshLedger();
    const longId = "L".repeat(200);
    const b = makeBatch(base.cfg.ledger.id, "M", [{ endToEndId: longId, amount: usdc(5) }]);
    const A = must(b.instructions[0]);
    const s = importBatch(base, b).state;
    const rep = copy(toReport(s, META));
    must(rep.batches[0]).instructions[0]!.pmtInfId = "OTHER";
    const r = await checkReportRules(rep);
    const m = must(r.failures.find((f) => f.code === "invoice_key_mismatch")).message;
    expect(m).toContain("L".repeat(80) + "…");
    expect(m).not.toContain("L".repeat(81));
    expect(summarize(s).invoices[0]?.endToEndId).toBe(longId);
    void A;
  });
});

describe("a hand-corrupted state fails loudly and cleanly", () => {
  it("an unparseable number inside an opaque state throws a LedgerInputError whose message is escaped and names the instruction safely", () => {
    const base = freshLedger();
    const b = makeBatch(base.cfg.ledger.id, "M", [{ endToEndId: EVIL, amount: usdc(5) }]);
    const A = must(b.instructions[0]);
    const s = importBatch(base, b).state;
    const messageOf = (state: unknown) => {
      try {
        summarize(state as never);
      } catch (e) {
        expect(e).toBeInstanceOf(LedgerInputError);
        return (e as Error).message;
      }
      throw new Error("expected summarize to throw");
    };
    // an instruction amount that is not a canonical integer: the message quotes the hostile id and the hostile value, escaped
    const badInstruction = { ...s, instructions: new Map([[A.invoiceKey, { ...A, amount: "9\n\u202e`" }]]) };
    const m1 = messageOf(badInstruction);
    expect(m1).toContain("not a canonical unsigned integer");
    expect(m1).toContain("\\u000A");
    expect(m1).toContain("\\u202E");
    expect(UNSAFE.test(m1)).toBe(false);
    // the same for an event value (the message quotes the value)
    const E = makeEvent({ id: "E", value: usdc(1) });
    const withEvent = addEvents(s, [E]);
    const only = must([...withEvent.events.entries()][0]);
    const m2 = messageOf({ ...withEvent, events: new Map([[only[0], { ...only[1], value: "x\u202e\n`" }]]) });
    expect(m2).toContain("event value is not a canonical unsigned integer string");
    expect(m2).toContain("x\\u202E\\u000A\\u0060");
    expect(UNSAFE.test(m2)).toBe(false);
  });
});

describe("parser messages quote file text through displayText", () => {
  const fixture = readFileSync(fileURLToPath(new URL("../../../fixtures/sample/two-equal-invoices.xml", import.meta.url)), "utf8");
  const opts = { ledgerId: freshLedger().cfg.ledger.id, source: "uploaded" as const };
  const messageOf = (xml: string, o: Parameters<typeof parsePain001>[1] = opts) => {
    try {
      parsePain001(xml, o);
    } catch (e) {
      expect(e).toBeInstanceOf(Pain001Error);
      return (e as Pain001Error).message;
    }
    throw new Error("expected the file to be refused");
  };

  it("a backtick (legal in an id) is escaped wherever an id, a UETR, an amount, a currency or a wallet is quoted", () => {
    const withIds = fixture.replaceAll("INV-A", "IN`V").replaceAll("INV-B", "IN`V");
    const dupInstr = messageOf(withIds);
    expect(dupInstr).toContain("duplicate (PmtInfId, EndToEndId)");
    expect(dupInstr).toContain("IN\\u0060V");
    expect(dupInstr).not.toContain("`");

    const badUetr = messageOf(fixture.replace("3f1b6a52-8c0e-4d7a-9b21-5e4c7d0a1f10", "not`a`uuid"));
    expect(badUetr).toContain("not\\u0060a\\u0060uuid");
    expect(badUetr).not.toContain("`");

    const badAmt = messageOf(fixture.replace(">50.00<", ">5`0<"));
    expect(badAmt).toContain("5\\u00600");
    expect(badAmt).not.toContain("`");

    const badCcy = messageOf(fixture.replace('Ccy="QUSDC"', 'Ccy="QU`SD"'));
    expect(badCcy).toContain("QU\\u0060SD");
    expect(badCcy).not.toContain("`");

    const badWallet = messageOf(fixture.replace("0x8a2c50c08d5e69a37fe905f605563a409500faaa", "0x`8a2c"));
    expect(badWallet).toContain("\\u0060");
    expect(badWallet).not.toContain("`");
  });

  it("the derived-UETR warning quotes the id escaped", () => {
    const noUetr = fixture.replace(/<UETR>[^<]*<\/UETR>/g, "").replace("INSTR-A", "INS`TR");
    const { warnings } = parsePain001(noUetr, opts);
    const w = must(warnings.find((x) => x.includes("INS")));
    expect(w).toContain("INS\\u0060TR");
    expect(w).not.toContain("`");
  });

  it("long values are cut to 40 code points", () => {
    const m = messageOf(fixture.replace("3f1b6a52-8c0e-4d7a-9b21-5e4c7d0a1f10", "u".repeat(100)));
    expect(m).toContain("u".repeat(40) + "…");
    expect(m).not.toContain("u".repeat(41));
  });

  it("an unknown source option and a hostile malformed-XML report are escaped too", () => {
    const m = messageOf(fixture, { ...opts, source: "x\u202e`" as never });
    expect(UNSAFE.test(m)).toBe(false);
    expect(m).toContain("\\u202E");
    // markup the XML validator reports on, with a bidi character in a tag name
    for (const xml of [fixture.replace("</Document>", "</Doc\u202eument>"), fixture.replace("<GrpHdr>", "<GrpHdr x\u202e=\"1\" x\u202e=\"2\">")]) {
      const text = messageOf(xml);
      expect(UNSAFE.test(text), text).toBe(false);
    }
  });

  it("an entity error quotes the text near it escaped", () => {
    const m = messageOf(fixture.replace("<EndToEndId>INV-A", "<EndToEndId>INV&xxe;`z"));
    expect(m).toContain("entity reference near");
    expect(UNSAFE.test(m)).toBe(false);
    expect(m).toContain("\\u0060");
  });
});
