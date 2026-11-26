/**
 * The verifier never trusts the rule engine to behave: a throw from it is "could not find out", never a crash and never a
 * pass, and the engine's own registry check must agree with the verifier's pin. The engine is replaced here (vi.mock) by
 * a thin wrapper that can be told to misbehave; every other test uses the real one.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const engine = vi.hoisted(() => ({ rebuild: "real" as "real" | "input-error" | "crash", rules: "real" as "real" | "wrong-verifier" | "no-wrong-verifier" | "throws" }));

vi.mock("@remitweft/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@remitweft/core")>();
  return {
    ...real,
    fromReport: (r: Parameters<typeof real.fromReport>[0]) => {
      if (engine.rebuild === "input-error") throw new real.LedgerInputError("report_invalid", "1 problem(s): ledger.payers: must be sorted and free of duplicates");
      if (engine.rebuild === "crash") throw new TypeError("engine bug");
      return real.fromReport(r);
    },
    checkReportRules: async (r: Parameters<typeof real.checkReportRules>[0], o?: Parameters<typeof real.checkReportRules>[1]) => {
      if (engine.rules === "throws") throw new Error("engine bug");
      const out = await real.checkReportRules(r, o);
      if (engine.rules === "wrong-verifier") return { ok: false, failures: [...out.failures, { code: "wrong_verifier", message: "report.verifier is not the expected registry" }] };
      if (engine.rules === "no-wrong-verifier") return { ok: out.failures.filter((f) => f.code !== "wrong_verifier").length === 0, failures: out.failures.filter((f) => f.code !== "wrong_verifier") };
      return out;
    },
  };
});

import { OTHER_VERIFIER, TEST_VERIFIER } from "@remitweft/core/testkit";
import { verifyReport } from "../src/index.js";
import { check, fakeReader, loadChain, loadReport, problems, statuses } from "./helpers.js";

beforeEach(() => {
  engine.rebuild = "real";
  engine.rules = "real";
});

describe("the rule engine cannot crash the verifier or turn a failure into a pass", () => {
  it("baseline: with the real engine the valid fixture is valid", async () => {
    expect((await verifyReport(loadReport("s3-signed"), { reader: fakeReader(loadChain("s3-signed")) })).verdict).toBe("valid");
  });

  it("an engine that refuses to rebuild an accepted report (LedgerInputError) is a malformed_report failure on the result check, never a crash", async () => {
    engine.rebuild = "input-error";
    const r = await verifyReport(loadReport("s3-signed"), { reader: fakeReader(loadChain("s3-signed")) });
    expect(r.verdict).toBe("invalid");
    expect(check(r, "result")).toMatchObject({ status: "fail", codes: ["malformed_report"] });
    expect(r.view).toBeNull();
  });

  it("any other engine crash while rebuilding is verifier_error: unknown, so UNDETERMINED, never valid", async () => {
    engine.rebuild = "crash";
    const r = await verifyReport(loadReport("s3-signed"), { reader: fakeReader(loadChain("s3-signed")) });
    expect(r.verdict).toBe("undetermined");
    expect(check(r, "result")).toMatchObject({ status: "unknown", codes: ["verifier_error"] });
    expect(r.view).toBeNull();
  });

  it("an engine that throws instead of judging the rules leaves the rule checks unknown, never passed", async () => {
    engine.rules = "throws";
    const r = await verifyReport(loadReport("s3-signed"), { reader: fakeReader(loadChain("s3-signed")) });
    expect(r.verdict).toBe("undetermined");
    expect(problems(r)).toMatchObject({ references: ["verifier_error"], signatures: ["verifier_error"], accounting: ["verifier_error"] });
  });
});

describe("the engine's registry check and the verifier's own pin must agree", () => {
  it("the engine says the registry is wrong while the pin says it is trusted: a disagreement, which fails (never a pass) and says so", async () => {
    engine.rules = "wrong-verifier";
    const reader = fakeReader(loadChain("s3-signed"));
    const r = await verifyReport(loadReport("s3-signed"), { reader, trustedAnchor: TEST_VERIFIER });
    expect(r.verdict).toBe("invalid");
    expect(check(r, "ledger").codes).toEqual(expect.arrayContaining(["wrong_verifier", "verifier_error"]));
  });

  it("the pin says the registry is wrong while the engine says nothing: a disagreement too (the verifier's own check still fails the report)", async () => {
    engine.rules = "no-wrong-verifier";
    const reader = fakeReader(loadChain("wrong-verifier"));
    const r = await verifyReport(loadReport("wrong-verifier"), { reader });
    expect(r.verdict).toBe("invalid");
    expect(check(r, "ledger").codes).toEqual(expect.arrayContaining(["wrong_verifier", "verifier_error"]));
    expect(reader.registries).toEqual([]); // and nothing was read from the registry the report names
  });

  it("when both agree (right registry, wrong registry) there is no disagreement", async () => {
    const ok = await verifyReport(loadReport("s3-signed"), { reader: fakeReader(loadChain("s3-signed")) });
    expect(statuses(ok)).toBe("schema:pass ledger:pass payers:pass events:pass references:pass signatures:pass accounting:pass anchor:pass result:pass");
    const bad = await verifyReport(loadReport("wrong-verifier"), { reader: fakeReader(loadChain("wrong-verifier")) });
    expect(check(bad, "ledger").codes).toEqual(["wrong_verifier"]);
    const told = await verifyReport(loadReport("wrong-verifier"), { reader: fakeReader(loadChain("wrong-verifier"), { trustedAnchor: null }), trustedAnchor: OTHER_VERIFIER });
    expect(told.verdict).toBe("valid");
  });
});
