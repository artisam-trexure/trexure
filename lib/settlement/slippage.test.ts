import { describe, expect, it } from "vitest";
import { minReceived, slippageOf } from "./slippage";

const MAX_AMOUNT = "922337203685.4775807";

describe("minReceived", () => {
  it("takes the limit off the amount", () => {
    expect(minReceived("100", 100)).toBe("99.0000000");
    expect(minReceived("100", 1)).toBe("99.9900000");
    expect(minReceived("100", 500)).toBe("95.0000000");
  });

  it("rounds up to the stroop, so rounding never loosens the limit", () => {
    // 99% of 0.0000101 is 0.000009999: rounding down would allow more than 1%.
    expect(minReceived("0.0000101", 100)).toBe("0.0000100");
    expect(minReceived("33.3333333", 100)).toBe("33.0000000");
  });

  it("asks for the whole of a single stroop", () => {
    expect(minReceived("0.0000001", 500)).toBe("0.0000001");
  });

  it("is exact at the largest Stellar amount", () => {
    // 9223372036854775807 × 0.99 = 9131138316486228048.93, rounded up.
    expect(minReceived(MAX_AMOUNT, 100)).toBe("913113831648.6228049");
  });

  it.each([0, -1, 501, 1.5, Number.NaN, Number.POSITIVE_INFINITY])("refuses a limit of %s", (bps) => {
    expect(() => minReceived("100", bps)).toThrow(/basis points from 1 to 500/);
  });

  it.each(["0", "-1", "1.00000001", "abc"])("refuses the amount %s", (amount) => {
    expect(() => minReceived(amount, 100)).toThrow();
  });
});

describe("slippageOf", () => {
  it("is positive when less arrived than expected", () => {
    expect(slippageOf("100", "99")).toBe("0.0100000");
  });

  it("is zero when exactly the expected amount arrived", () => {
    expect(slippageOf("100", "100.0000000")).toBe("0.0000000");
  });

  it("is negative when more arrived than expected", () => {
    expect(slippageOf("100", "101")).toBe("-0.0100000");
  });

  it("never understates a loss, and never writes a negative zero", () => {
    expect(slippageOf("100", "99.9999999")).toBe("0.0000001");
    expect(slippageOf("100", "100.0000001")).toBe("0.0000000");
  });

  it("stays within the limit at the minimum", () => {
    for (const amount of ["100", "33.3333333", "10.0000001", MAX_AMOUNT]) {
      expect(Number(slippageOf(amount, minReceived(amount, 100)))).toBeLessThanOrEqual(0.01);
    }
  });
});
