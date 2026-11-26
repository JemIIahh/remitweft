/**
 * Strict JSON reading for untrusted report files. Isomorphic (no Node APIs).
 *
 * `JSON.parse` silently keeps the LAST of two equal keys, so a file can show one value to a human reading it, or to a
 * first-wins reader, and hand another to the program that hashes it. This parser is a small RFC 8259 reader of our own
 * (it is not built on JSON.parse), and it refuses, with the path of each problem:
 *
 *  - a key that appears twice in one object, at any depth;
 *  - the keys `__proto__` and `constructor` (they are never copied into an object, so nothing can be polluted);
 *  - a number that is not finite (`1e999`), is `-0`, or is an integer that does not survive a round trip through a
 *    double (JSON.parse would read a different value than an exact reader);
 *
 * and it throws `ReportJsonError` for anything JSON.parse itself would reject: a trailing comma, a single quote, a
 * raw control character in a string, a bad escape, a leading zero, a comment, trailing text, nesting deeper than 64.
 * It accepts nothing JSON.parse would reject, with one exception: a single leading byte-order mark is ignored.
 */
import { escapeCodePoint } from "./sanitize.js";

export class ReportJsonError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReportJsonError";
  }
}

export interface StrictIssue {
  path: string;
  message: string;
}

const MAX_DEPTH = 64;
const MAX_ISSUES = 60;
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor"]);
const NUMBER = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?/;

/**
 * Parse JSON text strictly. Returns the value (last duplicate wins, forbidden keys left out) together with every
 * issue found; a caller must treat any issue as "this document is not acceptable". Throws ReportJsonError when the
 * text is not JSON at all.
 */
