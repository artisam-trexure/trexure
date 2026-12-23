import "server-only";

import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { Keypair } from "@stellar/stellar-sdk";

import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { aesEncrypt, aesDecrypt } from "@/lib/crypto/aes";
import { AppError } from "@/lib/http/problem";
import { logger } from "@/lib/log";
import { fundWithFriendbot } from "@/lib/stellar/client";
import { runSpp, runSppRaw, sppSupportsSignAs, operatorIdentity, type SppIdentity } from "./cli";
import { withIdentityLock } from "./rail";

/**
 * Per-tenant SPP identities (#278).
 *
 * One Stellar keypair per tenant. SPP derives the tenant's privacy keys from
 * an Ed25519 signature by that keypair, so its pool notes are cryptographically
 * separate from every other tenant's and from the platform operator's. The
 * secret lives AES-GCM-encrypted in `TenantSppIdentity` (same envelope as
 * `ViewKey`) and — because the `spp` CLI signs through `stellar keys` — as an
 * alias in `SPP_STELLAR_CONFIG_DIR`, which is therefore a wallet directory.
 * Each identity gets its own `spp` data dir (SQLite wallet + indexer).
 *
 * Fees: when the installed CLI supports `--sign-as`, the platform operator
 * pays every tenant transaction's fee while the tenant owns the notes.
 * Otherwise the tenant identity pays from its own public balance, which must
 * be funded (friendbot on testnet; see `topUpTenantIdentity` for prod).
 */

// Same cast lib/crypto/viewkey.ts uses for Prisma 7 `Bytes`.
const asBytes = (b: Buffer): Uint8Array<ArrayBuffer> => b as unknown as Uint8Array<ArrayBuffer>;

export const tenantAlias = (tenantId: string): string => `tenant-${tenantId}`;
export const tenantDataDir = (tenantId: string): string => join(env.SPP_DATA_DIR, "tenants", tenantId);

/** Register a secret as a `stellar keys` alias (stdin, never argv) in the SPP config dir. Idempotent. */
async function stellarKeysAdd(alias: string, secret: string): Promise<void> {
  const exists = await new Promise<boolean>((resolve) => {
    const c = spawn("stellar", ["keys", "public-key", alias, "--config-dir", env.SPP_STELLAR_CONFIG_DIR], { stdio: ["ignore", "ignore", "ignore"] });
    c.on("error", () => resolve(false));
    c.on("close", (code) => resolve(code === 0));
  });
  if (exists) return;
  await new Promise<void>((resolve, reject) => {
    let err = "";
    const c = spawn("stellar", ["keys", "add", alias, "--secret-key", "--config-dir", env.SPP_STELLAR_CONFIG_DIR], { stdio: ["pipe", "ignore", "pipe"] });
    c.stderr.on("data", (d: Buffer) => (err += d.toString()));
    c.on("error", (e) => reject(new AppError(502, "SPP rail error", `stellar keys add failed: ${e.message}`)));
    c.on("close", (code) => (code === 0 ? resolve() : reject(new AppError(502, "SPP rail error", `stellar keys add exited ${code}: ${err.split("\n").filter((l) => l.startsWith("❌")).join(" ").slice(0, 200)}`))));
    c.stdin.end(secret + "\n");
  });
}

export type TenantIdentityView = { id: string; tenantId: string; alias: string; publicKey: string; onboardedAt: Date | null };

/** The tenant's identity as the CLI needs it (alias + data dir + fee payer), or null when none exists yet. */
export async function getTenantIdentity(tenantId: string): Promise<(SppIdentity & TenantIdentityView) | null> {
  const row = await prisma.tenantSppIdentity.findUnique({ where: { tenantId } });
  if (!row?.onboardedAt) return null;
  return {
    id: row.id, tenantId, alias: row.alias, publicKey: row.publicKey, onboardedAt: row.onboardedAt,
    account: row.alias, dataDir: tenantDataDir(tenantId),
    signAs: (await sppSupportsSignAs()) ? env.SPP_ACCOUNT_ALIAS : undefined,
  };
}

/** The identity for a Payment row: its recorded identity, else the platform operator. */
export async function identityForPayment(payment: { sppIdentityId: string | null; tenantId: string }): Promise<SppIdentity> {
  if (!payment.sppIdentityId) return operatorIdentity();
  const id = await getTenantIdentity(payment.tenantId);
  if (!id || id.id !== payment.sppIdentityId) {
    throw new AppError(409, "SPP identity missing", "The identity that funded this payout is no longer available on this deployment.");
  }
  return id;
}

/**
 * Create (once) and onboard the tenant's SPP identity: keypair → fund (testnet
 * friendbot) → `stellar keys add` → own data dir + bootnode → `spp onboard
 * --accept --register`. Idempotent at every step; safe to call before each
 * deposit. Returns the CLI-ready identity.
 */
