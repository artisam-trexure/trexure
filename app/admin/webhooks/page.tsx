import Link from "next/link";
import { notFound } from "next/navigation";
import { requireSession } from "../../../lib/auth/session";
import { listWebhookEvents } from "../../../lib/admin/queries";
import { TableScroll } from "@/components/ui/TableScroll";
import { Hash } from "@/components/ui/Hash";

export const dynamic = "force-dynamic";

const th = "text-left text-label-mono uppercase tracking-widest font-bold text-on-surface-variant px-4 py-3";
const td = "px-4 py-3 text-body-sm";

export default async function AdminWebhooksPage() {
  // Platform-operator console (#143 C1) — 404 for non-operators (see /admin).
  const user = await requireSession();
  if (!user.isPlatformAdmin) notFound();
  const events = await listWebhookEvents(200);

  return (
    <main className="p-margin-mobile md:p-margin-desktop max-w-4xl mx-auto space-y-stack-lg">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-geist text-headline-lg text-on-surface">Webhook Events</h1>
        <Link href="/admin" className="text-on-surface-variant hover:text-primary text-body-sm">← Back to Admin</Link>
      </div>

      <section className="bg-surface border border-outline-variant rounded-xl shadow-xl shadow-black/5 overflow-hidden">
        <TableScroll>
          <table className="w-full border-collapse">
            <thead className="bg-surface-container-low border-b border-outline-variant">
              <tr>
                <th className={th}>Received</th>
                <th className={th}>Provider</th>
                <th className={th}>External ID</th>
                <th className={th}>Verification</th>
                <th className={th}>Idempotency</th>
              </tr>
            </thead>
            <tbody>
              {events.length === 0 && (
                <tr><td className={`${td} text-on-surface-variant`} colSpan={5}>No webhook events recorded.</td></tr>
              )}
              {events.map((e) => {
                const processed = Boolean(e.processedAt);
                return (
                  <tr key={e.id} className="border-b border-outline-variant last:border-0">
                    <td className={`${td} font-mono text-on-surface-variant`}>{e.createdAt.toISOString()}</td>
                    <td className={`${td} font-mono text-on-surface`}>{e.provider}</td>
                    <td className={`${td} text-on-surface`}><Hash value={e.externalId} /></td>
                    <td className={td}>
                      <span className={`rounded text-[10px] font-bold uppercase tracking-widest px-2 py-1 ${e.verified ? "bg-primary/20 text-primary" : "bg-error-container text-error"}`}>
                        {e.verified ? "Verified" : "Unverified"}
                      </span>
                    </td>
                    <td className={td}>
                      <span className={`rounded text-[10px] font-bold uppercase tracking-widest px-2 py-1 ${processed ? "bg-accent/20 text-accent" : "bg-surface-container-highest text-on-surface-variant"}`}>
                        {processed ? "Processed" : "Pending"}
                      </span>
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
