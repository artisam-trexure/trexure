import { describe, it, expect, vi, beforeEach } from "vitest";

// createPayment with a contract refusal (#287): the on-chain submit runs once,
// is not retried, and no payment row or watcher job is created.
const h = vi.hoisted(() => ({
  submit: vi.fn(),
  paymentCreate: vi.fn(),
  queueAdd: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  forTenant: () => ({
    tenant: { findUnique: vi.fn().mockResolvedValue({ name: "Acme" }) },
    payment: { create: h.paymentCreate },
  }),
}));
vi.mock("@/lib/zk", () => ({
  shield: vi.fn().mockResolvedValue({
    proofHash: "0xproof",
    encryptedPayload: Buffer.from("x"),
    payloadNonce: Buffer.from("n"),
  }),
}));
vi.mock("@/lib/stellar/client", () => ({ buildAndSubmitPrivatePayment: h.submit }));
vi.mock("@/lib/queue", () => ({
  QUEUE: { WATCH_ONCHAIN: "watch-onchain" },
  watchOnchainQueue: { add: h.queueAdd },
  reconcileQueue: { add: vi.fn() },
}));
vi.mock("@/lib/fx", () => ({ quoteTargetAmount: () => "84000.00" }));
vi.mock("@/lib/env", () => ({ env: { ENABLE_YIELD: false, ZK_CONTRACT_ID: "CENV" } }));
vi.mock("@/lib/yield/sweep", () => ({ sweepIn: vi.fn() }));
vi.mock("@/lib/log", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { createPayment } from "./service";
import { IntentAlreadyRecordedError } from "../stellar/contract-errors";
import { TransactionNotAppliedError, TransactionOutcomeUnknownError } from "../stellar/submit";

const input = {
  recipientRef: "Acme Inc",
  amount: "1500.00",
  sourceAsset: "USDC",
  targetCurrency: "PHP",
  anchorId: "anchor_1",
};

beforeEach(() => {
  Object.values(h).forEach((fn) => fn.mockReset());
});

describe("createPayment — contract refusal (#287)", () => {
  it("does not create a payment row or retry when the intent is already recorded", async () => {
    h.submit.mockImplementation(async ({ intentId }: { intentId: string }) => {
      throw new IntentAlreadyRecordedError(intentId);
    });

    await expect(createPayment("t1", input)).rejects.toBeInstanceOf(IntentAlreadyRecordedError);
    expect(h.submit).toHaveBeenCalledTimes(1);
    expect(h.paymentCreate).not.toHaveBeenCalled();
    expect(h.queueAdd).not.toHaveBeenCalled();
  });

  it("still creates the payment when the contract records the intent", async () => {
    h.submit.mockResolvedValue({ txHash: "abc", ledger: 7, contractId: "CC" });
    h.paymentCreate.mockResolvedValue({ id: "pay_1", status: "PENDING" });

    const res = await createPayment("t1", input);
    expect(res.id).toBe("pay_1");
    expect(h.submit).toHaveBeenCalledTimes(1);
    expect(h.paymentCreate).toHaveBeenCalledTimes(1);
    expect(h.queueAdd).toHaveBeenCalledWith("watch-onchain", { paymentId: "pay_1" });
  });
});

describe("createPayment — unconfirmed submission", () => {
  it("keeps a payment that may have been applied, and hands it to the watcher", async () => {
    h.submit.mockRejectedValue(new TransactionOutcomeUnknownError("txunknown"));
    h.paymentCreate.mockResolvedValue({ id: "pay_1", status: "PENDING" });

    await expect(createPayment("t1", input)).resolves.toMatchObject({ id: "pay_1", status: "PENDING" });
    expect(h.paymentCreate.mock.calls[0]![0].data.legs.create).toEqual({
      legType: "ONCHAIN", status: "PENDING", txHash: "txunknown", ledger: null, contractId: "CENV",
    });
    expect(h.queueAdd).toHaveBeenCalledWith("watch-onchain", { paymentId: "pay_1" });
  });

  it("creates nothing when the transaction was certainly not applied", async () => {
    h.submit.mockRejectedValue(new TransactionNotAppliedError("txexpired"));
    await expect(createPayment("t1", input)).rejects.toMatchObject({ status: 503 });
    expect(h.paymentCreate).not.toHaveBeenCalled();
  });
});
