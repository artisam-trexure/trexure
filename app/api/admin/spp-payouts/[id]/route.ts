import { z } from "zod";

import { requirePlatformAdmin } from "@/lib/auth/session";
import { assertCsrf } from "@/lib/auth/csrf";
import { AppError, problem } from "@/lib/http/problem";
import { lookupTx, settleLockedPayout, releaseLockedPayout } from "@/lib/spp/reconcile";

export const dynamic = "force-dynamic";

/**
 * Operator actions on an SPP payout locked as "outcome unknown" (#279).
 * Platform-admin only, CSRF-gated, audited by the library.
 *
 * - `settle`: the tx hash is verified on-chain first (must be SUCCESS) — an
 *   admin cannot mark a payout paid with a hash that did not land.
 * - `release`: re-opens the claim. Dual-control-lite: the caller must retype
 *   the payment id (`confirm`) and give a reason.
 */
const bodySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("settle"), txHash: z.string().regex(/^[0-9a-f]{64}$/) }),
  z.object({ action: z.literal("release"), confirm: z.string().min(1), reason: z.string().trim().min(3).max(300) }),
]);

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const admin = await requirePlatformAdmin();
    assertCsrf(req);
    const { id } = await ctx.params;
    const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || undefined;

    const parsed = bodySchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return problem(422, "Invalid request", "Provide {action:'settle', txHash} or {action:'release', confirm, reason}.");

    if (parsed.data.action === "settle") {
      const tx = await lookupTx(parsed.data.txHash);
      if (tx.status !== "SUCCESS") return problem(409, "Not settled on-chain", `Transaction ${parsed.data.txHash.slice(0, 8)}… is ${tx.status}; only a SUCCESS tx can settle a payout.`);
      await settleLockedPayout(id, { txHash: parsed.data.txHash, ledger: tx.ledger }, { source: "admin", userId: admin.id, ip });
      return Response.json({ ok: true, outcome: "settled" });
    }
    if (parsed.data.confirm !== id) return problem(422, "Confirmation mismatch", "Retype the payment id exactly to release the claim.");
    await releaseLockedPayout(id, { source: "admin", userId: admin.id, reason: parsed.data.reason, ip });
    return Response.json({ ok: true, outcome: "released" });
  } catch (err) {
    if (err instanceof AppError) return problem(err.status, err.title, err.detail);
    return problem(500, "Internal Server Error");
  }
}
