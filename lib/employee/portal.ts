import "server-only";

import { prisma } from "@/lib/db";
import type { SessionEmployee } from "./session";

/**
 * What an employee can read about themselves (#233).
 *
 * Every query here takes the WHOLE session — `{ employeeId, tenantId }` — and
 * filters on both, never on an id from the request. That is the difference
 * between "an employee reads their own records" and "an employee reads any
 * record whose id they can type": there is no parameter to tamper with, because
 * the identity is the session.
 *
 * `forTenant` is not used, deliberately. It injects a tenant filter, which is
 * necessary but not sufficient here — a colleague in the same workspace passes
 * that filter. The employee scope is narrower than the tenant scope, so it is
 * applied explicitly, at every call, in this one module.
 *
 * Payslips are the point of the portal and arrive with #231; this is the shape
 * they will slot into.
 */

export type PortalItem = {
  label: string;
  type: string;
  amount: string | null;
  currency: string | null;
  cadence: string;
};

export type PortalPackage = {
  effectiveFrom: string;
  items: PortalItem[];
};

export type PortalAdvance = {
  id: string;
  amount: string;
  fee: string;
  outstanding: string;
  currency: string;
  status: string;
  createdAt: string;
};

export type PortalProfile = {
  name: string;
  email: string;
  status: string;
  startDate: string;
  roleTitle: string | null;
  employerName: string;
  currentPackage: PortalPackage | null;
  advances: PortalAdvance[];
};

/** The employee's own record. Returns null if the session's employee is gone. */
export async function getPortalProfile(session: SessionEmployee): Promise<PortalProfile | null> {
  const employee = await prisma.employee.findFirst({
    where: { id: session.employeeId, tenantId: session.tenantId },
    include: {
      role: { select: { title: true } },
      packages: {
        where: { supersededAt: null },
        // `setPackage` keeps exactly one row un-superseded, so this should never
        // have to choose — but `take: 1` without an order silently picks one if
        // that invariant ever breaks, and picking the newest is the answer a
        // reader would expect.
        orderBy: { effectiveFrom: "desc" },
        take: 1,
        include: { items: { orderBy: { createdAt: "asc" } } },
      },
    },
  });
  if (!employee) return null;

  // `Employee` has no tenant relation (only the column), so the employer's name
  // is a second read rather than an include.
  const tenant = await prisma.tenant.findUnique({
    where: { id: session.tenantId },
    select: { name: true },
  });

  const pkg = employee.packages[0];

  return {
    name: employee.name,
    email: employee.email,
    status: employee.status,
    startDate: employee.startDate.toISOString(),
    roleTitle: employee.role?.title ?? null,
    employerName: tenant?.name ?? "",
    currentPackage: pkg
      ? {
          effectiveFrom: pkg.effectiveFrom.toISOString(),
          items: pkg.items.map((i) => ({
            label: i.label,
            type: i.type,
            amount: i.amount?.toString() ?? null,
            currency: i.currency,
            cadence: i.cadence,
          })),
        }
      : null,
    advances: await listPortalAdvances(session),
  };
}

/** The employee's own salary advances — scoped by employee AND tenant. */
export async function listPortalAdvances(session: SessionEmployee): Promise<PortalAdvance[]> {
  const rows = await prisma.salaryAdvance.findMany({
    where: { employeeId: session.employeeId, tenantId: session.tenantId },
    orderBy: { createdAt: "desc" },
  });
  return rows.map((a) => ({
    id: a.id,
    amount: a.amount.toString(),
    fee: a.fee.toString(),
    outstanding: a.outstanding.toString(),
    currency: a.currency,
    status: a.status,
    createdAt: a.createdAt.toISOString(),
  }));
}
