# Trexure Public API — quickstart

Fetch a reconciled, Stripe-style **receipt** for a Trexure payment over a simple
API-key call. This is the first slice of the public API (#189); the full spec is
in [`openapi.yaml`](./openapi.yaml).

## 1. Get an API key

API keys are **tenant-scoped**. Mint one from the Trexure app's **API keys**
settings (Admin role; it calls `POST /api/keys` with your session and returns the key **once** —
store it securely). Treat it like a password:

- Send it as `Authorization: Bearer <key>`.
- Never embed it in a browser/client bundle — server-to-server only.

## Or use the client library

[`@trexure/sdk`](https://www.npmjs.com/package/@trexure/sdk) makes the calls below from TypeScript or JavaScript
(Node 18 or later, no dependencies):

```bash
npm install @trexure/sdk
```

```ts
import { TrexureClient } from "@trexure/sdk";

const trexure = new TrexureClient({ apiKey: process.env.TREXURE_API_KEY! });
const { items } = (await trexure.listPayments({ status: "SETTLED", limit: 1 })) as { items: { id: string }[] };
if (!items[0]) throw new Error("This workspace has no settled payment yet.");
console.log(await trexure.getReceipt(items[0].id));
```

## 2. Create a payment

```bash
curl -sS -X POST https://app.trexure.xyz/api/payments \
  -H "Authorization: Bearer $TREXURE_API_KEY" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: $(uuidgen)" \
  -d '{
    "recipientRef": "Acme Inc — invoice #42",
    "amount": "1500.00",
    "sourceAsset": "USDC",
    "targetCurrency": "PHP",
    "anchorId": "anchor_1"
  }'
```

Returns `201` with `{ "id": "...", "status": "PENDING" }`. The optional
`Idempotency-Key` header dedupes retries: send the same key with the same details. The same key
with different details is a `422`; a `409` means the first call may still be running, so check your
payments before sending again with a new key.

`sourceAsset` is `USDC` or `XLM`, and the amount has at most 7 decimal places. Where USDC settlement
is on, a `USDC` payment is exchanged on Stellar before the call returns, so allow 10 to 20 seconds. If the
exchange would deliver too little, you get a `422` and nothing is sent.

List with
`GET /api/payments` (same auth; supports `status`, `corridor`, `cursor`, `limit`).

## 3. Fetch a receipt

```bash
curl -sS https://app.trexure.xyz/api/payments/<PAYMENT_ID>/receipt \
  -H "Authorization: Bearer $TREXURE_API_KEY"
```

A `200` returns the receipt JSON (corridor, amounts, FX, fees, on-chain + fiat
legs, privacy flags — the same document the app renders). A payment settled in USDC also has a
`settlement` block with the exchange's transaction hash, amounts, rate and slippage; see `Settlement` in
[`openapi.yaml`](./openapi.yaml). Example:

```json
{
  "id": "rcpt_demo_fiat_settled_1",
  "paymentId": "pay_123",
  "status": "settled",
  "corridor": { "from": "USD", "to": "PHP" },
  "amounts": {
    "source": { "currency": "USDC", "value": "1500.00" },
    "destination": { "currency": "PHP", "value": "84000.00" }
  },
  "onchain": { "txHash": "abc…", "ledger": 3500123, "asset": "USDC" },
  "fiat": { "provider": "mock-anchor", "bankRef": "BDO-DEMO-1500" },
  "privacy": { "shielded": true, "viewKeyDisclosed": false }
}
```

## Responses

| Status | Meaning |
|--------|---------|
| `200` | Receipt returned. |
| `401` | Missing/invalid API key. |
| `404` | No receipt for that payment, or it belongs to another tenant. |
| `429` | Rate limit exceeded — honor the `Retry-After` header and back off. |

The endpoint is **tenant-scoped**: a key only sees its own tenant's payments.
Programmatic calls are rate-limited per tenant.

## 4. Subscribe to settlement webhooks

Register an HTTPS endpoint (from the app's webhook settings, session-authed) and
Trexure will POST a signed `payment.settled` event when a payment settles:

```bash
curl -sS -X POST https://app.trexure.xyz/api/webhooks/endpoints \
  -H "Content-Type: application/json" \
  -d '{ "url": "https://your-app.example.com/hooks/trexure" }'
# → 201 { "id": "...", "url": "...", "secret": "whsec_…" }   (secret shown ONCE)
```

Each delivery carries an `X-Trexure-Signature` header — a hex **HMAC-SHA256 of the
raw request body** using your endpoint secret. Verify it before trusting the event
(constant-time compare):

```ts
import { createHmac, timingSafeEqual } from "node:crypto";

function verify(rawBody: string, signature: string, secret: string): boolean {
  const expected = createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
  const a = Buffer.from(expected), b = Buffer.from(signature);
  return a.length === b.length && timingSafeEqual(a, b);
}
```

Event body:

```json
{
  "id": "evt_pay_123",
  "type": "payment.settled",
  "created": "2026-07-20T00:00:00.000Z",
  "data": {
    "paymentId": "pay_123",
    "status": "SETTLED",
    "receiptUrl": "https://app.trexure.xyz/api/payments/pay_123/receipt"
  }
}
```

Delivery is at-least-once with retry/backoff; dedupe on `id`. Failures never affect
reconciliation. Then `GET`/`DELETE /api/webhooks/endpoints[/{id}]` to list/remove.

## Not yet available (tracked in #189)

- npm-published SDK + a hosted OpenAPI docs site.
