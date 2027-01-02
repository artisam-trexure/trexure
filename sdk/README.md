# @trexure/sdk

A small TypeScript client for the [Trexure](https://trexure.xyz) API. Trexure makes private payments on Stellar and gives
each one a receipt your accountant can read. The client can **create a payment**, **list payments** and **fetch a receipt**.
It has no dependencies.

> **Testnet only.** Trexure runs on the Stellar testnet. Payments made with this client move no real money, and bank payouts
> are simulated.

## Install

```sh
npm install @trexure/sdk
```

Needs Node 18 or later. The package is an ES module: use `import`, not `require`.

## Fetch a receipt

Create an API key in the [Trexure app](https://app.trexure.xyz) under Settings → API keys, then:

```ts
import { TrexureClient } from "@trexure/sdk";

const trexure = new TrexureClient({ apiKey: process.env.TREXURE_API_KEY! });
const receipt = await trexure.getReceipt(process.env.PAYMENT_ID!);
console.log(receipt);
```

The receipt is typed `unknown` because its fields depend on how the payment was paid out. The
[API description](https://github.com/artisam-trexure/trexure/blob/main/docs/api/openapi.yaml) lists them.

> **Never put an API key in a browser.** A key can read and create payments for your whole workspace. Call the API from your
> server.

## Create and list payments

```ts
import { TrexureClient } from "@trexure/sdk";

const trexure = new TrexureClient({ apiKey: process.env.TREXURE_API_KEY! });
const payment = await trexure.createPayment(
  {
    recipientRef: "Acme Inc, invoice 42",
    amount: "1500.00",
    sourceAsset: "USDC",
    targetCurrency: "PHP",
    anchorId: "anchor_1",
  },
  { idempotencyKey: "invoice-42" },
);
const settled = await trexure.listPayments({ status: "SETTLED", limit: 50 });
console.log(payment.id, settled);
```

To retry safely, send the **same** `idempotencyKey` within 24 hours: you get the first payment back instead of a second one,
or a 409 error while the first call is still running. After 24 hours the same key creates a new payment, so check
`listPayments` before retrying later than that.

A new payment starts as `PENDING`; its receipt exists once it is `SETTLED`.

## Handle errors

An answer other than 2xx throws a `TrexureApiError` with the HTTP `status` and, when the API gives one, a `detail`:

```ts
import { TrexureApiError, TrexureClient } from "@trexure/sdk";

const trexure = new TrexureClient({ apiKey: process.env.TREXURE_API_KEY! });
try {
  await trexure.getReceipt("unknown-id");
} catch (err) {
  if (!(err instanceof TrexureApiError)) throw err; // for example, no network
  console.error(err.status, err.detail); // 401 invalid key, 404 not found, 429 too many requests
}
```

## Options

| Option | Default | |
|---|---|---|
| `apiKey` | required | Your workspace's API key |
| `baseUrl` | `https://app.trexure.xyz` | Where the API runs |
| `fetch` | the global `fetch` | Your own transport, or a mock in tests |

## More

- [API quickstart](https://github.com/artisam-trexure/trexure/blob/main/docs/api/quickstart.md)
- [Source code](https://github.com/artisam-trexure/trexure/tree/main/sdk)
- [Report a problem](https://github.com/artisam-trexure/trexure/issues)

MIT licensed.
