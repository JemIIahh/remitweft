import { describe, expect, it } from "vitest";
import { BASIS, trustOfRun } from "../components/VerifyChecks";
import { engine } from "../engine";
import { CLI_COMMAND, CLI_FIXTURE_COMMAND, CLI_HINT, CLI_PUBLISHED, CLI_RUNNER, LIMITS, cliFilesHint } from "./copy";
import { countChecks, limitLines, terminalLines, verdictOf } from "./verify";

const check = (status: string, extra: object = {}) => ({ id: status, title: `A ${status} check`, status: status as "pass", plain: "", ...extra });

describe("verdictOf", () => {
  it("is invalid as soon as one check fails, whatever else is said", () => {
    expect(verdictOf({ ok: true, checks: [check("pass"), check("fail")] })).toBe("invalid");
    expect(verdictOf({ ok: false, verdict: "valid", checks: [check("fail")] })).toBe("invalid");
  });
  it("is valid only when the engine says so and nothing is unknown", () => {
    expect(verdictOf({ ok: true, checks: [check("pass"), check("skip")] })).toBe("valid");
    expect(verdictOf({ ok: true, verdict: "valid", checks: [check("pass")] })).toBe("valid");
  });
  it("is undetermined when a check could not be carried out, and never valid on a guess", () => {
    expect(verdictOf({ ok: true, checks: [check("pass"), check("unknown")] })).toBe("undetermined");
    expect(verdictOf({ ok: false, verdict: "undetermined", checks: [check("pass")] })).toBe("undetermined");
    expect(verdictOf({ ok: false, checks: [check("pass")] })).toBe("undetermined");
    expect(verdictOf({ ok: true, checks: [check("something-new")] })).toBe("undetermined");
  });
});

describe("countChecks", () => {
  it("counts each kind", () => {
    expect(countChecks([check("pass"), check("pass"), check("fail"), check("skip"), check("unknown")])).toEqual({ pass: 2, fail: 1, skip: 1, unknown: 1 });
  });
});

describe("limitLines", () => {
  it("keeps a list as it is", () => {
    expect(limitLines(["one", "two"])).toEqual(["one", "two"]);
  });
  it("splits the spec's two sentences at their clauses", () => {
    expect(limitLines("the disclosed ledger is internally consistent, the cited events are real QUSDC transfers on chain 1990, each signed allocation came from an authorized signer, and the disclosed report is the one the owner anchored.")).toEqual([...LIMITS.proves]);
    expect(
      limitLines(
        "that the treasury disclosed every invoice it owes; that an IMPORTED invoice is genuine; that a plain transfer was meant for a given invoice (that is exactly what the signature says); that a later report still contains everything an earlier report disclosed (every anchor is permanent, so compare the reports of consecutive sequence numbers yourself).",
      ),
    ).toEqual([...LIMITS.cannotProve]);
  });
});

describe("the limits the pages print", () => {
  it("say, word for word, every line the engine's verifier prints", async () => {
    const report = await (await engine.open("S1")).verify();
    const proves = limitLines(report.limits.proves);
    const cannot = limitLines(report.limits.cannotProve);
    expect(proves).toEqual([...LIMITS.proves]);
    expect(cannot.length).toBeGreaterThanOrEqual(3);
    // The engine may still print the first three only; it never prints a line the pages do not.
    expect([...LIMITS.cannotProve].slice(0, cannot.length)).toEqual(cannot);
  });
});

describe("terminalLines", () => {
  it("prints a real run as the command line does: banner, hash, a line a check, the verdict last", async () => {
    const session = await engine.open("S6");
    const lines = terminalLines(await session.verify());
    expect(lines[0]).toEqual({ tone: "prompt", text: `${CLI_RUNNER} ./report.json --fixture ./chain.json` });
    expect(lines[1]?.tone).toBe("banner");
    expect(lines[1]?.text).toContain("LOCAL FIXTURE");
    expect(lines.filter((l) => l.word === "PASS").length).toBeGreaterThan(3);
    expect(lines.at(-1)).toEqual({ tone: "verdict-valid", text: "VALID (SIMULATED: local fixture, registry named by the chain file)" });
  });
  it("names the failed check and its code on a tampered copy", async () => {
    const session = await engine.open("S6");
    const lines = terminalLines(await session.tamper("amount"));
    const failed = lines.filter((l) => l.tone === "fail");
    expect(failed.length).toBeGreaterThan(0);
    expect(failed[0]?.word).toBe("FAIL");
    expect(failed.some((l) => /[a-z]+_[a-z_]+/.test(l.text))).toBe(true);
    expect(lines.at(-1)?.tone).toBe("verdict-invalid");
    expect(lines.at(-1)?.text).toMatch(/^INVALID — \d+ check\(s\) failed:/);
  });
});

describe("the command line the pages print", () => {
  it("is the from-source command until the package is published, with its hint", () => {
    expect(CLI_PUBLISHED).toBe(false);
    expect(CLI_RUNNER).toBe("pnpm verify");
    expect(CLI_COMMAND).toBe("pnpm verify ./report.json");
    expect(CLI_HINT).toBe("From a clone of the repository.");
  });
  it("gives a fixture its chain file: the pair a fixture ledger saves", () => {
    expect(CLI_FIXTURE_COMMAND).toBe("pnpm verify ./report.json --fixture ./chain.json");
  });
  it("says where the from-source command looks for the saved files", () => {
    expect(cliFilesHint(1)).toBe("Save the file into that folder, or give its path.");
    expect(cliFilesHint(2)).toBe("Save both files into that folder, or give their paths.");
  });
});

describe("the registry a run trusted", () => {
  const run = (basis: string, source?: "pinned" | "configured" | "user-supplied" | null) => ({ anchor: "0x00000000000000000000000000000000000000ee", basis, plain: `the verifier's sentence for ${basis}`, ...(source !== undefined ? { source } : {}) });

  it("is drawn from the verifier's own source, so the chip cannot disagree with its sentence", () => {
    expect(trustOfRun(run("pinned", "pinned"))).toMatchObject({ kind: "pinned", word: "Pinned in this build", plain: "the verifier's sentence for pinned" });
    expect(trustOfRun(run("supplied", "configured"))).toMatchObject({ kind: "configured", word: "Configured for this deployment" });
    expect(trustOfRun(run("user-supplied", "user-supplied"))).toMatchObject({ kind: "user-supplied", word: "Supplied by you" });
    // the source wins over a basis that says something else
    expect(trustOfRun(run("supplied", "user-supplied"))).toMatchObject({ kind: "user-supplied", word: "Supplied by you" });
  });

  it("with no source, is the fixture's own registry or none at all, by the run's basis", () => {
    expect(trustOfRun(run("fixture-declared", null))).toMatchObject({ kind: "fixture", word: "Simulated registry (named by the chain file)" });
    expect(trustOfRun(run("none", null))).toMatchObject({ kind: "none", word: "No trusted registry" });
    expect(trustOfRun(run("none"))).toMatchObject({ kind: "none" });
    expect(trustOfRun(run("something-new"))).toMatchObject({ kind: "none", word: "something-new" });
  });

  it("has a name and a kind of its own for every basis", () => {
    const all = ["pinned", "supplied", "user-supplied", "none", "fixture-declared"];
    expect(new Set(all.map((b) => BASIS[b]!.kind)).size).toBe(5);
    expect(new Set(all.map((b) => BASIS[b]!.word)).size).toBe(5);
    expect(BASIS.configured).toEqual(BASIS.supplied);
  });
});
