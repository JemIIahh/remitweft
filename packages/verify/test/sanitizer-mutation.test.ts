/**
 * Mutation check for the output sanitizer: remove or weaken any part of it (or route an untrusted field around it) and
 * the hostile-render assertions must fail. Each mutant is a real bundle of src/render.ts built from the mutated source
 * (src files on disk are never touched), rendered with the SAME hostile results and judged by the SAME assertions the
 * production render test uses. The unmutated bundle must come out clean, so a "killed" mutant means the assertions
 * noticed, not that they always fail.
 */
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build, type Plugin } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hostileResults, renderProblems, type Named, type RenderModule } from "./hostile-results.js";

const PKG = resolve(fileURLToPath(new URL("..", import.meta.url)));
const OUT = mkdtempSync(join(tmpdir(), "rwv-mutants-"));
/** the bundles are tens of megabytes each: never leave them behind */
afterAll(() => rmSync(OUT, { recursive: true, force: true }));

interface Mutation {
  name: string;
  file: "sanitize.ts" | "render.ts";
  from: string;
  to: string;
}

let n = 0;
async function load(mutations: Mutation[]): Promise<RenderModule> {
  const plugin: Plugin = {
    name: "mutate",
    setup(b) {
      b.onLoad({ filter: /[\\/]src[\\/](sanitize|render)\.ts$/ }, (args) => {
        let text = readFileSync(args.path, "utf8");
        for (const m of mutations) {
          if (!args.path.endsWith("/" + m.file)) continue;
          if (!text.includes(m.from)) throw new Error(`mutation "${m.name}": the text to mutate is no longer in ${m.file}:\n${m.from}`);
          text = text.replace(m.from, m.to);
        }
        return { contents: text, loader: "ts" };
      });
    },
  };
  const out = await build({
    entryPoints: [resolve(PKG, "src/render.ts")],
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
    absWorkingDir: PKG,
    logLevel: "silent",
    plugins: [plugin],
  });
  const file = join(OUT, `mutant-${n++}.mjs`);
  writeFileSync(file, (out.outputFiles[0] as { text: string }).text);
  return (await import(file)) as RenderModule;
}

