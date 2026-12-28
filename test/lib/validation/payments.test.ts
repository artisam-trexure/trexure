import { describe, it, expect } from "vitest";
import { createPaymentSchema, listPaymentsQuerySchema, corridorFor } from "../../../lib/validation/payments";
import { createPaymentFormSchema } from "../../../lib/validation/payment-ui";

describe("createPaymentSchema", () => {
  const valid = {
    recipientRef: "rcp_123",
    amount: "2500.00",
    sourceAsset: "USDC",
    targetCurrency: "PHP",
    anchorId: "anchor_1",
  };

  it("accepts a valid payload (memo optional)", () => {
    const parsed = createPaymentSchema.parse(valid);
    expect(parsed.amount).toBe("2500.00");
    expect(parsed.memo).toBeUndefined();
  });

  it("rejects unknown keys (.strict)", () => {
    expect(() => createPaymentSchema.parse({ ...valid, evil: 1 })).toThrow();
  });

  it("rejects a non-decimal amount", () => {
    expect(() => createPaymentSchema.parse({ ...valid, amount: "not-a-number" })).toThrow();
  });

  it("rejects a zero or negative amount", () => {
    expect(() => createPaymentSchema.parse({ ...valid, amount: "0" })).toThrow();
    expect(() => createPaymentSchema.parse({ ...valid, amount: "-5.00" })).toThrow();
  });

  it("accepts USDC and XLM, and rejects any other asset", () => {
    expect(createPaymentSchema.parse({ ...valid, sourceAsset: "XLM" }).sourceAsset).toBe("XLM");
    for (const sourceAsset of ["EURC", "usdc", "USDC:GABC", ""]) {
      expect(() => createPaymentSchema.parse({ ...valid, sourceAsset })).toThrow(/must be USDC or XLM/);
      expect(() => createPaymentFormSchema.parse({ ...valid, sourceAsset })).toThrow(/Choose USDC or XLM/);
    }
  });

  it("accepts 7 decimal places and rejects 8, in the API and the form", () => {
    for (const schema of [createPaymentSchema, createPaymentFormSchema]) {
      expect(schema.parse({ ...valid, amount: "1.0000001" }).amount).toBe("1.0000001");
      expect(() => schema.parse({ ...valid, amount: "1.00000001" })).toThrow(/at most 7 decimal places/);
    }
  });

  it("gives a malformed amount only the format message, in the API and the form", () => {
    for (const amount of ["1,500.00", "abc"]) {
      for (const [schema, message] of [
        [createPaymentSchema, "amount must be a non-negative decimal string"],
        [createPaymentFormSchema, "Amount must be a positive decimal"],
      ] as const) {
        const { error } = schema.safeParse({ ...valid, amount });
        expect(error?.issues.map((i) => i.message)).toEqual([message]);
      }
    }
  });

  it("rejects a missing required field", () => {
    const { sourceAsset, ...rest } = valid;
    void sourceAsset;
    expect(() => createPaymentSchema.parse(rest)).toThrow();
  });
});

describe("listPaymentsQuerySchema", () => {
  it("defaults limit to 20 and clamps to 100", () => {
    expect(listPaymentsQuerySchema.parse({}).limit).toBe(20);
    expect(listPaymentsQuerySchema.parse({ limit: "500" }).limit).toBe(100);
  });
  it("rejects an unknown status", () => {
    expect(() => listPaymentsQuerySchema.parse({ status: "BOGUS" })).toThrow();
  });
});

describe("corridorFor", () => {
  it("maps USDC->PHP to USD->PHP", () => {
    expect(corridorFor("USDC", "PHP")).toEqual({ from: "USD", to: "PHP" });
  });
  it("passes through non-USD assets by stripping a trailing C heuristic only for known stablecoins", () => {
    expect(corridorFor("XLM", "PHP")).toEqual({ from: "XLM", to: "PHP" });
  });
});
