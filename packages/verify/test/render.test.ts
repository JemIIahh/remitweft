import { describe, expect, it } from "vitest";
import { fixtureReader } from "@remitweft/chain";
import { TEST_VERIFIER } from "@remitweft/core/testkit";
import { formatQusdc, renderHuman, verdictLine, verifyReport } from "../src/index.js";
import { fakeReader, loadChain, loadReport, rpcDown, verifyFixture } from "./helpers.js";

describe("formatQusdc", () => {
  it.each([
    ["50000000", "50.00"], ["25500000", "25.50"], ["50000", "0.05"], ["1", "0.000001"], ["0", "0.00"], ["123456789", "123.456789"], ["1000000", "1.00"],
    ["340282366920938463463374607431768211455", "340282366920938463463374607431768.211455"],
  ])("%s base units is %s QUSDC", (n, want) => expect(formatQusdc(n)).toBe(want));
  it("leaves anything that is not a whole number alone", () => expect(formatQusdc("1.5")).toBe("1.5"));
});

describe("verdictLine and the banner", () => {
  it("VALID, INVALID with the failed ids, UNDETERMINED with what could not be completed", async () => {
    // a recorded-file pass is never a bare VALID: it says what it rests on
    expect(verdictLine(await verifyFixture("s3-signed"))).toBe("VALID (SIMULATED: local fixture, registry named by the chain file)");
    expect(verdictLine(await verifyFixture("s6-tampered-signer"))).toBe("INVALID — 2 check(s) failed: signatures, anchor");
    expect(verdictLine(await verifyFixture("not-anchored"))).toBe("INVALID — 1 check(s) failed: anchor");
    const down = await verifyReport(loadReport("s3-signed"), {
      reader: fakeReader(loadChain("s3-signed"), { readTransferEvent: async () => { throw rpcDown(); }, readAnchor: async () => { throw rpcDown(); } }),
    });
    expect(verdictLine(down)).toBe("UNDETERMINED — events, anchor could not be completed (the QIE RPC could not be reached, or its sources disagreed)");
  });

  it("the banner is shown for local-fixture results only, above everything else", async () => {
    const local = renderHuman(await verifyFixture("s3-signed"));
    expect(local.startsWith("=")).toBe(true);
    expect(local).toContain("LOCAL FIXTURE — chain facts below come from a recorded/synthetic file, not QIE mainnet.");
    expect(local).toContain(`The registry trusted here is a SIMULATED contract, ${TEST_VERIFIER} (named by the chain file).`);
    const bad = renderHuman(await verifyReport({}, { reader: fixtureReader(loadChain("s3-signed")) }));
    expect(bad).not.toContain("LOCAL FIXTURE");
  });

  it("the Registry line and the banner say where the trusted address came from, in the same words as the check", async () => {
    const run = (o: object) => verifyReport(loadReport("s3-signed"), { reader: fakeReader(loadChain("s3-signed")), trustedAnchor: TEST_VERIFIER, ...o });
    const supplied = renderHuman(await run({}));
    expect(supplied).toContain(`Registry     ${TEST_VERIFIER}  supplied by the person running this verifier (not pinned)`);
    expect(supplied).toContain(`The registry trusted here is a SIMULATED contract, ${TEST_VERIFIER} (supplied by the person running this verifier).`);
    const configured = renderHuman(await run({ trustSource: "configured" }));
    expect(configured).toContain(`Registry     ${TEST_VERIFIER}  configured by whoever deployed this copy of the verifier (not pinned in the code)`);
    expect(configured).toContain("(configured by whoever deployed this copy of the verifier).");
    expect(configured).toContain("is the ReportAnchor configured by whoever deployed this copy of the verifier (not pinned in the code)"); // the ledger check's sentence
    const own = renderHuman(await verifyReport(loadReport("s3-signed"), { reader: fakeReader(loadChain("s3-signed")) }));
    expect(own).toContain(`Registry     ${TEST_VERIFIER}  named by the chain file as the registry it trusts`);
  });

  it("an invalid result shows no invoice table, and a valid one shows both CHAIN and SIGNER tags", async () => {
    expect(renderHuman(await verifyFixture("s6-tampered-amount"))).not.toContain("Invoices");
    const s4 = renderHuman(await verifyFixture("s4-partial-referenced"));
    expect(s4).toContain("reference carried in the payment's calldata");
    const s3 = renderHuman(await verifyFixture("s3-signed"));
    expect(s3).toMatch(/SIGNER {1,}50\.00 {2}from tx 0x[0-9a-f]{8}…[0-9a-f]{4} #0, signed by 0x/);
  });
});
