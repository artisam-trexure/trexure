import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/auth/session";
import { requireRole, SETTINGS_ROLES } from "@/lib/auth/roles";
import { assertCsrf } from "@/lib/auth/csrf";
import { forTenant, prisma } from "@/lib/db";
import { aesEncrypt } from "@/lib/crypto/aes";
import { createWebhookEndpointSchema } from "@/lib/validation/webhooks";
import { problemFromError } from "@/lib/http/respond";
import type { Prisma } from "@/lib/generated/prisma/client";

export const dynamic = "force-dynamic"; // never cache authenticated/tenant data

/** Prisma 7 `Bytes` input is `Uint8Array<ArrayBuffer>`; assert Node Buffers at the boundary. */
const asBytes = (b: Buffer): Uint8Array<ArrayBuffer> => b as unknown as Uint8Array<ArrayBuffer>;

/** Register an outbound webhook endpoint. Returns the signing secret exactly once. */
export async function POST(req: Request): Promise<Response> {
  try {
    const user = requireRole(await requireSession(), SETTINGS_ROLES);
    assertCsrf(req);

    const input = createWebhookEndpointSchema.parse(await req.json());

    // Generate a signing secret, store it ENCRYPTED at rest, return it once.
    const secret = `whsec_${randomBytes(24).toString("base64url")}`;
    const { ciphertext, nonce } = aesEncrypt(Buffer.from(secret, "utf8"));

    const db = forTenant(user.tenantId);
    const ep = await db.webhookEndpoint.create({
      data: {
        url: input.url,
        secretCiphertext: asBytes(ciphertext),
        secretNonce: asBytes(nonce),
      } as unknown as Prisma.WebhookEndpointUncheckedCreateInput,
    });

    await prisma.auditLog.create({
      data: { tenantId: user.tenantId, userId: user.id, action: "webhook.endpoint.create", target: ep.id },
    });

    return NextResponse.json(
      { id: ep.id, url: ep.url, secret, active: ep.active, createdAt: ep.createdAt },
      { status: 201 },
    );
  } catch (e) {
    return problemFromError(e);
  }
}

/** List the tenant's webhook endpoints (never returns the secret). */
export async function GET(): Promise<Response> {
  try {
    const user = requireRole(await requireSession(), SETTINGS_ROLES);
    const db = forTenant(user.tenantId);
    const endpoints = await db.webhookEndpoint.findMany({
      orderBy: { createdAt: "desc" },
      select: { id: true, url: true, active: true, createdAt: true, lastDeliveryAt: true },
    });
    return NextResponse.json({ endpoints }, { status: 200 });
  } catch (e) {
    return problemFromError(e);
  }
}
