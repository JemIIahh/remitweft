// Fails when dist/ holds anything of the development-only preview or of the test support behind
// it. `pnpm build` runs this after `vite build`; `pnpm check:dist` runs it on its own.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { FORBIDDEN, findForbidden } from "./dist-guard.mjs";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

let paths;
try {
  paths = walk(dist);
} catch {
  console.error("check:dist: there is no dist/ to check. Run the build first.");
  process.exit(1);
}

const text = paths.filter((p) => /\.(js|mjs|css|html|json|map|txt)$/.test(p)).map((p) => ({ path: relative(dist, p), text: readFileSync(p, "utf8") }));
const found = findForbidden(text);
if (found.length > 0) {
  console.error("check:dist: FAILED. A production build must not contain the development preview or test support:");
  for (const f of found) console.error(`  ${f.path}: "${f.marker}" (${f.why})`);
  process.exit(1);
}
console.log(`check:dist: ok. ${text.length} files, none of ${FORBIDDEN.length} markers (${FORBIDDEN.map((f) => JSON.stringify(f.marker)).join(", ")}).`);
