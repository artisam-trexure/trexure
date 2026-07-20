import "server-only";

import { signHmac } from "./verify";

/**
 * Outbound settlement-event webhooks (#206). Partners register a URL + HMAC
 * secret (see `/api/webhooks/endpoints`); when a payment settles we POST a
 * signed event they can verify with the shared secret using the SAME
 * `signHmac`/`verifyHmac` this app uses for inbound anchor webhooks.
 */

export type SettlementEvent = {
  /** Stable per settlement so partners can dedupe at-least-once deliveries. */
  id: string;
  type: "payment.settled";
  /** ISO-8601 emit time. */
  created: string;
  data: {
    paymentId: string;
    status: string;
    /** Where the partner can fetch the full receipt (API-key auth). */
    receiptUrl: string;
  };
};

/** Build the canonical settlement event for a settled payment. */
export function buildSettlementEvent(input: {
  paymentId: string;
  status: string;
  appUrl: string;
  createdAt: string;
}): SettlementEvent {
  const base = input.appUrl.replace(/\/+$/, "");
  return {
    id: `evt_${input.paymentId}`,
    type: "payment.settled",
    created: input.createdAt,
    data: {
      paymentId: input.paymentId,
      status: input.status,
      receiptUrl: `${base}/api/payments/${input.paymentId}/receipt`,
    },
  };
}

/**
 * Serialize an event to its exact wire body and sign that body. The partner
 * verifies `signature` against the RAW body with their secret — so we sign the
 * exact bytes we send (no re-serialization drift).
 */
export function signEvent(event: SettlementEvent, secret: string): { body: string; signature: string } {
  const body = JSON.stringify(event);
  return { body, signature: signHmac(body, secret) };
}
