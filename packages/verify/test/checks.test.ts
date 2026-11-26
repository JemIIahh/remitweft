import { describe, expect, it } from "vitest";
import { reportHash, type Hex32, type Report } from "@remitweft/core";
import { ChainError, fixtureReader, type ChainFailureCode, type ChainReader, type ReadTransferResult } from "@remitweft/chain";
import { LIMITS, verifyReport, type CheckFailure } from "../src/index.js";
import { anchorRead, check, fakeReader, loadChain, loadReport, problems, rpcDown, selfAnchoredReader, statuses } from "./helpers.js";

const H = (c: string) => ("0x" + c.repeat(64)) as Hex32;
const failuresOf = (r: { checks: { id: string; details?: unknown }[] }, id: string): CheckFailure[] =>
  ((r.checks.find((c) => c.id === id)?.details as { failures?: CheckFailure[] } | undefined)?.failures ?? []) as CheckFailure[];

// ---------------------------------------------------------------------------------------------------------
describe("C3 events: re-read every disclosed event and compare field by field", () => {
  const report = loadReport("s3-signed");
  const chain = loadChain("s3-signed");
  const ev = report.events[0]!;
  const realOk = async (): Promise<Extract<ReadTransferResult, { ok: true }>> => {
    const r = await fixtureReader(chain).readTransferEvent(ev.txHash, ev.logIndex);
    if (!r.ok) throw new Error("fixture broken");
    return r;
  };
  const withEvent = (over: Record<string, unknown>) =>
    fakeReader(chain, {
      readTransferEvent: async () => {
        const r = await realOk();
        return { ...r, event: { ...r.event, ...over } };
      },
    });
  // anchor check passes in all of these (the real fixture anchor), so only the events check is under test
  it.each([
    ["from", { from: "0x" + "11".repeat(20) }, ev.from, "0x" + "11".repeat(20)],
    ["to", { to: "0x" + "22".repeat(20) }, ev.to, "0x" + "22".repeat(20)],
    ["value", { value: "49999999" }, ev.value, "49999999"],
    ["blockNumber", { blockNumber: ev.blockNumber + 1 }, String(ev.blockNumber), String(ev.blockNumber + 1)],
    ["blockHash", { blockHash: H("9") }, ev.blockHash, H("9")],
  ])("a different %s is event_mismatch naming the field and both values", async (field, over, mine, theirs) => {
    const r = await verifyReport(report, { reader: withEvent(over) });
    expect(r.verdict).toBe("invalid");
    expect(check(r, "events").status).toBe("fail");
    expect(check(r, "events").codes).toEqual(["event_mismatch"]);
    const f = failuresOf(r, "events");
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ code: "event_mismatch", field });
    expect(f[0]!.message).toContain(field);
    expect(f[0]!.message).toContain(mine);
    expect(f[0]!.message).toContain(theirs);
    expect(String(f[0]!.report)).toBe(mine);
    expect(String(f[0]!.chain)).toBe(theirs);
  });

  it("several differing fields are all listed, not just the first", async () => {
    const r = await verifyReport(report, { reader: withEvent({ from: "0x" + "11".repeat(20), value: "1" }) });
    expect(failuresOf(r, "events").map((f) => f.field).sort()).toEqual(["from", "value"]);
  });

  it("the chain carrying a reference suffix the report does not show is event_mismatch on refSuffix", async () => {
    const suffix = "0x52574654" + "ab".repeat(16);
    const r = await verifyReport(report, { reader: withEvent({ refSuffix: suffix }) });
    expect(failuresOf(r, "events")).toMatchObject([{ code: "event_mismatch", field: "refSuffix", report: null, chain: suffix }]);
  });

  it("the report claiming a reference suffix the chain does not have is event_mismatch on refSuffix", async () => {
    const s4 = loadReport("s4-partial-referenced");
    const reader = fakeReader(loadChain("s4-partial-referenced"), {
      readTransferEvent: async (tx, i) => {
        const r = await fixtureReader(loadChain("s4-partial-referenced")).readTransferEvent(tx, i);
        if (!r.ok) return r;
        const { refSuffix: _drop, ...rest } = r.event;
        return { ...r, event: rest };
      },
    });
    const r = await verifyReport(s4, { reader });
    expect(r.verdict).toBe("invalid");
    expect(failuresOf(r, "events").map((f) => [f.code, f.field])).toEqual([["event_mismatch", "refSuffix"], ["event_mismatch", "refSuffix"]]);
    // chain references are derived from VERIFIED events only: not recomputed from claims that failed
    expect(check(r, "references").status).toBe("skip");
  });

  it("a different refSuffix VALUE is also a mismatch", async () => {
    const s4 = loadReport("s4-partial-referenced");
    const other = "0x52574654" + "cd".repeat(16);
    const reader = fakeReader(loadChain("s4-partial-referenced"), {
      readTransferEvent: async (tx, i) => {
        const r = await fixtureReader(loadChain("s4-partial-referenced")).readTransferEvent(tx, i);
        return r.ok ? { ...r, event: { ...r.event, refSuffix: other as `0x${string}` } } : r;
      },
    });
    const r = await verifyReport(s4, { reader });
    expect(failuresOf(r, "events")[0]).toMatchObject({ code: "event_mismatch", field: "refSuffix", chain: other });
  });

  const DEFINITE: ChainFailureCode[] = ["tx_not_found", "tx_failed", "not_enough_confirmations", "log_not_found", "not_qusdc_transfer", "malformed_log", "wrong_chain"];
  it.each(DEFINITE)("chain failure %s passes through as the check's code and makes the report invalid", async (code) => {
    const reader = fakeReader(chain, { readTransferEvent: async () => ({ ok: false, code, detail: `detail for ${code}` }) });
    const r = await verifyReport(report, { reader });
    expect(r.verdict).toBe("invalid");
    expect(check(r, "events")).toMatchObject({ status: "fail", codes: [code] });
    expect(failuresOf(r, "events")[0]!.message).toContain(`detail for ${code}`);
    expect(check(r, "references").status).toBe("skip");
  });

  it("not_enough_confirmations stays a failure, and says to try again in a minute", async () => {
    const reader = fakeReader(chain, { readTransferEvent: async () => ({ ok: false, code: "not_enough_confirmations", detail: "1 confirmation(s), need 2" }) });
    const r = await verifyReport(report, { reader });
    expect(r.verdict).toBe("invalid");
    expect(check(r, "events").status).toBe("fail");
    expect(check(r, "events").plain).toContain("try again in a minute");
    expect(failuresOf(r, "events")[0]!.message).toContain("try again in a minute");
  });

  it("rpc_unavailable makes the check unknown and the verdict undetermined, never valid", async () => {
    const reader = fakeReader(chain, { readTransferEvent: async () => ({ ok: false, code: "rpc_unavailable", detail: "all RPCs timed out" }) });
    const r = await verifyReport(report, { reader });
    expect(r.verdict).toBe("undetermined");
    expect(check(r, "events")).toMatchObject({ status: "unknown", codes: ["rpc_unavailable"] });
    expect(statuses(r)).toBe("schema:pass ledger:pass payers:pass events:unknown references:skip signatures:pass accounting:skip anchor:pass result:skip");
    expect(r.view).toBeNull();
  });

  it("a ChainError THROWN with rpc_unavailable is unknown too", async () => {
    const r = await verifyReport(report, { reader: fakeReader(chain, { readTransferEvent: async () => { throw rpcDown(); } }) });
    expect(r.verdict).toBe("undetermined");
    expect(check(r, "events").codes).toEqual(["rpc_unavailable"]);
  });

  it("a ChainError thrown with a definite code (tx_not_found) is a failure, not an outage", async () => {
    const r = await verifyReport(report, { reader: fakeReader(chain, { readTransferEvent: async () => { throw new ChainError("tx_not_found", "gone"); } }) });
    expect(r.verdict).toBe("invalid");
    expect(check(r, "events").codes).toEqual(["tx_not_found"]);
  });

  it("any other exception from the reader is unknown (reader_error), never a pass and never a crash", async () => {
    const r = await verifyReport(report, { reader: fakeReader(chain, { readTransferEvent: async () => { throw new TypeError("boom"); } }) });
    expect(r.verdict).toBe("undetermined");
    expect(check(r, "events")).toMatchObject({ status: "unknown", codes: ["reader_error"] });
  });

  it.each([[undefined], [null], [{}], [{ ok: true }], [{ ok: true, event: {}, sources: "2", confirmations: 5 }], [{ ok: false, code: 7 }]])(
    "a reader result of the wrong shape (%j) is unknown, not trusted",
    async (junk) => {
      const r = await verifyReport(report, { reader: fakeReader(chain, { readTransferEvent: async () => junk as never }) });
      expect(r.verdict).toBe("undetermined");
      expect(check(r, "events")).toMatchObject({ status: "unknown", codes: ["reader_error"] });
    },
  );

  const s4 = loadReport("s4-partial-referenced");
  const s4chain = loadChain("s4-partial-referenced");

  it("reads every disclosed event, one at a time, in report order", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const order: string[] = [];
    const real = fixtureReader(s4chain);
    const reader = fakeReader(s4chain, {
      readTransferEvent: async (tx, i) => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        order.push(`${tx}#${i}`);
        await new Promise((res) => setTimeout(res, 5));
        inFlight--;
        return real.readTransferEvent(tx, i);
      },
    });
    const r = await verifyReport(s4, { reader });
    expect(r.verdict).toBe("valid");
    expect(maxInFlight).toBe(1);
    expect(order).toEqual(s4.events.map((e) => `${e.txHash}#${e.logIndex}`));
    expect(reader.calls.filter((c) => c.startsWith("event:"))).toHaveLength(s4.events.length);
  });

  it("after the first rpc_unavailable it stops reading and says how many transfers were never read", async () => {
    const reader = fakeReader(s4chain, { readTransferEvent: async () => ({ ok: false, code: "rpc_unavailable", detail: "down" }) });
    const r = await verifyReport(s4, { reader });
    expect(reader.calls.filter((c) => c.startsWith("event:"))).toHaveLength(1);
    expect(check(r, "events").details).toMatchObject({ total: 2, unread: 1 });
    expect(failuresOf(r, "events").map((f) => f.message).join("\n")).toMatch(/1 further transfer not read/);
    expect(r.verdict).toBe("undetermined");
  });

  it("a definite failure on one event plus an outage on the next is still invalid (a proven problem outranks a missing answer)", async () => {
    let n = 0;
    const reader = fakeReader(s4chain, {
      readTransferEvent: async () => (n++ === 0 ? { ok: false, code: "tx_not_found", detail: "x" } : { ok: false, code: "rpc_unavailable", detail: "y" }),
    });
    const r = await verifyReport(s4, { reader });
    expect(check(r, "events").status).toBe("fail");
    expect(r.verdict).toBe("invalid");
  });

  it("records how many RPC sources backed each read, and the result gives min and max", async () => {
    const real = fixtureReader(s4chain);
    let n = 0;
    const reader = fakeReader(s4chain, {
      readTransferEvent: async (tx, i) => {
        const r = await real.readTransferEvent(tx, i);
        return r.ok ? { ...r, sources: n++ === 0 ? 2 : 3 } : r;
      },
      readAnchor: async (v, l, s) => ({ ...(await real.readAnchor(v, l, s)), sources: 1 }),
    });
    const r = await verifyReport(s4, { reader });
    expect(r.verdict).toBe("valid");
    expect(r.sources).toEqual({ min: 1, max: 3 });
    expect((check(r, "events").details as { reads: { sources: number }[] }).reads.map((x) => x.sources)).toEqual([2, 3]);
    expect(check(r, "events").plain).toContain("2 to 3 independent RPC sources");
  });

  it("a duplicated event is read twice and flagged duplicate_event by the accounting check", async () => {
    const dup: Report = JSON.parse(JSON.stringify(report));
    dup.events.push({ ...dup.events[0]! });
    const r = await verifyReport(dup, { reader: selfAnchoredReader(chain, dup) });
    expect(check(r, "events").status).toBe("pass");
    expect(problems(r).accounting).toContain("duplicate_event");
  });
});