const MUTATIONS: Mutation[] = [
  // the gate itself
  { name: "nothing is forbidden", file: "sanitize.ts", from: "inRanges(cp, FORBIDDEN_RANGES);", to: "false;" },
  { name: "sanitize() passes text through unescaped", file: "sanitize.ts", from: "out += piece;", to: "out += ch;" },
  { name: "the cap is removed", file: "sanitize.ts", from: "if (out.length + piece.length > max)", to: "if (false)" },
  // each range, one at a time
  { name: "C0 controls (ESC, CR, BEL ...) not escaped", file: "sanitize.ts", from: "[0x0000, 0x001f],", to: "" },
  { name: "DEL and C1 (8-bit CSI) not escaped", file: "sanitize.ts", from: "[0x007f, 0x009f],", to: "" },
  { name: "Arabic letter mark not escaped", file: "sanitize.ts", from: "[0x061c, 0x061c],", to: "" },
  { name: "zero-width and LRM/RLM not escaped", file: "sanitize.ts", from: "[0x200b, 0x200f],", to: "" },
  { name: "line separators and bidi overrides not escaped", file: "sanitize.ts", from: "[0x2028, 0x202e],", to: "" },
  { name: "word joiner and bidi isolates not escaped", file: "sanitize.ts", from: "[0x2060, 0x206f],", to: "" },
  { name: "BOM not escaped", file: "sanitize.ts", from: "[0xfeff, 0xfeff],", to: "" },
  { name: "annotation anchors not escaped", file: "sanitize.ts", from: "[0xfff9, 0xfffb],", to: "" },
  { name: "tag characters not escaped", file: "sanitize.ts", from: "[0xe0000, 0xe007f],", to: "" },
  { name: "a range ends one code point early (RLO escaped no more)", file: "sanitize.ts", from: "[0x2028, 0x202e],", to: "[0x2028, 0x202d]," },
  { name: "C0 range ends before ESC", file: "sanitize.ts", from: "[0x0000, 0x001f],", to: "[0x0000, 0x001a]," },
  // untrusted fields routed around the gate
  { name: "check text printed as our own", file: "render.ts", from: "sanitize(c.plain, MESSAGE_MAX)", to: "own(c.plain)" },
  { name: "check title printed as our own", file: "render.ts", from: "sanitize(c.title)", to: "own(c.title)" },
  { name: "check label printed as our own", file: "render.ts", from: "sanitize(c.label)", to: "own(c.label)" },
  { name: "a check note printed as our own", file: "render.ts", from: "sanitize(note, MESSAGE_MAX)", to: "own(String(note))" },
  { name: "a check note is not capped", file: "render.ts", from: "for (const note of notes.slice(0, MAX_FAILURE_LINES))", to: "for (const note of notes)" },
  { name: "a check note is printed in column 0", file: "render.ts", from: "ui`        note  ${sanitize(note, MESSAGE_MAX)}`", to: "ui`${sanitize(note, MESSAGE_MAX)}`" },
  { name: "failure message printed as our own", file: "render.ts", from: "sanitize(f.message, MESSAGE_MAX)", to: "own(f.message)" },
  { name: "failure code printed as our own", file: "render.ts", from: "sanitize(f.code, FIELD_MAX)", to: "own(f.code)" },
  { name: "report hash printed as our own", file: "render.ts", from: "sanitize(r.reportHash)", to: "own(r.reportHash as string)" },
  { name: "mode printed as our own", file: "render.ts", from: 'sanitize(r.mode ?? "(unknown)")', to: 'own(String(r.mode ?? "(unknown)"))' },
  { name: "registry address on the Registry line printed as our own", file: "render.ts", from: "return ui`${sanitize(t.anchor)}  ${own(basisText(t))}`;", to: "return ui`${own(String(t.anchor))}  ${own(basisText(t))}`;" },
  { name: "registry address in the banner printed as our own", file: "render.ts", from: "SIMULATED contract, ${sanitize(t.anchor)} (", to: "SIMULATED contract, ${own(String(t.anchor))} (" },
  { name: "invoice table cells not sanitized", file: "render.ts", from: ".map((v) => sanitize(v).text));", to: ".map((v) => String(v)));" },
  { name: "allocation detail printed as our own", file: "render.ts", from: "sanitize(`${formatQusdc(a.amount).padStart(10)}  from ${shortKey(a.eventKey)}, ${how}`, MESSAGE_MAX)", to: "own(`${formatQusdc(a.amount).padStart(10)}  from ${shortKey(a.eventKey)}, ${how}`)" },
  { name: "ledger note printed as our own", file: "render.ts", from: "sanitize(issue.message, MESSAGE_MAX)", to: "own(issue.message)" },
  { name: "limit sentence printed as our own", file: "render.ts", from: "ui`  - ${sanitize(p, MESSAGE_MAX)}`);\n  out.push(pal.bold(own(\"What it cannot prove:\")));", to: "ui`  - ${own(p)}`);\n  out.push(pal.bold(own(\"What it cannot prove:\")));" },
  // the verdict line
  { name: "verdict names the check id from the result", file: "render.ts", from: '(KNOWN_IDS.has(c.id) ? c.id : "unknown-check")', to: "c.id" },
  { name: "verdict repeats a reader code", file: "render.ts", from: '(Object.hasOwn(CODE_PLAIN, code) ? (CODE_PLAIN[code] as string) : "an unexpected condition")', to: "(CODE_PLAIN[code] ?? code)" },
  { name: "verdict is printed before the closing lines", file: "render.ts", from: "  // the verdict is last, and is made of constants only", to: "  out.push(own(\"INVALID\"));" },
];

describe("sanitizer mutation check", () => {
  let hostile: { results: Named; expectedLast: Record<keyof Named, string> };
  beforeAll(async () => {
    hostile = await hostileResults();
  }, 60_000);

  it("the unmutated bundle passes every assertion (so a failure below is the mutation's doing)", async () => {
    const mod = await load([]);
    expect(renderProblems(mod, hostile.results, hostile.expectedLast)).toEqual([]);
  }, 60_000);

  it.each(MUTATIONS.map((m) => [m.name, m] as const))("is killed: %s", async (_name, m) => {
    const mod = await load([m]);
    const problems = renderProblems(mod, hostile.results, hostile.expectedLast);
    expect(problems.length, `mutation "${m.name}" survived: the hostile-render assertions did not notice`).toBeGreaterThan(0);
  }, 60_000);
});
