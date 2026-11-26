import { defineConfig } from "tsup";

/**
 * One self-contained file: `dist/remitweft.mjs` (shebang kept from src/main.ts). Everything, including viem and the
 * workspace packages (@remitweft/core, @remitweft/chain, which ship as TypeScript), is bundled in, so the file runs
 * on a bare Node 22 with no install step.
 */
export default defineConfig({
  entry: { remitweft: "src/main.ts" },
  format: ["esm"],
  platform: "node",
  target: "node22",
  outDir: "dist",
  outExtension: () => ({ js: ".mjs" }),
  noExternal: [/.*/],
  splitting: false,
  sourcemap: false,
  clean: true,
  dts: false,
  minify: false,
  // some bundled CommonJS code calls require(); give it one
  banner: { js: 'import { createRequire as __rwCreateRequire } from "node:module"; const require = __rwCreateRequire(import.meta.url);' },
});
