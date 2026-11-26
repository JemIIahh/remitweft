/**
 * Command injection through PRINTED shell commands.
 *
 * RemitWeft prints `cast ...`, `remitweft ...` and `pnpm verify ...` lines for an operator to paste. Ids, names and paths
 * can come from an imported pain.001 file or the command line, and may legitimately contain `;` `$` backticks quotes
 * `&` `|` and spaces. These tests take EVERY printed command line, run it through a real `sh -c` with `remitweft`,
 * `cast` and `pnpm` replaced by a stub that only records its argv, and check that
 *   (a) exactly one command ran, (b) nothing else happened (no file created), (c) each untrusted value arrived as ONE literal
 *   argument, or, for free-text invoice ids, did not reach any command at all (hints use the 32-byte invoice key).
 * A mutation check proves the harness fails when the quoting is removed or weakened.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { syntheticFixture, syntheticTx } from "@remitweft/chain";
import { fromReport, getInstructions, type EventView, type InvoiceView } from "@remitweft/core";
import { displacedNotes } from "../src/commands/status.js";
import { castCall, castSendCall, castSendRaw, castSignTypedData } from "../src/castcmd.js";
import { clean, cleanOutput, hex, hexData, pathArg, rpcArg, shq, uint } from "../src/shell.js";
import { PAYER, SUPPLIER, TEST_VERIFIER, makeEnv, painXml, txh, usdc, type Env } from "./helpers.js";

// ---------------------------------------------------------------- the harness

const ROOT = mkdtempSync(join(tmpdir(), "remitweft-inject-"));
const STUBS = join(ROOT, "stubs");
const WORK = join(ROOT, "work"); // the shell's cwd: must stay empty
const LOG = join(ROOT, "argv.log");
const PWNED_ABSOLUTE = "/tmp/pwned"; // the file the literal attack string tries to create

beforeAll(() => {
  mkdirSync(STUBS);
  mkdirSync(WORK);
  const stub = `#!${process.execPath}\nrequire("node:fs").appendFileSync(process.env.STUB_LOG, JSON.stringify([require("node:path").basename(process.argv[1]), ...process.argv.slice(2)]) + "\\n");\n`;
  for (const name of ["remitweft", "cast", "pnpm"]) {
    writeFileSync(join(STUBS, name), stub);
    chmodSync(join(STUBS, name), 0o755);
  }
  rmSync(PWNED_ABSOLUTE, { force: true });
});
afterAll(() => {
  rmSync(ROOT, { recursive: true, force: true });
  rmSync(PWNED_ABSOLUTE, { force: true });
});

interface Outcome {
  line: string;
  /** every argv the stubs recorded: [program, ...args] */
  ran: string[][];
  /** files that appeared in the shell's cwd */
  created: string[];
  pwned: boolean;
  status: number | null;
}

/** Runs one printed line the way an operator pastes it: a real `sh -c`, with the three programs stubbed. */
function runLine(line: string): Outcome {
  writeFileSync(LOG, "");
  const r = spawnSync("sh", ["-c", line], { cwd: WORK, env: { PATH: `${STUBS}:/usr/bin:/bin`, STUB_LOG: LOG }, encoding: "utf8" });
  const ran = readFileSync(LOG, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as string[]);
  const created = readdirSync(WORK);
  const pwned = existsSync(PWNED_ABSOLUTE);
  for (const f of created) rmSync(join(WORK, f), { recursive: true, force: true });
  rmSync(PWNED_ABSOLUTE, { force: true });
  return { line, ran, created, pwned, status: r.status };
}

/** The placeholders our hints show for the operator to fill in: replaced before running, as the operator would. */
const PLACEHOLDERS: Array<[string, string]> = [
  ["<the 0x… printed above>", "0x" + "ab".repeat(65)],
  ["<keystore>", "my-keystore"],
  ["<txHash>:<logIndex>", `${txh("plain")}:0`],
  ["<txHash>", txh("plain")],
  ["<invoiceKey>", "0x" + "cd".repeat(32)],
  ["<QUSDC>", "5.00"],
];
const fill = (s: string): string => PLACEHOLDERS.reduce((acc, [k, v]) => acc.split(k).join(v), s);

