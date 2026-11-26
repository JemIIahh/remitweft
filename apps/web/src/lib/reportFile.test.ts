import { describe, expect, it } from "vitest";
import { engine } from "../engine";
import { ANCHOR_NOT_DEPLOYED, TRUST_MEANING, TRUST_WORD, anchorAddress, trustedAnchor } from "./anchor";
import { chainFileOf, classifyFile, pairSavedNote, parseReportFile, withoutBom } from "./reportFile";

describe("parseReportFile", () => {
  it("reads the report the app downloads", async () => {
    const session = await engine.open("S6");
    const parsed = parseReportFile(JSON.stringify(session.report()));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.facts).toMatchObject({ schema: "remitweft.report/v1", mode: "local-fixture", instructions: 2, events: 1, allocations: 1, references: 0 });
    expect(parsed.facts.ledgerId).toMatch(/^0x[0-9a-f]{64}$/);
  });
  it("says plainly what is wrong with anything else", () => {
    expect(parseReportFile("<xml/>")).toMatchObject({ ok: false, error: expect.stringContaining("not JSON") });
    expect(parseReportFile("[1,2]")).toMatchObject({ ok: false, error: expect.stringContaining("one object") });
    expect(parseReportFile('{"schema":"other/v2"}')).toMatchObject({ ok: false, error: expect.stringContaining('"other/v2"') });
    expect(parseReportFile("{}")).toMatchObject({ ok: false, error: expect.stringContaining("missing") });
  });
  it("counts nothing it cannot see", () => {
    const parsed = parseReportFile('{"schema":"remitweft.report/v1","batches":"no","events":null}');
    expect(parsed.ok && parsed.facts).toMatchObject({ mode: "unknown", ledgerId: null, seq: null, instructions: 0, events: 0, allocations: 0 });
  });
});

describe("classifyFile", () => {
  it("tells a report from the chain file that goes with it, by what each says it is", () => {
    expect(classifyFile("a.json", '{"schema":"remitweft.report/v1"}')).toBe("report");
    expect(classifyFile("b.json", '{"schema":"remitweft.chain-fixture/v1"}')).toBe("chain");
  });
  it("falls back on the name, and otherwise leaves it to the verifier", () => {
    expect(classifyFile("s3-signed.chain.json", "not json")).toBe("chain");
    expect(classifyFile("report.json", "not json")).toBe("other");
    expect(classifyFile("x.json", "[]")).toBe("other");
  });
});

describe("the trusted anchor", () => {
  it("is not deployed until a real address is pinned or configured", () => {
    expect(anchorAddress(trustedAnchor({ pinned: null, configured: undefined }))).toBeNull();
    expect(anchorAddress(trustedAnchor({ pinned: null, configured: "" }))).toBeNull();
    expect(anchorAddress(trustedAnchor({ pinned: null, configured: "not-an-address" }))).toBeNull();
    expect(anchorAddress(trustedAnchor({ pinned: "0x0000000000000000000000000000000000000000", configured: "0x0000000000000000000000000000000000000000" }))).toBeNull();
    expect(trustedAnchor({ pinned: null, configured: undefined }).trust).toBe("none");
    expect(ANCHOR_NOT_DEPLOYED).toBe("not deployed yet");
  });
  it("is the configured address once one is, and says how it is trusted", () => {
    const info = trustedAnchor({ pinned: null, configured: " 0x5e1f0a9c3b7d2468e0f1a2b3c4d5e6f708192a3b " });
    expect(anchorAddress(info)).toBe("0x5e1f0a9c3b7d2468e0f1a2b3c4d5e6f708192a3b");
    expect(TRUST_WORD[info.trust]).toBe("Configured for this deployment");
  });
  it("prefers the address pinned in the core package to the configured one", () => {
    const info = trustedAnchor({ pinned: "0x91d0b3a47e5c2f68a1d9e03b7c45f2a86d1e0c37", configured: "0x5e1f0a9c3b7d2468e0f1a2b3c4d5e6f708192a3b" });
    expect(anchorAddress(info)).toBe("0x91d0b3a47e5c2f68a1d9e03b7c45f2a86d1e0c37");
    expect(TRUST_WORD[info.trust]).toBe("Pinned in this build");
  });
  it("has words for every kind of trust", () => {
    for (const trust of ["pinned", "configured", "user-supplied", "none"] as const) {
      expect(TRUST_WORD[trust].length).toBeGreaterThan(3);
      expect(TRUST_MEANING[trust].endsWith(".")).toBe(true);
    }
  });
});

describe("a fixture ledger's pair of files", () => {
  it("is the session's report and its chain file: together VALID, the report alone not", async () => {
    const session = await engine.open("S6");
    const chain = chainFileOf(session);
    expect(chain).not.toBeNull();
    expect(classifyFile("chain.json", chain!)).toBe("chain");
    const report = `${JSON.stringify(session.report(), null, 2)}\n`;
    expect(classifyFile("report.json", report)).toBe("report");
    expect((await engine.verifyReportText(report, { chainFixtureText: chain! })).verdict).toBe("valid");
    expect((await engine.verifyReportText(report)).verdict).not.toBe("valid");
  });
  it("is absent where a session has no chain file, and never throws", () => {
    expect(chainFileOf(null)).toBeNull();
    expect(chainFileOf({})).toBeNull();
    expect(chainFileOf({ chainFixtureText: () => null })).toBeNull();
    expect(chainFileOf({ chainFixtureText: () => "  " })).toBeNull();
    expect(
      chainFileOf({
        chainFixtureText: () => {
          throw new Error("no");
        },
      }),
    ).toBeNull();
  });
  it("says which file is still missing, and which to save again after a change", () => {
    expect(pairSavedNote("report.json", { saved: false, stale: false })).toBe("Saved report.json. Save chain.json too: the command reads both.");
    expect(pairSavedNote("chain.json", { saved: true, stale: false })).toBe("Saved chain.json. With report.json, that is the pair the command reads.");
    expect(pairSavedNote("chain.json", { saved: true, stale: true })).toBe("Saved chain.json. The ledger changed since report.json was saved: save that again, so the two match.");
  });
});

describe("a file that begins with a byte-order mark", () => {
  const BOM = String.fromCharCode(0xfeff);

  it("is read as what it is: the mark is not a reason to call it not JSON", async () => {
    const session = await engine.open("S6");
    const report = `${BOM}${JSON.stringify(session.report())}`;
    const chain = `${BOM}${chainFileOf(session)}`;
    expect(report.charCodeAt(0)).toBe(0xfeff);
    const parsed = parseReportFile(report);
    expect(parsed.ok).toBe(true);
    expect(classifyFile("anything.json", report)).toBe("report");
    expect(classifyFile("anything.json", chain)).toBe("chain");
    expect(withoutBom(report).startsWith("{")).toBe(true);
    expect(withoutBom("{}")).toBe("{}");
    // the verifier reads the report's text as it is, mark and all; the chain file is only data, so the page hands it over without its mark
    expect((await engine.verifyReportText(report, { chainFixtureText: withoutBom(chain) })).verdict).toBe("valid");
  });

  it("is still refused when what follows the mark is not JSON", () => {
    expect(parseReportFile(`${BOM}not json`)).toMatchObject({ ok: false });
    expect(classifyFile("x.json", `${BOM}[]`)).toBe("other");
  });
});
