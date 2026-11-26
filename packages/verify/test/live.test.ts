import { describe, expect, it } from "vitest";
import { createChainReader } from "@remitweft/chain";
import { TEST_VERIFIER } from "@remitweft/core/testkit";
import { verifyReport } from "../src/index.js";
import { check, problems, statuses } from "./helpers.js";
import { mainnetSmokeReport } from "./mainnet-report.js";

// Live network: RUN_NET=1 pnpm --filter remitweft-verify test -- live
describe.skipIf(!process.env.RUN_NET)("LIVE smoke against QIE mainnet (third-party transfer, made-up verifier)", () => {
  it("re-reads the real transfer (CHAIN passes); the made-up registry has no code, so payers and anchor fail with no_contract", async () => {
    const report = mainnetSmokeReport();
    expect(report.mode).toBe("mainnet");
    // the made-up verifier address is passed as the trusted anchor: the pin passes, and the (non-existent) registry is then really read
    const r = await verifyReport(report, { reader: createChainReader(), trustedAnchor: TEST_VERIFIER });
    console.log(JSON.stringify({ verdict: r.verdict, statuses: statuses(r), sources: r.sources, events: check(r, "events").plain, payers: check(r, "payers").plain, anchor: check(r, "anchor").plain }, null, 2));
    expect(check(r, "events")).toMatchObject({ status: "pass", label: "CHAIN" });
    expect(check(r, "payers")).toMatchObject({ status: "fail", codes: ["no_contract"], label: "CHAIN" });
    expect(check(r, "anchor")).toMatchObject({ status: "fail", codes: ["no_contract"] });
    expect(r.verdict).toBe("invalid");
    expect(problems(r)).toEqual({ payers: ["no_contract"], anchor: ["no_contract"] });
    expect(r.sources?.min).toBeGreaterThanOrEqual(1);
  }, 120_000);

  it("a mainnet report with no trusted anchor is UNDETERMINED even with a healthy live reader, and nothing is read from the registry", async () => {
    const r = await verifyReport(mainnetSmokeReport(), { reader: createChainReader() });
    expect(r.verdict).toBe("undetermined");
    expect(check(r, "ledger")).toMatchObject({ status: "unknown", codes: ["no_trusted_anchor"] });
    expect(check(r, "payers").status).toBe("skip");
    expect(check(r, "anchor").status).toBe("skip");
  }, 120_000);
});
