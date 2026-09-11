import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { redisConnection } from "@/lib/queue";
import { readHeartbeat } from "@/lib/worker/heartbeat";
import { sppHealth, sppPendingReconciliation } from "@/lib/spp/health";

export const dynamic = "force-dynamic";

export async function GET() {
  const checks = { db: false, redis: false, worker: false };

  try { await prisma.$queryRaw`SELECT 1`; checks.db = true; } catch { /* reported as false */ }
  try { checks.redis = (await redisConnection.ping()) === "PONG"; } catch { /* false */ }

  let lastBeatMs: number | null = null;
  try {
    const hb = await readHeartbeat();
    checks.worker = hb.alive;
    lastBeatMs = hb.lastBeatMs;
  } catch { /* false */ }

  // SPP rail (#267): null when the flag is off; degraded (never fatal) when on and unreachable.
  const [spp, sppPending] = await Promise.all([sppHealth(), sppPendingReconciliation()]);

  const healthy = checks.db && checks.redis && checks.worker && !sppPending?.stale;
  return NextResponse.json(
    {
      status: healthy ? "ok" : "degraded",
      checks: { ...checks, spp },
      worker: { lastBeatMs },
      ...(sppPending ? { spp: { pendingReconciliation: sppPending.count, stale: sppPending.stale } } : {}),
    },
    { status: healthy ? 200 : 503, headers: { "cache-control": "no-store" } },
  );
}
