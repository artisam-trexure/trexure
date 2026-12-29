"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { requireSession } from "@/lib/auth/session";
import { issueCsrfToken, forwardedCookieHeader } from "@/lib/auth/csrf";
import { env } from "@/lib/env";
import { z } from "zod";
import { createPaymentFormSchema } from "@/lib/validation/payment-ui";

export type CreateState = { error: string | null; fieldErrors?: Record<string, string> };

const CHECK_FIRST = "Check your payments list before trying again.";

export async function createPaymentAction(_prev: CreateState, formData: FormData): Promise<CreateState> {
  await requireSession(); // throws AppError(401) -> rendered by error boundary if unauthenticated
  void (await headers());

  const parsed = createPaymentFormSchema.safeParse({
    recipientRef: formData.get("recipientRef"),
    amount: formData.get("amount"),
    sourceAsset: formData.get("sourceAsset"),
    targetCurrency: formData.get("targetCurrency"),
    anchorId: formData.get("anchorId"),
    memo: formData.get("memo") || undefined,
  });
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) fieldErrors[String(issue.path[0])] = issue.message;
    return { error: "Please fix the highlighted fields.", fieldErrors };
  }

  // The same key on every submission of one form, so pressing the button again after
  // an unclear answer cannot pay twice (#322).
  const idempotencyKey = z.uuid().safeParse(formData.get("idempotencyKey"));
  if (!idempotencyKey.success) return { error: "Please reload the page and try again." };

  // Call the documented Phase 3 route handler so the Soroban submit + enqueue path runs.
  // The fresh CSRF token is sent as BOTH the double-submit cookie (the route's
  // assertCsrf reads __Host-trexure_csrf) and the x-csrf-token header; the jar's
  // login-time CSRF cookie is dropped so the name isn't duplicated (#29).
  const csrf = issueCsrfToken();
  const cookieHeader = forwardedCookieHeader((await cookies()).getAll(), csrf);
  const res = await fetch(`${env.APP_URL}/api/payments`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-csrf-token": csrf,
      "idempotency-key": idempotencyKey.data,
      origin: env.APP_URL,
      cookie: cookieHeader,
    },
    body: JSON.stringify(parsed.data),
  }).catch(() => null);
  if (!res) return { error: `We could not confirm whether the payment was created. ${CHECK_FIRST}` };
  if (res.status === 409) return { error: `This payment was already submitted and may still be in progress. ${CHECK_FIRST}` };

  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { detail?: string; title?: string };
    return { error: body.detail ?? body.title ?? "Could not submit payment." };
  }

  const { id } = (await res.json()) as { id: string };
  redirect(`/payments/${id}`);
}
