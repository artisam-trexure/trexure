// Opt-in LIVE end-to-end for the SPP rail (#268): a 1-receiver batch disbursement
// funded through Stellar Private Payments, then a wallet claim that pays a fresh
// testnet account from the operator's pool notes. Needs a funded
// STELLAR_SOURCE_SECRET, ./scripts/spp-setup.sh done, and the dev stack up.
//
//   ENABLE_SPP_RAIL=true pnpm exec tsx --conditions=react-server scripts/spp-e2e.mts
import "dotenv/config";
if (process.env.ENABLE_SPP_RAIL !== "true") throw new Error("run with ENABLE_SPP_RAIL=true (env is validated at import time)");

import { Keypair } from "@stellar/stellar-sdk";
import { prisma } from "@/lib/db";
import { createPoolBatch } from "@/lib/pool/batch";
import { submitClaim } from "@/lib/receiver/claim";
import { fundWithFriendbot } from "@/lib/stellar/client";

const AMOUNT = process.env.SPP_E2E_AMOUNT ?? "1.5";
const t0 = Date.now();
const lap = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;

const admin = await prisma.user.findFirstOrThrow({ where: { username: "admin" } });

console.log(`[${lap()}] batch: 1 receiver × ${AMOUNT} XLM on the SPP rail…`);
const batch = await createPoolBatch(admin.tenantId, admin.id, { receivers: [{ ref: "spp-e2e", amount: AMOUNT }] });
const row = batch.results[0];
if (!row?.ok) throw new Error(`batch row failed: ${JSON.stringify(row)}`);
const payment = await prisma.payment.findUniqueOrThrow({ where: { id: row.paymentId } });
console.log(`[${lap()}] deposited: tx=${row.deposit.txHash} rail=${payment.rail} sppCommitment=${payment.sppCommitment} sppDepositTx=${payment.sppDepositTxHash}`);

const recipient = Keypair.random();
await fundWithFriendbot(recipient.publicKey());
const before = await balance(recipient.publicKey());
console.log(`[${lap()}] recipient ${recipient.publicKey()} funded, balance ${before}`);

console.log(`[${lap()}] wallet claim → spp withdraw to the recipient…`);
const claim = await submitClaim({ receiverId: null, paymentId: payment.id }, {
  note: row.note,
  payout: { method: "wallet", address: recipient.publicKey() },
} as never);
const after = await balance(recipient.publicKey());
const settled = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id }, include: { legs: true, receipt: true } });
console.log(`[${lap()}] claimed: tx=${claim.txHash} status=${settled.status} nullifier=${settled.poolNullifierHash?.slice(0, 18)}… leg.contract=${settled.legs[0]?.contractId} balance ${before} → ${after}`);
console.log(`receipt.pool = ${JSON.stringify((settled.receipt?.json as { pool?: unknown })?.pool)}`);

console.log(`[${lap()}] double-claim…`);
try {
  await submitClaim({ receiverId: null, paymentId: payment.id }, { note: row.note, payout: { method: "wallet", address: recipient.publicKey() } } as never);
  console.log("UNEXPECTED: double claim succeeded");
} catch (e) {
  console.log(`double-claim rejected: ${(e as { status?: number }).status} ${(e as Error).message}`);
}

async function balance(pk: string): Promise<string> {
  const r = await fetch(`https://horizon-testnet.stellar.org/accounts/${pk}`);
  const j = (await r.json()) as { balances: Array<{ asset_type: string; balance: string }> };
  return j.balances.find((b) => b.asset_type === "native")?.balance ?? "0";
}
process.exit(0);
