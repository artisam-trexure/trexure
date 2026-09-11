import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { EventEmitter } from "node:events";

const h = vi.hoisted(() => ({
  runSpp: vi.fn(),
  runSppRaw: vi.fn(),
  sppSupportsSignAs: vi.fn(),
  fundWithFriendbot: vi.fn().mockResolvedValue(undefined),
  spawn: vi.fn(),
  mkdir: vi.fn().mockResolvedValue(undefined),
  withIdentityLock: vi.fn(),
}));
vi.mock("@/lib/spp/rail", () => ({ withIdentityLock: h.withIdentityLock }));
vi.mock("@/lib/spp/cli", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/spp/cli")>()),
  runSpp: h.runSpp,
  runSppRaw: h.runSppRaw,
  sppSupportsSignAs: h.sppSupportsSignAs,
}));
vi.mock("@/lib/stellar/client", () => ({ fundWithFriendbot: h.fundWithFriendbot }));
vi.mock("node:child_process", () => ({ spawn: h.spawn }));
vi.mock("node:fs/promises", () => ({ mkdir: h.mkdir }));
vi.mock("@/lib/log", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { prisma } from "@/lib/db";
import { aesDecrypt } from "@/lib/crypto/aes";
import { Keypair } from "@stellar/stellar-sdk";
import { ensureTenantIdentity, getTenantIdentity, identityForPayment, tenantAlias, tenantDataDir } from "@/lib/spp/identity";

const TENANT = "test_tenant_spp_identity_278";

/** `stellar keys public-key` → exit 1 (unknown) first, then `stellar keys add` → exit 0, capturing stdin. */
const stellarCalls: Array<{ args: string[]; stdin: string }> = [];
function fakeStellar(args: string[]) {
  const child = new EventEmitter() as EventEmitter & { stdin: { end: (s: string) => void }; stderr: EventEmitter };
  const rec = { args, stdin: "" };
  stellarCalls.push(rec);
  child.stdin = { end: (s: string) => (rec.stdin = s) };
  child.stderr = new EventEmitter();
  setTimeout(() => child.emit("close", args[1] === "public-key" ? 1 : 0), 0);
  return child;
}

beforeAll(async () => {
  await prisma.tenant.upsert({ where: { id: TENANT }, update: {}, create: { id: TENANT, name: "spp-id" } });
});
afterAll(async () => {
  await prisma.payment.deleteMany({ where: { tenantId: TENANT } });
  await prisma.tenantSppIdentity.deleteMany({ where: { tenantId: TENANT } });
  await prisma.tenant.deleteMany({ where: { id: TENANT } });
  await prisma.$disconnect();
});
beforeEach(async () => {
  vi.clearAllMocks();
  stellarCalls.length = 0;
  h.spawn.mockImplementation((_bin: string, args: string[]) => fakeStellar(args));
  h.sppSupportsSignAs.mockResolvedValue(true);
  h.withIdentityLock.mockImplementation((_alias: string, fn: () => Promise<unknown>) => fn());
  h.runSpp.mockResolvedValue(null);
  h.runSppRaw.mockResolvedValue({ result: null, stderr: `{"message":"Registration confirmed: ${"e".repeat(64)}"}\n` });
  await prisma.payment.deleteMany({ where: { tenantId: TENANT } });
  await prisma.tenantSppIdentity.deleteMany({ where: { tenantId: TENANT } });
});

describe("ensureTenantIdentity (#278)", () => {
  it("creates a keypair, funds it on testnet, registers the alias via stdin, onboards in its own data dir, and persists the encrypted secret", async () => {
    const id = await ensureTenantIdentity(TENANT);
    expect(id.alias).toBe(tenantAlias(TENANT));
    expect(id.dataDir).toBe(tenantDataDir(TENANT));
    expect(id.signAs).toBe("trexure-op"); // CLI supports --sign-as → platform pays fees
    expect(id.publicKey).toMatch(/^G/);
    expect(h.fundWithFriendbot).toHaveBeenCalledWith(id.publicKey);

    const add = stellarCalls.find((c) => c.args[1] === "add");
    expect(add?.args).toContain("--secret-key");
    expect(add?.args).not.toContain(expect.stringMatching(/^S[A-Z0-9]{55}$/)); // secret never on argv
    expect(add?.stdin.trim()).toMatch(/^S[A-Z0-9]{55}$/);

    expect(h.runSpp).toHaveBeenCalledWith(["config", "set-bootnode", expect.any(String)], { dataDir: id.dataDir });
    expect(h.runSppRaw).toHaveBeenCalledWith(["onboard", "--accept", "--register"], expect.objectContaining({ account: id.alias, dataDir: id.dataDir }));

    const row = await prisma.tenantSppIdentity.findUniqueOrThrow({ where: { tenantId: TENANT } });
    expect(row.onboardedAt).not.toBeNull();
    expect(row.registrationTxHash).toBe("e".repeat(64));
    const secret = aesDecrypt(Buffer.from(row.encryptedSecret), Buffer.from(row.secretNonce)).toString("utf8");
    expect(Keypair.fromSecret(secret).publicKey()).toBe(row.publicKey);
  });

  it("is idempotent: a second call neither creates, funds, nor onboards again", async () => {
    await ensureTenantIdentity(TENANT);
    vi.clearAllMocks();
    stellarCalls.length = 0;
    const again = await ensureTenantIdentity(TENANT);
    expect(again.alias).toBe(tenantAlias(TENANT));
    expect(h.fundWithFriendbot).not.toHaveBeenCalled();
    expect(h.runSpp).not.toHaveBeenCalled();
    expect(h.runSppRaw).not.toHaveBeenCalled();
    expect(stellarCalls).toHaveLength(0);
  });

  it("without --sign-as support the tenant pays its own fees (no signAs)", async () => {
    h.sppSupportsSignAs.mockResolvedValue(false);
    const id = await ensureTenantIdentity(TENANT);
    expect(id.signAs).toBeUndefined();
  });

  it("resumes a half-created identity (row exists, onboarding failed) without a new keypair", async () => {
    h.runSppRaw.mockRejectedValueOnce(new Error("RPC down")); // set-bootnode ok, onboard fails
    await expect(ensureTenantIdentity(TENANT)).rejects.toThrow("RPC down");
    const before = await prisma.tenantSppIdentity.findUniqueOrThrow({ where: { tenantId: TENANT } });
    expect(before.onboardedAt).toBeNull();
    expect(await getTenantIdentity(TENANT)).toBeNull();
    h.runSppRaw.mockResolvedValue({ result: null, stderr: "" });
    const id = await ensureTenantIdentity(TENANT);
    expect(id.publicKey).toBe(before.publicKey);
    expect(h.fundWithFriendbot).toHaveBeenCalledTimes(1);
  });
});

describe("provisioning hardening (#278 review)", () => {
  it("provisions under the per-identity lock keyed by the tenant alias", async () => {
    await ensureTenantIdentity(TENANT);
    expect(h.withIdentityLock).toHaveBeenCalledWith(tenantAlias(TENANT), expect.any(Function));
  });

  it("a lost cross-process race (P2002 on create) adopts the winner's row instead of throwing", async () => {
    // With the lock mocked as pass-through, two concurrent first-deposits both
    // see no row, both create; the second hits the unique constraint and must
    // adopt the winner's keypair rather than throw or fund a discarded one.
    const [a, b] = await Promise.all([ensureTenantIdentity(TENANT), ensureTenantIdentity(TENANT)]);
    expect(a.publicKey).toBe(b.publicKey);
    expect(await prisma.tenantSppIdentity.count({ where: { tenantId: TENANT } })).toBe(1);
    expect(h.fundWithFriendbot).toHaveBeenCalledTimes(1); // only the winning keypair was funded
  });

  it("an identity that funded payments cannot be deleted (FK RESTRICT, never SET NULL)", async () => {
    const id = await ensureTenantIdentity(TENANT);
    await prisma.payment.create({
      data: {
        tenantId: TENANT, intentId: `intent_fk_${Date.now()}`, status: "PENDING", sourceAsset: "XLM", sourceAmount: "1", targetCurrency: "XLM",
        corridorFrom: "XLM", corridorTo: "XLM", recipientRef: "r", shielded: true, rail: "SPP", sppIdentityId: id.id,
      } as never,
    });
    await expect(prisma.tenantSppIdentity.delete({ where: { id: id.id } })).rejects.toMatchObject({ code: "P2003" });
    const row = await prisma.payment.findFirst({ where: { tenantId: TENANT } });
    expect(row?.sppIdentityId).toBe(id.id); // still owned by the tenant identity
  });
});

describe("identityForPayment (#278)", () => {
  it("maps a row's recorded identity, defaults to the platform operator, and refuses a foreign identity id", async () => {
    const op = await identityForPayment({ sppIdentityId: null, tenantId: TENANT });
    expect(op.account).toBe("trexure-op");
    const id = await ensureTenantIdentity(TENANT);
    const mine = await identityForPayment({ sppIdentityId: id.id, tenantId: TENANT });
    expect(mine.account).toBe(id.alias);
    await expect(identityForPayment({ sppIdentityId: "someone-elses", tenantId: TENANT })).rejects.toMatchObject({ status: 409 });
  });
});
