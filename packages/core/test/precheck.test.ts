import { describe, expect, it } from "vitest";
import { addSignedAllocation, precheckAllocation, summarize } from "../src/index.js";
import { OUTSIDER, SUPPLIER2, makeEvent, scenario, signFor, usdc } from "../src/testkit.js";
import { addEvents } from "../src/reconcile.js";
import type { TransferEvent } from "../src/types.js";

/** precheckAllocation must agree with addSignedAllocation on everything except the signature. */
describe("precheckAllocation", () => {
  it("accepts what the engine would accept, and never changes state", async () => {
    const s1 = await scenario.S1();
    const E1 = s1.events.E1 as TransferEvent;
    const before = JSON.stringify(summarize(s1.state));
    expect(precheckAllocation(s1.state, { invoiceKey: s1.A.invoiceKey, txHash: E1.txHash, logIndex: E1.logIndex, amount: usdc(50) })).toEqual({ ok: true, duplicate: false });
    expect(precheckAllocation(s1.state, { invoiceKey: s1.A.invoiceKey, txHash: E1.txHash, logIndex: E1.logIndex, amount: "20000000" })).toEqual({ ok: true, duplicate: false });
    expect(JSON.stringify(summarize(s1.state))).toBe(before);
  });

  it("S2: the same 50 cannot also go to B (event_overallocated), exactly as the engine says", async () => {
    const s2 = await scenario.S2();
    const E1 = s2.events.E1 as TransferEvent;
    const pre = precheckAllocation(s2.state, { invoiceKey: s2.B.invoiceKey, txHash: E1.txHash, logIndex: E1.logIndex, amount: usdc(50) });
    const real = await addSignedAllocation(s2.state, s2.allocations.toB!);
    expect(pre.ok).toBe(false);
    expect(real.ok).toBe(false);
    if (!pre.ok && !real.ok) {
      expect(pre.code).toBe("event_overallocated");
      expect(pre.code).toBe(real.code);
      expect(pre.detail).toBe(real.detail);
    }
  });

  it("more than the transfer carries, more than the invoice is for, zero, and garbage amounts", async () => {
    const s1 = await scenario.S1();
    const E1 = s1.events.E1 as TransferEvent;
    const at = (amount: string | bigint) => precheckAllocation(s1.state, { invoiceKey: s1.A.invoiceKey, txHash: E1.txHash, logIndex: E1.logIndex, amount });
    expect(at(usdc(80))).toMatchObject({ ok: false, code: "event_overallocated" });
    expect(at(0n)).toMatchObject({ ok: false, code: "zero_amount" });
    expect(at("0")).toMatchObject({ ok: false, code: "zero_amount" });
    expect(at("-5")).toMatchObject({ ok: false, code: "zero_amount" });
    expect(at("1.5")).toMatchObject({ ok: false, code: "zero_amount" });
    expect(at(-1n)).toMatchObject({ ok: false, code: "zero_amount" });
    // a bigger transfer to the same supplier: the invoice cap is what stops 80 now
    const big = makeEvent({ id: "pre-big", value: usdc(200) });
    const s = addEvents(s1.state, [big]);
    expect(precheckAllocation(s, { invoiceKey: s1.A.invoiceKey, txHash: big.txHash, logIndex: big.logIndex, amount: usdc(80) })).toMatchObject({ ok: false, code: "invoice_overallocated" });
  });

  it("unknown invoice / unknown event / counterparty mismatch", async () => {
    const s1 = await scenario.S1();
    const E1 = s1.events.E1 as TransferEvent;
    const zero = ("0x" + "00".repeat(32)) as `0x${string}`;
    expect(precheckAllocation(s1.state, { invoiceKey: zero, txHash: E1.txHash, logIndex: E1.logIndex, amount: 1n })).toMatchObject({ ok: false, code: "unknown_invoice" });
    expect(precheckAllocation(s1.state, { invoiceKey: s1.A.invoiceKey, txHash: zero, logIndex: 0, amount: 1n })).toMatchObject({ ok: false, code: "unknown_event" });
    expect(precheckAllocation(s1.state, { invoiceKey: s1.A.invoiceKey, txHash: E1.txHash, logIndex: E1.logIndex + 1, amount: 1n })).toMatchObject({ ok: false, code: "unknown_event" });
    const elsewhere = makeEvent({ id: "pre-other-supplier", value: usdc(50), to: SUPPLIER2 });
    const fromOutsider = makeEvent({ id: "pre-outsider", value: usdc(50), from: OUTSIDER });
    const s = addEvents(s1.state, [elsewhere, fromOutsider]);
    expect(precheckAllocation(s, { invoiceKey: s1.A.invoiceKey, txHash: elsewhere.txHash, logIndex: elsewhere.logIndex, amount: 1n })).toMatchObject({ ok: false, code: "counterparty_mismatch" });
    expect(precheckAllocation(s, { invoiceKey: s1.A.invoiceKey, txHash: fromOutsider.txHash, logIndex: fromOutsider.logIndex, amount: 1n })).toMatchObject({ ok: false, code: "counterparty_mismatch" });
  });

  it("an already-signed pair: same amount is a duplicate, a different amount conflicts", async () => {
    const s3 = await scenario.S3();
    const E1 = s3.events.E1 as TransferEvent;
    const p = (amount: bigint) => precheckAllocation(s3.state, { invoiceKey: s3.A.invoiceKey, txHash: E1.txHash, logIndex: E1.logIndex, amount });
    expect(p(usdc(50))).toEqual({ ok: true, duplicate: true });
    expect(p(usdc(40))).toMatchObject({ ok: false, code: "duplicate_pair_conflict" });
  });

  it("agrees with the engine across a grid of amounts on a state that has references and signatures", async () => {
    const s6 = await scenario.S6();
    const { A, B, C } = s6 as Required<typeof s6>;
    for (const inv of [A, B, C]) {
      for (const ev of Object.values(s6.events)) {
        for (const amt of [1n, usdc(10), usdc(20), usdc(21), usdc(30), usdc(50), usdc(51)]) {
          const pre = precheckAllocation(s6.state, { invoiceKey: inv.invoiceKey, txHash: ev.txHash, logIndex: ev.logIndex, amount: amt });
          const real = await addSignedAllocation(s6.state, await signFor(s6.state, inv.invoiceKey, ev, amt));
          expect({ ok: pre.ok, code: pre.ok ? null : pre.code }, `${inv.endToEndId} x ${ev.txHash.slice(0, 10)} x ${amt}`).toEqual({ ok: real.ok, code: real.ok ? null : real.code });
          if (pre.ok && real.ok) expect(pre.duplicate).toBe(real.duplicate);
        }
      }
    }
  });
});
