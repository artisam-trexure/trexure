import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { getSessionUser } from "../../../lib/auth/session";
import { requireRole, FINANCE_ROLES } from "../../../lib/auth/roles";
import { track } from "../../../lib/analytics";
import { assertCsrf } from "../../../lib/auth/csrf";
import { resolveApiKey } from "../../../lib/auth/api-key";
import { enforceRateLimit } from "../../../lib/auth/rate-limit";
import { createPayment, listPayments } from "../../../lib/payments/service";
import { createPaymentSchema, listPaymentsQuerySchema } from "../../../lib/validation/payments";
import { reserveIdempotent, setCachedIdempotent, releaseIdempotent, DEFAULT_TTL_SEC, IDEM_PENDING } from "../../../lib/idempotency";
import { problem, AppError } from "../../../lib/http/problem";
import { env } from "../../../lib/env";
import { settlesInUsdc } from "../../../lib/settlement/settle";
import type { Role } from "../../../lib/generated/prisma/client";

export const dynamic = "force-dynamic"; // never cache authenticated/tenant data

// Programmatic (API-key) traffic is throttled per tenant — it bypasses the app's
// interactive gates, so the limiter is the abuse backstop. Writes are stricter.
const API_KEY_WRITE_LIMIT = { limit: 30, windowSec: 60 } as const;
const API_KEY_READ_LIMIT = { limit: 120, windowSec: 60 } as const;

/**
 * Resolve the tenant for a payments request from a session cookie OR a tenant
 * API key (`Authorization: Bearer`). API-key requests bypass CSRF (bearer tokens
 * aren't sent ambiently by browsers) and are rate-limited per tenant instead.
 * Returns the tenantId, or a `Response` to return early (401 / 429 / session CSRF
 * failure surfaces as a thrown AppError from `assertCsrf`).
 */
async function resolvePaymentsTenant(
  req: Request,
  rateLimit: { limit: number; windowSec: number },
  scope: string,
  /** Roles a signed-in user needs. An API key belongs to the workspace and has no role. */
  roles?: readonly Role[],
): Promise<{ tenantId: string; userId?: string } | { response: Response }> {
  const session = await getSessionUser();
  if (session) {
    if (roles) requireRole(session, roles);
    assertCsrf(req); // interactive path keeps its CSRF gate
    return { tenantId: session.tenantId, userId: session.id };
  }
  const auth = req.headers.get("authorization") ?? "";
  const resolved = auth.startsWith("Bearer ") ? await resolveApiKey(auth.slice("Bearer ".length).trim()) : null;
  if (!resolved) {
    return { response: problem(401, "Unauthorized", "A session or API key is required.") };
  }
  const limited = await enforceRateLimit(`api:${scope}:${resolved.tenantId}`, rateLimit);
  if (limited) return { response: limited };
  return { tenantId: resolved.tenantId };
}

export async function POST(req: Request): Promise<Response> {
  // Gate FIRST (mirrors the mock-anchor route): while the shielded transfer
  // contract isn't live, submission is a clear 503, never an unhandled 500 (#32).
  if (!env.ENABLE_NEW_PAYMENTS) {
    return problem(
      503,
      "New payments unavailable",
      "New payment submission is disabled while the shielded transfer contract is being deployed. Existing payments and the Demo Replay are unaffected.",
    );
  }
  try {
    const authed = await resolvePaymentsTenant(req, API_KEY_WRITE_LIMIT, "payments:create", FINANCE_ROLES);
    if ("response" in authed) return authed.response;
    const { tenantId, userId } = authed;

    const json = await req.json().catch(() => null);
    const parsed = createPaymentSchema.safeParse(json);
    if (!parsed.success) {
      return problem(422, "Invalid payment", parsed.error.issues.map((i) => i.message).join("; "));
    }

    const idemKey = req.headers.get("idempotency-key");
    const scope = `payments:${tenantId}`;
    const fingerprint = createHash("sha256").update(JSON.stringify(parsed.data)).digest("hex");

    // Reserve the key ATOMICALLY before submitting (#143). Two concurrent
    // requests with the same key can't both reach createPayment: exactly one
    // wins the SET NX; the loser returns the finalized id (200) or, if the
    // winner is still in flight, 409 to retry.
    if (idemKey) {
      // A payment that moves real USDC keeps its reservation for a day, not minutes:
      // if this process dies after the swap, a retry must not pay again (#322).
      const ttlSec = settlesInUsdc(parsed.data.sourceAsset) ? DEFAULT_TTL_SEC : undefined;
      const { reserved, existing, mismatch } = await reserveIdempotent(scope, idemKey, ttlSec, fingerprint);
      if (!reserved) {
        // Answering with the first payment would look as if this one had been created.
        if (mismatch) {
          return problem(
            422,
            "Idempotency-Key already used",
            "This was already submitted with different details, so no new payment was created. Check your payments list first. To make another payment, reload the page or use a new Idempotency-Key.",
          );
        }
        if (existing && existing !== IDEM_PENDING) {
          return NextResponse.json({ id: existing, status: "PENDING", idempotent: true }, { status: 200 });
        }
        return problem(409, "In progress", "A payment with this Idempotency-Key was already submitted and may still be in progress. Check your payments list before sending it again with a new key.");
      }
    }

    let result;
    try {
      result = await createPayment(tenantId, parsed.data);
    } catch (workErr) {
      // Release the reservation so a legitimate retry isn't locked out. Safe:
      // createPayment throws only when no money moved (#322).
      if (idemKey) await releaseIdempotent(scope, idemKey);
      throw workErr;
    }

    if (idemKey) {
      await setCachedIdempotent(scope, idemKey, result.id, DEFAULT_TTL_SEC, fingerprint);
    }
    if (userId) track("payment_created", req, { tenantId, userId }); // an API key has no one who could accept

    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    if (err instanceof AppError) return problem(err.status, err.title, err.detail);
    return problem(500, "Internal error", "Could not create payment");
  }
}

export async function GET(req: Request): Promise<Response> {
  try {
    const authed = await resolvePaymentsTenant(req, API_KEY_READ_LIMIT, "payments:list");
    if ("response" in authed) return authed.response;
    const { tenantId } = authed;

    const url = new URL(req.url);
    const parsed = listPaymentsQuerySchema.safeParse(Object.fromEntries(url.searchParams));
    if (!parsed.success) {
      return problem(422, "Invalid query", parsed.error.issues.map((i) => i.message).join("; "));
    }
    const page = await listPayments(tenantId, parsed.data);
    return NextResponse.json(page, { status: 200 });
  } catch (err) {
    if (err instanceof AppError) return problem(err.status, err.title, err.detail);
    return problem(500, "Internal error", "Could not list payments");
  }
}
