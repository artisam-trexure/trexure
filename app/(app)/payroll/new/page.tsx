import "server-only";
import type { JSX } from "react";
import type { Route } from "next";
import Link from "next/link";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";

import { requireSession } from "@/lib/auth/session";
import { hasRole, FINANCE_ROLES } from "@/lib/auth/roles";
import { CSRF_COOKIE_NAME } from "@/lib/auth/csrf";
import { Icon } from "@/components/ui/Icon";
import { NewRunForm } from "./NewRunForm";

export const dynamic = "force-dynamic";

export default async function NewPayrollRunPage(): Promise<JSX.Element> {
  const user = await requireSession();
  if (!hasRole(user, FINANCE_ROLES)) notFound();

  const csrfToken = (await cookies()).get(CSRF_COOKIE_NAME)?.value ?? "";

  return (
    <main className="p-margin-desktop max-w-3xl mx-auto space-y-stack-lg">
      <div>
        <Link
          href={"/payroll" as Route}
          className="inline-flex items-center gap-1 text-body-sm text-on-surface-variant hover:text-primary"
        >
          <Icon name="arrow_back" className="text-[16px]" />
          Payroll
        </Link>
        <h1 className="mt-2 font-geist text-headline-lg text-on-surface">New payroll run</h1>
        <p className="mt-2 text-body-sm text-on-surface-variant">
          Every active employee with a compensation package in force for this period gets a line. Nothing is sent
          — you will see the computed figures before anyone approves them.
        </p>
      </div>

      <section className="bg-surface border border-outline-variant rounded-xl p-6 shadow-xl shadow-black/5">
        <NewRunForm csrfToken={csrfToken} />
      </section>
    </main>
  );
}
