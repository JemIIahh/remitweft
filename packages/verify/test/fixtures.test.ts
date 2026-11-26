import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { QUSDC } from "@remitweft/core";
import { buildFixtureFiles } from "../scripts/fixtures-lib.js";
import { LOCAL_DIR, loadChain, loadReport } from "./helpers.js";

const EXPECTED = [
  "contract-payer", "displaced-signature", "duplicate-uetr", "event-not-on-chain", "not-anchored", "payer-not-bound", "s1-ambiguous", "s2-double-allocation", "s3-signed", "s4-partial-referenced",
  "s6-extra-allocation", "s6-invoice-amount", "s6-tampered-amount", "s6-tampered-signer", "s6-tampered-txhash", "superseded", "wrong-verifier",
];

describe("local fixtures", () => {
  it("the committed files equal a fresh deterministic rebuild, byte for byte (nothing stale, nothing extra)", async () => {
    const fresh = await buildFixtureFiles();
    const onDisk = readdirSync(LOCAL_DIR).filter((f) => f.endsWith(".json")).sort();
    expect(onDisk).toEqual(Object.keys(fresh).sort());
    for (const [name, text] of Object.entries(fresh)) {
      expect(readFileSync(resolve(LOCAL_DIR, name), "utf8"), name).toBe(text);
    }
  });

  it("a second rebuild is identical to the first (no clock, no randomness)", async () => {
    expect(await buildFixtureFiles()).toEqual(await buildFixtureFiles());
  });

  it("covers every scenario the task names", async () => {
    const names = Object.keys(await buildFixtureFiles()).filter((f) => f.endsWith(".report.json")).map((f) => f.replace(".report.json", ""));
    expect(names.sort()).toEqual(EXPECTED);
  });

  it("every report is labeled local-fixture and every chain file says it is synthetic", () => {
    for (const name of EXPECTED) {
      expect(loadReport(name).mode, name).toBe("local-fixture");
      expect(loadReport(name).token).toBe(QUSDC);
      const chain = loadChain(name);
      expect(chain.provenance, name).toMatch(/synthetic/);
      expect(chain.sources, name).toEqual([]);
      for (const t of chain.transactions) expect(t.provenance).toMatch(/synthetic/);
    }
  });

  it("the README states plainly that these are LOCAL FIXTURES with public test keys and synthetic chain data, and lists every fixture", () => {
    const readme = readFileSync(resolve(LOCAL_DIR, "README.md"), "utf8");
    expect(readme).toMatch(/LOCAL FIXTURES/);
    expect(readme).toMatch(/public test keys/i);
    expect(readme).toMatch(/synthetic/i);
    for (const name of EXPECTED) expect(readme, name).toContain(`\`${name}\``);
  });
});
