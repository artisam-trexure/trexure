import "server-only";
import type { JSX } from "react";
import type { Route } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { requireSession } from "@/lib/auth/session";
import { hasRole, FINANCE_ROLES } from "@/lib/auth/roles";
import { listRuns } from "@/lib/payroll/run/lifecycle";
import { Icon } from "@/components/ui/Icon";
import { RUN_STATUS, type RunStatus } from "./_lib/status";
import { peso, day } from "./_lib/format";
import { TableScroll } from "@/components/ui/TableScroll";

export const dynamic = "force-dynamic";

const th = "text-left text-label-mono uppercase tracking-widest font-bold text-on-surface-variant px-4 py-3";
const td = "px-4 py-3 text-body-sm text-on-surface";

/**
 * Payroll runs (#246) — the UI over the lifecycle #232 built.
 *
 * FINANCE/ADMIN only, matching the API and `/reports/payroll`: a non-finance
 * user gets a 404 rather than a "you can't see this".
 */
export default async function PayrollRunsPage(): Promise<JSX.Element> {
  const user = await requireSession();
  if (!hasRole(user, FINANCE_ROLES)) notFound();

  const runs = await listRuns(user.tenantId);

  return (
    <main className="max-w-5xl mx-auto space-y-stack-lg">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-geist text-headline-lg text-on-surface">Payroll</h1>
          <p className="mt-2 text-body-sm text-on-surface-variant">
            Every run for this workspace, newest period first.
          </p>
        </div>
        <Link
          href={"/payroll/new" as Route}
          className="inline-flex items-center gap-2 rounded-lg bg-primary px-5 py-2.5 font-bold text-on-primary hover:opacity-90 active:scale-95 transition-all"
        >
          <Icon name="add_circle" className="text-[18px]" />
          New run
        </Link>
      </div>

      <section className="bg-surface border border-outline-variant rounded-xl shadow-xl shadow-black/5 overflow-hidden">
        <TableScroll>
          <table className="w-full border-collapse">
            <thead className="bg-surface-container-low border-b border-outline-variant">
              <tr>
                <th className={th}>Period</th>
                <th className={th}>Pay date</th>
                <th className={th}>Status</th>
                <th className={`${th} text-right`}>Employees</th>
                <th className={`${th} text-right`}>Net</th>
              </tr>
            </thead>
            <tbody>
              {runs.length === 0 && (
                <tr>
                  <td className={`${td} text-on-surface-variant`} colSpan={5}>
                    No payroll runs yet. Start one to preview what this period would pay.
                  </td>
                </tr>
              )}
              {runs.map((run) => {
                const status = RUN_STATUS[run.status as RunStatus];
                return (
                  <tr key={run.id} className="border-b border-outline-variant last:border-0 hover:bg-surface-container-low">
                    <td className={td}>
                      <Link href={`/payroll/${run.id}` as Route} className="font-bold text-primary hover:underline">
                        {day(run.periodStart)} – {day(run.periodEnd)}
                      </Link>
                    </td>
                    <td className={`${td} text-on-surface-variant`}>{day(run.payDate)}</td>
                    <td className={td}>
                      <span className={`inline-flex rounded-full px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide ${status.classes}`}>
                        {status.label}
                      </span>
                    </td>
                    <td className={`${td} text-right text-on-surface-variant`}>
                      {run.lines.length > 0 ? <span className="font-mono">{run.lines.length}</span> : "No one eligible"}
                    </td>
                    <td className={`${td} text-right font-mono`}>{peso(run.totals.netPhp)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableScroll>
      </section>
    </main>
  );
}
