/** Writes fixtures/local/*.json. Run: pnpm --filter remitweft-verify fixtures */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildFixtureFiles } from "./fixtures-lib.js";

const dir = resolve(dirname(fileURLToPath(import.meta.url)), "../../../fixtures/local");
mkdirSync(dir, { recursive: true });
const files = await buildFixtureFiles();
for (const [name, text] of Object.entries(files)) writeFileSync(resolve(dir, name), text);
console.log(`wrote ${Object.keys(files).length} files to ${dir}`);
