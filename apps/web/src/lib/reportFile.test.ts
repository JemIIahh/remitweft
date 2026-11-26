import { describe, expect, it } from "vitest";
import { engine } from "../engine";
import { ANCHOR_NOT_DEPLOYED, TRUST_MEANING, TRUST_WORD, anchorAddress, trustedAnchor } from "./anchor";
import { CHAIN_FILE_BOM, chainFileOf, classifyFile, hasBom, pairSavedNote, parseReportFile, readFileText, sortDropped, withoutBom } from "./reportFile";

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

describe("a file that begins with a byte-order mark: read exactly as the command line reads it", () => {
  const BOM = String.fromCharCode(0xfeff);

  it("a REPORT with the mark is accepted, and reaches the verifier as the file is", async () => {
    const session = await engine.open("S6");
    const report = `${BOM}${JSON.stringify(session.report())}`;
    const chain = chainFileOf(session)!;
    expect(hasBom(report)).toBe(true);
    expect(parseReportFile(report).ok).toBe(true);
    const sorted = sortDropped([
      { name: "chain.json", text: chain },
      { name: "report.json", text: report },
    ]);
    if (!sorted.ok) throw new Error(sorted.error);
    // nothing is repaired on the way: the mark is still there in what goes to the verifier
    expect(sorted.report?.text).toBe(report);
    expect(sorted.report?.facts?.schema).toBe("remitweft.report/v1");
    expect(sorted.chain?.text).toBe(chain);
    expect((await engine.verifyReportText(sorted.report!.text, { chainFixtureText: sorted.chain!.text })).verdict).toBe("valid");
  });

  it("a CHAIN FILE with the mark is refused in a sentence, not quietly repaired", async () => {
    const session = await engine.open("S6");
    const report = JSON.stringify(session.report());
    const chain = `${BOM}${chainFileOf(session)}`;
    // it is still recognised for what it is, so that the refusal is about the right file
    expect(classifyFile("anything.json", chain)).toBe("chain");
    const sorted = sortDropped([
      { name: "report.json", text: report },
      { name: "chain.json", text: chain },
    ]);
    expect(sorted).toEqual({ ok: false, name: "chain.json", chainName: "chain.json", error: CHAIN_FILE_BOM });
    expect(CHAIN_FILE_BOM).toContain("byte-order mark");
    expect(CHAIN_FILE_BOM).toContain("plain UTF-8");
    // the verifier itself does not read such a chain file either: the page and the command line agree
    expect((await engine.verifyReportText(report, { chainFixtureText: chain })).verdict).not.toBe("valid");
  });

  it("reads a file's text as its bytes say, mark included, which a browser's own decoding would drop", async () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x7b, 0x7d]); // the mark, then {}
    const file = new Blob([bytes]);
    expect(await file.text()).toBe("{}"); // the mark is gone: the page could not have known
    const text = await readFileText(file);
    expect(hasBom(text)).toBe(true);
    expect(withoutBom(text)).toBe("{}");
    expect(await readFileText(new Blob(["{}"]))).toBe("{}");
  });

  it("is still refused when what follows the mark is not a report", () => {
    expect(parseReportFile(`${BOM}not json`)).toMatchObject({ ok: false });
    expect(classifyFile("x.json", `${BOM}[]`)).toBe("other");
    expect(withoutBom("{}")).toBe("{}");
    expect(hasBom("{}")).toBe(false);
  });
});

describe("files dropped on the verify page", () => {
  it("are a report and its chain file in either order, or a chain file alone", async () => {
    const session = await engine.open("S3");
    const report = { name: "r.json", text: JSON.stringify(session.report()) };
    const chain = { name: "c.json", text: chainFileOf(session)! };
    for (const order of [[report, chain], [chain, report]]) {
      const sorted = sortDropped(order);
      if (!sorted.ok) throw new Error(sorted.error);
      expect(sorted.report?.name).toBe("r.json");
      expect(sorted.chain?.name).toBe("c.json");
    }
    expect(sortDropped([chain])).toMatchObject({ ok: true, report: null, chain: { name: "c.json" } });
    // anything that is not a chain file is handed over as a report: the verifier says what is wrong with it
    expect(sortDropped([{ name: "notes.txt", text: "hello" }])).toMatchObject({ ok: true, report: { name: "notes.txt", facts: null }, chain: null });
  });
});