// ---------------------------------------------------------------------------------------------------------
describe("C7 anchor", () => {
  const report = loadReport("s3-signed");
  const chain = loadChain("s3-signed");
  const hash = reportHash(report) as Hex32;
  const withAnchor = (f: ChainReader["readAnchor"]) => fakeReader(chain, { readAnchor: f });

  it("a verifier address with no code is no_contract", async () => {
    const r = await verifyReport(report, { reader: withAnchor(async () => anchorRead({ hasCode: false })) });
    expect(r.verdict).toBe("invalid");
    expect(check(r, "anchor")).toMatchObject({ status: "fail", codes: ["no_contract"] });
    expect(failuresOf(r, "anchor")[0]!.message).toContain(report.verifier);
  });

  it("nothing anchored at that seq is not_anchored, and says what the latest anchored seq is", async () => {
    const r = await verifyReport(report, { reader: withAnchor(async () => anchorRead({ hash: null, latestSeq: 3 })) });
    expect(check(r, "anchor")).toMatchObject({ status: "fail", codes: ["not_anchored"] });
    expect(failuresOf(r, "anchor")[0]!.message).toContain("latest anchored seq: 3");
  });

  it("a different anchored hash is report_hash_mismatch and shows both hashes", async () => {
    const r = await verifyReport(report, { reader: withAnchor(async () => anchorRead({ hash: H("7"), latestSeq: 1 })) });
    expect(check(r, "anchor")).toMatchObject({ status: "fail", codes: ["report_hash_mismatch"] });
    const f = failuresOf(r, "anchor")[0]!;
    expect(f.message).toContain(H("7"));
    expect(f.message).toContain(hash);
    expect(f).toMatchObject({ report: hash, chain: H("7") });
  });

  it("the matching hash passes; the anchor read's sources and block are shown", async () => {
    const r = await verifyReport(report, { reader: withAnchor(async () => anchorRead({ hash, latestSeq: 1, sources: 2, atBlock: 777 })) });
    const c = check(r, "anchor");
    expect(c.status).toBe("pass");
    expect(c.plain).toContain("block 777");
    expect(c.plain).toContain("2 independent RPC source");
    expect(c.details).toMatchObject({ atBlock: 777, sources: 2, superseded: false });
    expect(r.sources!.max).toBe(2);
  });

  it("latestSeq above seq still passes, with a 'superseded by seq N' note", async () => {
    const r = await verifyReport(report, { reader: withAnchor(async () => anchorRead({ hash, latestSeq: 5 })) });
    expect(check(r, "anchor").status).toBe("pass");
    expect(check(r, "anchor").plain).toContain("superseded by seq 5");
  });

  it("the anchor is compared case-insensitively (a node may serve mixed case)", async () => {
    const r = await verifyReport(report, { reader: withAnchor(async () => anchorRead({ hash: ("0x" + hash.slice(2).toUpperCase()) as Hex32, latestSeq: 1 })) });
    expect(check(r, "anchor").status).toBe("pass");
  });

  describe("seq > 1: anchorOf(seq-1) must equal prevReportHash", () => {
    const prev = H("5");
    const seq2 = (prevReportHash: Hex32 | null): Report => ({ ...JSON.parse(JSON.stringify(report)), seq: 2, prevReportHash });
    const readerWith = (anchors: Record<number, Hex32 | null>, latest = 2) =>
      fakeReader(chain, { readAnchor: async (_v, _l, s) => anchorRead({ hash: anchors[s] ?? null, latestSeq: latest }) });

    it("passes when the previous anchor is the prevReportHash", async () => {
      const rep = seq2(prev);
      const rd = readerWith({ 1: prev, 2: reportHash(rep) as Hex32 });
      const r = await verifyReport(rep, { reader: rd });
      expect(check(r, "anchor").status).toBe("pass");
      expect(rd.calls.filter((c) => c.startsWith("anchor:"))).toEqual(["anchor:2", "anchor:1"]);
    });

    it("a different previous anchor is prev_hash_mismatch", async () => {
      const rep = seq2(prev);
      const rd = readerWith({ 1: H("6"), 2: reportHash(rep) as Hex32 });
      const r = await verifyReport(rep, { reader: rd });
      expect(check(r, "anchor")).toMatchObject({ status: "fail", codes: ["prev_hash_mismatch"] });
      expect(failuresOf(r, "anchor")[0]).toMatchObject({ report: prev, chain: H("6") });
    });

    it("a missing previous anchor is prev_hash_mismatch", async () => {
      const rep = seq2(prev);
      const rd = readerWith({ 2: reportHash(rep) as Hex32 });
      const r = await verifyReport(rep, { reader: rd });
      expect(check(r, "anchor").codes).toEqual(["prev_hash_mismatch"]);
    });

    it("prevReportHash null at seq 2 is prev_hash_mismatch", async () => {
      const rep = seq2(null);
      const rd = readerWith({ 1: prev, 2: reportHash(rep) as Hex32 });
      const r = await verifyReport(rep, { reader: rd });
      expect(check(r, "anchor").codes).toEqual(["prev_hash_mismatch"]);
    });

    it("a wrong report hash AND a wrong previous link are both reported", async () => {
      const rep = seq2(prev);
      const rd = readerWith({ 1: H("6"), 2: H("7") });
      const r = await verifyReport(rep, { reader: rd });
      expect(check(r, "anchor").codes.sort()).toEqual(["prev_hash_mismatch", "report_hash_mismatch"]);
    });

    it("an outage while reading the previous anchor leaves the check unknown", async () => {
      const rep = seq2(prev);
      const rd = fakeReader(chain, {
        readAnchor: async (_v, _l, s) => {
          if (s === 1) throw rpcDown();
          return anchorRead({ hash: reportHash(rep) as Hex32, latestSeq: 2 });
        },
      });
      const r = await verifyReport(rep, { reader: rd });
      expect(check(r, "anchor")).toMatchObject({ status: "unknown", codes: ["rpc_unavailable"] });
      expect(r.verdict).toBe("undetermined");
    });
  });

  it("seq 1 requires prevReportHash null", async () => {
    const rep: Report = { ...JSON.parse(JSON.stringify(report)), prevReportHash: H("5") };
    const r = await verifyReport(rep, { reader: selfAnchoredReader(chain, rep) });
    expect(check(r, "anchor")).toMatchObject({ status: "fail", codes: ["prev_hash_mismatch"] });
  });

  it("rpc_unavailable while reading the anchor is unknown and the verdict is undetermined", async () => {
    const r = await verifyReport(report, { reader: withAnchor(async () => { throw rpcDown("sources disagree on hash"); }) });
    expect(check(r, "anchor")).toMatchObject({ status: "unknown", codes: ["rpc_unavailable"] });
    expect(r.verdict).toBe("undetermined");
    // every other check was still run, and passed or was skipped for a stated reason
    expect(statuses(r)).toBe("schema:pass ledger:pass payers:pass events:pass references:pass signatures:pass accounting:pass anchor:unknown result:skip");
    expect(check(r, "result").plain).toMatch(/anchor/);
  });

  it.each([["bad_anchor_response"], ["wrong_chain"]] as const)("a thrown %s is a failure", async (code) => {
    const r = await verifyReport(report, { reader: withAnchor(async () => { throw new ChainError(code, "nope"); }) });
    expect(check(r, "anchor")).toMatchObject({ status: "fail", codes: [code] });
    expect(r.verdict).toBe("invalid");
  });

  it("any other exception while reading the anchor is unknown (reader_error)", async () => {
    const r = await verifyReport(report, { reader: withAnchor(async () => { throw new RangeError("bad"); }) });
    expect(check(r, "anchor")).toMatchObject({ status: "unknown", codes: ["reader_error"] });
  });

  it("a garbage anchor read is not trusted", async () => {
    const r = await verifyReport(report, { reader: withAnchor(async () => ({ hash }) as never) });
    expect(check(r, "anchor")).toMatchObject({ status: "unknown", codes: ["reader_error"] });
  });

  it("an outage on the anchor with a proven failure elsewhere is still invalid", async () => {
    const bad: Report = JSON.parse(JSON.stringify(report));
    bad.events[0]!.value = "1";
    const r = await verifyReport(bad, { reader: withAnchor(async () => { throw rpcDown(); }) });
    expect(r.verdict).toBe("invalid");
  });
});

