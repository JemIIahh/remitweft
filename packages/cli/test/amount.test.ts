import { describe, expect, it } from "vitest";
import { AmountError, MAX_BASE_UNITS, formatQusdc, parseQusdc } from "../src/amount.js";

describe("parseQusdc", () => {
  it.each([
    ["5", 5_000_000n],
    ["5.0", 5_000_000n],
    ["5.00", 5_000_000n],
    ["2.50", 2_500_000n],
    ["2.5", 2_500_000n],
    ["0.000001", 1n],
    ["0.5", 500_000n],
    ["0.50", 500_000n],
    ["1234567.891234", 1_234_567_891_234n],
    ["007", 7_000_000n],
    ["  5.25  ", 5_250_000n],
    ["5.000000", 5_000_000n],
    ["999999999999999999.999999", 999_999_999_999_999_999_999_999n],
  ])("accepts %j -> %s", (text, units) => {
    expect(parseQusdc(text)).toBe(units);
  });

  it("is exact where a float is not: 0.1 + 0.2 style inputs never round", () => {
    expect(parseQusdc("0.3")).toBe(300_000n);
    expect(parseQusdc("19.99")).toBe(19_990_000n);
    expect(parseQusdc("1.000001")).toBe(1_000_001n);
    expect(parseQusdc("9007199254740993")).toBe(9_007_199_254_740_993_000_000n); // above 2^53: floats would lose it
  });

  it.each([
    ["", /empty/],
    ["   ", /empty/],
    [".5", /not a QUSDC amount/],
    ["5.", /not a QUSDC amount/],
    [".", /not a QUSDC amount/],
    ["-1", /not a QUSDC amount/],
    ["+1", /not a QUSDC amount/],
    ["1e3", /not a QUSDC amount/],
    ["1E3", /not a QUSDC amount/],
    ["1,000", /not a QUSDC amount/],
    ["1_000", /not a QUSDC amount/],
    ["0x10", /not a QUSDC amount/],
    ["5 QUSDC", /not a QUSDC amount/],
    ["5..0", /not a QUSDC amount/],
    ["1 000", /not a QUSDC amount/],
    ["NaN", /not a QUSDC amount/],
    ["Infinity", /not a QUSDC amount/],
    ["5.1234567", /more than 6 decimal places/],
    ["0.0000001", /more than 6 decimal places/],
    ["0", /greater than zero/],
    ["0.00", /greater than zero/],
    ["0.000000", /greater than zero/],
  ])("rejects %j", (text, why) => {
    expect(() => parseQusdc(text)).toThrow(AmountError);
    expect(() => parseQusdc(text)).toThrow(why);
  });

  it("allows zero only when asked", () => {
    expect(parseQusdc("0", { allowZero: true })).toBe(0n);
  });

  it("caps at 10^30 base units, the pain.001 parser's ceiling", () => {
    expect(parseQusdc("1000000000000000000000000")).toBe(MAX_BASE_UNITS);
    expect(() => parseQusdc("1000000000000000000000000.000001")).toThrow(/too large/);
    expect(() => parseQusdc("9".repeat(60))).toThrow(/too large/);
  });

  it("names the option in the message", () => {
    expect(() => parseQusdc("abc", { what: "--amount" })).toThrow(/--amount "abc"/);
  });

  it("truncates a very long bad input in the message", () => {
    expect(() => parseQusdc("x".repeat(200))).toThrow(/…/);
  });
});

describe("formatQusdc", () => {
  it.each([
    [0n, "0.00"],
    [1n, "0.000001"],
    [10n, "0.00001"],
    [100n, "0.0001"],
    [10_000n, "0.01"],
    [500_000n, "0.50"],
    [2_500_000n, "2.50"],
    [5_000_000n, "5.00"],
    [50_000_000n, "50.00"],
    [1_234_567_891_234n, "1234567.891234"],
    [1_000_001n, "1.000001"],
    [1_100_000n, "1.10"],
    [-2_500_000n, "-2.50"],
  ])("%s -> %s", (units, text) => {
    expect(formatQusdc(units)).toBe(text);
  });

  it("takes the decimal-string form a report stores", () => {
    expect(formatQusdc("50000000")).toBe("50.00");
    expect(formatQusdc("0")).toBe("0.00");
  });

  it("refuses anything that is not an integer string", () => {
    expect(() => formatQusdc("5.5")).toThrow(AmountError);
    expect(() => formatQusdc("-5")).toThrow(AmountError);
    expect(() => formatQusdc("")).toThrow(AmountError);
  });

  it("round-trips: parse(format(n)) === n, for a sweep of values", () => {
    for (const n of [1n, 9n, 99n, 999n, 1_000n, 123_456n, 1_000_000n, 1_000_001n, 99_999_999n, 10n ** 24n + 7n]) {
      expect(parseQusdc(formatQusdc(n))).toBe(n);
    }
  });
});
