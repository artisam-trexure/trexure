import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

// Mock the network-hitting deposit + the contract-id lookup so the service test
// exercises only persistence + partial-failure logic against the real DB.
const { createRailDeposit, assertPoolCapacity } = vi.hoisted(() => ({
  createRailDeposit: vi.fn(),
  assertPoolCapacity: vi.fn(),
}));
vi.mock("@/lib/pool/service", () => ({ createRailDeposit, assertPoolCapacity, activeRail: () => "TREXURE_POOL" }));
vi.mock("@/lib/pool/sync", () => ({ poolContractId: () => "CPOOLTEST" }));

import { prisma } from "@/lib/db";
import { createPoolBatch } from "@/lib/pool/batch";

const TENANT = "test_tenant_batch_p2";
const USER = "test_user_batch_p2";
const RECEIVER = "test_receiver_batch_p2";
const RECEIVER_EMAIL = "batch-onplatform@example.com";

// A deposit that mints a deterministic note per amount; amount 999 blows up to
// exercise partial-failure.
function depositFor(amount: string) {
  if (amount === "999") throw new Error("simulated deposit failure");
  return {
    rail: "TREXURE_POOL" as const,
    note: `trexure-note-v1-${amount}`,
    commitment: `0xcommit${amount}`,
    amount,
    txHash: `tx${amount}`,
    ledger: 1,
    explorerUrl: `https://stellar.expert/explorer/testnet/tx/tx${amount}`,
  };
}

beforeAll(async () => {
  await prisma.tenant.upsert({ where: { id: TENANT }, update: {}, create: { id: TENANT, name: TENANT } });
  await prisma.user.upsert({
    where: { id: USER },
    update: {},
    create: { id: USER, tenantId: TENANT, username: USER, passwordHash: "x" },
  });
  await prisma.receiver.upsert({
    where: { id: RECEIVER },
    update: {},
    create: { id: RECEIVER, email: RECEIVER_EMAIL, passwordHash: "x" },
  });
  createRailDeposit.mockImplementation(async ({ amount }: { amount: string }) => depositFor(amount));
});

afterAll(async () => {
  await prisma.notification.deleteMany({ where: { receiverId: RECEIVER } });
  await prisma.payment.deleteMany({ where: { tenantId: TENANT } });
  await prisma.paymentBatch.deleteMany({ where: { tenantId: TENANT } });
  await prisma.receiver.deleteMany({ where: { id: RECEIVER } });
  await prisma.user.deleteMany({ where: { id: USER } });
  await prisma.tenant.deleteMany({ where: { id: TENANT } });
  await prisma.$disconnect();
});

