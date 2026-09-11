import { NextResponse } from "next/server";

import { createSession } from "@/lib/auth/session";
import { assertSameSiteForSessionMint } from "@/lib/auth/csrf";
import { rateLimit } from "@/lib/auth/rate-limit";
import { recordAudit } from "@/lib/audit/log";
import { problem, AppError } from "@/lib/http/problem";
import { logger } from "@/lib/log";
import { acceptInvitationSchema } from "@/lib/validation/team";
import { acceptInvitation, ACCEPT_RATE_LIMIT, acceptRateLimitKey } from "@/lib/team/invitation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Redeem a team invitation (#227): create a `User` on the invite's EXISTING
 * tenant and sign them in. Never calls `provisionTenant` — self-signup is the
 * only path that mints a workspace.
 *
 * Unauthenticated by design, and exempt from the double-submit CSRF token: the
 * credential is the token in the request BODY, not an ambient cookie, so a
 * cross-site page has nothing to forge with — the same reasoning as the
 * claim-token path in `app/api/claim/route.ts`. But unlike `/api/claim` this
 * endpoint MINTS A SESSION, so it must still refuse cross-site requests or an
 * attacker could log a victim into the attacker's workspace (login-CSRF, #237).
 * Throttled per IP so tokens can't be ground out.
 */
export async function POST(req: Request): Promise<Response> {
  try {
    assertSameSiteForSessionMint(req);
  } catch (err) {
    if (err instanceof AppError) return problem(err.status, err.title, err.detail);
    throw err;
  }
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return problem(400, "Bad Request", "Request body must be valid JSON.");
  }

  const parsed = acceptInvitationSchema.safeParse(raw);
  if (!parsed.success) {
    return problem(422, "Invalid invitation", parsed.error.issues.map((i) => i.message).join("; "));
  }

  const limit = await rateLimit(acceptRateLimitKey(ip), ACCEPT_RATE_LIMIT);
  if (!limit.allowed) {
    const res = problem(429, "Too Many Requests", "Too many attempts. Try again later.");
    res.headers.set("Retry-After", String(limit.retryAfterSec));
    return res;
  }

  try {
    const accepted = await acceptInvitation(parsed.data);
    await createSession(accepted.userId, ip, req.headers.get("user-agent") ?? undefined);
    await recordAudit({
      action: "team.invitation.accept",
      tenantId: accepted.tenantId,
      userId: accepted.userId,
      metadata: { role: accepted.role },
      ip,
    });
    logger.info({ tenantId: accepted.tenantId }, "team.invitation.accepted");

    return NextResponse.json({ ok: true, tenantId: accepted.tenantId, role: accepted.role }, { status: 201 });
  } catch (err) {
    if (err instanceof AppError) {
      logger.warn({ ip, status: err.status }, "team.invitation.accept.rejected"); // never log the token
      return problem(err.status, err.title, err.detail);
    }
    logger.error({ err }, "team.invitation.accept.failed");
    return problem(500, "Internal error", "Could not accept the invitation.");
  }
}