/** Every line of output that is meant to be pasted into a shell: a line that starts with a program, "Then: ...", or a `backticked` command. */
export function printedCommands(text: string): string[] {
  const found: string[] = [];
  const isCmd = (s: string) => /^(cast|remitweft|pnpm) /.test(s);
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (isCmd(line)) found.push(line);
    const then = /^Then(?: verify)?: (.*)$/.exec(line);
    if (then && isCmd(then[1] as string)) found.push(then[1] as string);
    for (const m of line.matchAll(/`([^`]*)`/g)) if (isCmd(m[1] as string)) found.push(m[1] as string);
  }
  return [...new Set(found)].map(fill);
}

const KEY_RE = /^0x[0-9a-f]{64}$/;

// ---------------------------------------------------------------- the quoter itself

const HOSTILE_STRINGS = [
  "INV-1'; touch /tmp/pwned; echo '",
  "$(touch x)",
  "`touch y`",
  "--evil",
  "-",
  "a b",
  "a\tb",
  "it's",
  "''",
  "'",
  '"; touch dq; "',
  "a&b|c;d",
  "$HOME ${IFS} $((1+1))",
  "back\\slash",
  "*",
  "~root",
  "!history",
  "a#b",
  "é ünï ✓",
  "",
];

/** Runs `stub <quoted>` for every hostile string with the given quoter; returns what went wrong. */
function quoterProblems(quote: (s: string) => string): string[] {
  const problems: string[] = [];
  for (const v of HOSTILE_STRINGS) {
    let q: string;
    try {
      q = quote(v);
    } catch {
      continue; // refusing to print is safe
    }
    const o = runLine(`remitweft ${q}`);
    if (o.ran.length !== 1) problems.push(`${JSON.stringify(v)}: ${o.ran.length} commands ran`);
    else if (o.ran[0]?.length !== 2 || o.ran[0][1] !== v) problems.push(`${JSON.stringify(v)}: argv was ${JSON.stringify(o.ran[0])}`);
    if (o.created.length > 0 || o.pwned) problems.push(`${JSON.stringify(v)}: created ${JSON.stringify(o.created)}${o.pwned ? " and /tmp/pwned" : ""}`);
  }
  return problems;
}

describe("shq: POSIX single-quote escaping", () => {
  it("every hostile string reaches the program as exactly one literal argument, and nothing else runs", () => {
    expect(quoterProblems(shq)).toEqual([]);
  });

  it("wraps in single quotes, rewrites an embedded ' as '\\'' and writes the empty string as ''", () => {
    expect(shq("")).toBe("''");
    expect(shq("a b")).toBe("'a b'");
    expect(shq("it's")).toBe("'it'\\''s'");
    expect(shq("INV-1'; touch /tmp/pwned; echo '")).toBe("'INV-1'\\''; touch /tmp/pwned; echo '\\'''");
    expect(shq("$(touch x)")).toBe("'$(touch x)'");
    expect(shq("plain/path-1.json")).toBe("plain/path-1.json");
  });

  it("refuses a control character (a printed command is one line) instead of printing it", () => {
    for (const bad of ["a\nb", "a\rb", "a\u0000b", "a\u001b[2Jb", "a\u202eb", "a\u2028b"]) expect(() => shq(bad)).toThrow(/control or invisible/);
  });

  it("pathArg: a leading dash cannot be read as an option; rpcArg: only an http(s) URL", () => {
    expect(pathArg("--evil.json")).toBe("./--evil.json");
    expect(pathArg("-x")).toBe("./-x");
    expect(pathArg("a b.json")).toBe("'a b.json'");
    expect(() => pathArg("")).toThrow();
    expect(rpcArg("https://rpc.example/path")).toBe("https://rpc.example/path");
    expect(rpcArg("http://h/$(touch${IFS}x)")).toBe("'http://h/$(touch${IFS}x)'");
    expect(rpcArg("http://h/?a='b'")).toBe(String.raw`'http://h/?a='\''b'\'''`);
    for (const bad of ["--evil", "-n", "ftp://x", "http://a b", "", "javascript:1", "http://x\n"]) expect(() => rpcArg(bad)).toThrow();
  });

  it("the shape checks accept only the exact shape: hex, calldata, integers", () => {
    expect(hex("0x" + "a".repeat(64), 32)).toBe("0x" + "a".repeat(64));
    expect(() => hex("0x" + "a".repeat(63), 32)).toThrow(/internal error/);
    expect(() => hex("0x" + "g".repeat(64), 32)).toThrow();
    expect(() => hex("0x" + "a".repeat(64) + "; ls", 32)).toThrow();
    expect(() => hexData("0x1")).toThrow();
    expect(() => hexData("0xab; rm")).toThrow();
    expect(uint(7)).toBe("7");
    expect(() => uint("1; ls")).toThrow();
    expect(() => uint("-1")).toThrow();
  });

  it("clean() shows control, bidi and zero-width characters and backticks as escapes", () => {
    expect(clean("a\nb")).toBe("a\\u000ab");
    expect(clean("\u001b[31mred")).toBe("\\u001b[31mred");
    expect(clean("x\u202ey")).toBe("x\\u202ey");
    expect(clean("`touch y`")).toBe("\\u0060touch y\\u0060");
    expect(cleanOutput("ok\nline\u001b[2J\n")).toBe("ok\nline\\u001b[2J\n");
  });

  describe("mutation check: the harness catches weakened quoting", () => {
    const mutants: Record<string, (s: string) => string> = {
      "no quoting at all": (s) => s,
      "single quotes but an embedded ' is not rewritten": (s) => `'${s}'`,
      "double quotes without escaping $ and backticks": (s) => `"${s.replace(/(["\\])/g, "\\$1")}"`,
      "only spaces are escaped": (s) => s.replace(/ /g, "\\ "),
      "empty string left empty": (s) => (s === "" ? "" : shq(s)),
    };
    for (const [name, quote] of Object.entries(mutants)) {
      it(`fails for: ${name}`, () => {
        expect(quoterProblems(quote).length).toBeGreaterThan(0);
      });
    }
  });
});