describe("createPoolBatch", () => {
  it("persists the rail + SPP facts when the deposit ran on Stellar Private Payments (#268)", async () => {
    createRailDeposit.mockImplementationOnce(async ({ amount }: { amount: string }) => ({
      ...depositFor(amount),
      rail: "SPP" as const,
      sppCommitment: "0xspp_note_commitment",
      txHash: "spp_deposit_tx",
    }));
    const res = await createPoolBatch(TENANT, USER, { receivers: [{ ref: "Spp", amount: "3" }] });
    const ok = res.results[0];
    expect(ok?.ok).toBe(true);
    const row = await prisma.payment.findUniqueOrThrow({ where: { id: ok!.ok ? ok!.paymentId : "" } });
    expect(row.rail).toBe("SPP");
    expect(row.sppCommitment).toBe("0xspp_note_commitment");
    expect(row.sppDepositTxHash).toBe("spp_deposit_tx");
    // The claim credential is still a Trexure note keyed by ITS commitment.
    expect(row.poolCommitment).not.toBe("0xspp_note_commitment");
  });

  it("defaults to our own pool: rail TREXURE_POOL and no SPP facts", async () => {
    const res = await createPoolBatch(TENANT, USER, { receivers: [{ ref: "Own", amount: "2" }] });
    const ok = res.results[0];
    const row = await prisma.payment.findUniqueOrThrow({ where: { id: ok!.ok ? ok!.paymentId : "" } });
    expect(row.rail).toBe("TREXURE_POOL");
    expect(row.sppCommitment).toBeNull();
    expect(row.sppDepositTxHash).toBeNull();
  });

  it("creates a PaymentBatch + N child Payments and returns N notes", async () => {
    const res = await createPoolBatch(TENANT, USER, {
      receivers: [
        { amount: "10", ref: "Alice", email: "alice@example.com" },
        { amount: "5", ref: "Bob" },
      ],
    });

    expect(res.count).toBe(2);
    expect(res.requested).toBe(2);
    expect(res.totalSourceAmount).toBe("15");
    expect(res.results.filter((r) => r.ok)).toHaveLength(2);
    expect(res.results.map((r) => (r.ok ? r.note : null))).toEqual([
      "trexure-note-v1-10",
      "trexure-note-v1-5",
    ]);

    // Batch roll-up persisted and scoped to the tenant.
    const batch = await prisma.paymentBatch.findUniqueOrThrow({ where: { id: res.batchId } });
    expect(batch.tenantId).toBe(TENANT);
    expect(batch.createdByUserId).toBe(USER);
    expect(batch.count).toBe(2);
    expect(batch.totalSourceAmount.toString()).toBe("15");

    // Child payments carry the pool fields; no plaintext note is stored.
    const children = await prisma.payment.findMany({ where: { batchId: res.batchId }, orderBy: { recipientRef: "asc" } });
    expect(children).toHaveLength(2);
    for (const c of children) {
      expect(c.tenantId).toBe(TENANT);
      expect(c.payoutMethod).toBe("POOL_WALLET");
      expect(c.status).toBe("PENDING");
      expect(c.poolCommitment).toMatch(/^0xcommit/);
      expect(c.encryptedNote).toBeNull();
    }
  });

  it("reports partial failures per-row without discarding successful notes", async () => {
    const res = await createPoolBatch(TENANT, USER, {
      receivers: [
        { amount: "7", ref: "Carol" },
        { amount: "999", ref: "Dave" }, // this deposit throws
        { amount: "3", ref: "Erin" },
      ],
    });

    expect(res.requested).toBe(3);
    expect(res.count).toBe(2); // only the two that succeeded
    expect(res.totalSourceAmount).toBe("10");

    const dave = res.results.find((r) => r.ref === "Dave")!;
    expect(dave.ok).toBe(false);
    if (!dave.ok) expect(dave.error).toMatch(/simulated deposit failure/);

    // The successful rows still produced notes + persisted payments.
    const good = res.results.filter((r) => r.ok);
    expect(good.map((r) => r.ref)).toEqual(["Carol", "Erin"]);
    const persisted = await prisma.payment.count({ where: { batchId: res.batchId } });
    expect(persisted).toBe(2);
  });

  it("notifies an on-platform receiver in-app and skips an off-platform one (#82)", async () => {
    const res = await createPoolBatch(TENANT, USER, {
      receivers: [
        { amount: "4", ref: "OnPlatform", email: RECEIVER_EMAIL.toUpperCase() }, // case-insensitive match
        { amount: "6", ref: "OffPlatform", email: "stranger@example.com" },
        { amount: "8", ref: "NoEmail" },
      ],
    });

    const onP = res.results.find((r) => r.ref === "OnPlatform")!;
    const offP = res.results.find((r) => r.ref === "OffPlatform")!;
    const noEmail = res.results.find((r) => r.ref === "NoEmail")!;
    expect(onP.ok && onP.notifiedInApp).toBe(true);
    expect(offP.ok && offP.notifiedInApp).toBe(false);
    expect(noEmail.ok && noEmail.notifiedInApp).toBe(false);

    // Exactly the matched receiver's payment produced a notification.
    const notifs = await prisma.notification.findMany({ where: { receiverId: RECEIVER } });
    expect(notifs).toHaveLength(1);
    expect(onP.ok && notifs[0]!.paymentId).toBe(onP.ok ? onP.paymentId : undefined);
  });

  it("emails a claim link to an off-platform receiver only, storing ciphertext (#81)", async () => {
    const res = await createPoolBatch(TENANT, USER, {
      receivers: [
        { amount: "4", ref: "OnPlatform", email: RECEIVER_EMAIL }, // has an account → in-app, no email
        { amount: "6", ref: "OffPlatform", email: "nobody@example.com" }, // no account → emailed
        { amount: "8", ref: "NoEmail" }, // no email → neither
      ],
    });

    const onP = res.results.find((r) => r.ref === "OnPlatform")!;
    const offP = res.results.find((r) => r.ref === "OffPlatform")!;
    const noEmail = res.results.find((r) => r.ref === "NoEmail")!;
    // Routing: on-platform → in-app (not emailed); off-platform → emailed; none → neither.
    expect(onP.ok && onP.notifiedInApp).toBe(true);
    expect(onP.ok && onP.emailedClaim).toBe(false);
    expect(offP.ok && offP.emailedClaim).toBe(true);
    expect(offP.ok && offP.notifiedInApp).toBe(false);
    expect(noEmail.ok && noEmail.emailedClaim).toBe(false);

    // A ClaimLink exists only for the off-platform row, holding ciphertext (not the note).
    if (offP.ok) {
      const link = await prisma.claimLink.findUniqueOrThrow({ where: { paymentId: offP.paymentId } });
      expect(link.email).toBe("nobody@example.com");
      expect(link.sentAt).not.toBeNull();
      expect(Buffer.from(link.encryptedNote).toString("utf8")).not.toContain(offP.note);
    }
    if (onP.ok) {
      expect(await prisma.claimLink.findUnique({ where: { paymentId: onP.paymentId } })).toBeNull();
    }
  });
});
