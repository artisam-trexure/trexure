// Opt-in LIVE check for #279: force a timeout on a real SPP withdraw so the
// claim locks as "outcome unknown", then let the reconcile pass settle it from
// chain state. Needs the operator set up, the dev stack, a seeded admin.
//
//   ENABLE_SPP_RAIL=true pnpm exec tsx --conditions=react-server scripts/spp-reconcile-e2e.mts
import "dotenv/config";
if (process.env.ENABLE_SPP_RAIL !== "true") throw new Error("run with ENABLE_SPP_RAIL=true");

import { Keypair } from "@stellar/stellar-sdk";
import { prisma } from "@/lib/db";
import { createPoolBatch } from "@/lib/pool/batch";
import { createRailWithdraw } from "@/lib/pool/service";
import { fundWithFriendbot } from "@/lib/stellar/client";
import { reconcileUnknownPayouts, PENDING } from "@/lib/spp/reconcile";

const t0 = Date.now();
const lap = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;
const admin = await prisma.user.findFirstOrThrow({ where: { username: "admin" } });

const batch = await createPoolBatch(admin.tenantId, admin.id, { receivers: [{ ref: "spp-reconcile-e2e", amount: "1" }] });
const row = batch.results[0];
if (!row?.ok) throw new Error(JSON.stringify(row));
console.log(`[${lap()}] deposited ${row.deposit.txHash}`);

const recipient = Keypair.random();
await fundWithFriendbot(recipient.publicKey());

// Force the withdraw to time out AFTER submission: proof ~10 s + submit, then
// the CLI waits ~6 s for confirmation — a 25 s ceiling lands in that window.
const TIMEOUT_MS = Number(process.env.SPP_E2E_TIMEOUT_MS ?? 25_000);
console.log(`[${lap()}] withdrawing with a ${TIMEOUT_MS} ms ceiling…`);
const payment0 = await prisma.payment.findUniqueOrThrow({ where: { id: row.paymentId } });
try {
  await createRailWithdraw({ payment: payment0, note: row.note, recipient: recipient.publicKey(), sppTimeoutMs: TIMEOUT_MS });
  console.log(`[${lap()}] withdraw completed normally (ceiling was not hit) — lower SPP_E2E_TIMEOUT_MS`);
} catch (e) {
  console.log(`[${lap()}] withdraw threw: ${(e as { status?: number }).status} ${(e as { title?: string }).title} — ${(e as Error).message}`);
}
let p = await prisma.payment.findUniqueOrThrow({ where: { id: row.paymentId } });
console.log(`[${lap()}] state=${p.sppPayoutState} txHash=${p.sppPayoutTxHash} nullifier=${p.poolNullifierHash ? "set" : "null"} status=${p.status}`);

if (p.sppPayoutState === PENDING) {
  for (let i = 0; i < 6; i++) {
    const s = await reconcileUnknownPayouts();
    p = await prisma.payment.findUniqueOrThrow({ where: { id: row.paymentId }, include: { legs: true, receipt: true } as never });
    console.log(`[${lap()}] pass ${i + 1}: ${JSON.stringify(s)} → status=${p.status} state=${p.sppPayoutState}`);
    if (p.sppPayoutState !== PENDING) break;
    await new Promise((r) => setTimeout(r, 5000));
  }
  const bal = await (await fetch(`https://horizon-testnet.stellar.org/accounts/${recipient.publicKey()}`)).json() as { balances: Array<{ asset_type: string; balance: string }> };
  console.log(`[${lap()}] recipient balance ${bal.balances.find((b) => b.asset_type === "native")?.balance}; legs=${JSON.stringify((p as { legs?: unknown[] }).legs?.length)} receipt=${!!(p as { receipt?: unknown }).receipt}`);
}
process.exit(0);
