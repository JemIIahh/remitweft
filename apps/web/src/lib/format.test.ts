import { describe, expect, it } from "vitest";
import { formatQusdc, parseQusdc, ratio, shortHex, splitEventKey } from "./format";

describe("formatQusdc", () => {
  it("shows at least two decimals and never uses floats", () => {
    expect(formatQusdc("50000000")).toBe("50.00");
    expect(formatQusdc("25500000")).toBe("25.50");
    expect(formatQusdc("1")).toBe("0.000001");
    expect(formatQusdc("0")).toBe("0.00");
    expect(formatQusdc(123456789012345678n)).toBe("123,456,789,012.345678");
  });
  it("can skip digit grouping for inputs", () => {
    expect(formatQusdc("1234500000", { group: false })).toBe("1234.50");
  });
});

describe("parseQusdc", () => {
  it("round-trips with formatQusdc", () => {
    for (const u of ["50000000", "25500000", "1", "999999999999"]) {
      const p = parseQusdc(formatQusdc(u, { group: false }));
      expect(p).toEqual({ ok: true, units: BigInt(u) });
    }
  });
  it("accepts typed shapes", () => {
    expect(parseQusdc("50")).toEqual({ ok: true, units: 50_000_000n });
    expect(parseQusdc(".5")).toEqual({ ok: true, units: 500_000n });
    expect(parseQusdc("1,250.75")).toEqual({ ok: true, units: 1_250_750_000n });
  });
  it("explains what is wrong", () => {
    expect(parseQusdc("")).toMatchObject({ ok: false, error: "Enter an amount." });
    expect(parseQusdc("-5")).toMatchObject({ ok: false });
    expect(parseQusdc("1.2.3")).toMatchObject({ ok: false });
    expect(parseQusdc("abc")).toMatchObject({ ok: false });
    expect(parseQusdc("0.1234567")).toMatchObject({ ok: false });
  });
});

describe("helpers", () => {
  it("ratio clamps to 0..1", () => {
    expect(ratio("25000000", "50000000")).toBe(0.5);
    expect(ratio("60000000", "50000000")).toBe(1);
    expect(ratio("0", "50000000")).toBe(0);
    expect(ratio("1", "0")).toBe(0);
  });
  it("shortens hashes only when needed", () => {
    expect(shortHex("0x" + "ab".repeat(32), 6, 4)).toBe("0xababab…abab");
    expect(shortHex("0x1234")).toBe("0x1234");
  });
  it("splits event keys", () => {
    expect(splitEventKey("1990:0xtok:0xtx:3")).toEqual({ chainId: 1990, token: "0xtok", txHash: "0xtx", logIndex: 3 });
  });
});
