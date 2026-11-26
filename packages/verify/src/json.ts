/**
 * Strict JSON reading for untrusted report files. Isomorphic (no Node APIs).
 *
 * `JSON.parse` silently keeps the LAST of two equal keys, so a file can show one value to a human reading it and
 * hand another to the program. The verifier refuses such files: every duplicate key is reported by its path.
 */

export class ReportJsonError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReportJsonError";
  }
}

const MAX_DEPTH = 64;

/** Paths (e.g. `$.ledger.id`) of every object key that appears more than once in the same object. Assumes `text` is valid JSON. */
export function findDuplicateKeys(text: string): string[] {
  const dups: string[] = [];
  const n = text.length;
  let i = 0;
  const ws = () => {
    while (i < n) {
      const c = text.charCodeAt(i);
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) i++;
      else break;
    }
  };
  const str = (): string => {
    const start = i;
    i++; // opening quote
    while (i < n && text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
    i++; // closing quote
    return JSON.parse(text.slice(start, i)) as string;
  };
  const value = (path: string, depth: number): void => {
    if (depth > MAX_DEPTH) throw new ReportJsonError(`nesting deeper than ${MAX_DEPTH} levels`);
    ws();
    const c = text[i];
    if (c === "{") {
      i++;
      ws();
      if (text[i] === "}") {
        i++;
        return;
      }
      const seen = new Set<string>();
      for (;;) {
        ws();
        const k = str();
        ws();
        i++; // ':'
        if (seen.has(k)) dups.push(`${path}.${k}`);
        seen.add(k);
        value(`${path}.${k}`, depth + 1);
        ws();
        if (text[i] === ",") {
          i++;
          continue;
        }
        i++; // '}'
        return;
      }
    } else if (c === "[") {
      i++;
      ws();
      if (text[i] === "]") {
        i++;
        return;
      }
      let idx = 0;
      for (;;) {
        value(`${path}[${idx++}]`, depth + 1);
        ws();
        if (text[i] === ",") {
          i++;
          continue;
        }
        i++; // ']'
        return;
      }
    } else if (c === '"') {
      str();
    } else {
      while (i < n && !",]} \t\n\r".includes(text[i] as string)) i++;
    }
  };
  value("$", 0);
  return dups;
}

/**
 * JSON text -> value, plus every duplicate key found. Throws ReportJsonError when the text is not JSON at all.
 * A UTF-8 byte-order mark is ignored.
 */
export function parseReportJson(text: string): { value: unknown; duplicateKeys: string[] } {
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (e) {
    throw new ReportJsonError(`not valid JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
  return { value, duplicateKeys: findDuplicateKeys(body) };
}
