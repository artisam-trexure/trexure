// Opt-in LIVE check for #278: two tenants, two SPP identities, notes separated.
//   ENABLE_SPP_RAIL=true SPP_PER_TENANT_IDENTITIES=true pnpm exec tsx --conditions=react-server scripts/spp-tenants-e2e.mts
import "dotenv/config";
if (process.env.ENABLE_SPP_RAIL !== "true" || process.env.SPP_PER_TENANT_IDENTITIES !== "true") throw new Error("run with ENABLE_SPP_RAIL=true SPP_PER_TENANT_IDENTITIES=true");

import { Keypair } from "@stellar/stellar-sdk";
import { prisma } from "@/lib/db";
import { createPoolBatch } from "@/lib/pool/batch";
import { submitClaim } from "@/lib/receiver/claim";
import { fundWithFriendbot } from "@/lib/stellar/client";
import { ensureTenantIdentity } from "@/lib/spp/identity";
import { sppNotes, sppSupportsSignAs } from "@/lib/spp/cli";

const t0 = Date.now();
const lap = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;
const bal = async (pk: string) => ((await (await fetch(`https://horizon-testnet.stellar.org/accounts/${pk}`)).json()) as { balances: Array<{ asset_type: string; balance: string }> }).balances.find((b) => b.asset_type === "native")?.balance;

const admin = await prisma.user.findFirstOrThrow({ where: { username: "admin" } });
const tenantB = await prisma.tenant.upsert({ where: { id: "e2e_tenant_b_278" }, update: {}, create: { id: "e2e_tenant_b_278", name: "E2E Tenant B" } });
const userB = await prisma.user.upsert({ where: { username: "e2e_b_admin" }, update: {}, create: { username: "e2e_b_admin", passwordHash: "x", tenantId: tenantB.id, role: "ADMIN" } });

console.log(`[${lap()}] CLI supports --sign-as: ${await sppSupportsSignAs()}`);
const idA = await ensureTenantIdentity(admin.tenantId);
console.log(`[${lap()}] tenant A identity ${idA.alias} ${idA.publicKey} balance ${await bal(idA.publicKey)}`);
const idB = await ensureTenantIdentity(tenantB.id);
console.log(`[${lap()}] tenant B identity ${idB.alias} ${idB.publicKey} balance ${await bal(idB.publicKey)}`);

const a = await createPoolBatch(admin.tenantId, admin.id, { receivers: [{ ref: "A-1", amount: "2" }] });
const b = await createPoolBatch(tenantB.id, userB.id, { receivers: [{ ref: "B-1", amount: "3" }] });
const ra = a.results[0], rb = b.results[0];
if (!ra?.ok || !rb?.ok) throw new Error(JSON.stringify({ ra, rb }));
const pa = await prisma.payment.findUniqueOrThrow({ where: { id: ra.paymentId } });
const pb = await prisma.payment.findUniqueOrThrow({ where: { id: rb.paymentId } });
console.log(`[${lap()}] A deposited ${ra.deposit.txHash.slice(0, 8)}… identity=${pa.sppIdentityId === idA.id ? "A" : pa.sppIdentityId}  |  B deposited ${rb.deposit.txHash.slice(0, 8)}… identity=${pb.sppIdentityId === idB.id ? "B" : pb.sppIdentityId}`);

const notesA = await sppNotes({ unspent: true, identity: idA });
const notesB = await sppNotes({ unspent: true, identity: idB });
console.log(`[${lap()}] A's wallet: ${notesA.notes.map((n) => n.amount).join(", ")}  |  B's wallet: ${notesB.notes.map((n) => n.amount).join(", ")}`);

const recipient = Keypair.random();
await fundWithFriendbot(recipient.publicKey());
const before = await bal(recipient.publicKey());
const feeA0 = await bal(idA.publicKey);
const claim = await submitClaim({ receiverId: null, paymentId: pa.id }, { note: ra.note, payout: { method: "wallet", address: recipient.publicKey() } } as never);
const after = await bal(recipient.publicKey());
const feeA1 = await bal(idA.publicKey);
const tx = (await (await fetch(`https://horizon-testnet.stellar.org/transactions/${claim.txHash}`)).json()) as { source_account: string; fee_account?: string; fee_charged: string };
console.log(`[${lap()}] A's claim paid: tx=${claim.txHash.slice(0, 8)}… recipient ${before} → ${after}; source_account=${tx.source_account === idA.publicKey ? "tenant A" : tx.source_account}; fee_account=${tx.fee_account ?? "(same as source)"} fee=${tx.fee_charged} stroops; A public balance ${feeA0} → ${feeA1}`);
console.log(`[${lap()}] B's wallet after A's claim: ${(await sppNotes({ unspent: true, identity: idB })).notes.map((n) => n.amount).join(", ")} (untouched)`);
process.exit(0);
