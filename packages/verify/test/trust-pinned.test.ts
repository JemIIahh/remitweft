/**
 * The trust-source scenarios that need an address pinned in the build. REPORT_ANCHOR is null in the real constants until the
 * contract is deployed, so it is replaced here (vi.mock) by the testkit's registry address, which is also the verifier of the
 * hand-made mainnet report the scenarios use.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@remitweft/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@remitweft/core")>();
  return { ...real, REPORT_ANCHOR: "0x00000000000000000000000000000000000000aa" as const };
});

import { TEST_VERIFIER } from "@remitweft/core/testkit";
import { REPORT_ANCHOR } from "@remitweft/core";
import { TrustSourceError, renderHuman, verifyReport } from "../src/index.js";
import { pinnedProblems, mainnetReader } from "./trust-scenarios.js";
import { mainnetSmokeReport } from "./mainnet-report.js";

describe("an address pinned in the build is the only one that can be called pinned", () => {
  it("the mock is in effect (REPORT_ANCHOR is the testkit registry)", () => {
    expect(REPORT_ANCHOR).toBe(TEST_VERIFIER);
  });

  it("every scenario passes on the real verifier", async () => {
    expect(await pinnedProblems(verifyReport, TEST_VERIFIER)).toEqual([]);
  });

  it("the human output says pinned in this build, and the typed error is exported", async () => {
    const report = mainnetSmokeReport();
    const r = await verifyReport(report, { reader: mainnetReader(report), trustedAnchor: TEST_VERIFIER });
    expect(renderHuman(r)).toContain(`Registry     ${TEST_VERIFIER}  pinned in this build`);
    await expect(verifyReport(report, { reader: mainnetReader(report), trustedAnchor: "0x00000000000000000000000000000000000000bb", trustSource: "pinned" })).rejects.toBeInstanceOf(TrustSourceError);
  });
});
