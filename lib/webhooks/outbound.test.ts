import { describe, it, expect, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { buildSettlementEvent, signEvent } from "./outbound";
import { verifyHmac } from "./verify";

const base = {
  paymentId: "pay_1",
  status: "SETTLED",
  appUrl: "https://app.trexure.xyz/",
  createdAt: "2026-07-20T00:00:00.000Z",
};

describe("buildSettlementEvent (#206)", () => {
  it("builds a stable, dedupe-friendly event with a receipt URL", () => {
    const evt = buildSettlementEvent(base);
    expect(evt).toEqual({
      id: "evt_pay_1", // stable per settlement
      type: "payment.settled",
      created: "2026-07-20T00:00:00.000Z",
      data: {
        paymentId: "pay_1",
        status: "SETTLED",
        receiptUrl: "https://app.trexure.xyz/api/payments/pay_1/receipt", // trailing slash trimmed
      },
    });
  });
});

describe("signEvent (#206)", () => {
  it("signs the exact wire body — the partner's verifyHmac accepts it", () => {
    const evt = buildSettlementEvent(base);
    const { body, signature } = signEvent(evt, "shhh-secret");

    expect(JSON.parse(body)).toEqual(evt); // body is the exact serialization
    expect(verifyHmac(body, signature, "shhh-secret")).toBe(true);
  });

  it("a tampered body or wrong secret fails verification", () => {
    const { body, signature } = signEvent(buildSettlementEvent(base), "shhh-secret");
    expect(verifyHmac(body + " ", signature, "shhh-secret")).toBe(false);
    expect(verifyHmac(body, signature, "wrong-secret")).toBe(false);
  });
});
