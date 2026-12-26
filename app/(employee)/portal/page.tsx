import type { JSX } from "react";
import { notFound } from "next/navigation";

import Link from "next/link";
import type { Route } from "next";

import { cookies } from "next/headers";

import { requireEmployeeSession } from "@/lib/employee/session";
import { portalEligibility } from "@/lib/employee/advances";
import { CSRF_COOKIE_NAME } from "@/lib/auth/csrf";
import { RequestAdvance } from "./_components/request-advance";
import { getPortalProfile, listPortalPayslips, portalYtd, getPayoutDestination } from "@/lib/employee/portal";
import { destroyEmployeeSession } from "@/lib/employee/session";
import { formatDate } from "@/lib/ui/format";
import { Timestamp } from "@/components/ui/Timestamp";
import { env } from "@/lib/env";
import { peso, day } from "@/lib/payroll/payslip/format";
import { TableScroll } from "@/components/ui/TableScroll";

export const dynamic = "force-dynamic";

/**
 * The employee's own pay portal (#233).
 *
 * Everything on this page is read through `getPortalProfile(session)`, which
 * filters on the session's `employeeId` AND `tenantId`. There is no id in the
 * URL to tamper with — the identity IS the session.
 *
 * Payslips are what this page is ultimately for and land with #231; what exists
 * today is the compensation package and advances, which are already the
 * employee's own records.
 */
