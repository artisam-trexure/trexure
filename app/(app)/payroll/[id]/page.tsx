import "server-only";
import type { JSX } from "react";
import type { Route } from "next";
import Link from "next/link";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";

import { requireSession } from "@/lib/auth/session";
import { hasRole, FINANCE_ROLES } from "@/lib/auth/roles";
import { CSRF_COOKIE_NAME } from "@/lib/auth/csrf";
import { getRun } from "@/lib/payroll/run/lifecycle";
import { Prisma } from "@/lib/generated/prisma/client";
import { AppError } from "@/lib/http/problem";
import { Icon } from "@/components/ui/Icon";
import { RUN_STATUS, LINE_STATUS, type RunStatus, type LineStatus } from "../_lib/status";
import { peso, day } from "../_lib/format";
import { ApproveButton, ExecuteButton, RecomputeButton, RetryLineButton } from "./_components/run-actions";
import { TableScroll } from "@/components/ui/TableScroll";

export const dynamic = "force-dynamic";

const th = "text-left text-label-mono uppercase tracking-widest font-bold text-on-surface-variant px-4 py-3";
const td = "px-4 py-3 text-body-sm text-on-surface";

/**
 * One payroll run (#246).
 *
 * The DRAFT state IS the preview: #232 computes every line and commits nothing,
 * so what is on screen before approval is exactly what will be paid after it.
 */