export function parseStrictJson(text: string, rootName = "report"): { value: unknown; issues: StrictIssue[] } {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const n = src.length;
  const issues: StrictIssue[] = [];
  let dropped = 0;
  let i = 0;

  const issue = (path: string, message: string) => {
    if (issues.length < MAX_ISSUES) issues.push({ path, message });
    else dropped++;
  };
  const where = (at: number): string => {
    let line = 1;
    let col = 1;
    for (let k = 0; k < at && k < n; k++) {
      if (src.charCodeAt(k) === 0x0a) {
        line++;
        col = 1;
      } else col++;
    }
    return `line ${line}, column ${col}`;
  };
  const fail = (what: string, at: number = i): never => {
    throw new ReportJsonError(`not valid JSON: ${what} at ${where(at)}`);
  };
  const describeAt = (at: number): string => (at >= n ? "the end of the text" : `character ${escapeCodePoint(src.codePointAt(at) as number)}`);

  const ws = () => {
    while (i < n) {
      const c = src.charCodeAt(i);
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) i++;
      else break;
    }
  };

  const parseString = (): string => {
    const start = i;
    i++; // opening quote
    let out = "";
    let from = i;
    for (;;) {
      if (i >= n) return fail("an unterminated string", start);
      const c = src.charCodeAt(i);
      if (c === 0x22) {
        out += src.slice(from, i);
        i++;
        return out;
      }
      if (c < 0x20) return fail(`a raw control character (${escapeCodePoint(c)}) inside a string`);
      if (c !== 0x5c) {
        i++;
        continue;
      }
      out += src.slice(from, i);
      const e = src[i + 1];
      switch (e) {
        case '"': out += '"'; break;
        case "\\": out += "\\"; break;
        case "/": out += "/"; break;
        case "b": out += "\b"; break;
        case "f": out += "\f"; break;
        case "n": out += "\n"; break;
        case "r": out += "\r"; break;
        case "t": out += "\t"; break;
        case "u": {
          const hex = src.slice(i + 2, i + 6);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) return fail("a bad \\u escape", i);
          out += String.fromCharCode(parseInt(hex, 16));
          i += 4;
          break;
        }
        default:
          return fail(`a bad escape sequence (backslash before ${describeAt(i + 1)})`, i);
      }
      i += 2;
      from = i;
    }
  };

  const parseNumber = (path: string): number => {
    const m = NUMBER.exec(src.slice(i, i + 400));
    if (!m) return fail(`an unexpected ${describeAt(i)}`);
    const lexeme = m[0];
    // a longer run of number characters is malformed (a leading zero such as 01, or 1.e5, or 2e) -- or just a huge number
    const next = src[i + lexeme.length];
    if (next !== undefined && /[0-9A-Za-z.+\-]/.test(next)) return fail("a malformed number");
    i += lexeme.length;
    const v = Number(lexeme);
    if (!Number.isFinite(v)) issue(path, "this number is not finite");
    else if (Object.is(v, -0)) issue(path, "negative zero is not allowed");
    // every number a report holds is a plain integer: a lexeme with a fraction or an exponent can round to an integer
    // (1e-400 is read as 0, 1990.00000000000001 as 1990) while an exact-decimal reader sees something else
    else if (m[2] !== undefined || m[3] !== undefined) issue(path, "this number is written with a fraction or an exponent: every number in a report is a plain integer");
    else if (!Number.isSafeInteger(v)) issue(path, "this integer is too large to be read exactly (more than 2^53)");
    return v;
  };

  const literal = (word: string, value: true | false | null): typeof value => {
    if (src.startsWith(word, i)) {
      const next = src[i + word.length];
      if (next === undefined || !/[0-9A-Za-z_$]/.test(next)) {
        i += word.length;
        return value;
      }
    }
    return fail(`an unexpected ${describeAt(i)}`);
  };

  const parseValue = (path: string, depth: number): unknown => {
    if (depth >= MAX_DEPTH) return fail(`nesting deeper than ${MAX_DEPTH} levels`);
    ws();
    if (i >= n) return fail("an unexpected end of the text");
    const c = src[i];
    if (c === "{") {
      i++;
      const obj: Record<string, unknown> = {};
      const seen = new Set<string>();
      ws();
      if (src[i] === "}") {
        i++;
        return obj;
      }
      for (;;) {
        ws();
        if (src[i] !== '"') return fail(`expected a quoted key but found ${describeAt(i)}`);
        const key = parseString();
        ws();
        if (src[i] !== ":") return fail(`expected ":" after a key but found ${describeAt(i)}`);
        i++;
        const childPath = `${path}.${key}`;
        if (seen.has(key)) issue(childPath, "this key appears more than once in the same object; a reader and the verifier could see different values");
        seen.add(key);
        if (FORBIDDEN_KEYS.has(key)) issue(childPath, `the key "${key}" is not allowed in a report`);
        const v = parseValue(childPath, depth + 1);
        if (!FORBIDDEN_KEYS.has(key)) obj[key] = v; // last wins (as JSON.parse); the duplicate itself is already an issue
        ws();
        if (src[i] === ",") {
          i++;
          continue;
        }
        if (src[i] === "}") {
          i++;
          return obj;
        }
        return fail(`expected "," or "}" but found ${describeAt(i)}`);
      }
    }
    if (c === "[") {
      i++;
      const arr: unknown[] = [];
      ws();
      if (src[i] === "]") {
        i++;
        return arr;
      }
      for (;;) {
        arr.push(parseValue(`${path}[${arr.length}]`, depth + 1));
        ws();
        if (src[i] === ",") {
          i++;
          continue;
        }
        if (src[i] === "]") {
          i++;
          return arr;
        }
        return fail(`expected "," or "]" but found ${describeAt(i)}`);
      }
    }
    if (c === '"') return parseString();
    if (c === "t") return literal("true", true);
    if (c === "f") return literal("false", false);
    if (c === "n") return literal("null", null);
    return parseNumber(path);
  };

  const value = parseValue(rootName, 0);
  ws();
  if (i < n) fail(`unexpected ${describeAt(i)} after the end of the JSON value`);
  if (dropped > 0) issues.push({ path: rootName, message: `${dropped} further problem(s) not listed` });
  return { value, issues };
}

/**
 * The mode a report text claims (`"mainnet"`, `"local-fixture"`, or anything else as-is), for choosing a chain reader
 * before verification. It never decides validity: verification re-parses the same text strictly.
 */
export function peekReportMode(text: string): unknown {
  const v = parseStrictJson(text).value;
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as { mode?: unknown }).mode : undefined;
}
