import "server-only";

import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { logger } from "@/lib/log";
import { aesDecrypt } from "@/lib/crypto/aes";
import { buildSettlementEvent, signEvent, type SettlementEvent } from "./outbound";

/**
 * Deliver a settlement event to every active webhook endpoint of a tenant (#206).
 *
 * Fire-and-forget from the reconcile path: it NEVER throws — all failures are
 * caught and logged so a partner's dead endpoint can't affect reconciliation.
 * Each delivery is retried with linear backoff; the HMAC secret is decrypted
 * only in-memory and never logged.
 */
export async function deliverSettlementWebhooks(
  input: { paymentId: string; tenantId: string; status: string },
  opts?: { maxAttempts?: number; baseDelayMs?: number; timeoutMs?: number },
): Promise<void> {
  const maxAttempts = opts?.maxAttempts ?? 3;
  const baseDelayMs = opts?.baseDelayMs ?? 300;
  const timeoutMs = opts?.timeoutMs ?? 5000;

  try {
    const endpoints = await prisma.webhookEndpoint.findMany({
      where: { tenantId: input.tenantId, active: true },
    });
    if (endpoints.length === 0) return;

    const event = buildSettlementEvent({
      paymentId: input.paymentId,
      status: input.status,
      appUrl: env.APP_URL,
      createdAt: new Date().toISOString(),
    });

    await Promise.all(
      endpoints.map((ep) =>
        deliverOne({ id: ep.id, url: ep.url, secretCiphertext: ep.secretCiphertext, secretNonce: ep.secretNonce }, event, {
          maxAttempts,
          baseDelayMs,
          timeoutMs,
        }),
      ),
    );
  } catch (err) {
    logger.warn({ err, paymentId: input.paymentId }, "settlement webhook fan-out failed");
  }
}

type EndpointRow = { id: string; url: string; secretCiphertext: Uint8Array; secretNonce: Uint8Array };

async function deliverOne(
  ep: EndpointRow,
  event: SettlementEvent,
  cfg: { maxAttempts: number; baseDelayMs: number; timeoutMs: number },
): Promise<void> {
  let secret: string;
  try {
    secret = aesDecrypt(Buffer.from(ep.secretCiphertext), Buffer.from(ep.secretNonce)).toString("utf8");
  } catch (err) {
    logger.error({ err, endpointId: ep.id }, "webhook secret decrypt failed — skipping endpoint");
    return;
  }
  const { body, signature } = signEvent(event, secret);

  for (let attempt = 1; attempt <= cfg.maxAttempts; attempt++) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);
      let res: Response;
      try {
        res = await fetch(ep.url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-trexure-event": event.type,
            "x-trexure-signature": signature,
          },
          body,
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }
      if (res.ok) {
        await prisma.webhookEndpoint
          .update({ where: { id: ep.id }, data: { lastDeliveryAt: new Date() } })
          .catch(() => undefined);
        logger.info({ endpointId: ep.id, paymentId: event.data.paymentId, status: res.status }, "settlement webhook delivered");
        return;
      }
      logger.warn({ endpointId: ep.id, status: res.status, attempt }, "settlement webhook non-2xx");
    } catch (err) {
      logger.warn({ err, endpointId: ep.id, attempt }, "settlement webhook attempt failed");
    }
    if (attempt < cfg.maxAttempts) await sleep(cfg.baseDelayMs * attempt);
  }
  logger.error({ endpointId: ep.id, paymentId: event.data.paymentId }, "settlement webhook gave up after retries");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