export default async function PayrollRunPage({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<JSX.Element> {
  const user = await requireSession();
  if (!hasRole(user, FINANCE_ROLES)) notFound();

  const { id } = await params;
  const run = await getRun(user.tenantId, id).catch((e) => {
    if (e instanceof AppError && e.status === 404) notFound();
    throw e;
  });

  const csrfToken = (await cookies()).get(CSRF_COOKIE_NAME)?.value ?? "";
  const status = RUN_STATUS[run.status as RunStatus];

  const isDraft = run.status === "DRAFT" || run.status === "PENDING_APPROVAL";
  // The server refuses a self-approval with a 409; not rendering the control is
  // so the UI does not offer an action that cannot succeed.
  const isOwnRun = run.createdByUserId === user.id;
  const failedLines = run.lines.filter((l) => l.status === "FAILED");

  // What executing would actually send: lines with a positive net. A SKIPPED
  // line has nothing to disburse, so counting it in the confirmation would
  // overstate what the click does.
  const payable = run.lines.filter((l) => new Prisma.Decimal(l.netPhp).gt(0));
  const payableNet = payable.reduce((t, l) => t.plus(l.netPhp), new Prisma.Decimal(0));

  return (
    <main className="max-w-5xl mx-auto space-y-stack-lg">
      <div>
        <Link
          href={"/payroll" as Route}
          className="inline-flex items-center gap-1 text-body-sm text-on-surface-variant hover:text-primary"
        >
          <Icon name="arrow_back" className="text-[16px]" />
          Payroll
        </Link>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <h1 className="font-geist text-headline-lg text-on-surface">
            {day(run.periodStart)} – {day(run.periodEnd)}
          </h1>
          <span className={`inline-flex rounded-full px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide ${status.classes}`}>
            {status.label}
          </span>
        </div>
        <p className="mt-1 text-body-sm text-on-surface-variant">
          Pay date {day(run.payDate)} · {status.hint}
        </p>
      </div>

      <section className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {[
          { label: "Gross", value: run.totals.grossPhp },
          { label: "Deductions", value: run.totals.deductionsPhp },
          { label: "Net", value: run.totals.netPhp },
        ].map((tile) => (
          <div key={tile.label} className="rounded-xl border border-outline-variant bg-surface p-5">
            <p className="text-label-mono uppercase tracking-widest text-on-surface-variant/70">{tile.label}</p>
            <p className="mt-1 font-mono text-headline-sm text-on-surface">{peso(tile.value)}</p>
          </div>
        ))}
      </section>

      {isDraft && (
        <section className="rounded-xl border border-outline-variant bg-surface p-6">
          <div className="flex flex-col gap-4">
            {isOwnRun ? (
              <p className="text-body-sm text-on-surface-variant">
                You created this run, so someone else has to approve it. Sending a payroll needs two people — the
                server refuses a self-approval regardless of what this page shows.
              </p>
            ) : (
              <ApproveButton runId={run.id} csrfToken={csrfToken} />
            )}

            <div className="border-t border-outline-variant pt-4">
              <p className="mb-2 text-body-sm text-on-surface-variant">
                These figures were computed when the draft was created and are what approval freezes. Recompute to
                pick up a raise, a new hire, or an advance since then.
              </p>
              <RecomputeButton
                runId={run.id}
                periodStart={day(run.periodStart)}
                periodEnd={day(run.periodEnd)}
                payDate={day(run.payDate)}
                csrfToken={csrfToken}
              />
            </div>
          </div>
        </section>
      )}

      {run.status === "APPROVED" && (
        <section className="rounded-xl border border-outline-variant bg-surface p-6 space-y-3">
          <p className="text-body-sm text-on-surface-variant">
            Approved by another member. Executing pays every line with a positive net; a line that fails does not
            stop the rest and can be retried on its own.
          </p>
          <ExecuteButton
            runId={run.id}
            csrfToken={csrfToken}
            payableCount={payable.length}
            payableNet={peso(payableNet.toString())}
          />
        </section>
      )}

      {run.status === "PROCESSING" && (
        <section className="rounded-xl border border-outline-variant bg-surface p-6">
          <p className="text-body-sm text-on-surface-variant">
            Payouts are in flight. Reload for the outcome — this run cannot be executed again while it is
            processing.
          </p>
        </section>
      )}

      {failedLines.length > 0 && (
        <p className="text-body-sm text-error">
          {failedLines.length} {failedLines.length === 1 ? "line" : "lines"} failed and can be retried
          individually below. Everyone else was paid.
        </p>
      )}

      <section className="bg-surface border border-outline-variant rounded-xl shadow-xl shadow-black/5 overflow-hidden">
        <TableScroll>
          <table className="w-full border-collapse">
            <thead className="bg-surface-container-low border-b border-outline-variant">
              <tr>
                <th className={th}>Employee</th>
                <th className={`${th} text-right`}>Gross</th>
                <th className={`${th} text-right`}>Deductions</th>
                <th className={`${th} text-right`}>Net</th>
                <th className={th}>Status</th>
                <th className={th} />
              </tr>
            </thead>
            <tbody>
              {run.lines.length === 0 && (
                <tr>
                  <td className={`${td} text-on-surface-variant`} colSpan={6}>
                    No one is in this run. It only includes active employees whose compensation package started on or before {day(run.periodEnd)}. Check the Effective date on their page under People, or start a run for a later period.
                  </td>
                </tr>
              )}
              {run.lines.map((line) => {
                const lineStatus = LINE_STATUS[line.status as LineStatus];
                return (
                  <tr key={line.id} className="border-b border-outline-variant last:border-0 align-top">
                    <td className={td}>
                      {line.employeeName}
                      {line.failureReason && (
                        <p className="mt-1 text-body-sm text-error break-words">{line.failureReason}</p>
                      )}
                      {line.status === "SKIPPED" && (
                        <p className="mt-1 text-body-sm text-on-surface-variant">{lineStatus.hint}</p>
                      )}
                    </td>
                    <td className={`${td} text-right font-mono text-on-surface-variant`}>{peso(line.grossPhp)}</td>
                    <td className={`${td} text-right font-mono text-on-surface-variant`}>{peso(line.deductionsPhp)}</td>
                    <td className={`${td} text-right font-mono font-bold`}>{peso(line.netPhp)}</td>
                    <td className={td}>
                      <span className={`inline-flex rounded-full px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide ${lineStatus.classes}`}>
                        {lineStatus.label}
                      </span>
                    </td>
                    <td className={`${td} text-right`}>
                      {line.status === "FAILED" && (
                        <RetryLineButton runId={run.id} lineId={line.id} csrfToken={csrfToken} />
                      )}
                    </td>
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
