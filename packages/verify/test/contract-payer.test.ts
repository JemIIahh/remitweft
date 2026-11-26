/**
 * REVIEW2 N1: a payer binding is written by whoever calls bindPayer, so a contract that relays arbitrary calls can be bound by
 * anyone. The verifier reads whether each bound payer has code (the chain reader's `payerHasCode`, cross-checked at the pinned
 * block) and says what such a binding is worth. It is NOT a failure: a guarded multisig is a legitimate payer.
 * The reader-level scenarios (mixed payers, junk reads, unbound contracts) live in trust-scenarios.ts, where the mutation
 * sweep runs them; this file covers the shipped fixture, the human output and the JSON.
 */
import { describe, expect, it } from "vitest";
import { EXIT, runCli } from "../src/cli-main.js";
import { renderHuman } from "../src/index.js";
import { LOCAL_DIR, check, loadReport, verifyFixture } from "./helpers.js";
import { join } from "node:path";

const NOTE = (a: string) => `${a} is a contract: its binding is only as strong as the contract's own call policy (an open relay can be bound by anyone).`;

describe("the contract-payer fixture (the paying wallet has code)", () => {
  it("is still VALID: the payers check passes and carries one plain note", async () => {
    const r = await verifyFixture("contract-payer");
    const payer = loadReport("contract-payer").ledger.payers[0] as string;
    expect(r.verdict).toBe("valid");
    expect(check(r, "payers").status).toBe("pass");
    expect(check(r, "payers").codes).toEqual([]);
    expect(check(r, "payers").notes).toEqual([NOTE(payer)]);
    expect(r.contractPayers).toEqual([payer]);
    expect((check(r, "payers").details as { contractPayers: string[] }).contractPayers).toEqual([payer]);
  });

  it("the human output shows the note directly under the PASS line, indented, and the verdict line is unchanged in kind", async () => {
    const r = await verifyFixture("contract-payer");
    const payer = loadReport("contract-payer").ledger.payers[0] as string;
    const lines = renderHuman(r).split("\n");
    const at = lines.findIndex((l) => l.startsWith("PASS  Paying wallets bound on chain"));
    expect(at).toBeGreaterThan(0);
    expect(lines[at + 1]).toBe(`        note  ${NOTE(payer)}`);
    expect(lines[at + 2]?.startsWith("PASS  ")).toBe(true);
    expect(lines.filter((l) => l.includes(" note  ")).length).toBe(1);
  });

  it("--json carries contractPayers (top level) and the note on the check", async () => {
    const out: string[] = [];
    const code = await runCli([join(LOCAL_DIR, "contract-payer.report.json"), "--fixture", join(LOCAL_DIR, "contract-payer.chain.json"), "--json"], {
      stdout: (s) => void out.push(s), stderr: () => undefined, env: {}, stdoutIsTTY: false,
    });
    const payer = loadReport("contract-payer").ledger.payers[0] as string;
    const j = JSON.parse(out.join("")) as { verdict: string; contractPayers: string[]; checks: { id: string; notes?: string[] }[] };
    expect(code).toBe(EXIT.validNotPinned); // a recorded file: simulated, so exit 3 like every fixture pass
    expect(j.verdict).toBe("valid");
    expect(j.contractPayers).toEqual([payer]);
    expect(j.checks.find((c) => c.id === "payers")?.notes).toEqual([NOTE(payer)]);
  });
});

describe("every other shipped fixture has ordinary payers: no note, an empty list", () => {
  it.each(["s1-ambiguous", "s3-signed", "s4-partial-referenced", "superseded", "s2-double-allocation", "payer-not-bound", "wrong-verifier"])("%s", async (name) => {
    const r = await verifyFixture(name);
    expect(r.contractPayers).toEqual([]);
    expect(r.checks.every((c) => c.notes === undefined)).toBe(true);
    expect(renderHuman(r)).not.toContain(" note  ");
  });
});
