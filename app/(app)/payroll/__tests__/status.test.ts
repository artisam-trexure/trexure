import { describe, it, expect } from "vitest";

import { RUN_STATUS, LINE_STATUS } from "../_lib/status";
import { peso, day } from "../_lib/format";

/**
 * Payroll run presentation (#246).
 *
 * These pin the two things a payroll UI can get wrong in a way that costs
 * someone money: reading a skipped line as a failure, and mangling an amount.
 */

describe("line status", () => {
  it("does not present a SKIPPED line as an error", () => {
    // #230 deliberately does not clamp a net an advance repayment took to zero
    // or below; there is nothing to disburse and nothing to retry, so this must
    // not share the failure treatment.
    expect(LINE_STATUS.SKIPPED.classes).not.toBe(LINE_STATUS.FAILED.classes);
    expect(LINE_STATUS.SKIPPED.label).toBe("Nothing to pay");
    expect(LINE_STATUS.SKIPPED.hint).toMatch(/nothing to send/i);
  });

  it("gives a failed line the error treatment", () => {
    expect(LINE_STATUS.FAILED.classes).toContain("error");
  });

  it("covers every line status the lifecycle can produce", () => {
    expect(Object.keys(LINE_STATUS).sort()).toEqual(["FAILED", "PAID", "PENDING", "SKIPPED"]);
  });
});

describe("run status", () => {
  it("covers every run status the schema can hold", () => {
    expect(Object.keys(RUN_STATUS).sort()).toEqual([
      "APPROVED",
      "CANCELLED",
      "COMPLETED",
      "DRAFT",
      "PARTIALLY_FAILED",
      "PENDING_APPROVAL",
      "PROCESSING",
    ]);
  });

  it("says a partially-failed run is recoverable rather than just broken", () => {
    expect(RUN_STATUS.PARTIALLY_FAILED.hint).toMatch(/retried individually/i);
  });

  it("says a draft has sent nothing", () => {
    expect(RUN_STATUS.DRAFT.hint).toMatch(/nothing has left/i);
  });
});

describe("peso", () => {
  it("groups thousands and always shows centavos", () => {
    expect(peso("50000")).toBe("₱50,000.00");
    expect(peso("1234567.5")).toBe("₱1,234,567.50");
    expect(peso("999")).toBe("₱999.00");
    expect(peso("0")).toBe("₱0.00");
  });

  it("keeps a negative net readable rather than mangling the sign", () => {
    expect(peso("-31700")).toBe("-₱31,700.00");
  });

  it("rounds half-up to the centavo rather than truncating", () => {
    expect(peso("1.005")).toBe("₱1.01");
  });
});

describe("day", () => {
  it("shows a period boundary as a date, not a moment", () => {
    expect(day("2026-05-01T00:00:00.000Z")).toBe("2026-05-01");
  });
});
