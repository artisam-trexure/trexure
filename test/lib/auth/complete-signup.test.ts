import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import Redis from "ioredis";

// Unit-test the shared post-validation signup sequence in isolation: provisioning
// is mocked (its DB behavior is covered by signup.test.ts) so we can lock the
// session wiring and the audit action name that both entry points now share.
const $transaction = vi.fn();
const auditCreate = vi.fn();
const createSession = vi.fn();
const findUser = vi.fn();
const buildSampleOnchainLeg = vi.fn();
const redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379");
afterAll(() => redis.quit());

vi.mock("@/lib/db", () => ({
  prisma: { $transaction, user: { findUnique: findUser }, auditLog: { create: auditCreate } },
}));
vi.mock("@/lib/payments/sample-onchain-leg", () => ({ buildSampleOnchainLeg }));
vi.mock("@/lib/auth/session", () => ({ createSession }));
vi.mock("@/lib/log", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

beforeEach(() => {
  vi.clearAllMocks();
  findUser.mockResolvedValue(null);
  buildSampleOnchainLeg.mockResolvedValue({ status: "CONFIRMED", txHash: "tx", ledger: 1, contractId: "c" });
  // provisionTenant runs prisma.$transaction and returns its result.
  $transaction.mockResolvedValue({ tenantId: "t_1", userId: "u_1", samplePaymentId: "p_1" });
});

describe("completeSignup", () => {
  it("opens a session and writes the auth.signup audit log for the provisioned tenant", async () => {
    const { completeSignup } = await import("@/lib/auth/signup");
    const out = await completeSignup(
      { tenantName: "Acme", username: "acme_admin", password: "correct-horse-battery-staple" },
      "1.2.3.4",
      "test-agent",
    );

    expect(out).toEqual({ tenantId: "t_1", userId: "u_1", samplePaymentId: "p_1" });
    expect(createSession).toHaveBeenCalledWith("u_1", "1.2.3.4", "test-agent");
    expect(auditCreate).toHaveBeenCalledWith({
      data: { tenantId: "t_1", userId: "u_1", action: "auth.signup", ip: "1.2.3.4" },
    });
  });

  it("does not count a taken username towards the five signups, but still limits the tries", async () => {
    const { Prisma } = await import("@/lib/generated/prisma/client");
    const { checkSignupLimit, completeSignup } = await import("@/lib/auth/signup");
    const input = { tenantName: "Acme", username: "admin", password: "correct-horse-battery-staple" };
    const taken = () => new Prisma.PrismaClientKnownRequestError("taken", { code: "P2002", clientVersion: "7" });
    const ip = `test-${Date.now()}-taken`;

    for (let i = 0; i < 20; i++) {
      expect((await checkSignupLimit(ip)).allowed).toBe(true);
      $transaction.mockRejectedValueOnce(taken());
      await expect(completeSignup(input, ip)).rejects.toMatchObject({ status: 409 });
    }
    const blocked = await checkSignupLimit(ip);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSec).toBeGreaterThan(0);
  });

  it("stops at a taken username before building the sample payment", async () => {
    const { completeSignup } = await import("@/lib/auth/signup");
    findUser.mockResolvedValue({ id: "u_existing" });
    const input = { tenantName: "Acme", username: "admin", password: "correct-horse-battery-staple" };

    await expect(completeSignup(input, `test-${Date.now()}-lookup`)).rejects.toMatchObject({ status: 409 });
    expect(buildSampleOnchainLeg).not.toHaveBeenCalled();
    expect($transaction).not.toHaveBeenCalled();
  });

  it.each([
    ["signup", 600, 3000],
    ["tries", 3000, 600],
  ])("gives the longer wait when both limits block and the %s window ends last", async (_last, triesTtl, signupTtl) => {
    const { checkSignupLimit } = await import("@/lib/auth/signup");
    const ip = `test-${Date.now()}-both-${triesTtl}`;
    for (let i = 0; i < 20; i++) await checkSignupLimit(ip);
    await redis.expire(`ratelimit:signup:tries:ip:${ip}`, triesTtl);
    await redis.expire(`ratelimit:signup:ip:${ip}`, signupTtl);
    const counted = await redis.get(`ratelimit:signup:ip:${ip}`);

    const blocked = await checkSignupLimit(ip);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSec).toBeGreaterThan(2990);
    expect(blocked.retryAfterSec).toBeLessThanOrEqual(3000);
    // An attempt stopped by the tries limit is not counted as a signup.
    expect(await redis.get(`ratelimit:signup:ip:${ip}`)).toBe(counted);
  });

  it("still allows only five signups an hour from one address", async () => {
    const { checkSignupLimit, completeSignup } = await import("@/lib/auth/signup");
    const input = { tenantName: "Acme", username: "acme_admin", password: "correct-horse-battery-staple" };
    const ip = `test-${Date.now()}-five`;

    for (let i = 0; i < 5; i++) {
      expect((await checkSignupLimit(ip)).allowed).toBe(true);
      await completeSignup(input, ip);
    }
    expect((await checkSignupLimit(ip)).allowed).toBe(false);
  });
});
