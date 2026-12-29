import { beforeEach, describe, expect, it, vi } from "vitest";

/** watch-onchain for payments that moved USDC (#322), with a real database. */
const h = vi.hoisted(() => ({ lookup: vi.fn(), record: vi.fn(), events: vi.fn(), reconcileAdd: vi.fn(), watchAdd: vi.fn() }));
vi.mock("../../lib/settlement/path-payment-send", () => ({ lookupPathPayment: h.lookup }));
vi.mock("../../lib/stellar/client", () => ({
  buildAndSubmitPrivatePayment: h.record,
  getContractEvents: h.events,
  operatorAddress: () => "GOPERATOR",
  recentStartLedger: async (notBefore?: number | null) => notBefore ?? 5000,
}));
vi.mock("../../lib/queue", () => ({
  QUEUE: { WATCH_ONCHAIN: "watch-onchain", RECONCILE: "reconcile" },
  reconcileQueue: { add: h.reconcileAdd },
  watchOnchainQueue: { add: h.watchAdd },
}));

import { prismaForTest as db, resetDb, seedTenant } from "../../test/helpers/db";
import { IntentAlreadyRecordedError } from "../../lib/stellar/contract-errors";
import { TransactionOutcomeUnknownError } from "../../lib/stellar/submit";
import { MAX_WATCH_ATTEMPTS, processWatchOnchain } from "./watch-onchain";
import { processSettlementReconcile } from "./settlement-reconcile";

const PROOF = "a".repeat(64);
const ours = { txHash: "rec1", ledger: 5100, proofHash: PROOF, sender: "GOPERATOR" };

async function seed(settlement: "PENDING" | "CONFIRMED", over: { status?: "SETTLED"; createdAt?: Date } = {}) {
  const { tenantId } = await seedTenant("Acme");
  const { id } = await db.payment.create({
    data: {
      tenantId, intentId: `intent_${settlement}`, status: "PENDING", sourceAsset: "USDC", sourceAmount: "100",
      targetCurrency: "PHP", corridorFrom: "USD", corridorTo: "PHP", recipientRef: "r", shielded: true, proofHash: PROOF,
      legs: { create: { legType: "ONCHAIN", status: "PENDING", contractId: "CC" } },
      settlement: {
        create: {
          status: settlement, sendAsset: "native", receiveAsset: "USDC:G", amountSent: "46", amountExpected: "100",
          minReceived: "99", maxSlippageBps: 100, path: [], txHash: "swap1",
        },
      },
      ...over,
    },
  });
  return id;
}
const load = (id: string) =>
  db.payment.findUniqueOrThrow({ where: { id }, include: { legs: true, settlement: true } });
const run = (paymentId: string, attemptsMade = 0) =>
  processWatchOnchain({ data: { paymentId }, attemptsMade } as Parameters<typeof processWatchOnchain>[0]);

beforeEach(async () => {
  await resetDb();
  vi.resetAllMocks();
  h.events.mockResolvedValue([]);
  h.record.mockResolvedValue({ txHash: "rec1", ledger: 5100, contractId: "CC" });
});

describe("a swap with an unclear outcome", () => {
  it("applied: confirms the settlement, records the commitment once and then confirms the payment", async () => {
    const id = await seed("PENDING");
    h.lookup.mockResolvedValue({ status: "applied", ledger: 5050, receivedAmount: "99.5000000" });
    await expect(run(id)).rejects.toThrow(/not confirmed on-chain yet/);
    const p = await load(id);
    expect(p.settlement).toMatchObject({ status: "CONFIRMED", ledger: 5050 });
    expect(p.settlement!.amountReceived!.toString()).toBe("99.5");
    expect(p.legs[0]).toMatchObject({ status: "PENDING", txHash: "rec1", ledger: 5100 });
    expect(h.record).toHaveBeenCalledExactlyOnceWith({
      intentId: p.intentId, amount: "100", sourceAsset: "USDC", commitment: PROOF,
    });

    await expect(run(id, 1)).rejects.toThrow(); // the event is still not visible
    expect(h.record).toHaveBeenCalledTimes(1);
    h.events.mockResolvedValue([ours]);
    await run(id, 2);
    expect(await load(id)).toMatchObject({ status: "ONCHAIN_CONFIRMED", legs: [{ status: "CONFIRMED" }] });
    expect(h.reconcileAdd).toHaveBeenCalledWith("reconcile", { paymentId: id });
    expect(h.lookup).toHaveBeenCalledTimes(1);
  });

  it("failed: fails the payment and records nothing", async () => {
    const id = await seed("PENDING");
    h.lookup.mockResolvedValue({ status: "failed", reason: "expired" });
    await run(id);
    expect(await load(id)).toMatchObject({
      status: "FAILED", settlement: { status: "FAILED" }, legs: [{ status: "FAILED" }],
    });
    expect(h.record).not.toHaveBeenCalled();
  });

  it("network down: changes nothing and tries again, also on the last attempt", async () => {
    const id = await seed("PENDING");
    h.lookup.mockResolvedValue({ status: "unavailable" });
    await expect(run(id, MAX_WATCH_ATTEMPTS - 1)).rejects.toThrow(/could not be looked up/);
    expect(await load(id)).toMatchObject({ status: "PENDING", settlement: { status: "PENDING" } });
    expect(h.record).not.toHaveBeenCalled();
  });
});

