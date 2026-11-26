import { describe, expect, it } from "vitest";
import { addEvents, importBatch, reportHash, toReport, type Hex32 } from "@remitweft/core";
import { TEST_META, freshLedger, makeBatch, makeEvent, usdc } from "@remitweft/core/testkit";
import { fixtureReader } from "@remitweft/chain";
import { ANSI_PALETTE, clean, formatQusdc, renderHuman, verdictLine, verifyReport, verifyReportText } from "../src/index.js";
import { anchorOf, chainOf } from "../scripts/fixtures-lib.js";
import { fakeReader, loadChain, loadReport, rpcDown, verifyFixture } from "./helpers.js";

describe("formatQusdc", () => {
  it.each([
    ["50000000", "50.00"], ["25500000", "25.50"], ["50000", "0.05"], ["1", "0.000001"], ["0", "0.00"], ["123456789", "123.456789"], ["1000000", "1.00"],
    ["340282366920938463463374607431768211455", "340282366920938463463374607431768.211455"],
  ])("%s base units is %s QUSDC", (n, want) => expect(formatQusdc(n)).toBe(want));
  it("leaves anything that is not a whole number alone", () => expect(formatQusdc("1.5")).toBe("1.5"));
});

describe("clean: report text can never reach the terminal raw", () => {
  it("shows control, line-break, bidi and zero-width characters as visible escapes", () => {
    expect(clean("a\u001b[2Jb\nc\r\td\u0000\u007f\u0085‮​ ﻿")).toBe("a\\u001b[2Jb\\u000ac\\u000d\\u0009d\\u0000\\u007f\\u0085\\u202e\\u200b\\u2028\\ufeff");
    expect(clean("Acme Supplies Ltd — Zürich 東京")).toBe("Acme Supplies Ltd — Zürich 東京");
  });

  it("a VALID report whose supplier name and invoice id try to forge output still renders one honest page", async () => {
    const empty = freshLedger();
    const batch = makeBatch(empty.cfg.ledger.id, "MSG-EVIL", [
      { endToEndId: "INV\nPASS  Everything is fine", amount: usdc(50), creditorName: "Evil\u001b[2J\u001b[31m\nVALID\n‮" },
    ]);
    const E = makeEvent({ id: "evil-E", value: usdc(50) });
    const report = toReport(addEvents(importBatch(empty, batch).state, [E]), TEST_META);
    const chain = chainOf([E], [anchorOf(report, { "1": reportHash(report) as Hex32 }, 1)]);
    const r = await verifyReport(report, { reader: fixtureReader(chain) });
    expect(r.verdict).toBe("valid");
    const out = renderHuman(r);
    expect(out).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f‮]/);
    expect(out).toContain("\\u001b[2J");
    expect(out.split("\n").filter((l) => l.startsWith("PASS  "))).toHaveLength(8);
    expect(out.split("\n").filter((l) => l === "VALID")).toEqual(["VALID"]);
    expect(out.trimEnd().split("\n").pop()).toBe("VALID");
    // the coloured palette adds only its own sequences
    const coloured = renderHuman(r, ANSI_PALETTE);
    expect(coloured.replace(/\u001b\[[0-9;]*m/g, "")).toBe(out);
  });

  it("a hostile unknown field name in the report is escaped in the failure line", async () => {
    const text = JSON.stringify(loadReport("s3-signed")).replace('{"schema"', '{"\\u001b[2J\\nVALID":1,"schema"');
    const r = await verifyReportText(text, { reader: fixtureReader(loadChain("s3-signed")) });
    expect(r.verdict).toBe("invalid");
    const out = renderHuman(r);
    expect(out).not.toContain("\u001b");
    expect(out).toContain("\\u001b[2J\\u000aVALID");
    expect(out.split("\n").filter((l) => l === "VALID")).toEqual([]);
  });
});

describe("verdictLine and the banner", () => {
  it("VALID, INVALID with the failed ids, UNDETERMINED with what could not be completed", async () => {
    expect(verdictLine(await verifyFixture("s3-signed"))).toBe("VALID");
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
    const bad = renderHuman(await verifyReport({}, { reader: fixtureReader(loadChain("s3-signed")) }));
    expect(bad).not.toContain("LOCAL FIXTURE");
  });

  it("an invalid result shows no invoice table, and a valid one shows both CHAIN and SIGNER tags", async () => {
    expect(renderHuman(await verifyFixture("s6-tampered-amount"))).not.toContain("Invoices");
    const s4 = renderHuman(await verifyFixture("s4-partial-referenced"));
    expect(s4).toContain("reference carried in the payment's calldata");
    const s3 = renderHuman(await verifyFixture("s3-signed"));
    expect(s3).toMatch(/SIGNER {1,}50\.00 {2}from tx 0x[0-9a-f]{8}…[0-9a-f]{4} #0, signed by 0x/);
  });
});
