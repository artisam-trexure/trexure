import { NextResponse } from "next/server";

import { assertCsrf } from "@/lib/auth/csrf";
import { destroyEmployeeSession } from "@/lib/employee/session";
import { problemFromError } from "@/lib/http/respond";

export const runtime = "nodejs";

/**
 * Employee-portal logout (#233). Idempotent — no session is still a success.
 *
 * CSRF-checked, matching `/api/auth/logout`. The session cookie is `sameSite:
 * "lax"`, which does not stop a cross-site form POST, so without this any page
 * could log an employee out of their portal. An annoyance rather than a
 * compromise, but the tenant persona already made this call and this area is
 * meant to be the same shape.
 */
export async function POST(req: Request): Promise<Response> {
  try {
    assertCsrf(req);
    await destroyEmployeeSession();
    return NextResponse.json({ ok: true });
  } catch (e) {
    return problemFromError(e);
  }
}
