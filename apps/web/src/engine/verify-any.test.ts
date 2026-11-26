import { describe, expect, it } from "vitest";
import { engine } from "./index";
import { KNOWN, loadBundledFixtures } from "./bundled";
import { verifyAnyReport, verifyAnyReportText } from "./verify-any";
import { resolveTrustedAnchor } from "./anchor";
import { createLiveChain } from "./rpc";
import { FakeQie } from "../workspace/fake-qie";
import { createLedger, ledgerIdOf, toReport } from "@remitweft/core";

describe("bundled fixtures", () => {
  it("lists every known fixture in a fixed order, each with its chain file", async () => {
    const list = await engine.fixtures();
    expect(list.map((f) => f.id)).toEqual(Object.keys(KNOWN));
    expect(list.filter((f) => f.expect === "valid").map((f) => f.id)).toEqual(["s1-ambiguous", "s3-signed", "s4-partial-referenced", "contract-payer", "superseded"].sort((x, y) => Object.keys(KNOWN).indexOf(x) - Object.keys(KNOWN).indexOf(y)));
    for (const f of list) {
      expect(f.title.length).toBeGreaterThan(3);
      expect(f.reportText.length).toBeGreaterThan(100);
      expect(f.chainFixtureText).toContain("remitweft.chain-fixture");
    }
  });

  it("every fixture verifies to the verdict it is labelled with, through the object API and the raw-text API", async () => {
    for (const f of await loadBundledFixtures()) {
      const byObject = await engine.verifyReport(f.report, { chainFixture: f.chainFixture });
      const byText = await engine.verifyReportText(f.reportText, { chainFixtureText: f.chainFixtureText });
      expect(byObject.verdict, `${f.id} (object)`).toBe(f.expect);
      expect(byText.verdict, `${f.id} (text)`).toBe(f.expect);
      expect(byText.mode).toBe("local-fixture");
      if (f.expect === "invalid") expect(byText.checks.some((c) => c.status === "fail"), f.id).toBe(true);
      if (f.expect === "valid") expect(byText.statuses.length, f.id).toBeGreaterThan(0);
    }
  });

  it("names the failing check for the known-bad ones", async () => {
    const byId = Object.fromEntries((await engine.fixtures()).map((f) => [f.id, f]));
    const failing = async (id: string) => (await engine.verifyReport(byId[id]!.report, { chainFixture: byId[id]!.chainFixture })).checks.filter((c) => c.status === "fail").map((c) => c.id);
    expect(await failing("s2-double-allocation")).toEqual(["accounting"]);
    expect(await failing("s6-extra-allocation")).toEqual(["anchor"]);
    expect(await failing("event-not-on-chain")).toContain("events");
  });
});

describe("the two attacks the registry and the payer binding stop", () => {
  it("fixtures() lists wrong-verifier and payer-not-bound, both labelled invalid, after the others", async () => {
    const list = await engine.fixtures();
    const ids = list.map((f) => f.id);
    expect(ids).toContain("wrong-verifier");
    expect(ids).toContain("payer-not-bound");
    expect(ids.indexOf("wrong-verifier")).toBeGreaterThan(ids.indexOf("event-not-on-chain"));
    for (const id of ["wrong-verifier", "payer-not-bound"]) {
      const f = list.find((x) => x.id === id)!;
      expect(f.expect).toBe("invalid");
      expect(f.title.length).toBeGreaterThan(3);
      expect(f.chainFixtureText).toContain("remitweft.chain-fixture");
    }
  });

  it.each([
    ["wrong-verifier", "ledger", "wrong_verifier"],
    ["payer-not-bound", "payers", "payer_not_bound"],
  ])("%s verifies INVALID, and only the %s check fails, with %s", async (id, check, code) => {
    const f = (await engine.fixtures()).find((x) => x.id === id)!;
    for (const r of [await engine.verifyReport(f.report, { chainFixture: f.chainFixture }), await engine.verifyReportText(f.reportText, { chainFixtureText: f.chainFixtureText })]) {
      expect(r.verdict).toBe("invalid");
      expect(r.ok).toBe(false);
      expect(r.checks.filter((c) => c.status === "fail").map((c) => c.id)).toEqual([check]);
      expect(r.checks.find((c) => c.id === check)!.codes).toContain(code);
      expect(r.checks.find((c) => c.id === check)!.plain.length).toBeGreaterThan(20);
      expect(r.statuses).toEqual([]);
    }
  });
});

