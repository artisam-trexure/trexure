import { beforeEach, describe, expect, it, vi } from "vitest";

/** watch-onchain compares the event's commitment with the stored one (#325), with a real database. */
const h = vi.hoisted(() => ({ events: vi.fn(), record: vi.fn(), reconcileAdd: vi.fn() }));
vi.mock("../../lib/stellar/client", () => ({
  buildAndSubmitPrivatePayment: h.record,
  getContractEvents: h.events,
  operatorAddress: () => "GOPERATOR",
  recentStartLedger: async () => 5000,
}));
vi.mock("../../lib/queue", () => ({
  QUEUE: { WATCH_ONCHAIN: "watch-onchain", RECONCILE: "reconcile" },
  reconcileQueue: { add: h.reconcileAdd },
}));

import { prismaForTest as db, resetDb, seedTenant } from "../../test/helpers/db";
import { tryReconcile } from "../../lib/reconcile/matcher";
import { processWatchOnchain } from "./watch-onchain";

const PROOF = "0x" + "a".repeat(64);
const OTHER = "0x" + "b".repeat(64);
const ours = { txHash: "tx_ours", ledger: 5100, proofHash: PROOF, sender: "GOPERATOR" };
const wrong = { ...ours, txHash: "tx_wrong", ledger: 5090, proofHash: OTHER };

/** A payment whose payout has already arrived: only the on-chain leg is missing. */
async function seed(opts: { proofHash?: string | null; settled?: boolean } = {}) {
  const { tenantId } = await seedTenant("Acme");
  const { id } = await db.payment.create({
    data: {
      tenantId, intentId: "intent_325", status: "PENDING", sourceAsset: "USDC", sourceAmount: "100",
      targetCurrency: "PHP", corridorFrom: "USD", corridorTo: "PHP", recipientRef: "r", shielded: true,
      proofHash: opts.proofHash === undefined ? PROOF : opts.proofHash,
      legs: {
        create: [
          { legType: "ONCHAIN", status: "PENDING", contractId: "CC" },
          { legType: "FIAT", status: "RECEIVED", currency: "PHP" },
        ],
      },
      ...(opts.settled && {
        settlement: {
          create: {
            status: "CONFIRMED" as const, sendAsset: "native", receiveAsset: "USDC:G", amountSent: "46",
            amountExpected: "100", minReceived: "99", maxSlippageBps: 100, path: [], txHash: "swap1",
          },
        },
      }),
    },
  });
  return { id, tenantId };
}
const load = (id: string) =>
  db.payment.findUniqueOrThrow({ where: { id }, include: { legs: true, settlement: true } });
const onchainLeg = async (id: string) => (await load(id)).legs.find((l) => l.legType === "ONCHAIN");
const run = (paymentId: string) =>
  processWatchOnchain({ data: { paymentId }, attemptsMade: 0 } as Parameters<typeof processWatchOnchain>[0]);
const mismatches = () => db.auditLog.findMany({ where: { action: "payment.commitment_mismatch" } });

beforeEach(async () => {
  await resetDb();
  await db.auditLog.deleteMany();
  vi.resetAllMocks();
});

describe("the operator's event has another commitment", () => {
  it.each([
    ["a normal payment", { settled: false }],
    ["a payment that moved USDC", { settled: true }],
  ])("fails %s at once and it never settles, though the payout arrived", async (_name, opts) => {
    const { id, tenantId } = await seed(opts);
    h.events.mockResolvedValue([wrong]);
    await run(id);

    expect(await load(id)).toMatchObject({ status: "FAILED", proofHash: PROOF });
    expect(await onchainLeg(id)).toMatchObject({ status: "PENDING", txHash: null });
    expect(h.reconcileAdd).not.toHaveBeenCalled();
    expect(h.record).not.toHaveBeenCalled();
    if (opts.settled) expect((await load(id)).settlement).toMatchObject({ status: "CONFIRMED" });

    expect(await mismatches()).toMatchObject([
      {
        tenantId, target: id, userId: null,
        metadata: { storedProofHash: PROOF, eventProofHash: OTHER, txHash: "tx_wrong", reason: "wrong-commitment", source: "watcher" },
      },
    ]);

    // A later retry, by hand or by the queue, does not settle it either.
    expect(await tryReconcile(id)).toBe("FAILED");
    await run(id);
    expect((await load(id)).status).toBe("FAILED");
    expect(await mismatches()).toHaveLength(1);
  });

  it("confirms the payment when a matching event follows the wrong one", async () => {
    const { id } = await seed();
    h.events.mockResolvedValue([wrong, ours]);
    await run(id);
    expect(await load(id)).toMatchObject({ status: "ONCHAIN_CONFIRMED", proofHash: PROOF });
    expect(await onchainLeg(id)).toMatchObject({ status: "CONFIRMED", txHash: "tx_ours", ledger: 5100 });
    expect(h.reconcileAdd).toHaveBeenCalledExactlyOnceWith("reconcile", { paymentId: id });
    expect(await mismatches()).toEqual([]);
  });
});

it("another sender's wrong commitment is not a mismatch: it waits for ours", async () => {
  const { id } = await seed();
  h.events.mockResolvedValue([{ ...wrong, sender: "GATTACKER" }]);
  await expect(run(id)).rejects.toThrow(/no event/);
  expect(await load(id)).toMatchObject({ status: "PENDING", proofHash: PROOF });
  expect(await mismatches()).toEqual([]);
});

it("a payment without a stored commitment is not confirmed, and the event does not fill it in", async () => {
  const { id } = await seed({ proofHash: null });
  h.events.mockResolvedValue([ours]);
  await run(id);
  expect(await load(id)).toMatchObject({ status: "FAILED", proofHash: null });
  expect(h.reconcileAdd).not.toHaveBeenCalled();
  expect(await mismatches()).toMatchObject([{ metadata: { reason: "no-stored-commitment" } }]);
});
