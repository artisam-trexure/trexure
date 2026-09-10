import type { JSX } from "react";
import type { Route } from "next";
import { redirect } from "next/navigation";

import { getEmployeeSession } from "@/lib/employee/session";
import { sanitizeNext } from "@/lib/employee/safe-next";
import { EmployeeLoginForm } from "./EmployeeLoginForm";

export const dynamic = "force-dynamic";

export default async function EmployeeLoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}): Promise<JSX.Element> {
  const { next } = await searchParams;
  const safeNext = sanitizeNext(next);
  if (await getEmployeeSession()) redirect(safeNext as Route);

  return (
    <div className="mx-auto w-full max-w-md">
      <div className="bg-surface border border-outline-variant rounded-xl p-8 shadow-xl shadow-black/5">
        <div className="mb-6">
          <h1 className="font-geist text-headline-sm text-on-surface">Your pay portal</h1>
          <p className="mt-1 text-body-sm text-on-surface-variant">
            Sign in to see your own payslips and pay history.
          </p>
        </div>
        <EmployeeLoginForm next={safeNext} />
      </div>
      <p className="mt-4 text-center text-body-sm text-on-surface-variant">
        No password yet? Your employer sends an activation link by email.
      </p>
    </div>
  );
}
