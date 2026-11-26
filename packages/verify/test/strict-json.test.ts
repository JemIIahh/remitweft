/**
 * R9: the text of a report is parsed by our own strict reader, not JSON.parse. It must refuse what JSON.parse would silently
 * mis-read (duplicate keys, __proto__, inexact or non-finite numbers) and accept nothing JSON.parse would reject.
 */
import { describe, expect, it } from "vitest";
import { fixtureReader } from "@remitweft/chain";
import { ReportJsonError, parseStrictJson, peekReportMode, verifyReportText } from "../src/index.js";
import { check, loadChain, loadReport } from "./helpers.js";

const parse = (t: string) => parseStrictJson(t);
const issuesOf = (t: string) => parse(t).issues.map((i) => i.path);

describe("parseStrictJson: valid JSON reads exactly like JSON.parse", () => {
  const VALID = [
    "{}", "[]", "0", "-1", '"x"', "true", "false", "null", '{"a":1,"b":[1,2,{"c":null}],"d":"e"}',
    ' \t\r\n{ "a" : [ 1 , 2 ] }\n', '"\\u0041\\n\\t\\"\\\\\\/\\b\\f\\r"', '{"a\\u0062":1}', "[[[[[[[[[[1]]]]]]]]]]", '{"":1}', '"\\ud83d\\ude00"',
    '{"toString":1,"hasOwnProperty":2,"valueOf":3,"prototype":4}', "9007199254740991", "-9007199254740991",
  ];
  it.each(VALID.map((t) => [t]))("%s", (t) => {
    const r = parse(t);
    expect(r.issues).toEqual([]);
    expect(r.value).toEqual(JSON.parse(t));
  });

  it("the committed fixture reports parse to the same value as JSON.parse", async () => {
    const { readdirSync, readFileSync } = await import("node:fs");
    const { LOCAL_DIR } = await import("./helpers.js");
    const files = readdirSync(LOCAL_DIR).filter((f) => f.endsWith(".json"));
    expect(files.length).toBeGreaterThan(20);
    for (const f of files) {
      const text = readFileSync(`${LOCAL_DIR}/${f}`, "utf8");
      const r = parse(text);
      expect(r.issues, f).toEqual([]);
      expect(r.value, f).toEqual(JSON.parse(text));
    }
  });
});

