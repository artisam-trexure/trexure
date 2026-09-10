"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { Route } from "next";

import { assertSameOrigin } from "@/lib/auth/csrf";
import { rateLimit } from "@/lib/auth/rate-limit";
import { verifyEmployeeCredentials } from "@/lib/employee/auth";
import { createEmployeeSession } from "@/lib/employee/session";
import { sanitizeNext } from "@/lib/employee/safe-next";
import { employeeLoginSchema } from "@/lib/validation/employee-auth";
import { logger } from "@/lib/log";

export type EmployeeLoginState = { error: string | null };

/**
 * One message for every failure (#233). Distinguishing "no such employee" from
 * "wrong password" turns the login form into a directory of who works here.
 */
const GENERIC = "Invalid email or password.";

export async function employeeLoginAction(
  _prev: EmployeeLoginState,
  formData: FormData,
): Promise<EmployeeLoginState> {
  const h = await headers();
  if (!assertSameOrigin(h)) return { error: GENERIC };

  const ip = h.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const next = sanitizeNext(formData.get("next")?.toString());

  const parsed = employeeLoginSchema.safeParse({
    email: formData.get("email"),
    password: formData.get("password"),
  });
  if (!parsed.success) return { error: GENERIC };

  const [ipLimit, accountLimit] = await Promise.all([
    rateLimit(`employee-login:ip:${ip}`, { limit: 10, windowSec: 300 }),
    rateLimit(`employee-login:account:${parsed.data.email}`, { limit: 5, windowSec: 300 }),
  ]);
  if (!ipLimit.allowed || !accountLimit.allowed) {
    return { error: "Too many attempts. Try again in a few minutes." };
  }

  const matched = await verifyEmployeeCredentials(parsed.data.email, parsed.data.password);
  if (!matched) {
    logger.warn({ ip }, "employee.login.failed"); // never the email or password
    return { error: GENERIC };
  }

  await createEmployeeSession(
    matched.employeeUserId,
    matched.tenantId,
    ip,
    h.get("user-agent") ?? undefined,
  );
  redirect(next as Route);
}