describe("the two rules fixtures the verify page lists", () => {
  it("displaced-signature and duplicate-uetr are listed, labelled invalid, and fail exactly the checks the fixtures' README names", async () => {
    const list = await engine.fixtures();
    for (const id of ["displaced-signature", "duplicate-uetr"]) {
      const f = list.find((x) => x.id === id);
      expect(f, id).toBeDefined();
      expect(f!.expect).toBe("invalid");
      expect(f!.title.length).toBeGreaterThan(3);
      expect(f!.shows.length).toBeGreaterThan(20);
    }
    const failing = async (id: string) => {
      const f = list.find((x) => x.id === id)!;
      const r = await engine.verifyReportText(f.reportText, { chainFixtureText: f.chainFixtureText });
      return { verdict: r.verdict, failed: r.checks.filter((c) => c.status === "fail").map((c) => [c.id, ...(c.codes ?? [])]) };
    };
    const displaced = await failing("displaced-signature");
    expect(displaced.verdict).toBe("invalid");
    expect(displaced.failed.flat()).toEqual(expect.arrayContaining(["references", "reference_displaced"]));
    const dup = await failing("duplicate-uetr");
    expect(dup.verdict).toBe("invalid");
    expect(dup.failed.flat()).toEqual(expect.arrayContaining(["accounting", "duplicate_uetr"]));
  });
});

describe("whose registry a local-fixture report trusts", () => {
  const s3 = async () => (await loadBundledFixtures()).find((f) => f.id === "s3-signed")!;

  it("the dropped chain file's own trustedAnchor, never the report: the result says so and names a SIMULATED registry", async () => {
    const f = await s3();
    const r = await engine.verifyReportText(f.reportText, { chainFixtureText: f.chainFixtureText });
    expect(r.verdict).toBe("valid");
    expect(r.trust).toMatchObject({ basis: "fixture-declared", anchor: (f.chainFixture as { trustedAnchor: string }).trustedAnchor });
    expect(r.trust!.plain).toMatch(/SIMULATED contract named by the recorded chain file/);
  });

  it("a chain file that names no trusted registry leaves it undetermined, with the verifier's own reason", async () => {
    const f = await s3();
    const { trustedAnchor: _drop, ...bare } = f.chainFixture as Record<string, unknown>;
    const r = await engine.verifyReport(f.report, { chainFixture: bare });
    expect(r.verdict).toBe("undetermined");
    expect(r.ok).toBe(false);
    expect(r.checks.find((c) => c.id === "ledger")).toMatchObject({ status: "unknown", code: "no_trusted_anchor" });
    expect(r.checks.find((c) => c.id === "ledger")!.plain).toMatch(/chain file names no trusted registry/);
    expect(r.statuses).toEqual([]);
    expect(r.trust).toMatchObject({ anchor: null, basis: "none" });
    expect(r.trust!.plain).toMatch(/No registry is trusted/);
  });

  it("a report that names a different registry than its chain file is rejected: wrong_verifier, nothing read from either", async () => {
    const f = await s3();
    const moved = { ...(f.report as Record<string, unknown>), verifier: "0x00000000000000000000000000000000000000bb" };
    const r = await engine.verifyReport(moved, { chainFixture: f.chainFixture });
    expect(r.verdict).toBe("invalid");
    expect(r.checks.find((c) => c.id === "ledger")!.code).toBe("wrong_verifier");
  });

  it("the mainnet ReportAnchor configured for this site is never offered to a local-fixture report", async () => {
    const f = await s3();
    // a site that trusts some real registry must still verify the bundled fixtures against their own simulated one
    const r = await verifyAnyReport(f.report, { chainFixture: f.chainFixture }, { trustedAnchor: undefined });
    expect(r.verdict).toBe("valid");
  });
});

describe("untrusted input never throws", () => {
  const garbage: unknown[] = [undefined, null, 0, "text", [], {}, { mode: "mainnet" }, { mode: "local-fixture" }, { schema: "remitweft.report/v1" }, [[[[]]]], { a: { b: { c: {} } } }];
  it.each(garbage.map((g, i) => [i, g]))("object #%i comes back as an invalid report with the format check failed", async (_i, g) => {
    const r = await verifyAnyReport(g, {}, { chain: createLiveChain({ reader: new FakeQie().port() }) });
    expect(r.verdict).toBe("invalid");
    expect(r.ok).toBe(false);
    expect(r.checks.find((c) => c.id === "schema")!.status).toBe("fail");
    expect(r.checks.filter((c) => c.id !== "schema").every((c) => c.status === "skip")).toBe(true);
    expect(r.statuses).toEqual([]);
  });

  it.each(["", "not json at all", "{", "[1,2", "\u0000\u0001", "{\"a\":1}{\"b\":2}"])("text %j is an invalid report, not an exception", async (t) => {
    const r = await engine.verifyReportText(t);
    expect(r.verdict).toBe("invalid");
    expect(r.checks.find((c) => c.id === "schema")!.status).toBe("fail");
  });

  it("a key that appears twice in one object is a format failure", async () => {
    const f = (await engine.fixtures())[0]!;
    const dup = f.reportText.replace('"mode": "local-fixture",', '"mode": "local-fixture",\n  "mode": "local-fixture",');
    expect(dup).not.toBe(f.reportText);
    const r = await engine.verifyReportText(dup, { chainFixtureText: f.chainFixtureText });
    expect(r.verdict).toBe("invalid");
    expect(r.checks.find((c) => c.id === "schema")!.plain).toMatch(/more than once|appears/i);
  });
});

