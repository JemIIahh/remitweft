import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");

describe("src/index.ts (what the web app imports) is isomorphic", () => {
  it("bundles for the BROWSER with no Node built-in anywhere in its import graph", async () => {
    const out = await build({
      absWorkingDir: resolve(SRC, ".."), // metafile paths are relative to this, whatever directory the test runs from
      entryPoints: [resolve(SRC, "index.ts")],
      bundle: true,
      platform: "browser",
      format: "esm",
      write: false,
      logLevel: "silent",
      metafile: true,
    });
    const inputs = Object.keys(out.metafile.inputs);
    expect(inputs.some((p) => /^src\/verify\.ts$/.test(p))).toBe(true);
    expect(inputs.filter((p) => /^src\/cli(-main)?\.ts$/.test(p))).toEqual([]);
    const text = out.outputFiles[0]!.text;
    expect(text).not.toMatch(/["']node:/);
    expect(text).not.toMatch(/\brequire\(["'](?:fs|path|os|child_process|crypto)["']\)/);
  });

  it("the Node-only entry points are not re-exported from the library entry", async () => {
    const mod = await import("../src/index.js");
    expect(Object.keys(mod)).not.toContain("runCli");
    expect(Object.keys(mod)).toEqual(expect.arrayContaining(["verifyReport", "verifyReportText", "LIMITS", "renderHuman", "validateReportShape"]));
  });
});
