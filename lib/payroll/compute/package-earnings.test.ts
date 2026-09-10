import { describe, it, expect } from "vitest";

import { earningsForPeriod, type PackageItemInput } from "./package-earnings";

/** `CompensationPackage` → this period's earning lines (#230). */

const item = (over: Partial<PackageItemInput>): PackageItemInput => ({
  type: "BASE_SALARY",
  label: "Monthly basic",
  amount: "50000",
  cadence: "MONTHLY",
  ...over,
});

describe("earningsForPeriod", () => {
  it("pays a monthly item in full", () => {
    const [line] = earningsForPeriod([item({})]);
    expect(line!.amountPhp.toString()).toBe("50000");
    expect(line!.kind).toBe("BASE_SALARY");
  });

  it("spreads an annual item across the year's periods", () => {
    const [line] = earningsForPeriod([item({ type: "BONUS", label: "14th month", amount: "60000", cadence: "ANNUAL" })]);
    expect(line!.amountPhp.toString()).toBe("5000");
  });

  it("rounds a spread that does not divide evenly to the centavo", () => {
    const [line] = earningsForPeriod([item({ type: "BONUS", amount: "10000", cadence: "ANNUAL" })]);
    expect(line!.amountPhp.toString()).toBe("833.33");
  });

  it("pays a one-off in full — which period it belongs to is the run's call", () => {
    const [line] = earningsForPeriod([item({ type: "BONUS", label: "Signing", amount: "25000", cadence: "ONE_OFF" })]);
    expect(line!.amountPhp.toString()).toBe("25000");
  });

  it("excludes non-monetary benefits — notional value is not pay until it is converted", () => {
    const lines = earningsForPeriod([
      item({}),
      item({ type: "BENEFIT_NON_MONETARY", label: "Health plan", amount: null }),
    ]);
    expect(lines).toHaveLength(1);
  });

  it("skips a monetary item with no amount rather than paying zero", () => {
    // Bad data should stay visible as a missing line, not disappear into a ₱0.
    expect(earningsForPeriod([item({ amount: null })])).toHaveLength(0);
  });

  it("carries the de-minimis flag through, and only for allowances", () => {
    const [allowance, bonus] = earningsForPeriod([
      item({ type: "ALLOWANCE", label: "Rice subsidy", amount: "2000", deMinimis: true }),
      item({ type: "BONUS", label: "Performance", amount: "5000", deMinimis: true }),
    ]);
    expect(allowance!.deMinimis).toBe(true);
    expect(bonus!.deMinimis).toBeUndefined();
  });

  it("honours a non-monthly cadence count", () => {
    const [line] = earningsForPeriod([item({ type: "BONUS", amount: "26000", cadence: "ANNUAL" })], {
      periodsPerYear: 26,
    });
    expect(line!.amountPhp.toString()).toBe("1000");
  });
});
