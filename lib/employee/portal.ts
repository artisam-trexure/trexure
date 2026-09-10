import "server-only";

import { prisma } from "@/lib/db";
import {
  listPayslips,
  getPayslip,
  ytdTotals,
  type PayslipView,
} from "@/lib/payroll/payslip/snapshot";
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
 * Payslips are the point of the portal (#245); they come from #231's snapshots
 * through the same session-scoped reads.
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

/**
 * Just the names a document needs — the employee's and their employer's.
 *
 * `getPortalProfile` also reads the current package, its items and every salary
 * advance, none of which a payslip PDF has any use for.
 */
export async function getPortalIdentity(
  session: SessionEmployee,
): Promise<{ name: string; employerName: string } | null> {
  const [employee, tenant] = await Promise.all([
    prisma.employee.findFirst({
      where: { id: session.employeeId, tenantId: session.tenantId },
      select: { name: true },
    }),
    prisma.tenant.findUnique({ where: { id: session.tenantId }, select: { name: true } }),
  ]);
  if (!employee) return null;
  return { name: employee.name, employerName: tenant?.name ?? "" };
}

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

/**
 * The employee's own payslips (#245).
 *
 * Same rule as everything else here: the query is driven by the SESSION's
 * `employeeId` and `tenantId`, so there is no id in the request to substitute.
 * `listPayslips` and `getPayslip` (#231) already take both, which is why this is
 * a pass-through rather than a second implementation of the scoping.
 */
export async function listPortalPayslips(session: SessionEmployee): Promise<PayslipView[]> {
  return listPayslips(session.tenantId, session.employeeId);
}

/**
 * One payslip, or null.
 *
 * Null for a payslip that belongs to a colleague in the same tenant, exactly as
 * for one that does not exist — the caller renders a 404 either way. A 403 would
 * confirm the id is real, which is a small thing to leak and a free one not to.
 */
export async function getPortalPayslip(
  session: SessionEmployee,
  payslipId: string,
): Promise<PayslipView | null> {
  return getPayslip(session.tenantId, session.employeeId, payslipId);
}

/**
 * Year-to-date totals, summed from the payslips the employee was actually given.
 *
 * A payslip passes `throughPeriodStart` so its YTD is cumulative through that
 * pay period and stays the same however long afterwards it is opened. The
 * portal index omits it, because "the year so far" is what that page means.
 */
export async function portalYtd(
  session: SessionEmployee,
  year: number,
  throughPeriodStart?: Date,
): Promise<{ grossPhp: string; deductionsPhp: string; netPhp: string }> {
  const totals = await ytdTotals(session.tenantId, session.employeeId, year, throughPeriodStart);
  return {
    grossPhp: totals.grossPhp.toString(),
    deductionsPhp: totals.deductionsPhp.toString(),
    netPhp: totals.netPhp.toString(),
  };
}

export type PayoutDestination = {
  /** The claim account pay is routed to, when the employer linked one. */
  account: { email: string } | null;
  /** What the most recent payslip actually sent, if anything has been sent. */
  lastPayout: { asset: string; amount: string; onPeriodStart: string } | null;
};

/**
 * How this employee gets paid (#251).
 *
 * The employee's own view of what #234 shows the employer. Both states are
 * real: an on-platform account means pay lands in that inbox, and no account
 * means pay arrives by claim link (#184) and they choose where it goes — which
 * is the answer that matters more, because someone in that state whose pay
 * looks "missing" is actually looking for an email.
 *
 * **Derived the way the payment routes, not from `Employee.receiverId`.**
 * Nothing in the payout path reads that FK: `executeRun` hands `createPoolBatch`
 * the employee's EMAIL, and `notifyOnPlatformReceiver` decides on-platform
 * versus claim-link by looking that email up in the global `Receiver` table. A
 * page derived from `receiverId` can therefore name an inbox the money never
 * reaches — which is precisely the failure the no-account copy exists to
 * prevent, reintroduced by the other branch. If `receiverId` is ever made
 * authoritative for routing, this follows it there.
 *
 * The claim-link TOKEN is never surfaced here. It is a bearer credential for
 * one payment; this says a link was sent, never what it is.
 */
export async function getPayoutDestination(session: SessionEmployee): Promise<PayoutDestination> {
  const employee = await prisma.employee.findFirst({
    where: { id: session.employeeId, tenantId: session.tenantId },
    select: { email: true },
  });

  // The same lookup `notifyOnPlatformReceiver` makes, including the lowercasing
  // — receiver auth stores emails lowercased, so anything else would disagree
  // with the routing for a mixed-case address.
  const receiver = employee
    ? await prisma.receiver.findUnique({
        where: { email: employee.email.toLowerCase() },
        select: { email: true },
      })
    : null;

  const lastPaid = await prisma.payslip.findFirst({
    where: {
      tenantId: session.tenantId,
      employeeId: session.employeeId,
      paidAsset: { not: null },
      // Both in the `where` rather than one here and one in a later check: a row
      // with an asset and no amount would otherwise yield null instead of
      // falling through to the next complete payslip.
      paidAmount: { not: null },
    },
    orderBy: { periodStart: "desc" },
    select: { paidAsset: true, paidAmount: true, periodStart: true },
  });

  return {
    account: receiver ? { email: receiver.email } : null,
    lastPayout:
      lastPaid?.paidAsset && lastPaid.paidAmount
        ? {
            asset: lastPaid.paidAsset,
            amount: lastPaid.paidAmount.toString(),
            onPeriodStart: lastPaid.periodStart.toISOString(),
          }
        : null,
  };
}