// ---------------------------------------------------------------- the cast builders

describe("castcmd: every untrusted piece is quoted or shape-checked at the print site", () => {
  const env = { rpcUrl: "http://127.0.0.1:8545/?k='v';$(touch${IFS}x)", from: PAYER, signer: "--account my-keystore", legacy: false };
  const addr = "0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5";

  it("a hostile RPC URL and file path arrive as single arguments", () => {
    const send = runLine(castSendCall(addr as `0x${string}`, "anchor(bytes32,bytes32,uint64)", ["0x" + "11".repeat(32), "0x" + "22".repeat(32), "7"], env));
    expect(send.ran).toHaveLength(1);
    expect(send.ran[0]).toContain("http://127.0.0.1:8545/?k='v';$(touch${IFS}x)");
    expect(send.created).toEqual([]);

    // the typed data is passed inline: whatever text it holds is one single-quoted argument
    const nasty = `{"x":"rep'; touch w; echo '","y":"$(touch z)","z":"--evil"}`;
    const sign = runLine(castSignTypedData(nasty, "--account my-keystore"));
    expect(sign.ran).toHaveLength(1);
    expect(sign.ran[0]).toContain(nasty);
    expect(sign.created).toEqual([]);

    const call = runLine(castCall(addr as `0x${string}`, "ledgerOfPayer(address)(bytes32)", [PAYER], env.rpcUrl));
    expect(call.ran).toHaveLength(1);
    expect(call.created).toEqual([]);
  });

  it("refuses anything that is not the exact shape of an address, hash, integer or calldata", () => {
    const e = { rpcUrl: "http://127.0.0.1:8545", from: PAYER, signer: "--account k", legacy: false };
    expect(() => castSendRaw(addr as `0x${string}`, "0xa9059cbb; touch x", e)).toThrow(/internal error/);
    expect(() => castSendRaw("0x1234; ls" as `0x${string}`, "0xa9059cbb", e)).toThrow(/internal error/);
    expect(() => castSendCall(addr as `0x${string}`, "anchor(bytes32); touch x", [], e)).toThrow(/internal error/);
    expect(() => castSendCall(addr as `0x${string}`, "anchor(bytes32)", ["$(touch x)"], e)).toThrow(/internal error/);
    expect(() => castSendRaw(addr as `0x${string}`, "0xa9059cbb", { ...e, rpcUrl: "--evil" })).toThrow(/not an http/);
  });
});

// ---------------------------------------------------------------- the whole CLI, driven with hostile text

const UETR_A = "3f1b6a52-8c0e-4d7a-9b21-5e4c7d0a1f10";
const UETR_B = "9d2e4c71-1a6b-4f38-8e05-7b3a2c9d4e21";
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

const HOSTILE_IDS: Array<[string, string]> = [
  ["quote breakout", "INV-1'; touch /tmp/pwned; echo '"],
  ["command substitution", "$(touch x)"],
  ["backticks", "INV-`touch y`"],
  ["leading dashes", "--evil"],
  ["ampersand, pipe, space", "A&B | tee z; ls"],
];

const fixture = () =>
  syntheticFixture({ headBlock: 1000, transactions: [syntheticTx({ txHash: txh("plain"), from: PAYER, to: SUPPLIER, value: usdc(5), blockNumber: 100 })] });

