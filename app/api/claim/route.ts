import { NextResponse } from "next/server";

import { requireReceiver } from "@/lib/receiver/session";
import { assertCsrf } from "@/lib/auth/csrf";
import { authorizeClaimLink } from "@/lib/receiver/claim-link";
import { enforceRateLimit } from "@/lib/auth/rate-limit";
import { submitClaim, type ClaimAuth } from "@/lib/receiver/claim";
import { claimSchema } from "@/lib/validation/pool";
import { problem, AppError } from "@/lib/http/problem";
import { env } from "@/lib/env";

export const dynamic = "force-dynamic"; // never cache authenticated data

/**
 * Receiver claim endpoint (P3, #85). Two ways to authenticate, in this order:
 *
 * 1. **Claim-link token** (#184) — `claimToken` in the body, the 256-bit secret
 *    from the emailed link. This is the account-free path: a contractor who has
 *    never signed up cashes out straight from their email. CSRF is not enforced
 *    here and doesn't need to be — the credential travels in the request body,
 *    not as an ambient cookie, so a cross-site page has nothing to forge with
 *    (same reasoning as the bearer API-key path on `/api/payments`, #202).
 *    It also needs no login-CSRF guard (#237): unlike the invitation-accept and
 *    employee-activate endpoints, this branch **never mints a session** — the
 *    token authorizes exactly one claim submission and the response sets no
 *    cookie, so a cross-site POST cannot leave the victim holding anyone else's
 *    identity. Rate-limited per token so the endpoint can't be used to grind notes.
 * 2. **Receiver session** — the signed-in `Receiver` (not the tenant `User`
 *    session, so a tenant user cannot claim and vice-versa), CSRF-gated.
 *
 * Gated behind ENABLE_POOL_RAIL. Validates + dispatches to `submitClaim`, which
 * executes the wallet (on-chain pool withdraw, #86) or bank (mock-anchor
 * off-ramp → reconcile, #87) payout and returns the settled claim result.
 */
export async function POST(req: Request): Promise<Response> {
  if (!env.ENABLE_POOL_RAIL) {
    return problem(404, "Not Found", "The private on-chain transfer rail is disabled");
  }
  try {
    const json = (await req.json().catch(() => null)) as { claimToken?: unknown } | null;
    const claimToken = typeof json?.claimToken === "string" ? json.claimToken : "";

    let auth: ClaimAuth;
    if (claimToken) {
      // Grind guard: the token is the whole credential, so bound attempts per
      // token before touching the chain. Keyed by the token, never logged.
      const limited = await enforceRateLimit(`claim:link:${claimToken}`, { limit: 10, windowSec: 60 });
      if (limited) return limited;

      const grant = await authorizeClaimLink(claimToken);
      if (!grant) {
        return problem(401, "Unauthorized", "This claim link is invalid or has expired.");
      }
      auth = { receiverId: grant.receiverId, paymentId: grant.paymentId };
    } else {
      const receiver = await requireReceiver();
      assertCsrf(req);
      auth = { receiverId: receiver.id };
    }

    const parsed = claimSchema.safeParse(json);
    if (!parsed.success) {
      return problem(422, "Invalid claim", parsed.error.issues.map((i) => i.message).join("; "));
    }

    const result = await submitClaim(auth, parsed.data);
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    if (err instanceof AppError) return problem(err.status, err.title, err.detail);
    return problem(500, "Internal error", "Could not process the claim");
  }
}
