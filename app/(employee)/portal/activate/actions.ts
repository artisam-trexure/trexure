"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";

import { assertSameOrigin, issueCsrfToken, CSRF_COOKIE_NAME } from "@/lib/auth/csrf";
import { rateLimit } from "@/lib/auth/rate-limit";
import { activateEmployee } from "@/lib/employee/activation";
import { createEmployeeSession } from "@/lib/employee/session";
import { employeeActivateSchema } from "@/lib/validation/employee-auth";
import { AppError } from "@/lib/http/problem";

export type EmployeeActivateState = { error: string | null };

export async function employeeActivateAction(
  _prev: EmployeeActivateState,
  formData: FormData,
): Promise<EmployeeActivateState> {
  const h = await headers();
  if (!assertSameOrigin(h)) return { error: "Something went wrong. Reload the page and try again." };

  const ip = h.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const limit = await rateLimit(`employee-activate:ip:${ip}`, { limit: 10, windowSec: 300 });
  if (!limit.allowed) return { error: "Too many attempts. Try again in a few minutes." };

  const parsed = employeeActivateSchema.safeParse({
    token: formData.get("token"),
    password: formData.get("password"),
  });
  if (!parsed.success) return { error: "Choose a password of at least 12 characters." };

  if (parsed.data.password !== formData.get("confirm")?.toString()) {
    return { error: "The two passwords don't match." };
  }

  try {
    const { employeeUserId, tenantId } = await activateEmployee(parsed.data.token, parsed.data.password);
    await createEmployeeSession(employeeUserId, tenantId, ip, h.get("user-agent") ?? undefined);
  } catch (err) {
    if (err instanceof AppError) return { error: err.detail ?? err.title };
    throw err;
  }


  // Seed the double-submit CSRF cookie so an authenticated portal POST can echo
  // it in the x-csrf-token header (same mechanism as the tenant and receiver
  // logins). #233 shipped without this because the portal was read-only; it
  // stopped being read-only the moment an employee could request an advance.
  const store = await cookies();
  store.set(CSRF_COOKIE_NAME, issueCsrfToken(), {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: "/",
  });

  redirect("/portal");
}
