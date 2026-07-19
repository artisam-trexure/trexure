# Trexure Public API — quickstart

Fetch a reconciled, Stripe-style **receipt** for a Trexure payment over a simple
API-key call. This is the first slice of the public API (#189); the full spec is
in [`openapi.yaml`](./openapi.yaml).

## 1. Get an API key

API keys are **tenant-scoped**. Mint one from the Trexure app's **API keys**
settings (it calls `POST /api/keys` with your session and returns the key **once** —
store it securely). Treat it like a password:

- Send it as `Authorization: Bearer <key>`.
- Never embed it in a browser/client bundle — server-to-server only.

## 2. Fetch a receipt

```bash
curl -sS https://app.trexure.xyz/api/payments/<PAYMENT_ID>/receipt \
  -H "Authorization: Bearer $TREXURE_API_KEY"
```

A `200` returns the receipt JSON (corridor, amounts, FX, fees, on-chain + fiat
legs, privacy flags — the same document the app renders). Example:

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

## Not yet available (tracked in #189)

- Creating/listing **payments** over API key (currently session-only in the app).
- A client **SDK** and **webhook-out** for settlement events.
