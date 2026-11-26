/**
 * A report is attacker-controlled. Nothing in it may reach a terminal as a control, line-break or bidi character, and
 * nothing in it may influence the final verdict line. (Security finding: verdict spoofing via escape sequences.)
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ANSI_PALETTE, PLAIN_PALETTE, SafeText, hasForbiddenChar, renderHuman, sanitize, verdictLine, verifyReport, verifyReportText } from "../src/index.js";
import { ui, FIELD_MAX, safeJson } from "../src/sanitize.js";
import { runCli } from "../src/cli-main.js";
import { fixtureReader } from "@remitweft/chain";
import { BOM, ESC, FORBIDDEN_SAMPLES, HOSTILE_ALL, LS, RLO, SGR, SPOOF, ZWSP, cp, isRaw, rawLeaks } from "./hostile.js";
import { hostileResults, renderProblems, type RenderModule } from "./hostile-results.js";
import { LOCAL_DIR, check, loadChain, loadReport } from "./helpers.js";

const visible = (n: number): string => (n === 0x09 ? " " : n <= 0xffff ? "\\u" + n.toString(16).padStart(4, "0") : "\\u{" + n.toString(16) + "}");

describe("sanitize: the single gate for untrusted text", () => {
  it.each(FORBIDDEN_SAMPLES.map((n) => [n.toString(16), n] as const))("U+%s is shown as a visible escape (a tab as a space)", (_hex, n) => {
    expect(sanitize("a" + cp(n) + "b").text).toBe("a" + visible(n) + "b");
  });

  it("the whole hostile string comes out with no raw dangerous character", () => {
    const out = sanitize(HOSTILE_ALL, 5000).text;
    expect(rawLeaks(out)).toEqual([]);
    expect(out).toContain("\\u001b");
    expect(out).toContain("\\u202e");
    expect(out).toContain("\\u{e0041}");
  });

  it("the independent predicate in the tests agrees on the range edges, and leaves their neighbours alone", () => {
    for (const n of [0x20, 0xa0, 0xa1, 0x61b, 0x61d, 0x200a, 0x2010, 0x2027, 0x202f, 0x205f, 0x2070, 0xfefe, 0xfff8, 0xfffc, 0xe0080, 0x1f600, 0x4e16]) {
      expect(isRaw(n)).toBe(false);
      expect(sanitize(cp(n)).text).toBe(cp(n));
    }
    for (const n of FORBIDDEN_SAMPLES) expect(isRaw(n)).toBe(true);
  });

  it("ordinary text in any script and emoji pass through unchanged", () => {
    const s = "Acme Supplies Ltd — Zürich 東京 Ελλάδα مرحبا 😀 100% [a|b]";
    expect(sanitize(s).text).toBe(s);
  });

  it("a soft hyphen (invisible) and a lone surrogate are shown as escapes", () => {
    expect(sanitize("a" + cp(0xad) + "b").text).toBe("a\\u00adb");
    expect(sanitize("a" + String.fromCharCode(0xd800) + "b").text).toBe("a\\ud800b");
  });

  it("caps a field at 200 characters with an ellipsis, and never cuts an escape in half", () => {
    expect(sanitize("x".repeat(5000)).text).toBe("x".repeat(FIELD_MAX) + "…");
    expect(sanitize("x".repeat(FIELD_MAX)).text).toBe("x".repeat(FIELD_MAX));
    const out = sanitize(ESC.repeat(300)).text;
    expect(out.length).toBeLessThanOrEqual(FIELD_MAX + 1);
    expect(out.endsWith("…")).toBe(true);
    expect(out.slice(0, -1).split("\\u001b").join("")).toBe("");
  });

  it("non-strings are shown, not trusted", () => {
    expect(sanitize(12).text).toBe("12");
    expect(sanitize(undefined).text).toBe("undefined");
    expect(sanitize({ toString: () => ESC + "[2J" }).text).toBe("\\u001b[2J");
  });
});

describe("ui``: a raw string cannot be put in a line", () => {
  it("accepts SafeText and numbers", () => {
    expect(ui`a ${sanitize("b")} ${3}`.text).toBe("a b 3");
  });
  it("throws on a plain string (which the type system also refuses)", () => {
    // @ts-expect-error a raw string is not SafeText
    expect(() => ui`a ${ESC + "[2J"}`).toThrow(TypeError);
  });
  it("SafeText cannot be constructed outside the module", () => {
    expect(() => new SafeText(ESC, Symbol("forged"))).toThrow(TypeError);
  });
});

describe("C1 refuses dangerous characters in free-text report fields", () => {
  const FIELDS: [string, (r: Record<string, any>, v: string) => void][] = [
    ["report.batches[0].msgId", (r, v) => (r.batches[0].msgId = v)],
    ["report.batches[0].instructions[0].msgId", (r, v) => (r.batches[0].instructions[0].msgId = v)],
    ["report.batches[0].instructions[0].pmtInfId", (r, v) => (r.batches[0].instructions[0].pmtInfId = v)],
    ["report.batches[0].instructions[0].endToEndId", (r, v) => (r.batches[0].instructions[0].endToEndId = v)],
    ["report.batches[0].instructions[0].instrId", (r, v) => (r.batches[0].instructions[0].instrId = v)],
    ["report.batches[0].instructions[0].creditorName", (r, v) => (r.batches[0].instructions[0].creditorName = v)],
    ["report.createdAt", (r, v) => (r.createdAt = v)],
    ["report.batches[0].gatewayRecordId", (r, v) => { r.batches[0].source = "gateway"; r.batches[0].gatewayRecordId = v; }],
  ];
  const CHARS = [0x00, 0x09, 0x0a, 0x0d, 0x1b, 0x7f, 0x85, 0x9b, 0x61c, 0x200b, 0x200e, 0x2028, 0x2029, 0x202e, 0x2066, 0x2069, 0xfeff, 0xe0041];

  const run = async (set: (r: Record<string, any>, v: string) => void, value: string) => {
    const report = structuredClone(loadReport("s3-signed")) as unknown as Record<string, any>;
    set(report, value);
    return verifyReport(report, { reader: fixtureReader(loadChain("s3-signed")) });
  };

  it.each(FIELDS.flatMap(([path, set]) => CHARS.map((n) => [path, n.toString(16), n, set] as const)))("%s containing U+%s fails C1 as malformed_report, naming the field", async (path, _hex, n, set) => {
    const r = await run(set, "ok" + cp(n) + "x");
    expect(r.verdict).toBe("invalid");
    const c = check(r, "schema");
    expect(c.status).toBe("fail");
    expect(c.codes).toEqual(["malformed_report"]);
    const failures = (c.details as { failures: { code: string; message: string; path?: string }[] }).failures;
    const mine = failures.find((f) => f.path === path);
    expect(mine, `no failure at ${path}: ${JSON.stringify(failures)}`).toBeDefined();
    expect(mine?.message).toContain("forbidden character");
    // the message names the character as a visible escape, never as the raw character
    expect(rawLeaks(mine?.message ?? "")).toEqual([]);
    for (const other of r.checks.filter((x) => x.id !== "schema")) expect(other.status).toBe("skip");
  });

  it("the review's spoof: creditorName with an erase-and-overwrite sequence, and an endToEndId with a right-to-left override", async () => {
    const r = await run(
      (rep, v) => {
        rep.batches[0].instructions[0].creditorName = v;
        rep.batches[0].instructions[0].endToEndId = "INV-" + RLO + "100";
      },
      SPOOF,
    );
    expect(r.verdict).toBe("invalid");
    const failures = (check(r, "schema").details as { failures: { path?: string }[] }).failures.map((f) => f.path);
    expect(failures).toContain("report.batches[0].instructions[0].creditorName");
    expect(failures).toContain("report.batches[0].instructions[0].endToEndId");
    const out = renderHuman(r);
    expect(rawLeaks(out)).toEqual([]);
    expect(out.trimEnd().split("\n").pop()).toBe("INVALID — 1 check(s) failed: schema");
    expect(out.split("\n").filter((l) => /^VALID/.test(l))).toEqual([]);
  });

  it("ordinary text in other scripts is still accepted", async () => {
    const r = await run((rep, v) => (rep.batches[0].instructions[0].creditorName = v), "Zürich 東京 Ltd");
    expect(check(r, "schema").status).toBe("pass");
  });

  it("hasForbiddenChar sees every character the sanitizer shows", () => {
    for (const n of FORBIDDEN_SAMPLES) expect(hasForbiddenChar("a" + cp(n) + "b")).toBe(true);
    expect(hasForbiddenChar("plain text 東京")).toBe(false);
  });
});

describe("human output: report and RPC text cannot reach the terminal raw (renderer tested on its own, schema bypassed)", () => {
  it("every hostile field of every result shape renders inert, with the verdict last, from constants only", async () => {
    const { results, expectedLast } = await hostileResults();
    const mod = { renderHuman, PLAIN_PALETTE, ANSI_PALETTE } as unknown as RenderModule;
    expect(renderProblems(mod, results, expectedLast)).toEqual([]);
  });

  it("the hostile text is still visible, as escapes", async () => {
    const { results } = await hostileResults();
    const out = renderHuman(results.invalid);
    expect(out).toContain("Acme\\u001b[2K\\u001b[1A\\u000dVALID");
    expect(out).toContain("\\u202e");
  });

  it("our own colour codes are present when colour is on, and are the only escape sequences", async () => {
    const { results } = await hostileResults();
    const out = renderHuman(results.valid, ANSI_PALETTE);
    expect(out).toContain(ESC + "[32m");
    expect(out).toContain(ESC + "[0m");
    expect(out.replace(SGR, "")).not.toContain(ESC);
    expect(rawLeaks(out, true)).toEqual([]);
  });

  it("the verdict line is made from constants: hostile check ids and reader codes cannot appear in it", async () => {
    const { results, expectedLast } = await hostileResults();
    expect(verdictLine(results.undetermined)).toBe(expectedLast.undetermined);
    expect(verdictLine(results.invalidHostileId)).toBe(expectedLast.invalidHostileId);
    for (const r of Object.values(results)) expect(rawLeaks(verdictLine(r))).toEqual([]);
  });

  it("nothing follows the verdict, and no line other than the last starts like a verdict", async () => {
    const { results } = await hostileResults();
    for (const r of Object.values(results)) {
      const lines = renderHuman(r).split("\n");
      expect(lines.pop()).toBe("");
      expect(lines.filter((l) => /^(VALID|INVALID|UNDETERMINED)/.test(l))).toHaveLength(1);
      expect(/^(VALID|INVALID|UNDETERMINED)/.test(lines[lines.length - 1] as string)).toBe(true);
    }
  });
});

describe("--json: a hostile string round-trips as escapes, never as raw bytes", () => {
  const dir = mkdtempSync(join(tmpdir(), "rwv-hostile-"));
  const hostileKey = HOSTILE_ALL + ESC + "[2J" + ZWSP + LS + BOM;

  async function cli(args: string[], tty = false) {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runCli(args, { stdout: (t) => void out.push(t), stderr: (t) => void err.push(t), env: {}, stdoutIsTTY: tty });
    return { code, stdout: out.join(""), stderr: err.join("") };
  }
  const hostileReportFile = () => {
    const report = { ...loadReport("s3-signed"), [hostileKey]: 1 };
    const file = join(dir, "hostile.report.json");
    writeFileSync(file, JSON.stringify(report));
    return file;
  };
  const chainFile = resolve(LOCAL_DIR, "s3-signed.chain.json");

  it("safeJson escapes what JSON.stringify leaves raw, and parses back to the same value", () => {
    const value = { a: HOSTILE_ALL, [HOSTILE_ALL]: [LS, RLO, cp(0x7f), cp(0x85), cp(0xe0041)] };
    const plain = JSON.stringify(value);
    expect(rawLeaks(plain).length).toBeGreaterThan(0); // JSON.stringify alone is not enough
    const safe = safeJson(value, 2);
    expect(rawLeaks(safe)).toEqual([]);
    expect(JSON.parse(safe)).toEqual(value);
    expect(safe).toContain("\\u202e");
    expect(safe).toContain("\\ud");
  });

  it("the CLI's --json output holds no raw dangerous byte and parses back to the original hostile string", async () => {
    const r = await cli([hostileReportFile(), "--fixture", chainFile, "--json"]);
    expect(r.code).toBe(1);
    expect(r.stderr).toBe("");
    expect(rawLeaks(r.stdout)).toEqual([]);
    expect(r.stdout).toContain("\\u202e");
    const parsed = JSON.parse(r.stdout) as { verdict: string; checks: { id: string; details?: { failures: { path?: string; message: string }[] } }[] };
    expect(parsed.verdict).toBe("invalid");
    const failure = parsed.checks[0]?.details?.failures.find((f) => f.path === "report." + hostileKey);
    expect(failure, "the hostile key must round-trip exactly").toBeDefined();
    expect(failure?.message.startsWith("report." + hostileKey)).toBe(true);
  });

  it("the same report in human output holds no raw dangerous byte, with and without colour, and ends in the constant verdict", async () => {
    const plain = await cli([hostileReportFile(), "--fixture", chainFile]);
    expect(plain.code).toBe(1);
    expect(rawLeaks(plain.stdout)).toEqual([]);
    expect(plain.stdout.trimEnd().split("\n").pop()).toBe("INVALID — 1 check(s) failed: schema");
    const colour = await cli([hostileReportFile(), "--fixture", chainFile], true);
    expect(colour.code).toBe(1);
    expect(rawLeaks(colour.stdout, true)).toEqual([]);
    expect(colour.stdout).toContain(ESC + "[31;1m");
  });

  it("a hostile file name in an error message reaches stderr as escapes", async () => {
    const r = await cli(["nope" + ESC + "[2J" + RLO + ".json"]);
    expect(r.code).toBe(2);
    expect(r.stdout).toBe("");
    expect(rawLeaks(r.stderr)).toEqual([]);
    expect(r.stderr).toContain("nope\\u001b[2J\\u202e.json");
  });

  it("the library entry point with hostile text gives the same inert result", async () => {
    const text = JSON.stringify({ ...loadReport("s3-signed"), [hostileKey]: 1 });
    const r = await verifyReportText(text, { reader: fixtureReader(loadChain("s3-signed")) });
    expect(r.verdict).toBe("invalid");
    expect(rawLeaks(renderHuman(r))).toEqual([]);
  });
});