async function ledgerWith(id: string, hand?: (ws: string) => string, mainnet = false): Promise<{ env: Env; key: string }> {
  const env = makeEnv({ fixture: fixture() });
  await env.init(mainnet ? ["--mode", "mainnet"] : []); // a rehearsal workspace only ever talks to a loopback node, so a hostile non-loopback RPC needs a mainnet one
  env.write("a.xml", painXml({ msgId: "MSG-1", items: [{ e2e: esc(id), amount: "5.00", uetr: UETR_A }, { e2e: "INV-B", amount: "5.00", uetr: UETR_B }] }));
  const imp = await env.run(["import", "a.xml", "--source", "sample"]);
  expect(imp.code, imp.err).toBe(0);
  const ev = await env.run(["event", "add", txh("plain")]);
  expect(ev.code, ev.err).toBe(0);
  if (hand) env.write("remitweft.ledger.json", hand(env.read("remitweft.ledger.json")));
  const state = fromReport(JSON.parse(env.read("remitweft.ledger.json")).report);
  const key = (getInstructions(state).find((i) => i.endToEndId.length > 0 && i.endToEndId !== "INV-B") as { invoiceKey: string }).invoiceKey;
  expect(key).toMatch(KEY_RE);
  return { env, key };
}

interface Collected {
  /** every command line printed by any command, with the command that printed it */
  lines: Array<{ via: string; text: string }>;
  /** raw outputs, for text assertions */
  raw: string;
}

async function drive(env: Env, steps: string[][]): Promise<Collected> {
  const lines: Collected["lines"] = [];
  let raw = "";
  for (const args of steps) {
    const r = await env.run(args);
    raw += r.out + r.err;
    for (const t of printedCommands(r.out + "\n" + r.err)) lines.push({ via: args.join(" "), text: t });
  }
  return { lines, raw };
}

const TX = `${txh("plain")}:0`;

describe("a hostile id from an imported file never reaches a printed command", () => {
  for (const [name, id] of HOSTILE_IDS) {
    it(`${name}: ${JSON.stringify(id)}`, async () => {
      const { env, key } = await ledgerWith(id);
      // the same ids again with another amount: an instruction conflict, whose message names the id
      env.write("b.xml", painXml({ msgId: "MSG-1", items: [{ e2e: esc(id), amount: "7.00", uetr: UETR_A }, { e2e: "INV-B", amount: "5.00", uetr: UETR_B }] }));
      const steps: string[][] = [
        ["status"],
        ["pay", "--invoice-key", key],
        ["pay", "--", id], // typed by the person; what it PRINTS is what matters
        ["allocate", "request", "--invoice-key", key, "--event", TX, "--amount", "5.00", "--out", "req.json"],
        ["allocate", "request", "--invoice-key", key, "--event", TX, "--amount", "9.00", "--out", "req9.json"], // refused: its message names the invoice
        ["allocate", "remove", "--invoice-key", key, "--event", TX],
        ["payer", "bind"],
        ["payer", "status"],
        ["report", "build", "--seq", "1", "--out", "r.json"],
        ["import", "b.xml", "--source", "sample"],
      ];
      const c = await drive(env, steps);

      // we really did collect the commands an operator would paste, one of each kind
      const have = (re: RegExp) => expect(c.lines.some((l) => re.test(l.text)), `no printed line matches ${re}`).toBe(true);
      have(/^cast send 0x3F43\S+ 0xa9059cbb/); // pay
      have(/^cast wallet sign --data '\{.*\}' --account /); // allocate request: the typed data is inline
      have(/^remitweft allocate add --request /);
      have(/^cast send \S+ "bindPayer\(bytes32\)" 0x[0-9a-f]{64} /); // payer bind
      have(/^cast call \S+ "ledgerOfPayer\(address\)\(bytes32\)" /);
      have(/^cast send \S+ "anchor\(bytes32,bytes32,uint64\)" /); // report build
      have(/^cast call \S+ "anchorOf\(bytes32,uint64\)\(bytes32\)" /);
      have(/^pnpm verify /);
      for (const { via, text } of c.lines) {
        const o = runLine(text);
        const where = `printed by \`remitweft ${via}\`: ${text}`;
        expect(o.ran, where).toHaveLength(1); // (a) exactly one command
        expect(o.created, where).toEqual([]); // (b) no side effect
        expect(o.pwned, where).toBe(false);
        // (c) the free-text id never reached an argument; only hex, addresses and our own words did
        for (const a of o.ran[0] as string[]) {
          expect(a.includes(id) || a.includes("touch") || a.includes("evil") || a.includes("tee z"), `${where} -> argv ${JSON.stringify(o.ran[0])}`).toBe(false);
        }
      }

      // the hint that names an invoice carries its key
      const withKey = c.lines.filter((l) => /allocate (request|remove)/.test(l.text) && l.text.includes("--invoice-key"));
      for (const l of withKey) expect(runLine(l.text).ran[0]).toContain(key);

      // the human id is only DISPLAY text: it never shows with a raw backtick (so it cannot open or close a `command` span), and no output has a control character
      expect(c.raw).not.toContain("`touch y`");
      expect(c.raw).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/);
    });
  }

  it("a newline in the id (a hand-edited workspace) cannot split a printed command or fake a line", async () => {
    const { env, key } = await ledgerWith("INV-A", (ws) => ws.replace(/INV-A/g, "INV-A\\ntouch nl;echo PWNED"));
    const c = await drive(env, [["status", "--offline"], ["pay", "--invoice-key", key], ["allocate", "request", "--invoice-key", key, "--event", TX, "--amount", "5.00", "--out", "req.json"], ["report", "build", "--seq", "1", "--allow-unbound", "--out", "r.json"]]);
    // whatever the workspace loader says, no output line starts with the injected text and no raw control character is printed
    for (const line of c.raw.split("\n")) {
      expect(line.startsWith("touch nl")).toBe(false);
      expect(line.startsWith("PWNED")).toBe(false);
    }
    expect(c.raw).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/);
    for (const { via, text } of c.lines) {
      const o = runLine(text);
      expect(o.ran, `${via}: ${text}`).toHaveLength(1);
      expect(o.created, `${via}: ${text}`).toEqual([]);
      for (const a of o.ran[0] as string[]) expect(a, `${via}: ${text}`).not.toMatch(/touch nl|PWNED/);
    }
  });
});

