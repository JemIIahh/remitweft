import { describe, expect, it } from "vitest";
import { stateFromReport } from "./report-state";
import { loadBundledFixtures } from "./bundled";

describe("stateFromReport: a report becomes a ledger without ever throwing", () => {
  const garbage: unknown[] = [undefined, null, 0, "text", [], {}, { mode: "mainnet" }, { schema: "remitweft.report/v1", ledger: null }, [[[[]]]], { a: { b: { c: {} } } }];
  it.each(garbage.map((g, i) => [i, g]))("garbage #%i is { ok: false, code: report_invalid, plain }", (_i, g) => {
    let r: ReturnType<typeof stateFromReport> | undefined;
    expect(() => (r = stateFromReport(g as never))).not.toThrow();
    expect(r).toMatchObject({ ok: false, code: "report_invalid" });
    expect(r!.ok === false && r!.plain).toMatch(/isn't a well-formed RemitWeft report/);
  });

  it("every bundled fixture report loads, and an unknown field makes the same report refuse", async () => {
    for (const f of await loadBundledFixtures()) {
      expect(stateFromReport(f.report as never).ok, f.id).toBe(true);
      const withExtra = JSON.parse(JSON.stringify(f.report)) as { events: Array<Record<string, unknown>> };
      if (withExtra.events[0]) {
        withExtra.events[0].surprise = true;
        expect(stateFromReport(withExtra as never), f.id).toMatchObject({ ok: false, code: "report_invalid" });
      }
    }
  });
});
