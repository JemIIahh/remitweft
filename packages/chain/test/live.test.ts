/**
 * LIVE tests against QIE mainnet (read-only RPC). Off by default:  RUN_NET=1 pnpm --filter @remitweft/chain test
 * Requests are spaced 800 ms apart per RPC host; the QIE RPCs refuse bursts.
 */
import { describe, expect, it } from "vitest";
import { QUSDC, type Address, type Hex32 } from "@remitweft/core";
import { createChainReader, fixtureReader } from "../src/index.js";
import { loadRecorded } from "./helpers.js";

describe.skipIf(!process.env.RUN_NET)("live QIE mainnet", () => {
  const fx = loadRecorded();
  const reader = createChainReader({ minIntervalMs: 800 });
  const offline = fixtureReader(fx);

  it("chainId is 1990 and the head is at or past the recorded head", async () => {
    expect(await reader.chainId()).toBe(1990);
    expect(await reader.headBlock()).toBeGreaterThanOrEqual(fx.headBlock);
  }, 60_000);

  it("re-reads each recorded third-party transfer and gets exactly what was recorded, from both RPCs", async () => {
    for (const t of fx.transactions) {
      for (const d of t.decoded ?? []) {
        const live = await reader.readTransferEvent(t.txHash, d.logIndex);
        expect(live, `${t.txHash} live`).toMatchObject({ ok: true, callKind: d.callKind, event: d.event, sources: 2 });
        if (live.ok) expect(live.confirmations).toBeGreaterThanOrEqual(2);
        // and the offline reader agrees with the live one
        const off = await offline.readTransferEvent(t.txHash, d.logIndex);
        expect(off.ok && live.ok && off.event).toEqual(live.ok && live.event);
      }
    }
  }, 180_000);

  it("a log index that does not exist -> log_not_found; an unknown tx hash -> tx_not_found", async () => {
    const a = fx.transactions[0]!;
    expect(await reader.readTransferEvent(a.txHash, 9)).toMatchObject({ ok: false, code: "log_not_found" });
    expect(await reader.readTransferEvent(("0x" + "ab".repeat(32)) as Hex32, 0)).toMatchObject({ ok: false, code: "tx_not_found" });
  }, 60_000);

  it("the second (non-QUSDC) log of a contract-mediated tx is refused as not_qusdc_transfer", async () => {
    const b = fx.transactions[1]!;
    expect(b.receipt.logs[1]!.address).not.toBe(QUSDC);
    expect(await reader.readTransferEvent(b.txHash, 1)).toMatchObject({ ok: false, code: "not_qusdc_transfer" });
  }, 60_000);

  it("readAnchor: an address with no code -> hasCode false; QUSDC (code, but not a ReportAnchor) -> bad_anchor_response", async () => {
    const ledger = ("0x" + "bb".repeat(32)) as Hex32;
    expect(await reader.readAnchor("0x000000000000000000000000000000000000dead" as Address, ledger, 1)).toEqual({ hasCode: false, hash: null, latestSeq: 0 });
    await expect(reader.readAnchor(QUSDC, ledger, 1)).rejects.toMatchObject({ code: "bad_anchor_response" });
  }, 60_000);

  it("reports how the RPCs behaved", () => {
    const s = reader.stats();
    console.log(`live stats: requests=${s.requests} retries=${s.retries} failures=${s.failures}`);
    expect(s.failures).toBe(0);
  });
});