describe("paths and RPC URLs the operator types are quoted into one literal argument", () => {
  const OUTS = ["rep'; touch pwned-1; echo '.json", "rep $(touch pwned-2).json", "rep`touch pwned-3`.json", "--rep.json", "my reports/a&b|c;d.json", "it's.json"];
  const RPCS = ["http://127.0.0.1:8545/?a='b';touch+pwned-4", "http://127.0.0.1:8545/$(touch${IFS}pwned-5)", "https://rpc.example/path?x=`touch${IFS}pwned-6`&y=1"];

  const outFlag = (o: string): string[] => (o.startsWith("-") ? [`--out=${o}`] : ["--out", o]); // a dash-leading value needs the = form
  const literal = (o: string): string => (o.startsWith("-") ? `./${o}` : o); // what the printed command must pass: ./-prefixed, so no program reads it as an option
  for (const out of OUTS) {
    it(`--out ${JSON.stringify(out)}`, async () => {
      const { env, key } = await ledgerWith("INV-A");
      const reportOut = `${out}.rpt`;
      const c = await drive(env, [
        ["allocate", "request", "--invoice-key", key, "--event", TX, ...outFlag(out), "--amount", "5.00"],
        ["report", "build", "--seq", "1", ...outFlag(reportOut)],
      ]);
      const sign = c.lines.filter((l) => l.text.startsWith("cast wallet sign --data "));
      const add = c.lines.filter((l) => l.text.includes("allocate add --request"));
      const verify = c.lines.filter((l) => l.text.startsWith("pnpm verify"));
      expect([sign.length, add.length, verify.length], JSON.stringify(c.lines)).toEqual([1, 1, 1]);
      // the typed data is inline now: the path appears only in the `allocate add` command and the verify command
      for (const { via, text } of sign) {
        const o = runLine(text);
        expect(o.ran, `${via}: ${text}`).toHaveLength(1);
        expect(o.created, `${via}: ${text}`).toEqual([]);
        expect((o.ran[0] as string[]).some((a) => a.includes(out) && !a.startsWith("{")), `${via}: ${text}`).toBe(false); // the hostile path is not in the sign command at all
      }
      for (const [group, wanted] of [[add, out], [verify, reportOut]] as const) {
        for (const { via, text } of group) {
          const o = runLine(text);
          expect(o.ran, `${via}: ${text}`).toHaveLength(1); // (a)
          expect(o.created, `${via}: ${text}`).toEqual([]); // (b)
          expect(o.ran[0], `${via}: ${text}`).toContain(literal(wanted)); // (c) ONE literal argument
        }
      }
      // and every other printed line is still clean
      for (const { via, text } of c.lines) {
        const o = runLine(text);
        expect(o.ran, `${via}: ${text}`).toHaveLength(1);
        expect(o.created).toEqual([]);
        expect(o.pwned).toBe(false);
      }
    });
  }

  for (const rpc of RPCS) {
    it(`--rpc ${JSON.stringify(rpc)}`, async () => {
      const { env } = await ledgerWith("INV-A", undefined, true);
      const c = await drive(env, [["payer", "bind", "--rpc", rpc], ["pay", "INV-B", "--rpc", rpc], ["report", "build", "--seq", "1", "--rpc", rpc, "--allow-unbound", "--out", "r.json"]]);
      const rpcLines = c.lines.filter((l) => l.text.startsWith("cast "));
      expect(rpcLines.length).toBeGreaterThanOrEqual(3);
      for (const { via, text } of rpcLines) {
        const o = runLine(text);
        expect(o.ran, `${via}: ${text}`).toHaveLength(1);
        expect(o.created, `${via}: ${text}`).toEqual([]);
        expect(o.ran[0], `${via}: ${text}`).toContain(rpc);
      }
    });
  }

  it("an --rpc that is not an http(s) URL is refused, and nothing is printed or written", async () => {
    const { env, key } = await ledgerWith("INV-A", undefined, true);
    for (const bad of ["--evil", "ftp://x", "$(touch x)", "http://has space"]) {
      const r = await env.run(["pay", "--invoice-key", key, `--rpc=${bad}`]);
      expect(r.code).not.toBe(0);
      expect(printedCommands(r.out)).toEqual([]);
    }
    const w = await env.run(["report", "build", "--seq", "1", "--rpc=--evil", "--allow-unbound", "--out", "never.json"]);
    expect(w.code).not.toBe(0);
    expect(existsSync(env.path("never.json"))).toBe(false);
  });
});