describe("parseStrictJson: accepts nothing JSON.parse rejects", () => {
  const INVALID = [
    "", "   ", "{", "}", "[", "]", "[1,]", '{"a":1,}', "{'a':1}", '{a:1}', "[1 2]", '{"a" 1}', '{"a":}', "01", "+1", ".5", "1.", "1e", "1e+", "-", "--1", "0x10",
    "NaN", "Infinity", "-Infinity", "undefined", "tru", "truex", "nul", "[1] 2", "{} {}", '"abc', '"a\nb"', '"a\tb"', '"\\x41"', '"\\u12"', '"\\u12G4"',
    '"\\', "// c\n1", "/* c */1", "[1,,2]", "[,1]", '{"a":1 "b":2}', " 1", "1 ", "{\"a\":01}", "[1.e5]", "1e999 x", '{"a":1}}', '"\u0001"',
    "[" .repeat(70) + "]".repeat(70),
  ];
  it.each(INVALID.map((t) => [t]))("rejects %j (JSON.parse rejects it too)", (t) => {
    if (!t.startsWith("[[[")) expect(() => JSON.parse(t)).toThrow();
    expect(() => parse(t)).toThrow(ReportJsonError);
  });

  it("a differential fuzz: 40 000 mutations of valid documents; whenever JSON.parse throws, so do we, and whenever it does not, the values agree", () => {
    let seed = 0x5eed1234;
    const rnd = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const seeds = [
      '{"a":1,"b":[1,2,{"c":null}],"d":"e\\u0041"}', '[true,false,null,-0.5e+3,"x\\ny"]', '{"k":{"k":{"k":[[],{}]}}}', ' {"a" : "\\"" } ',
      '{"schema":"remitweft.report/v1","seq":1,"events":[{"logIndex":0,"value":"50000000"}]}',
    ];
    const alphabet = ['"', "\\", "{", "}", "[", "]", ",", ":", " ", "\n", "0", "1", "9", "-", "+", ".", "e", "E", "t", "n", "u", "a", "\u0000", "\u007f", " ", "x"];
    let agreed = 0;
    let bothThrew = 0;
    for (let n = 0; n < 40_000; n++) {
      let t = seeds[Math.floor(rnd() * seeds.length)] as string;
      const edits = 1 + Math.floor(rnd() * 3);
      for (let e = 0; e < edits; e++) {
        const pos = Math.floor(rnd() * (t.length + 1));
        const op = rnd();
        const ch = alphabet[Math.floor(rnd() * alphabet.length)] as string;
        t = op < 0.4 ? t.slice(0, pos) + ch + t.slice(pos) : op < 0.8 ? t.slice(0, pos) + t.slice(pos + 1) : t.slice(0, pos) + ch + t.slice(pos + 1);
      }
      let js: { ok: true; v: unknown } | { ok: false };
      try {
        js = { ok: true, v: JSON.parse(t) };
      } catch {
        js = { ok: false };
      }
      let ours: { ok: true; v: unknown; issues: number } | { ok: false; err: unknown };
      try {
        const r = parse(t);
        ours = { ok: true, v: r.value, issues: r.issues.length };
      } catch (err) {
        ours = { ok: false, err };
      }
      if (!js.ok) {
        expect(ours.ok, `we accepted ${JSON.stringify(t)} which JSON.parse rejects`).toBe(false);
        if (!ours.ok) expect(ours.err).toBeInstanceOf(ReportJsonError);
        bothThrew++;
      } else if (ours.ok && ours.issues === 0) {
        expect(ours.v, `different value for ${JSON.stringify(t)}`).toEqual(js.v);
        agreed++;
      }
      // (JSON.parse accepts but we throw or report issues: only for duplicate keys, inexact numbers, -0 and forbidden keys, checked below)
    }
    expect(agreed).toBeGreaterThan(500);
    expect(bothThrew).toBeGreaterThan(500);
  });

  it("nesting: 64 levels read, 65 do not", () => {
    const nest = (d: number) => "[".repeat(d) + "]".repeat(d);
    expect(() => parse(nest(64))).not.toThrow();
    expect(() => parse(nest(65))).toThrow(/nesting deeper than 64/);
  });

  it("a syntax error names the place and never echoes the offending text raw", () => {
    try {
      parse('{"a":1,\n"b":\u001b}');
      throw new Error("should have thrown");
    } catch (e) {
      expect(e).toBeInstanceOf(ReportJsonError);
      expect((e as Error).message).toMatch(/line 2, column 5/);
      expect((e as Error).message).not.toContain("\u001b");
      expect((e as Error).message).toContain("\\u001b");
    }
  });
});

