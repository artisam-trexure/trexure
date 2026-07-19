# Trexure SDK

A tiny, dependency-free TypeScript client for the [Trexure public API](../docs/api/openapi.yaml)
(#189). Embed it to consume the reconciliation + receipt primitive from another
Stellar app. Wraps: **create a payment**, **list payments**, and **fetch a receipt**.

> Single-file and dependency-free — copy `trexure.ts` into your project, or import
> it from this repo. (npm publishing is tracked in #189.)

## Usage

```ts
import { TrexureClient, TrexureApiError } from "./trexure";

const trexure = new TrexureClient({
  apiKey: process.env.TREXURE_API_KEY!, // tenant-scoped — server-side only
  // baseUrl defaults to https://app.trexure.xyz
});

try {
  // Create a payment (idempotency-key optional but recommended for retries).
  const payment = await trexure.createPayment(
    {
      recipientRef: "Acme Inc — invoice #42",
      amount: "1500.00",
      sourceAsset: "USDC",
      targetCurrency: "PHP",
      anchorId: "anchor_1",
    },
    { idempotencyKey: crypto.randomUUID() },
  );

  // List payments (paginated; all filters optional).
  const page = await trexure.listPayments({ status: "SETTLED", limit: 50 });

  // Fetch the reconciled receipt once settled.
  const receipt = await trexure.getReceipt(payment.id);
  console.log({ payment, page, receipt });
} catch (e) {
  if (e instanceof TrexureApiError) {
    console.error(`API ${e.status}: ${e.detail ?? e.message}`); // e.g. 429 rate limit, 404 not found
  }
}
```

- Uses the global `fetch` (Node 18+/browsers). Pass `{ fetch }` to inject a custom
  transport or a mock in tests.
- Non-2xx responses throw `TrexureApiError` (carries `status` and the problem
  `detail`). The receipt is returned as `unknown` — narrow it to your needs; the
  shape is documented in [`openapi.yaml`](../docs/api/openapi.yaml).

**Never ship a tenant API key in a browser bundle** — keys are tenant-scoped;
call the API server-to-server.
