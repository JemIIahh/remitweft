/**
 * Gaps found in @remitweft/core and @remitweft/chain while building the CLI. Nothing here is patched in the CLI lane
 * (scope rule); each is a SKIPPED test that states what the package should do, so it fails loudly once someone
 * un-skips it before the fix lands. The CLI works around each one, as noted.
 */
import { describe, expect, it } from "vitest";
import { syntheticFixture } from "@remitweft/chain";
import { PAYER, TEST_VERIFIER, TREASURY, cliReader } from "./helpers.js";

describe("GAP core: the instruction has no due date", () => {
  it.skip("Instruction carries the pain.001 ReqdExctnDt (e.g. as dueDate) so `status` can show when an invoice is due", async () => {
    // fixtures/sample/*.xml contain <ReqdExctnDt><Dt>2026-11-26</Dt></ReqdExctnDt>, but parsePain001 drops it and the
    // Instruction type has no such field. The brief's status table lists a "due" column; the CLI shows the amount due.
    const { readFileSync } = await import("node:fs");
    const { resolve, dirname } = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const { parsePain001 } = await import("@remitweft/core");
    const xml = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../../fixtures/sample/two-equal-invoices.xml"), "utf8");
    const { batch } = parsePain001(xml, { ledgerId: ("0x" + "11".repeat(32)) as `0x${string}`, source: "sample" });
    expect((batch.instructions[0] as unknown as { dueDate?: string }).dueDate).toBe("2026-11-26");
  });
});

describe("GAP chain: readAnchor cannot read latestSeq alone", () => {
  it.skip("readAnchor(verifier, ledgerId, 0) (or a readLatestSeq) returns latestSeq without a valid seq to ask about", async () => {
    // readAnchor requires seq >= 1 (encodeAnchorOf throws RangeError for 0). To learn latestSeq of an empty ledger the CLI
    // passes seq 1 and ignores `hash`, and reads a second time at latestSeq to get the previous hash.
    const reader = cliReader(syntheticFixture({ headBlock: 1000, transactions: [], anchors: [{ verifier: TEST_VERIFIER, ledgerId: ("0x" + "22".repeat(32)) as `0x${string}`, hashes: {}, latestSeq: 0 }] }));
    const read = await reader.readAnchor(TEST_VERIFIER, ("0x" + "22".repeat(32)) as `0x${string}`, 0);
    expect(read.latestSeq).toBe(0);
    void [PAYER, TREASURY];
  });
});
