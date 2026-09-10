import "server-only";

import { requireEmployeeSession } from "@/lib/employee/session";
import { getPortalPayslip, getPortalIdentity, portalYtd } from "@/lib/employee/portal";
import { renderPayslipPdf } from "@/lib/payroll/payslip/pdf";
import { problem } from "@/lib/http/problem";
import { problemFromError } from "@/lib/http/respond";

export const runtime = "nodejs"; // pdfkit
export const dynamic = "force-dynamic";

/**
 * A payslip as a PDF (#245).
 *
 * The id in the path does not authorize anything: the payslip is resolved
 * through the employee session, filtered on `employeeId` AND `tenantId`, so a
 * colleague's id is a 404 rather than a document. Same rule as the page — the
 * download route must not be the weaker of the two doors into the same record.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const session = await requireEmployeeSession();
    const { id } = await ctx.params;

    const payslip = await getPortalPayslip(session, id);
    if (!payslip) return problem(404, "Not found", "No such payslip.");

    const [identity, ytd] = await Promise.all([
      getPortalIdentity(session),
      // Same bound as the page: the PDF of a January payslip must not carry
      // June's totals, and printing it twice must give the same document.
      portalYtd(session, new Date(payslip.periodStart).getUTCFullYear(), new Date(payslip.periodStart)),
    ]);

    const pdf = await renderPayslipPdf({
      payslip,
      employeeName: identity?.name ?? session.name,
      employerName: identity?.employerName ?? "",
      ytd,
    });

    return new Response(new Uint8Array(pdf), {
      headers: {
        "content-type": "application/pdf",
        // `inline` so it opens in the browser's viewer; the filename is the
        // period, which is what someone filing these actually wants.
        "content-disposition": `inline; filename="payslip-${payslip.periodStart.slice(0, 10)}.pdf"`,
        "cache-control": "no-store", // authenticated, personal
      },
    });
  } catch (e) {
    return problemFromError(e);
  }
}