describe("parseStrictJson: what JSON.parse reads differently from a first-wins or exact reader", () => {
  it("a repeated key is an issue at its path, at any depth, even when the two values are equal", () => {
    expect(issuesOf('{"a":1,"a":2}')).toEqual(["report.a"]);
    expect(issuesOf('{"a":1,"a":1}')).toEqual(["report.a"]);
    expect(issuesOf('{"a":{"b":1,"b":2},"c":[{"d":1,"d":1}]}')).toEqual(["report.a.b", "report.c[0].d"]);
    expect(issuesOf('{"a":1,"\\u0061":2}')).toEqual(["report.a"]); // the same key spelled with an escape
    expect(issuesOf('{"a":{"x":1},"b":{"x":2}}')).toEqual([]);
    expect(issuesOf('[{"x":1},{"x":2}]')).toEqual([]);
  });

  it("first-wins and last-wins readers disagree on a duplicate: the strict reader refuses both orders", () => {
    for (const t of ['{"amount":"999000000","amount":"50000000"}', '{"amount":"50000000","amount":"999000000"}']) {
      expect(JSON.parse(t)).not.toEqual(JSON.parse(t.replace(/\{"amount":"(\d+)","amount":"(\d+)"\}/, '{"amount":"$2","amount":"$1"}')));
      expect(issuesOf(t)).toEqual(["report.amount"]);
    }
  });

  it("__proto__ and constructor keys are refused, never copied, and pollute nothing", () => {
    const r = parse('{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}},"ok":1}');
    expect(r.issues.map((i) => i.path)).toEqual(["report.__proto__", "report.constructor"]);
    expect(r.value).toEqual({ ok: 1 });
    expect(Object.hasOwn(r.value as object, "__proto__")).toBe(false);
    expect(Object.getPrototypeOf(r.value)).toBe(Object.prototype);
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
    expect(issuesOf('{"a":[{"__proto__":1}]}')).toEqual(["report.a[0].__proto__"]);
    expect(issuesOf('{"\\u005f_proto__":1}')).toEqual(["report.__proto__"]); // escaped spelling
  });

  it.each([
    ["1e999", "not finite"], ["-1e999", "not finite"], ["[1e400]", "not finite"], ["-0", "negative zero"], ["-0.0", "negative zero"], ["[-0e5]", "negative zero"],
    ["9007199254740993", "too large"], ["-9007199254740993", "too large"], ["123456789012345678901234567890", "too large"],
  ])("the number in %s is an issue (%s)", (t, why) => {
    const r = parse(t);
    expect(r.issues).toHaveLength(1);
    expect(r.issues[0]?.message).toContain(why);
  });

  it("safe integers are not issues", () => {
    for (const t of ["9007199254740991", "-9007199254740991", "0", "-5", "10", "100"]) expect(parse(t).issues, t).toEqual([]);
  });

  // REVIEW2 N3: a number spelled with a fraction or an exponent can round to an integer (1e-400 is 0, 1990.00000000000001 is
  // 1990) while an exact-decimal reader sees a non-integer: every number a report holds is a plain integer, so any such
  // lexeme is an issue naming its path, whatever it rounds to
  it.each(["1.5", "1e2", "1E+2", "2.5e-3", "0.1", "123456789.123456789", "1E-2", "0.1e1", "1.0", "10.00", "1e0", "1e-400", "7.5e-999", "1990.00000000000001", "5e-324"])(
    "the number spelled %s is an issue naming its path, and still reads like JSON.parse",
    (t) => {
      const r = parse(`{"a":[${t}]}`);
      expect(r.issues).toHaveLength(1);
      expect(r.issues[0]).toMatchObject({ path: "report.a[0]" });
      expect(r.issues[0]?.message).toContain("fraction or an exponent");
      expect(r.value).toEqual(JSON.parse(`{"a":[${t}]}`));
    },
  );

  it("a leading byte-order mark is ignored, a second is a syntax error", () => {
    expect(parse("﻿{}").value).toEqual({});
    expect(() => parse("﻿﻿{}")).toThrow(ReportJsonError);
  });

  it("at most 60 issues are listed, with a count of the rest", () => {
    const text = "{" + Array.from({ length: 100 }, () => '"k":1').join(",") + "}";
    const r = parse(text);
    expect(r.issues).toHaveLength(61);
    expect(r.issues.at(-1)?.message).toMatch(/further problem/);
  });

  it("peekReportMode reads the mode without deciding validity", () => {
    expect(peekReportMode('{"mode":"mainnet"}')).toBe("mainnet");
    expect(peekReportMode('{"mode":"mainnet","mode":"local-fixture"}')).toBe("local-fixture");
    expect(peekReportMode("[1]")).toBeUndefined();
    expect(peekReportMode("5")).toBeUndefined();
    expect(() => peekReportMode("{")).toThrow(ReportJsonError);
  });
});

