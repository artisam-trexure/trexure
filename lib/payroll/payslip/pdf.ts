import "server-only";

import { renderReportPdf, type ReportDoc } from "@/lib/reports/pdf";
import { Prisma } from "@/lib/generated/prisma/client";
import type { PayslipView } from "./snapshot";

/**
 * Payslip PDF (#231).
 *
 * Built on the existing `renderReportPdf` rather than a second renderer: the
 * brand treatment, pagination and core-font choices are already solved there,
 * and a payslip is a titled document with a summary and tables.
 *
 * **Nothing secret reaches this output.** The document carries names, periods
 * and money, and deliberately no ids beyond the payslip's own reference — no
 * view-key material, no tokens, no `metadata` bag. The input is a `PayslipView`,
 * which is already a projection, so there is no path for a stray column to
 * arrive here.
 */

const D = Prisma.Decimal;

const peso = (v: string): string =>
  `PHP ${new D(v).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP).toFixed(2)}`;

const day = (iso: string): string => iso.slice(0, 10);

export type PayslipPdfInput = {
  payslip: PayslipView;
  employeeName: string;
  employerName: string;
  ytd: { grossPhp: string; deductionsPhp: string; netPhp: string };
};

/** The `ReportDoc` for a payslip — separated so it can be asserted without a PDF. */
export function payslipDoc(input: PayslipPdfInput): ReportDoc {
  const { payslip, employeeName, employerName, ytd } = input;

  const earnings = payslip.lines.filter((l) => l.kind === "EARNING");
  const employeeDeductions = payslip.lines.filter(
    (l) => l.kind === "STATUTORY_EE" || l.kind === "TAX" || l.kind === "POST_TAX",
  );
  const employerLines = payslip.lines.filter((l) => l.kind === "STATUTORY_ER");

  const summary: ReportDoc["summary"] = [
    { label: "Employee", value: employeeName },
    { label: "Employer", value: employerName },
    { label: "Period", value: `${day(payslip.periodStart)} – ${day(payslip.periodEnd)}` },
    { label: "Reference", value: payslip.id },
    { label: "Gross pay", value: peso(payslip.grossPhp) },
    { label: "Total deductions", value: peso(payslip.deductionsPhp) },
    { label: "Net pay", value: peso(payslip.netPhp) },
    { label: "Year to date (net)", value: peso(ytd.netPhp) },
  ];

  if (payslip.paidAsset && payslip.paidAmount && payslip.fxRate) {
    // Shown as "what moved", never as a substitute for the peso figure: the
    // obligation and the payment are denominated in different units and the
    // payslip says both.
    summary.push({
      label: `Paid in ${payslip.paidAsset}`,
      value: `${payslip.paidAmount} @ ${payslip.fxRate} PHP${payslip.fxAsOf ? ` (${day(payslip.fxAsOf)})` : ""}`,
    });
  }

  const tables: ReportDoc["tables"] = [
    {
      heading: "Earnings",
      columns: ["Item", "Amount"],
      rows: earnings.map((l) => [l.label, peso(l.amountPhp)]),
    },
    {
      heading: "Deductions",
      columns: ["Item", "Schedule", "Amount"],
      rows: employeeDeductions.map((l) => [l.label, l.ruleSetVersion ?? "—", peso(l.amountPhp)]),
    },
    {
      // Its own table, with its own column, so it can never be read as part of
      // what came out of this employee's pay.
      heading: "Employer contributions (not deducted from your pay)",
      columns: ["Item", "Schedule", "Employer pays"],
      rows: employerLines.map((l) => [
        l.label,
        l.ruleSetVersion ?? "—",
        peso(l.employerAmountPhp ?? "0"),
      ]),
    },
    {
      heading: "Year to date",
      columns: ["Measure", "Amount"],
      rows: [
        ["Gross", peso(ytd.grossPhp)],
        ["Deductions", peso(ytd.deductionsPhp)],
        ["Net", peso(ytd.netPhp)],
      ],
    },
  ];

  return {
    title: "Payslip",
    subtitle: `${employeeName} · ${day(payslip.periodStart)} – ${day(payslip.periodEnd)}`,
    summary,
    tables,
  };
}

export function renderPayslipPdf(input: PayslipPdfInput): Promise<Buffer> {
  return renderReportPdf(payslipDoc(input));
}