export async function ensureTenantIdentity(tenantId: string): Promise<SppIdentity & TenantIdentityView> {
  const existing = await getTenantIdentity(tenantId);
  if (existing) return existing;
  // Serialise provisioning per tenant: two first-deposits at once must not both
  // mint a keypair or both run `spp onboard` on the same alias/data dir.
  return withIdentityLock(tenantAlias(tenantId), () => provisionTenantIdentity(tenantId));
}

async function provisionTenantIdentity(tenantId: string): Promise<SppIdentity & TenantIdentityView> {
  const existing = await getTenantIdentity(tenantId); // re-check under the lock
  if (existing) return existing;

  let row = await prisma.tenantSppIdentity.findUnique({ where: { tenantId } });
  if (!row) {
    const kp = Keypair.random();
    const { ciphertext, nonce } = aesEncrypt(Buffer.from(kp.secret(), "utf8"));
    try {
      row = await prisma.tenantSppIdentity.create({
        data: { tenantId, alias: tenantAlias(tenantId), publicKey: kp.publicKey(), encryptedSecret: asBytes(ciphertext), secretNonce: asBytes(nonce) },
      });
      logger.info({ tenantId, publicKey: kp.publicKey() }, "spp.identity.created");
    } catch (err) {
      // Lost a race across processes (unique tenantId): use the winner's row, discard our keypair.
      if (err && typeof err === "object" && "code" in err && (err as { code: string }).code === "P2002") {
        row = await prisma.tenantSppIdentity.findUniqueOrThrow({ where: { tenantId } });
      } else {
        throw err;
      }
    }
    if (row.publicKey === kp.publicKey()) {
      if (env.STELLAR_NETWORK === "testnet") {
        await fundWithFriendbot(kp.publicKey());
      } else {
        logger.warn({ tenantId, publicKey: kp.publicKey() }, "spp.identity.unfunded — fund this account before its first deposit");
      }
    }
  }

  const secret = aesDecrypt(Buffer.from(row.encryptedSecret), Buffer.from(row.secretNonce)).toString("utf8");
  try {
    await stellarKeysAdd(row.alias, secret);
  } finally {
    // best-effort: don't keep the plaintext around longer than needed
  }

  const dataDir = tenantDataDir(tenantId);
  await mkdir(dataDir, { recursive: true });
  await runSpp(["config", "set-bootnode", env.SPP_BOOTNODE_URL], { dataDir });
  // `onboard` prints nothing on stdout; the registration tx is only in the stderr log line
  // `Registration confirmed: <hash>`.
  const { stderr } = await runSppRaw(["onboard", "--accept", "--register"], { account: row.alias, dataDir, timeoutMs: 180_000 });
  const txHash = /Registration confirmed: ([0-9a-f]{64})/.exec(stderr)?.[1] ?? null;

  row = await prisma.tenantSppIdentity.update({ where: { id: row.id }, data: { onboardedAt: new Date(), registrationTxHash: txHash } });
  logger.info({ tenantId, alias: row.alias }, "spp.identity.onboarded");
  return (await getTenantIdentity(tenantId))!;
}

/** Ops helper: classic XLM payment from the platform operator to a tenant identity's public balance (fees + deposits). */
export async function topUpTenantIdentity(tenantId: string, amountXlm: string): Promise<{ txHash: string }> {
  const { Horizon, TransactionBuilder, Operation, Asset, Networks, BASE_FEE } = await import("@stellar/stellar-sdk");
  const row = await prisma.tenantSppIdentity.findUniqueOrThrow({ where: { tenantId }, select: { publicKey: true } });
  const source = Keypair.fromSecret(env.STELLAR_SOURCE_SECRET);
  const horizon = new Horizon.Server(env.STELLAR_HORIZON_URL);
  // Passphrase follows STELLAR_NETWORK — this is the documented mainnet funding path.
  const networkPassphrase = env.STELLAR_NETWORK === "testnet" ? Networks.TESTNET : Networks.PUBLIC;
  // Same account as every payment, so it takes its turn with them.
  const { withSignerLock } = await import("@/lib/stellar/signer-lock");
  const res = await withSignerLock(source.publicKey(), async () => {
    const tx = new TransactionBuilder(await horizon.loadAccount(source.publicKey()), { fee: BASE_FEE, networkPassphrase })
      .addOperation(Operation.payment({ destination: row.publicKey, asset: Asset.native(), amount: amountXlm }))
      .setTimeout(60)
      .build();
    tx.sign(source);
    return horizon.submitTransaction(tx);
  });
  logger.info({ tenantId, amountXlm, txHash: res.hash }, "spp.identity.topped_up");
  return { txHash: res.hash };
}
