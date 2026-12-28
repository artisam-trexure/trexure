import { describe, it, expect, vi, beforeEach } from "vitest";

// createPayment with a contract refusal (#287): the on-chain submit runs once,
// is not retried, and no payment row or watcher job is created.
const h = vi.hoisted(() => ({
  submit: vi.fn(),
  paymentCreate: vi.fn(),
  queueAdd: vi.fn(),
  settle: vi.fn(),
}));
const env = vi.hoisted(() => ({ ENABLE_YIELD: false, ZK_CONTRACT_ID: "CENV", ENABLE_USDC_SETTLEMENT: false }));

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
vi.mock("@/lib/env", () => ({ env }));
vi.mock("@/lib/settlement/settle", () => ({ settleInUsdc: h.settle }));
vi.mock("@/lib/yield/sweep", () => ({ sweepIn: vi.fn() }));
vi.mock("@/lib/log", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { createPayment } from "./service";
import { IntentAlreadyRecordedError } from "../stellar/contract-errors";
import { TransactionNotAppliedError, TransactionOutcomeUnknownError } from "../stellar/submit";

const input = {
  recipientRef: "Acme Inc",
  amount: "1500.00",
  sourceAsset: "USDC" as const,
  targetCurrency: "PHP",
  anchorId: "anchor_1",
};

beforeEach(() => {
  Object.values(h).forEach((fn) => fn.mockReset());
  env.ENABLE_USDC_SETTLEMENT = false;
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

describe("createPayment — USDC settlement (#321)", () => {
  const settlement = { status: "CONFIRMED", txHash: "swap1", ledger: 9 };
  beforeEach(() => {
    env.ENABLE_USDC_SETTLEMENT = true;
    h.settle.mockResolvedValue(settlement);
    h.submit.mockResolvedValue({ txHash: "abc", ledger: 10, contractId: "CC" });
    h.paymentCreate.mockResolvedValue({ id: "pay_1", status: "PENDING" });
  });

  it("makes one path payment before recording the commitment, and saves it with the payment", async () => {
    await createPayment("t1", input);
    expect(h.settle).toHaveBeenCalledExactlyOnceWith("1500.00");
    expect(h.settle.mock.invocationCallOrder[0]!).toBeLessThan(h.submit.mock.invocationCallOrder[0]!);
    expect(h.paymentCreate.mock.calls[0]![0].data.settlement).toEqual({ create: settlement });
  });

  it("records and saves nothing when the settlement is refused", async () => {
    h.settle.mockRejectedValue(new Error("no trustline"));
    await expect(createPayment("t1", input)).rejects.toThrow("no trustline");
    expect(h.submit).not.toHaveBeenCalled();
    expect(h.paymentCreate).not.toHaveBeenCalled();
    expect(h.queueAdd).not.toHaveBeenCalled();
  });

  it.each([
    ["an XLM payment", true, "XLM" as const],
    ["the flag off", false, "USDC" as const],
  ])("moves no value for %s", async (_name, flag, sourceAsset) => {
    env.ENABLE_USDC_SETTLEMENT = flag;
    await createPayment("t1", { ...input, sourceAsset });
    expect(h.settle).not.toHaveBeenCalled();
    expect(h.paymentCreate.mock.calls[0]![0].data).not.toHaveProperty("settlement");
  });
});
