import "server-only";

import { forTenant, prisma } from "@/lib/db";
import type { Prisma, PrismaClient } from "@/lib/generated/prisma/client";
import { AppError } from "@/lib/http/problem";
import type { ListAuditQuery } from "@/lib/validation/audit";

/**
 * Reading the audit log as an activity feed (#226).
 *
 * `recordAudit` has been writing to `AuditLog` on every security-relevant action
 * since #143, but nothing ever surfaced it. Companies evaluating a payroll
 * product expect to see who did what — and it is already being captured.
 *
 * **Read-only.** This module never writes; if an action isn't audited today,
 * that's a gap to fix at the call site, not here.
 *
 * **`metadata` and `ip` are deliberately not projected.** `metadata` is an
 * untyped JSON bag written by ~20 different call sites, so a feed that rendered
 * it would be one careless `recordAudit` away from putting a token or view-key
 * fragment on a screen. Withholding it is a property of the query, not a filter
 * someone has to remember to apply — the same choice `recentAuditLogs` already
 * makes for the platform console. If a specific field is worth showing later,
 * allowlist that field explicitly.
 */

export type AuditEntryView = {
  id: string;
  action: string;
  /** Actor's username, or null for a system/unattributed action. */
  actor: string | null;
  actorId: string | null;
  target: string | null;
  createdAt: string;
};

export type AuditFeedPage = {
  items: AuditEntryView[];
  nextCursor: string | null;
};

/**
 * Newest-first, cursor-paginated, tenant-scoped. Goes through `forTenant` so the
 * tenant filter is injected by the extension rather than trusted to this query —
 * `AuditLog` is in `DIRECT_TENANT_MODELS`.
 */
export async function listAuditEntries(
  tenantId: string,
  q: ListAuditQuery,
): Promise<AuditFeedPage> {
  const db = forTenant(tenantId);

  const where: Prisma.AuditLogWhereInput = {};
  if (q.action) where.action = q.action;
  if (q.actor) where.userId = q.actor;

  if (q.cursor) await assertCursorInTenant(db, q.cursor);

  const rows = await db.auditLog.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: q.limit + 1, // one extra to compute nextCursor
    ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    select: { id: true, action: true, userId: true, target: true, createdAt: true },
  });

  const hasMore = rows.length > q.limit;
  const page = hasMore ? rows.slice(0, q.limit) : rows;

  const actors = await resolveActors(
    tenantId,
    page.map((r) => r.userId).filter((id): id is string => id !== null),
  );

  return {
    items: page.map((r) => ({
      id: r.id,
      action: r.action,
      actor: r.userId ? (actors.get(r.userId) ?? null) : null,
      actorId: r.userId,
      target: r.target,
      createdAt: r.createdAt.toISOString(),
    })),
    nextCursor: hasMore ? page[page.length - 1]!.id : null,
  };
}

/**
 * A cursor must name a row this tenant owns.
 *
 * `forTenant` injects `tenantId` into `where`, but NOT into `cursor` — Prisma
 * resolves a cursor with its own `SELECT ... WHERE id = $1`, unfiltered. A
 * foreign id therefore never returns a foreign row, but it does position this
 * tenant's rows at that row's `createdAt`, which makes the feed a timestamp
 * oracle for anyone holding an audit id they shouldn't. Reading the row through
 * the scoped client first closes that, and turns a stale or invented cursor into
 * a 400 rather than an empty feed that reads as "no activity recorded yet".
 */
async function assertCursorInTenant(db: PrismaClient, cursor: string): Promise<void> {
  const row = await db.auditLog.findUnique({ where: { id: cursor }, select: { id: true } });
  if (!row) {
    throw new AppError(400, "Invalid cursor", "That page cursor is no longer valid. Reload the activity feed.");
  }
}

/**
 * `AuditLog.userId` is a bare column with no relation, so names come from a
 * second lookup — scoped to this tenant, so a row naming a foreign user id (a
 * platform operator acting across tenants) resolves to null rather than leaking
 * another workspace's username.
 */
async function resolveActors(tenantId: string, userIds: string[]): Promise<Map<string, string>> {
  if (userIds.length === 0) return new Map();
  const users = await prisma.user.findMany({
    where: { tenantId, id: { in: [...new Set(userIds)] } },
    select: { id: true, username: true },
  });
  return new Map(users.map((u) => [u.id, u.username]));
}

/**
 * The distinct actors and actions present in this tenant's log — for the filters.
 *
 * `groupBy`, not `findMany({ distinct })`: Prisma only pushes `distinct` down to
 * SQL under the `nativeDistinct` preview feature, which this schema does not
 * enable, so `distinct` de-duplicates in the Node process AFTER fetching every
 * row. The audit log is append-only and never pruned, so that is the one query
 * here that gets monotonically worse forever — and this page renders it on every
 * load. `groupBy` emits a real `GROUP BY`, so the row count crossing the wire is
 * the number of distinct values, not the size of the log.
 */
export async function listAuditFilterOptions(
  tenantId: string,
): Promise<{ actors: { id: string; username: string }[]; actions: string[] }> {
  const db = forTenant(tenantId);

  const [actionRows, actorRows] = await Promise.all([
    db.auditLog.groupBy({ by: ["action"], orderBy: { action: "asc" } }),
    db.auditLog.groupBy({ by: ["userId"] }),
  ]);

  const ids = actorRows.map((r) => r.userId).filter((id): id is string => id !== null);
  const names = await resolveActors(tenantId, ids);

  return {
    actions: actionRows.map((r) => r.action),
    actors: [...names.entries()]
      .map(([id, username]) => ({ id, username }))
      .sort((a, b) => a.username.localeCompare(b.username)),
  };
}
