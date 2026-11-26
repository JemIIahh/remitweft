/**
 * Canonical JSON used for every commitment (docs/SPEC.md §7): object keys sorted by UTF-16
 * code unit, no whitespace, only strings / safe integers / booleans / null / arrays / objects.
 * Object properties whose value is `undefined` are treated as absent (like JSON.stringify);
 * `undefined` inside an array, floats, NaN, bigint, functions all throw.
 */
export function canonicalJson(value: unknown): string {
  return encode(value, "$");
}

function encode(v: unknown, path: string): string {
  if (v === null) return "null";
  switch (typeof v) {
    case "string":
      return JSON.stringify(v);
    case "boolean":
      return v ? "true" : "false";
    case "number":
      if (!Number.isSafeInteger(v)) throw new Error(`canonicalJson: non-integer or unsafe number at ${path}`);
      return String(v);
    case "object": {
      if (Array.isArray(v)) {
        return "[" + v.map((x, i) => encode(x, `${path}[${i}]`)).join(",") + "]";
      }
      const o = v as Record<string, unknown>;
      const keys = Object.keys(o)
        .filter((k) => o[k] !== undefined)
        .sort();
      return "{" + keys.map((k) => JSON.stringify(k) + ":" + encode(o[k], `${path}.${k}`)).join(",") + "}";
    }
    default:
      throw new Error(`canonicalJson: unsupported ${typeof v} at ${path}`);
  }
}