describe("verifyReportText: a document the strict reader refuses is INVALID at C1, and nothing else is checked", () => {
  const text = JSON.stringify(loadReport("s3-signed"));
  const reader = () => fixtureReader(loadChain("s3-signed"));

  const run = async (t: string) => verifyReportText(t, { reader: reader() });
  const schemaFailures = (r: Awaited<ReturnType<typeof run>>) => (check(r, "schema").details as { failures: { code: string; path?: string; message: string }[] }).failures;

  it("the unmodified text is valid", async () => {
    expect((await run(text)).verdict).toBe("valid");
  });

  it.each([["first value wins", "50000000", "999000000"], ["last value wins", "999000000", "50000000"]])(
    "an invoice amount written twice (%s for a naive reader) is malformed_report, naming the path",
    async (_label, first, second) => {
      const amount = (JSON.parse(text) as { batches: { instructions: { amount: string }[] }[] }).batches[0]?.instructions[0]?.amount as string;
      const dup = text.replace(`"amount":"${amount}"`, `"amount":"${first}","amount":"${second}"`);
      expect(dup).not.toBe(text);
      const r = await run(dup);
      expect(r.verdict).toBe("invalid");
      expect(check(r, "schema").codes).toEqual(["malformed_report"]);
      expect(schemaFailures(r).map((f) => f.path)).toContain("report.batches[0].instructions[0].amount");
      for (const c of r.checks.filter((x) => x.id !== "schema")) expect(c.status).toBe("skip");
    },
  );

  it("a __proto__ or constructor key anywhere is malformed_report", async () => {
    for (const key of ["__proto__", "constructor"]) {
      const bad = text.replace('"seq":1', `"seq":1,"${key}":{"x":1}`);
      const r = await run(bad);
      expect(r.verdict, key).toBe("invalid");
      expect(schemaFailures(r).map((f) => f.path)).toContain(`report.${key}`);
    }
  });

  it("a non-finite number, a negative zero and an inexact integer are malformed_report", async () => {
    for (const [from, to, why] of [['"seq":1', '"seq":1e999', "not finite"], ['"logIndex":0', '"logIndex":-0', "negative zero"], [/"blockNumber":\d+/, '"blockNumber":9007199254740993', "too large"]] as const) {
      const bad = text.replace(from, to);
      expect(bad, String(from)).not.toBe(text);
      const r = await run(bad);
      expect(r.verdict, to).toBe("invalid");
      expect(schemaFailures(r).some((f) => f.message.includes(why)), `${to}: ${JSON.stringify(schemaFailures(r))}`).toBe(true);
    }
  });

  // REVIEW2 N3 (the reviewer's proofs of concept, inverted): a number spelled with a fraction or an exponent used to be read after
  // conversion to a double, so 1e-400 was read as 0 and 1990.00000000000001 as 1990 and the report hashed like the plain integer,
  // while an exact-decimal reader sees non-integers. Every number in a report is an integer: any other spelling is malformed_report.
  it.each([
    ["logIndex", '"logIndex":0', '"logIndex":1e-400'],
    ["logIndex", '"logIndex":0', '"logIndex":7.5e-999'],
    ["logIndex", '"logIndex":0', '"logIndex":0.0'],
    ["logIndex", '"logIndex":0', '"logIndex":0e0'],
    ["logIndex", '"logIndex":0', '"logIndex":0E+0'],
    ["chainId", '"chainId":1990', '"chainId":1990.00000000000001'],
    ["chainId", '"chainId":1990', '"chainId":1990.0'],
    ["chainId", '"chainId":1990', '"chainId":1.99e3'],
    ["seq", '"seq":1', '"seq":1e0'],
    ["seq", '"seq":1', '"seq":10e-1'],
  ] as const)("%s spelled %# is malformed_report naming the path, not read as the integer it rounds to", async (key, from, to) => {
    const bad = text.replace(from, to);
    expect(bad, to).not.toBe(text);
    const r = await run(bad);
    expect(r.verdict, to).toBe("invalid");
    const fails = schemaFailures(r);
    expect(fails.some((f) => (f.path ?? "").endsWith(`.${key}`) && f.message.includes("fraction or an exponent")), `${to}: ${JSON.stringify(fails)}`).toBe(true);
    expect(check(r, "schema").status).toBe("fail");
    // nothing past the format check ran on the doctored text
    expect(r.checks.filter((c) => c.id !== "schema").every((c) => c.status === "skip"), to).toBe(true);
    // the same text with a plain integer is still read
    expect((await run(text)).verdict).toBe("valid");
  });

  it("a fraction or exponent is refused wherever the number sits (inside an array, a nested object, a string-keyed map)", () => {
    for (const t of ['{"a":[0.0]}', '{"a":{"b":{"c":2e0}}}', '[[1e1]]', '{"a":1,"b":0.5}']) {
      const r = parseStrictJson(t);
      expect(r.issues.length, t).toBeGreaterThan(0);
      expect(r.issues.every((i) => i.message.includes("fraction or an exponent")), t).toBe(true);
    }
  });

  it("verifyReport(object) cannot see duplicates: that is the caller's job, as documented", async () => {
    const { verifyReport } = await import("../src/index.js");
    const dup = text.replace('"seq":1', '"seq":1,"seq":1');
    expect((await verifyReport(JSON.parse(dup), { reader: reader() })).verdict).toBe("valid"); // already lost in JSON.parse
    expect((await run(dup)).verdict).toBe("invalid");
  });
});
