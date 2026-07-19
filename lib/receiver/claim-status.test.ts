import { describe, it, expect } from "vitest";

import { recipientStatus } from "./claim-status";

describe("recipientStatus (#190)", () => {
  it("maps SETTLED to paid", () => {
    expect(recipientStatus("SETTLED")).toEqual({ stage: "paid", label: "Paid" });
  });

  it("maps the on-chain-confirmed / reconciling bank window to 'Cashing out'", () => {
    expect(recipientStatus("ONCHAIN_CONFIRMED").stage).toBe("claimed");
    expect(recipientStatus("RECONCILING")).toEqual({ stage: "claimed", label: "Cashing out" });
  });

  it("maps FAILED to failed", () => {
    expect(recipientStatus("FAILED")).toEqual({ stage: "failed", label: "Failed" });
  });

  it("shows a pending payment as ready to claim, or claimed once the recipient acted", () => {
    expect(recipientStatus("PENDING")).toEqual({ stage: "pending", label: "Ready to claim" });
    expect(recipientStatus("PENDING", { claimed: true })).toEqual({ stage: "claimed", label: "Claimed" });
  });

  it("never leaks a raw enum for an unknown status (defaults to pending)", () => {
    expect(recipientStatus("SOMETHING_NEW").stage).toBe("pending");
  });
});