describe("a settled payment without its commitment", () => {
  it("is never failed for want of an event", async () => {
    const id = await seed("CONFIRMED");
    h.record.mockRejectedValue(new Error("rpc down"));
    await expect(run(id, MAX_WATCH_ATTEMPTS - 1)).rejects.toThrow("rpc down");
    expect((await load(id)).status).toBe("PENDING");
  });

  it("keeps the hash of an unclear record call", async () => {
    const id = await seed("CONFIRMED");
    h.record.mockRejectedValue(new TransactionOutcomeUnknownError("rec?"));
    await expect(run(id)).rejects.toThrow();
    expect((await load(id)).legs[0]).toMatchObject({ txHash: "rec?", ledger: null });
  });

  it("already recorded, event not visible yet: waits", async () => {
    const id = await seed("CONFIRMED");
    h.record.mockRejectedValue(new IntentAlreadyRecordedError("i"));
    await expect(run(id)).rejects.toThrow(/not confirmed on-chain yet/);
    expect((await load(id)).status).toBe("PENDING");
  });

  it("already recorded long ago: looks from the swap's ledger on and confirms it", async () => {
    const id = await seed("CONFIRMED");
    await db.paymentSettlement.update({ where: { paymentId: id }, data: { ledger: 1200 } });
    h.events.mockImplementation(async ({ startLedger }) => (startLedger <= 1201 ? [{ ...ours, ledger: 1201 }] : []));
    await run(id);
    expect(await load(id)).toMatchObject({ status: "ONCHAIN_CONFIRMED", legs: [{ status: "CONFIRMED", ledger: 1201 }] });
    expect(h.record).not.toHaveBeenCalled();
  });

  it.each([
    ["another sender", { ...ours, sender: "GATTACKER" }],
    ["another commitment", { ...ours, proofHash: "b".repeat(64) }],
  ])("already recorded with %s: fails, and is never taken as ours", async (_name, event) => {
    const id = await seed("CONFIRMED");
    h.events.mockResolvedValue([event]);
    h.record.mockRejectedValue(new IntentAlreadyRecordedError("i"));
    await run(id);
    // The money did move, so the settlement still says so.
    expect(await load(id)).toMatchObject({ status: "FAILED", proofHash: PROOF, settlement: { status: "CONFIRMED" } });
    expect(h.reconcileAdd).not.toHaveBeenCalled();
  });
});

it("the periodic pass queues only stale unconfirmed payments that moved USDC", async () => {
  const old = new Date(Date.now() - 20 * 60 * 1000);
  const id = await seed("CONFIRMED", { createdAt: old });
  const job = {} as Parameters<typeof processSettlementReconcile>[0];
  await processSettlementReconcile(job);
  expect(h.watchAdd).toHaveBeenCalledExactlyOnceWith("watch-onchain", { paymentId: id }, expect.objectContaining({ jobId: `settlement-${id}` }));

  h.watchAdd.mockClear();
  await db.payment.update({ where: { id }, data: { status: "SETTLED" } });
  await processSettlementReconcile(job);
  await db.payment.update({ where: { id }, data: { status: "PENDING", createdAt: new Date() } });
  await processSettlementReconcile(job);
  expect(h.watchAdd).not.toHaveBeenCalled();
});
