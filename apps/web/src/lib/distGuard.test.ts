import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error a plain script shared with scripts/check-dist.mjs: it has no types of its own
import { FORBIDDEN, findForbidden } from "../../scripts/dist-guard.mjs";

type Rule = { marker: string; from: string; why: string };
const rules = FORBIDDEN as Rule[];
const find = findForbidden as (files: Array<{ path: string; text: string }>) => Array<{ marker: string; path: string }>;
const source = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

describe("the guard that keeps the development preview out of a build", () => {
  it("looks for strings that really are in the files they stand for", () => {
    for (const rule of rules) expect(source(rule.from), `${rule.marker} in ${rule.from}`).toContain(rule.marker);
  });

  it("finds each of them in a bundle, and nothing in a clean one", () => {
    expect(find([{ path: "assets/index.js", text: "const a = 1; export { a };" }])).toEqual([]);
    for (const rule of rules) {
      expect(find([{ path: "assets/x.js", text: `before ${rule.marker} after` }])).toEqual([{ marker: rule.marker, path: "assets/x.js", why: rule.why }]);
    }
  });

  it("the page loads the preview only inside a development branch", () => {
    const page = source("src/pages/Ledger.tsx");
    expect(page).toMatch(/import\.meta\.env\.DEV\s*\?\s*lazy\(\(\) => import\("\.\.\/components\/live\/PreviewLedger"\)\)\s*:\s*null/);
    // Nothing else in the app may import the preview or the test support behind it.
    expect(page.match(/PreviewLedger"\)/g)).toHaveLength(1);
  });
});
