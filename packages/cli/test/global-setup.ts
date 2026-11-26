// Every temporary directory the CLI tests make lives under ONE directory made here, for this run only. When the run ends
// that directory is removed whatever happened inside it (a test that failed, a worker that died), and the run FAILS if
// anything was left in it: a test that forgot to remove its workspace is an error, not a leak.
// (Before this, 19,700 `remitweft-cli-test-*` directories piled up in $TMPDIR and filled the disk.)
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const TEST_ROOT_ENV = "REMITWEFT_CLI_TEST_ROOT";

export default function setup(): () => void {
  const root = mkdtempSync(join(tmpdir(), "remitweft-cli-test-run-"));
  process.env[TEST_ROOT_ENV] = root;
  return () => {
    let left: string[] = [];
    try {
      left = readdirSync(root);
    } catch {
      // already gone: nothing was left
    }
    rmSync(root, { recursive: true, force: true });
    delete process.env[TEST_ROOT_ENV];
    if (left.length > 0) {
      throw new Error(`the CLI test run left ${left.length} temporary director${left.length === 1 ? "y" : "ies"} behind (${left.slice(0, 5).join(", ")}${left.length > 5 ? ", ..." : ""}); every test must remove what it creates (test/helpers.ts tempDir does it after each test)`);
    }
  };
}
