// Bundles the CLI into ONE file with a shebang, inlining @remitweft/core, @remitweft/chain and viem,
// so the published package has no workspace (or any other) dependencies.
import { build } from "esbuild";
import { chmodSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outfile = resolve(root, "dist/cli.mjs");
const { version } = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));

await build({
  entryPoints: [resolve(root, "src/cli.ts")],
  outfile,
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  banner: { js: "#!/usr/bin/env node" },
  define: { __VERSION__: JSON.stringify(version) },
  legalComments: "none",
  logLevel: "warning",
});
chmodSync(outfile, 0o755);
console.log(`built ${outfile}`);
