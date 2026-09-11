import type { JSX } from "react";
import type { Route } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { requireEmployeeSession } from "@/lib/employee/session";
import { getPortalPayslip, getPortalProfile, portalYtd } from "@/lib/employee/portal";
import { peso, day } from "@/lib/payroll/payslip/format";
import { Icon } from "@/components/ui/Icon";
import { TableScroll } from "@/components/ui/TableScroll";

export const dynamic = "force-dynamic";

/**
 * One payslip (#245).
 *
 * The id is in the URL, but it is not what authorizes the read:
 * `getPortalPayslip` filters on the session's `employeeId` AND `tenantId`, so a
 * colleague's payslip id resolves to null and renders the same 404 as one that
 * does not exist. A 403 would confirm the id is real.
 */
export default async function PayslipPage({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<JSX.Element> {
  const session = await requireEmployeeSession();
  const { id } = await params;

  const payslip = await getPortalPayslip(session, id);
  if (!payslip) notFound();

  const [profile, ytd] = await Promise.all([
    getPortalProfile(session),
    // Bounded at THIS payslip's period: a payslip's YTD is cumulative through
    // the period it covers, so the document reads the same in June as it did in
    // January.
    portalYtd(session, new Date(payslip.periodStart).getUTCFullYear(), new Date(payslip.periodStart)),
  ]);

  const earnings = payslip.lines.filter((l) => l.kind === "EARNING");
  const deductions = payslip.lines.filter(
    (l) => l.kind === "STATUTORY_EE" || l.kind === "TAX" || l.kind === "POST_TAX",
  );
  const employer = payslip.lines.filter((l) => l.kind === "STATUTORY_ER");

  return (
    <div className="flex flex-col gap-stack-lg">
      <div>
        <Link
          href={"/portal" as Route}
          className="inline-flex items-center gap-1 text-body-sm text-on-surface-variant hover:text-primary"
        >
          <Icon name="arrow_back" className="text-[16px]" />
          Your pay
        </Link>
        <h1 className="mt-2 font-geist text-headline-lg text-on-surface">
          {day(payslip.periodStart)} – {day(payslip.periodEnd)}
        </h1>
        <p className="mt-1 text-body-md text-on-surface-variant">
          {profile?.name} · {profile?.employerName}
        </p>
      </div>

      <section className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {[
          { label: "Gross pay", value: payslip.grossPhp },
          { label: "Deductions", value: payslip.deductionsPhp },
          { label: "Net pay", value: payslip.netPhp },
        ].map((tile) => (
          <div key={tile.label} className="rounded-xl border border-outline-variant bg-surface px-4 py-3">
            <p className="text-label-mono uppercase tracking-widest text-on-surface-variant/70">{tile.label}</p>
            <p className="mt-1 font-mono text-headline-sm text-on-surface">{peso(tile.value)}</p>
          </div>
        ))}
      </section>

      {payslip.paidAsset && payslip.paidAmount && (
        <p className="text-body-sm text-on-surface-variant">
          Paid as <span className="font-mono text-on-surface">{payslip.paidAmount} {payslip.paidAsset}</span>
          {payslip.fxRate && (
            <>
              {" "}
              at <span className="font-mono">{payslip.fxRate}</span> PHP
              {payslip.fxAsOf ? ` (${day(payslip.fxAsOf)})` : ""}
            </>
          )}
          . Your pay is calculated in pesos; this is how it was sent.
        </p>
      )}

      <LineTable heading="Earnings" columns={["Item", "Amount"]}
        rows={earnings.map((l) => [l.label, peso(l.amountPhp)])} />

      <LineTable heading="Deductions" columns={["Item", "Schedule", "Amount"]}
        rows={deductions.map((l) => [l.label, l.ruleSetVersion ?? "—", peso(l.amountPhp)])} />

      <section className="flex flex-col gap-stack-sm">
        <h2 className="font-geist text-headline-sm text-on-surface">
          Employer contributions
        </h2>
        <p className="text-body-sm text-on-surface-variant">
          Paid by {profile?.employerName ?? "your employer"} on top of your pay — <strong>not</strong> deducted from
          it, and not included in the deductions above.
        </p>
        <Table columns={["Item", "Schedule", "Employer pays"]}
          rows={employer.map((l) => [l.label, l.ruleSetVersion ?? "—", peso(l.employerAmountPhp ?? "0")])} />
      </section>

      <LineTable
        heading={`${new Date(payslip.periodStart).getUTCFullYear()} year to date`}
        columns={["Measure", "Amount"]}
        rows={[
          ["Gross", peso(ytd.grossPhp)],
          ["Deductions", peso(ytd.deductionsPhp)],
          ["Net", peso(ytd.netPhp)],
        ]}
      />

      <div>
        <a
          href={`/api/employee/payslips/${payslip.id}/pdf`}
          className="inline-flex items-center gap-2 rounded-lg border border-primary/20 bg-surface px-5 py-2.5 font-bold text-primary hover:bg-primary hover:text-on-primary"
        >
          <Icon name="download" className="text-[18px]" />
          Download PDF
        </a>
      </div>
    </div>
  );
}

function LineTable({
  heading,
  columns,
  rows,
}: {
  heading: string;
  columns: string[];
  rows: string[][];
}): JSX.Element {
  return (
    <section className="flex flex-col gap-stack-sm">
      <h2 className="font-geist text-headline-sm text-on-surface">{heading}</h2>
      <Table columns={columns} rows={rows} />
    </section>
  );
}

/** Its own horizontal scroll container, so the page body never scrolls sideways. */
function Table({ columns, rows }: { columns: string[]; rows: string[][] }): JSX.Element {
  return (
    <div className="rounded-xl border border-outline-variant bg-surface overflow-hidden">
      <TableScroll>
        <table className="w-full border-collapse text-body-sm">
          <thead className="border-b border-outline-variant bg-surface-container-low">
            <tr className="text-left text-label-mono uppercase tracking-widest text-on-surface-variant/70">
              {columns.map((c, i) => (
                <th key={c} className={`px-4 py-3 font-medium ${i === columns.length - 1 ? "text-right" : ""}`}>
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td className="px-4 py-2.5 text-on-surface-variant" colSpan={columns.length}>
                  — none —
                </td>
              </tr>
            )}
            {rows.map((row, i) => (
              <tr key={i} className="border-b border-outline-variant/50 last:border-0">
                {row.map((cell, j) => (
                  <td
                    key={j}
                    className={`px-4 py-2.5 ${
                      j === row.length - 1 ? "text-right font-mono text-on-surface" : "text-on-surface-variant"
                    }`}
                  >
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
    </div>
  );
}