describe("the displaced-signature hint (status) is a clean command even for a hostile label", () => {
  const A = "0x" + "aa".repeat(32);
  const P = "0x" + "bb".repeat(32);
  const ev = { eventKey: "k1", txHash: txh("ref1"), logIndex: 0, referencedInvoice: P } as unknown as EventView;
  const inv = { invoiceKey: A, allocations: [{ kind: "treasury-decision", label: "SIGNER", invoiceKey: A, eventKey: "k1", amount: "2500000", conflict: "reference_displaced" }] } as unknown as InvoiceView;

  for (const [name, id] of [...HOSTILE_IDS, ["newline", "INV-A\ntouch nl"] as [string, string]]) {
    it(name, () => {
      const labels = (k: string) => clean(k === A ? id : k === P ? "INV-P" : k);
      const notes = displacedNotes(inv, [ev], labels);
      expect(notes).toHaveLength(1);
      const cmds = printedCommands(notes[0] as string);
      expect(cmds).toHaveLength(1);
      const o = runLine(cmds[0] as string);
      expect(o.ran).toHaveLength(1);
      expect(o.created).toEqual([]);
      expect(o.pwned).toBe(false);
      expect(o.ran[0]).toEqual(["remitweft", "allocate", "remove", "--invoice-key", A, "--event", `${txh("ref1")}:0`]);
      expect(notes[0]).not.toMatch(/[\u0000-\u0008\u000a-\u001f\u007f-\u009f]/);
    });
  }
});

describe("the CLI's own source: no printed command interpolates free text", () => {
  it("the old double-quote escaper is gone and castcmd only builds commands through shell.ts", () => {
    const castcmd = readFileSync(join(__dirname, "../src/castcmd.ts"), "utf8");
    expect(castcmd).not.toMatch(/export function word\b/);
    expect(castcmd).toMatch(/from "\.\/shell\.js"/);
    expect(TEST_VERIFIER).toMatch(/^0x/);
  });

  it("last line of defence: whatever reaches the terminal has control and bidi characters shown as escapes", async () => {
    const env = makeEnv();
    await env.init();
    env.write("x.xml", "<x/>");
    const r = await env.run(["import", "x.xml", "--source", "\u001b[2Jfake\u202e"]);
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("\\u001b[2Jfake\\u202e");
    expect(r.err).not.toMatch(/[\u001b\u202e]/);
    const u = await env.run(["\u001b]0;pwn\u0007"]);
    expect(u.err).not.toMatch(/[\u001b\u0007]/);
  });
});
