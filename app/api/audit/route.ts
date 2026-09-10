import { NextResponse } from "next/server";

import { requireSession } from "@/lib/auth/session";
import { requireRole, FINANCE_ROLES } from "@/lib/auth/roles";
import { listAuditEntries } from "@/lib/audit/feed";
import { listAuditQuerySchema } from "@/lib/validation/audit";
import { problemFromError } from "@/lib/http/respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic"; // never cache authenticated data

/**
 * The tenant's activity feed (#226) — newest-first, cursor-paginated, filterable
 * by actor and action.
 *
 * ADMIN/FINANCE only: the audit log says who did what with the company's money
 * and its access, which is not something a VIEWER or a member of the HR team
 * needs. The tenant is taken from the session and injected by `forTenant`; it is
 * never readable from the query string.
 */
export async function GET(req: Request): Promise<Response> {
  try {
    const user = requireRole(await requireSession(), FINANCE_ROLES);

    const query = listAuditQuerySchema.parse(
      Object.fromEntries(new URL(req.url).searchParams),
    );

    return NextResponse.json(await listAuditEntries(user.tenantId, query), { status: 200 });
  } catch (e) {
    return problemFromError(e);
  }
}
