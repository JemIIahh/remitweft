import { describe, expect, it } from "vitest";
import { checkReportRules, fromReport, parseReport, summarize } from "@remitweft/core";
import { TWO_EQUAL, makeEnv, painXml } from "./helpers.js";

describe("importing a file that is partly new and partly a conflict", () => {
  it("applies the new instruction, rejects the conflicting one, and the report still passes the engine's rules", async () => {
    const env = makeEnv();
    await env.init();
    env.write("two.xml", TWO_EQUAL);
    await env.run(["import", "two.xml", "--source", "sample"]);
    // same MsgId: INV-A changed (conflict), INV-B identical (ignored), INV-Z new (added)
    env.write("mixed.xml", painXml({
      msgId: "MSG-1",
      items: [
        { e2e: "INV-A", amount: "9.00", uetr: "3f1b6a52-8c0e-4d7a-9b21-5e4c7d0a1f10" },
        { e2e: "INV-B", amount: "5.00", uetr: "9d2e4c71-1a6b-4f38-8e05-7b3a2c9d4e21" },
        { e2e: "INV-Z", amount: "1.00", uetr: "11111111-2222-4333-8444-555555555555" },
      ],
    }));
    const r = await env.run(["import", "mixed.xml", "--source", "sample", "--json"]);
    expect(r.code).toBe(1);
    expect(r.json()).toMatchObject({ added: ["INV-Z"], ignored: ["INV-B"], conflicts: [{ endToEndId: "INV-A", code: "instruction_conflict" }] });

    const ws = JSON.parse(env.read("remitweft.ledger.json")).report;
    const rules = await checkReportRules(parseReport(JSON.stringify(ws)));
    expect(rules.failures).toEqual([]);
    const view = summarize(fromReport(ws));
    expect(view.invoices.map((i) => `${i.endToEndId}:${i.amount}`)).toEqual(["INV-A:5000000", "INV-B:5000000", "INV-Z:1000000"]);

    // importing the mixed file again changes nothing more
    const before = env.read("remitweft.ledger.json");
    const again = await env.run(["import", "mixed.xml", "--source", "sample", "--json"]);
    expect(again.json()).toMatchObject({ added: [], ignored: ["INV-B", "INV-Z"], changed: false });
    expect(env.read("remitweft.ledger.json")).toBe(before);
  });
});