export default async function PortalPage(): Promise<JSX.Element> {
  const session = await requireEmployeeSession();
  const profile = await getPortalProfile(session);
  if (!profile) notFound();

  const payslips = await listPortalPayslips(session);
  // The calendar year the most recent payslip falls in, so an employee looking
  // at last year's payslips in January is not shown an empty YTD.
  const year = payslips[0] ? new Date(payslips[0].periodStart).getUTCFullYear() : new Date().getUTCFullYear();
  const ytd = await portalYtd(session, year);
  const [eligibility, payout, csrfToken] = await Promise.all([
    portalEligibility(session),
    getPayoutDestination(session),
    cookies().then((c) => c.get(CSRF_COOKIE_NAME)?.value ?? ""),
  ]);

  async function logout(): Promise<void> {
    "use server";
    await destroyEmployeeSession();
  }

  return (
    <div className="flex flex-col gap-stack-lg">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-geist text-headline-lg text-on-surface">{profile.name}</h1>
          <p className="mt-1 text-body-sm text-on-surface-variant">
            {profile.roleTitle ?? "no role"} at {profile.employerName} · since{" "}
            {formatDate(profile.startDate)}
          </p>
        </div>
        <form action={logout}>
          <button
            type="submit"
            className="rounded-lg border border-outline-variant px-4 py-2 text-body-sm text-on-surface-variant hover:bg-surface-container-low"
          >
            Sign out
          </button>
        </form>
      </div>

      <section className="flex flex-col gap-stack-sm">
        <h2 className="font-geist text-headline-sm text-on-surface">How you get paid</h2>
        <div className="rounded-xl border border-outline-variant bg-surface p-5">
          {payout.account ? (
            <p className="text-body-sm text-on-surface-variant">
              Your pay is sent to the account{" "}
              <span className="font-mono text-on-surface">{payout.account.email}</span>. Sign in there to move it
              on.
            </p>
          ) : (
            <p className="text-body-sm text-on-surface-variant">
              You don&apos;t have a linked account, so each payment arrives as a private claim link emailed to{" "}
              <span className="font-mono text-on-surface">{profile.email}</span> — open it and choose where the
              money goes. If a payment looks missing, check that inbox (and its spam folder) before asking your
              employer.
            </p>
          )}
          {payout.lastPayout && (
            <p className="mt-2 text-body-sm text-on-surface-variant">
              Last sent:{" "}
              <span className="font-mono text-on-surface">
                {payout.lastPayout.amount} {payout.lastPayout.asset}
              </span>{" "}
              for the period starting {day(payout.lastPayout.onPeriodStart)}.
            </p>
          )}
          <p className="mt-2 text-body-sm text-on-surface-variant">
            To change where your pay goes, ask your employer — it is not something you can switch here.
          </p>
          {env.ENABLE_SPP_RAIL && (
            <div className="mt-4 rounded-lg border border-primary/30 bg-primary/5 p-4">
              <p className="text-body-sm font-medium text-on-surface">Receive privately</p>
              <p className="mt-1 text-body-sm text-on-surface-variant">
                Your employer pays through <span className="text-on-surface">Stellar Private Payments</span>. If you
                register the Stellar address you claim to with SPP, each payout lands as a private note inside the
                pool — nothing appears on the public ledger until <em>you</em> choose to withdraw. Unregistered
                addresses still get paid, just publicly.{" "}
                <a
                  href="https://nethermindeth.github.io/stellar-private-payments/"
                  target="_blank"
                  rel="noreferrer"
                  className="text-primary hover:underline"
                >
                  Register with SPP
                </a>
                .
              </p>
            </div>
          )}
        </div>
      </section>

      <section className="flex flex-col gap-stack-sm">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="font-geist text-headline-sm text-on-surface">Payslips</h2>
          {payslips.length > 0 && (
            <p className="text-body-sm text-on-surface-variant">
              {year} to date: <span className="font-mono text-on-surface">{peso(ytd.netPhp)}</span> net
            </p>
          )}
        </div>

        {payslips.length === 0 ? (
          <p className="text-body-sm text-on-surface-variant">
            Your payslips will appear here once your employer runs payroll on Trexure.
          </p>
        ) : (
          <div className="rounded-xl border border-outline-variant bg-surface overflow-hidden">
            <TableScroll>
              <table className="w-full border-collapse text-body-sm">
                <thead className="border-b border-outline-variant bg-surface-container-low">
                  <tr className="text-left text-label-mono uppercase tracking-widest text-on-surface-variant/70">
                    <th className="px-4 py-3 font-medium">Period</th>
                    <th className="px-4 py-3 font-medium text-right">Gross</th>
                    <th className="px-4 py-3 font-medium text-right">Deductions</th>
                    <th className="px-4 py-3 font-medium text-right">Net</th>
                    <th className="px-4 py-3 font-medium" />
                  </tr>
                </thead>
                <tbody>
                  {payslips.map((p) => (
                    <tr key={p.id} className="border-b border-outline-variant/50 last:border-0">
                      <td className="whitespace-nowrap px-4 py-2.5 text-on-surface">
                        {day(p.periodStart)} – {day(p.periodEnd)}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono text-on-surface-variant">{peso(p.grossPhp)}</td>
                      <td className="px-4 py-2.5 text-right font-mono text-on-surface-variant">
                        {peso(p.deductionsPhp)}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono font-bold text-on-surface">{peso(p.netPhp)}</td>
                      <td className="px-4 py-2.5 text-right">
                        <Link
                          href={`/portal/payslips/${p.id}` as Route}
                          className="text-body-sm font-bold text-primary hover:underline"
                        >
                          View
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>
          </div>
        )}
      </section>

      <section className="flex flex-col gap-stack-sm">
        <h2 className="font-geist text-headline-sm text-on-surface">Your compensation</h2>
        {profile.currentPackage ? (
          <div className="rounded-xl border border-outline-variant bg-surface overflow-hidden">
            <TableScroll>
              <table className="w-full border-collapse text-body-sm">
                <thead className="border-b border-outline-variant bg-surface-container-low">
                  <tr className="text-left text-label-mono uppercase tracking-widest text-on-surface-variant/70">
                    <th className="px-4 py-3 font-medium">Item</th>
                    <th className="px-4 py-3 font-medium">Type</th>
                    <th className="px-4 py-3 font-medium text-right">Amount</th>
                    <th className="px-4 py-3 font-medium">Cadence</th>
                  </tr>
                </thead>
                <tbody>
                  {profile.currentPackage.items.map((i, idx) => (
                    <tr key={`${i.label}-${idx}`} className="border-b border-outline-variant/50 last:border-0">
                      <td className="px-4 py-2.5 text-on-surface">{i.label}</td>
                      <td className="px-4 py-2.5 text-on-surface-variant">
                        {i.type.toLowerCase().replace(/_/g, " ")}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono text-on-surface">
                        {i.amount ? `${i.amount} ${i.currency ?? ""}`.trim() : "—"}
                      </td>
                      <td className="px-4 py-2.5 text-on-surface-variant">{i.cadence.toLowerCase()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>
          </div>
        ) : (
          <p className="text-body-sm text-on-surface-variant">No active compensation package on file.</p>
        )}
      </section>

      <section className="flex flex-col gap-stack-sm">
        <h2 className="font-geist text-headline-sm text-on-surface">Salary advances</h2>

        <div className="rounded-xl border border-outline-variant bg-surface p-5">
          <RequestAdvance
            eligibility={{
              eligible: eligibility.eligible,
              outstanding: eligibility.outstanding,
              currency: eligibility.currency,
              feePercent: eligibility.feePercent,
            }}
            csrfToken={csrfToken}
          />
        </div>

        {profile.advances.length === 0 ? (
          <p className="text-body-sm text-on-surface-variant">No advances.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {profile.advances.map((a) => (
              <li
                key={a.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-outline-variant bg-surface px-4 py-3 text-body-sm"
              >
                <span className="font-mono text-on-surface">
                  {a.amount} {a.currency}
                </span>
                <span className="text-on-surface-variant">
                  {a.outstanding} outstanding · {a.status.toLowerCase()} · <Timestamp iso={a.createdAt} />
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