// ---------------------------------------------------------------------------------------------------------
describe("verdict rules", () => {
  it("valid means all nine checks pass: nothing skipped, nothing unknown", async () => {
    const r = await verifyReport(loadReport("s3-signed"), { reader: fixtureReader(loadChain("s3-signed")) });
    expect(r.checks.map((c) => c.id)).toEqual(["schema", "ledger", "payers", "events", "references", "signatures", "accounting", "anchor", "result"]);
    expect(r.checks.every((c) => c.status === "pass")).toBe(true);
    expect(r.verdict).toBe("valid");
  });

  it("the view is present only for a valid verdict", async () => {
    expect((await verifyReport(loadReport("s3-signed"), { reader: fixtureReader(loadChain("s3-signed")) })).view).not.toBeNull();
    const down = await verifyReport(loadReport("s3-signed"), { reader: fakeReader(loadChain("s3-signed"), { readAnchor: async () => { throw rpcDown(); } }) });
    expect(down.view).toBeNull();
    const bad = await verifyReport(loadReport("s3-signed"), { reader: fakeReader(loadChain("s3-signed"), { readAnchor: async () => anchorRead() }) });
    expect(bad.view).toBeNull();
  });

  it("every check has an id, a title, a status and a plain sentence; failures carry codes", async () => {
    const r = await verifyReport(loadReport("s3-signed"), { reader: fakeReader(loadChain("s3-signed"), { readAnchor: async () => anchorRead({ hasCode: false }) }) });
    for (const c of r.checks) {
      expect(c.id).toBeTruthy();
      expect(c.title).toBeTruthy();
      expect(c.plain.length).toBeGreaterThan(10);
      expect(["pass", "fail", "skip", "unknown"]).toContain(c.status);
    }
    expect(check(r, "events").label).toBe("CHAIN");
    expect(check(r, "references").label).toBe("CHAIN");
    expect(check(r, "signatures").label).toBe("SIGNER");
    expect(check(r, "anchor").label).toBe("CHAIN");
    expect(check(r, "anchor").codes).toEqual(["no_contract"]);
  });

  it("a ledger.id that is not keccak(owner, salt) fails the ledger check with ledger_id_mismatch", async () => {
    const bad: Report = JSON.parse(JSON.stringify(loadReport("s3-signed")));
    bad.ledger.id = H("3");
    const r = await verifyReport(bad, { reader: selfAnchoredReader(loadChain("s3-signed"), bad) });
    expect(check(r, "ledger")).toMatchObject({ status: "fail", codes: ["ledger_id_mismatch"] });
    expect(r.verdict).toBe("invalid");
  });

  it("tampered batch bookkeeping (batchId, instruction msgId) fails the FORMAT check with a path, even when the owner anchored it", async () => {
    const bad: Report = JSON.parse(JSON.stringify(loadReport("s3-signed")));
    bad.batches[0]!.batchId = H("4");
    const r = await verifyReport(bad, { reader: selfAnchoredReader(loadChain("s3-signed"), bad) });
    expect(r.verdict).toBe("invalid");
    expect(check(r, "schema")).toMatchObject({ status: "fail", codes: ["malformed_report"] });
    expect(failuresOf(r, "schema")[0]).toMatchObject({ path: "batches[0]" });
    expect(failuresOf(r, "schema")[0]!.message).toMatch(/batchId does not match/);
    const other: Report = JSON.parse(JSON.stringify(loadReport("s3-signed")));
    other.batches[0]!.instructions[0]!.msgId = "OTHER-MSG";
    const o = await verifyReport(other, { reader: selfAnchoredReader(loadChain("s3-signed"), other) });
    expect(o.verdict).toBe("invalid");
    expect(check(o, "schema")).toMatchObject({ status: "fail", codes: ["malformed_report"] });
    expect(failuresOf(o, "schema")[0]!.message).toMatch(/msgId differs from batch\.msgId/);
    // a format failure judges nothing else
    expect(statuses(o)).toBe("schema:fail ledger:skip payers:skip events:skip references:skip signatures:skip accounting:skip anchor:skip result:skip");
  });

  it("removing a chain reference from the report is references_mismatch (and the owner's anchor of it does not help)", async () => {
    const bad: Report = JSON.parse(JSON.stringify(loadReport("s4-partial-referenced")));
    bad.references.pop();
    const r = await verifyReport(bad, { reader: selfAnchoredReader(loadChain("s4-partial-referenced"), bad) });
    expect(check(r, "references")).toMatchObject({ status: "fail", codes: ["references_mismatch"] });
    expect(r.verdict).toBe("invalid");
  });

  it("inventing a chain reference is references_mismatch", async () => {
    const bad: Report = JSON.parse(JSON.stringify(loadReport("s3-signed")));
    const a = bad.allocations[0]!;
    bad.references.push({ invoiceKey: a.invoiceKey, txHash: a.txHash, logIndex: a.logIndex, amount: "1" });
    const r = await verifyReport(bad, { reader: selfAnchoredReader(loadChain("s3-signed"), bad) });
    expect(check(r, "references").codes).toEqual(["references_mismatch"]);
  });
});

// ---------------------------------------------------------------------------------------------------------
describe("LIMITS", () => {
  it("are SPEC section 8's sentences, verbatim, and appear in every result", async () => {
    const spec = (await import("node:fs")).readFileSync(new URL("../../../docs/SPEC.md", import.meta.url), "utf8").replace(/\*/g, "");
    const norm = (s: string) => s.replace(/\s+/g, " ");
    for (const bullet of [...LIMITS.proves, ...LIMITS.cannotProve]) expect(norm(spec), bullet).toContain(bullet);
    // and in the order the spec states them
    const order = [...LIMITS.proves, ...LIMITS.cannotProve].map((b) => norm(spec).indexOf(b));
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    const r = await verifyReport(loadReport("s3-signed"), { reader: fixtureReader(loadChain("s3-signed")) });
    expect(r.limits).toEqual(LIMITS);
    expect(r.limits).not.toBe(LIMITS);
  });
});
