import { describe, expect, it } from "vitest";
import { createChainReader } from "@remitweft/chain";
import { verifyReport } from "../src/index.js";
import { check, problems, statuses } from "./helpers.js";
import { mainnetSmokeReport } from "./mainnet-report.js";

// Live network: RUN_NET=1 pnpm --filter remitweft-verify test -- live
describe.skipIf(!process.env.RUN_NET)("LIVE smoke against QIE mainnet (third-party transfer, made-up verifier)", () => {
  it("re-reads the real transfer (CHAIN passes) and fails the anchor with no_contract", async () => {
    const report = mainnetSmokeReport();
    expect(report.mode).toBe("mainnet");
    const r = await verifyReport(report, { reader: createChainReader() });
    console.log(JSON.stringify({ verdict: r.verdict, statuses: statuses(r), sources: r.sources, events: check(r, "events").plain, anchor: check(r, "anchor").plain }, null, 2));
    expect(check(r, "events")).toMatchObject({ status: "pass", label: "CHAIN" });
    expect(check(r, "anchor")).toMatchObject({ status: "fail", codes: ["no_contract"] });
    expect(r.verdict).toBe("invalid");
    expect(problems(r)).toEqual({ anchor: ["no_contract"] });
    expect(r.sources?.min).toBeGreaterThanOrEqual(1);
  }, 120_000);
});