describe("a local-fixture report needs its chain file", () => {
  it("without it the verdict is undetermined and the text says the chain file is needed, never valid", async () => {
    const f = (await engine.fixtures()).find((x) => x.id === "s3-signed")!;
    for (const r of [await engine.verifyReport(f.report), await engine.verifyReportText(f.reportText)]) {
      expect(r.verdict).toBe("undetermined");
      expect(r.ok).toBe(false);
      expect(r.statuses).toEqual([]);
      expect(r.summary).toMatch(/chain file/i);
      expect(r.checks.find((c) => c.id === "events")).toMatchObject({ status: "unknown" });
      expect(r.checks.find((c) => c.id === "events")!.plain).toMatch(/chain file/i);
    }
  });

  it("a chain file that is not usable is said plainly, and is not a pass", async () => {
    const f = (await engine.fixtures()).find((x) => x.id === "s3-signed")!;
    const notJson = await engine.verifyReportText(f.reportText, { chainFixtureText: "{nope" });
    expect(notJson.verdict).toBe("undetermined");
    expect(notJson.summary).toMatch(/chain file isn't valid JSON/);
    const wrong = await engine.verifyReport(f.report, { chainFixture: { schema: "something else" } });
    expect(wrong.verdict).toBe("undetermined");
    expect(wrong.summary).toMatch(/chain file couldn't be used/);
  });

  it("a chain file for a different report cannot make it valid", async () => {
    const list = await engine.fixtures();
    const a = list.find((x) => x.id === "s3-signed")!;
    const b = list.find((x) => x.id === "s4-partial-referenced")!;
    const r = await engine.verifyReport(a.report, { chainFixture: b.chainFixture });
    expect(r.verdict).not.toBe("valid");
  });
});

describe("the trusted ReportAnchor", () => {
  const A = "0x1111111111111111111111111111111111111111";
  const B = "0x2222222222222222222222222222222222222222";

  it("resolves pinned, then configured, then none; the zero address and junk are none", () => {
    expect(resolveTrustedAnchor({ pinned: A, configured: B })).toEqual({ address: A, trust: "pinned" });
    expect(resolveTrustedAnchor({ pinned: null, configured: B })).toEqual({ address: B, trust: "configured" });
    expect(resolveTrustedAnchor({ pinned: null, configured: undefined })).toEqual({ address: null, trust: "none" });
    expect(resolveTrustedAnchor({ pinned: null, configured: "0x" + "0".repeat(40) })).toEqual({ address: null, trust: "none" });
    expect(resolveTrustedAnchor({ pinned: null, configured: "0xnot-an-address" })).toEqual({ address: null, trust: "none" });
    expect(resolveTrustedAnchor({ pinned: A.toUpperCase().replace("0X", "0x"), configured: B }).address).toBe(A);
  });

  const mainnetReport = () => {
    const owner = "0x00000000000000000000000000000000000000a1" as const;
    const salt = ("0x" + "11".repeat(32)) as `0x${string}`;
    const state = createLedger({ ledger: { id: ledgerIdOf(owner, salt), owner, salt, payers: [owner], signers: [owner] }, verifier: B, mode: "mainnet" });
    return toReport(state, { seq: 1, prevReportHash: null, nonce: ("0x" + "22".repeat(32)) as `0x${string}`, createdAt: "2026-01-01T00:00:00.000Z" });
  };
  const chain = () => createLiveChain({ reader: new FakeQie().port() });

  it("a mainnet report is undetermined when nothing is trusted, even though the report names a contract", async () => {
    const r = await verifyAnyReport(mainnetReport(), {}, { chain: chain(), trustedAnchor: { address: null, trust: "none" } });
    expect(r.verdict).toBe("undetermined");
    expect(r.ok).toBe(false);
    expect(r.statuses).toEqual([]);
    const text = r.checks.map((c) => c.plain).join(" ");
    expect(text).toMatch(/trusted ReportAnchor|registry named in/i);
  });

  it("a mainnet report naming a different contract than the trusted one is not accepted", async () => {
    const r = await verifyAnyReport(mainnetReport(), {}, { chain: chain(), trustedAnchor: { address: A, trust: "configured" } });
    expect(r.verdict).toBe("invalid");
    expect(r.checks.find((c) => c.id === "ledger")!.status).toBe("fail");
    expect(r.checks.find((c) => c.id === "ledger")!.code).toBe("wrong_verifier");
  });
});
