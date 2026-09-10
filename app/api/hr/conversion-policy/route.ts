import "server-only";

import { NextResponse } from "next/server";

import { requireSession } from "@/lib/auth/session";
import { requireRole, FINANCE_ROLES } from "@/lib/auth/roles";
import { assertCsrf } from "@/lib/auth/csrf";
import { getConversionPolicy, setConversionPolicy, conversionPolicyInput } from "@/lib/hr/conversions";
import { problem, AppError } from "@/lib/http/problem";
import { logger } from "@/lib/log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Read the tenant's conversion policy (defaults if unset). */
export async function GET() {
  try {
    const session = await requireSession();
    const policy = await getConversionPolicy(session.tenantId);
    return NextResponse.json({ policy }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    if (err instanceof AppError) return problem(err.status, err.title, err.detail);
    logger.error({ err }, "get conversion policy failed");
    return problem(500, "Fetch failed", "Could not fetch the conversion policy");
  }
}

/** Set the tenant's conversion policy (rate / fee / cap). ADMIN only. */
export async function POST(req: Request) {
  try {
    const session = requireRole(await requireSession(), FINANCE_ROLES);
    assertCsrf(req);
    const parsed = conversionPolicyInput.safeParse(await req.json());
    if (!parsed.success) {
      return problem(400, "Invalid input", parsed.error.issues.map((i) => i.message).join("; "));
    }
    const policy = await setConversionPolicy(session.tenantId, parsed.data);
    return NextResponse.json({ policy }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    if (err instanceof AppError) return problem(err.status, err.title, err.detail);
    logger.error({ err }, "set conversion policy failed");
    return problem(500, "Update failed", "Could not update the conversion policy");
  }
}
