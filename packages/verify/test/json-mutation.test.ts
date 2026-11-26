/**
 * Mutation check for the number rule of the strict JSON reader (REVIEW2 N3): break it in a copy of src/json.ts and the scenario
 * below must notice. Each mutant is a real bundle built from the mutated source (the files on disk are never touched); the
 * unmutated bundle must come out clean so "killed" means the scenario noticed, not that it always complains.
 */
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build, type Plugin } from "esbuild";
import { afterAll, describe, expect, it } from "vitest";

const PKG = resolve(fileURLToPath(new URL("..", import.meta.url)));
const OUT = mkdtempSync(join(tmpdir(), "rwv-json-mutants-"));
/** the bundles are tens of megabytes each: never leave them behind */
afterAll(() => rmSync(OUT, { recursive: true, force: true }));

interface Mutation { name: string; from: string; to: string }
type Parse = (text: string) => { value: unknown; issues: { path: string; message: string }[] };

let n = 0;
async function load(m: Mutation | null): Promise<Parse> {
  const plugin: Plugin = {
    name: "mutate",
    setup(b) {
      b.onLoad({ filter: /[\\/]src[\\/]json\.ts$/ }, (args) => {
        let text = readFileSync(args.path, "utf8");
        if (m) {
          const at = text.indexOf(m.from);
          if (at < 0) throw new Error(`mutation "${m.name}": the text to mutate is no longer in src/json.ts:\n${m.from}`);
          if (text.indexOf(m.from, at + 1) >= 0) throw new Error(`mutation "${m.name}": the text to mutate occurs more than once; make it unique:\n${m.from}`);
          text = text.slice(0, at) + m.to + text.slice(at + m.from.length);
        }
        return { contents: text, loader: "ts" };
      });
    },
  };
  const out = await build({ entryPoints: [resolve(PKG, "src/json.ts")], bundle: true, format: "esm", platform: "node", write: false, absWorkingDir: PKG, logLevel: "silent", plugins: [plugin] });
  const file = join(OUT, `mutant-${n++}.mjs`);
  writeFileSync(file, (out.outputFiles[0] as { text: string }).text);
  const mod = (await import(file)) as { parseStrictJson: (t: string) => ReturnType<Parse> };
  return (t) => mod.parseStrictJson(t);
}

/** everything the number rule must do; empty means it does it */
function numberProblems(parse: Parse): string[] {
  const problems: string[] = [];
  const issuesAt = (t: string) => parse(`{"n":${t}}`).issues;
  // plain integers are read
  for (const t of ["0", "1", "-1", "10", "100", "9007199254740991", "-9007199254740991"]) {
    if (issuesAt(t).length !== 0) problems.push(`the plain integer ${t} was refused`);
  }
  // any fraction or exponent is refused, whatever it rounds to, with the path named
  for (const t of ["1.5", "0.0", "10.00", "1e2", "1E2", "1e+2", "1e-2", "1e0", "0e0", "1e-400", "7.5e-999", "1990.00000000000001", "-1.5", "-1e2", "5e-324", "1.0e0"]) {
    const issues = issuesAt(t);
    if (!issues.some((i) => i.path === "report.n" && i.message.includes("fraction or an exponent"))) problems.push(`${t}: not refused as a fraction or exponent (got ${JSON.stringify(issues)})`);
  }
  // the other number rules still hold
  const only = (t: string, why: string) => {
    const issues = issuesAt(t);
    if (!issues.some((i) => i.message.includes(why))) problems.push(`${t}: expected "${why}" (got ${JSON.stringify(issues)})`);
  };
  only("1e999", "not finite");
  only("-0", "negative zero");
  only("9007199254740993", "too large");
  only("-9007199254740993", "too large");
  only("123456789012345678901234567890", "too large");
  // the value is still read the way JSON.parse reads it (the rule adds issues, it does not change the value)
  const v = parse('{"n":1e-400,"m":[0.0]}');
  if (JSON.stringify(v.value) !== JSON.stringify(JSON.parse('{"n":1e-400,"m":[0.0]}'))) problems.push("the value read differs from JSON.parse's");
  return problems;
}

const MUTATIONS: Mutation[] = [
  { name: "the fraction/exponent refusal is removed", from: "else if (m[2] !== undefined || m[3] !== undefined) issue(", to: "else if (false) issue(" },
  { name: "only a fraction is refused (an exponent is let through)", from: "else if (m[2] !== undefined || m[3] !== undefined) issue(", to: "else if (m[2] !== undefined) issue(" },
  { name: "only an exponent is refused (a fraction is let through)", from: "else if (m[2] !== undefined || m[3] !== undefined) issue(", to: "else if (m[3] !== undefined) issue(" },
  { name: "a fraction or exponent is refused only when it does not round to an integer", from: "else if (m[2] !== undefined || m[3] !== undefined) issue(", to: "else if ((m[2] !== undefined || m[3] !== undefined) && !Number.isInteger(v)) issue(" },
  { name: "a fraction or exponent is refused only when it is positive", from: "else if (m[2] !== undefined || m[3] !== undefined) issue(", to: "else if ((m[2] !== undefined || m[3] !== undefined) && v > 0) issue(" },
  { name: "the safe-integer bound is dropped", from: "else if (!Number.isSafeInteger(v)) issue(", to: "else if (false) issue(" },
  { name: "the safe-integer bound is off by one (2^53 is let through)", from: "else if (!Number.isSafeInteger(v)) issue(", to: "else if (Math.abs(v) > 2 ** 53) issue(" },
  { name: "a non-finite number is let through", from: "if (!Number.isFinite(v)) issue(", to: "if (false) issue(" },
  { name: "negative zero is let through", from: "else if (Object.is(v, -0)) issue(", to: "else if (false) issue(" },
];

describe("strict JSON number rule mutation check", () => {
  it("the unmutated bundle passes every assertion (so a failure below is the mutation's doing)", async () => {
    expect(numberProblems(await load(null))).toEqual([]);
  }, 60_000);

  it.each(MUTATIONS.map((m) => [m.name, m] as const))("is killed: %s", async (_name, m) => {
    expect(numberProblems(await load(m)).length, `mutation "${m.name}" survived`).toBeGreaterThan(0);
  }, 60_000);
});
