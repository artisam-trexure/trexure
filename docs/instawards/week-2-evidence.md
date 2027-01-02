# Instawards Week 2: testnet evidence

Everything here is on the Stellar **testnet**. Links go to stellar.expert.

## D2: a swap outside its bound is refused

Made on 29 Dec 2026 with `scripts/settlement/refused-swap.mjs`, which sets the minimum to twice the quote so that the
network has to refuse the swap.

| | |
|---|---|
| Transaction | [`cfd378d5a98e3846f31bd755d5e44463e65fd9ed37dba20fe17b5799f3adf7aa`](https://stellar.expert/explorer/testnet/tx/cfd378d5a98e3846f31bd755d5e44463e65fd9ed37dba20fe17b5799f3adf7aa) |
| Ledger | 6496627 |
| Quoted | 10.0000000 XLM → 15.6749837 USDC |
| Minimum set | 31.3499674 USDC |
| Result | Refused on-chain (under the minimum) |
| Settlement account | [`GC3WLMJ5…LPKCR`](https://stellar.expert/explorer/testnet/account/GC3WLMJ5U3GWHAMYWSZA3O5SJ7VF4MC2LWPMWWCUBJ7V7FBJALXLPKCR): 15.0000001 USDC before and after |

## D2: a swap with an unclear outcome is finished, not repeated

A 2 USDC payment made on 29 Dec 2026 from a development machine. The connection to Horizon was cut on purpose right after the
swap was submitted, so the app could not know the outcome.

| Step | Result |
|---|---|
| Swap, submitted once | [`6eb8178d…b987`](https://stellar.expert/explorer/testnet/tx/6eb8178d97278164443fa08a852727cfb442ae46bde296f2502c07b6dc46b987), ledger 6496630 |
| Request | Payment saved as `PENDING` with the swap's hash; nothing recorded yet |
| Worker, connection still cut | Nothing changed; tries again |
| Worker, connection back | Swap found as applied (2 USDC), then the commitment recorded in [`80fd958e…fe1a`](https://stellar.expert/explorer/testnet/tx/80fd958e47d2d63f162b2f0b29ec38b1d70c6397172dde232ecbb4eccf41fe1a), ledger 6496646 |
| Next attempt | Payment `ONCHAIN_CONFIRMED` |

## D2: a crash around the swap does not lose or repeat the payment

Two 1 USDC payments made on 29 Dec 2026 from a development machine. The process was killed (`SIGKILL`) during each, then the
worker's code was run on what was left.

| Killed | Left behind | After the worker | Swap |
|---|---|---|---|
| Right after the swap was sent | Payment `PENDING`, with the swap's hash | `ONCHAIN_CONFIRMED`, recorded in [`53ca6d1b…b997`](https://stellar.expert/explorer/testnet/tx/53ca6d1bcb1dc637cd5973e9498f6317c270d428aa593451dc3f8c379ed0b997) | [`9e325c7e…5057`](https://stellar.expert/explorer/testnet/tx/9e325c7e11d65d9434ca6e6e88f903f5a5a5d3613cffcb4c331587bf25cb5057), applied once |
| Right before the swap was sent | Payment `PENDING`, with the swap's hash | `FAILED` once the swap had expired | Never sent |

The settlement account went from 17.0000001 to 18.0000001 USDC: one swap.

## D1: a payment is confirmed only by its own commitment

Two 1 USDC payments recorded on 30 Dec 2026 from a development machine, then checked by the worker's code. For the second, the
hash stored in the local database was changed on purpose after the transaction, so the real event no longer matched it.

| Payment | Commitment on-chain | Commitment stored | Transaction | After the worker |
|---|---|---|---|---|
| Normal | `0x20084ac9…4e5f` | the same | [`21c3b9ee…9568`](https://stellar.expert/explorer/testnet/tx/21c3b9ee5836d9174989a1831ee88ef8d214c6840f9a74afe5512f03e8bd9568), ledger 6507701 | `ONCHAIN_CONFIRMED` |
| Changed | `0x0c4625e1…3430` | `0x00000000…0000` | [`1852a776…2970`](https://stellar.expert/explorer/testnet/tx/1852a77674a9b2fbc22c84e9be53cb1254cedefb39ecfdf00177885449e02970), ledger 6507702 | `FAILED`, on-chain leg not confirmed, stored hash unchanged, audit entry with both hashes |

## D2: the receipt shows the real settlement

A 3 USDC payment made on 30 Dec 2026 in the app's own screens on a development machine, on testnet: created, settled in USDC,
paid out (simulated) and reconciled. The receipt's settlement section was compared with the transaction on Horizon.

| | On the receipt | On the network |
|---|---|---|
| Settlement | [`3c8e2ec5…e0c8`](https://stellar.expert/explorer/testnet/tx/3c8e2ec58ed353f404ee2fd81cbe0d9a81aea2b06197cdd20a76acb1210ee0c8), ledger 6507756 | Successful path payment, ledger 6507756 |
| Sent | 2.0301578 XLM | 2.0301578 XLM |
| Minimum | 2.9700000 USDC | 2.9700000 USDC |
| Received | 3.0000000 USDC | 3.0000000 USDC |
| Rate | 1 XLM = 1.4777176 USDC | received / sent |
| Slippage | 0% | received equals the quote |
| Commitment record | [`45e3a2ae…f5bf`](https://stellar.expert/explorer/testnet/tx/45e3a2ae3c04b427547ac35cd5008a48c8f1956f528757e2e600fdaf29f0f5bf), ledger 6507757 | A separate transaction |

Receipt as a PDF: [`week-2-receipt.pdf`](week-2-receipt.pdf). The PHP payout is simulated and its rate is a demo rate.

## D2: payments settled in USDC on the live testnet app

Made on https://app.trexure.xyz with USDC settlement switched on (30 Dec 2026). The target of at least five was reached on
1 Jan 2027. Payments 3 and 8 were made by Week 2 testers.

| # | Date (Philippine time) | Sent | Received (minimum) | Settlement | Commitment record | Status |
|---|---|---|---|---|---|---|
| 1 | 31 Dec 2026, 01:34 | 18.0550222 XLM | 25.0000000 USDC (24.7500000) | [`3b09436d…8ae6`](https://stellar.expert/explorer/testnet/tx/3b09436da81f69647429d75d02b6df4fc2d61fa26f036f01e361b9dbbaaf8ae6), ledger 6525685 | [`7c831d26…4d74`](https://stellar.expert/explorer/testnet/tx/7c831d26971e197beee33cdde9a84ace716118121f0e1678c9b41dba31544d74), ledger 6525686 | Settled |
| 2 | 31 Dec 2026, 04:32 | 18.0993989 XLM | 25.0000000 USDC (24.7500000) | [`e11040a1…8d26`](https://stellar.expert/explorer/testnet/tx/e11040a17d1a4401f3b698b1664394ba9001d7e23b0bc5507ca245116ede8d26), ledger 6527815 | [`f5f934ca…a91f`](https://stellar.expert/explorer/testnet/tx/f5f934ca5c768f7536a647581eb39323fa616a12c881cd5fa97e1579488ea91f), ledger 6527816 | Settled |
| 3 | 1 Jan 2027, 17:11 | 3.2382067 XLM | 25.0000023 USDC (24.7500000) | [`3ddbee70…d3cb`](https://stellar.expert/explorer/testnet/tx/3ddbee703c99bd91f5ac14d1d0cada56a3765534dfc6b2f1ac3153c2a88bd3cb), ledger 6554207 | [`56556303…1250`](https://stellar.expert/explorer/testnet/tx/56556303ff56c4761b2799ae10a9c20b9e9c37b394fb08c1b7fa52fe558c1250), ledger 6554208 | Settled |
| 4 | 1 Jan 2027, 18:27 | 19.5934397 XLM | 25.0000000 USDC (24.7500000) | [`7ff62082…4e8a`](https://stellar.expert/explorer/testnet/tx/7ff62082df4d54dbfc20560c46b63fb2c31dc8daf0dcac7ceecd655e86cb4e8a), ledger 6555115 | [`49d1ac75…121a`](https://stellar.expert/explorer/testnet/tx/49d1ac754a7c11a27a17281f2dd80528ffcf53ad5a4a0e6c9ac488ce97ab121a), ledger 6555116 | Settled |
| 5 | 1 Jan 2027, 18:29 | 19.5941482 XLM | 25.0000001 USDC (24.7500000) | [`126087b1…abb9`](https://stellar.expert/explorer/testnet/tx/126087b14c9494a2ac35c618855a3a124990a18be1d431567aecbc45e907abb9), ledger 6555143 | [`82010a2a…d5a4`](https://stellar.expert/explorer/testnet/tx/82010a2a5742e8e809c3818f9385e09fa97e7e11640df439d9e60136fc71d5a4), ledger 6555144 | Settled |
| 6 | 1 Jan 2027, 18:30 | 19.5942955 XLM | 25.0000000 USDC (24.7500000) | [`ab18b4be…4d77`](https://stellar.expert/explorer/testnet/tx/ab18b4bed33f9042b04239f481f03e839b7b9b8a7de3c81d01516aba658f4d77), ledger 6555156 | [`c45d42f5…bbbd`](https://stellar.expert/explorer/testnet/tx/c45d42f59fc693e422fe73826f68135cf82b63da1ee54e6628c94a73d30abbbd), ledger 6555157 | Settled |
| 7 | 1 Jan 2027, 18:46 | 19.5969691 XLM | 25.0000000 USDC (24.7500000) | [`87488d4f…8fd6`](https://stellar.expert/explorer/testnet/tx/87488d4f60321326a0db2d972b19ee52712988238ba5e36746b8afe68f928fd6), ledger 6555344 | [`d08c1107…b2bf`](https://stellar.expert/explorer/testnet/tx/d08c11078ea247229306e7cb255299612206cf80db35cf52b42199941846b2bf), ledger 6555345 | Settled |
| 8 | 1 Jan 2027, 23:48 | 19.6443710 XLM | 24.9999928 USDC (24.7500000) | [`3eb8fc71…070b`](https://stellar.expert/explorer/testnet/tx/3eb8fc714835502d7bb06025385a65c7c5bea5810e3a7c419922d8c8a64e070b), ledger 6558969 | [`9f9f22fb…9bf2`](https://stellar.expert/explorer/testnet/tx/9f9f22fbb9faaed8d66fa22766effb40f46224d51e9860bf4eace862e61a9bf2), ledger 6558970 | Settled |

The USDC goes to the platform's testnet [settlement account](https://stellar.expert/explorer/testnet/account/GC3WLMJ5U3GWHAMYWSZA3O5SJ7VF4MC2LWPMWWCUBJ7V7FBJALXLPKCR),
which stands in for the payout provider. The PHP payout is simulated.

## D4: the client library is on npm

| | |
|---|---|
| Package | [`@trexure/sdk` 0.1.0](https://www.npmjs.com/package/@trexure/sdk), published 29 Dec 2026 |
| Checksum (SHA-1) | `d949d847090f0fb6f5acba670134ec63f3b62cc9`, the same on npm as in the publish output |
| Install | `npm install @trexure/sdk` in an empty project: 1 package, no dependencies |
| Node versions | 18.20.8, 22.24.0 and 24.14.1, checked with the packed library before publishing |

### A real receipt in under ten lines

Run on 29 Dec 2026 in an empty project with the package installed from npm, against the live testnet app. The API key came
from the environment.

```js
import { TrexureClient } from "@trexure/sdk";

const trexure = new TrexureClient({ apiKey: process.env.TREXURE_API_KEY });
const { items } = await trexure.listPayments({ status: "SETTLED", limit: 1 });
if (!items.length) throw new Error("This workspace has no settled payment yet.");
console.log(JSON.stringify(await trexure.getReceipt(items[0].id), null, 2));
```

```json
{
  "fx": { "asOf": "2026-12-23T14:16:41.898Z", "rate": "56.70" },
  "id": "rcpt_cmy07ulpc00070fqsn0izldck",
  "fees": { "anchor": "PHP 50.00", "network": "0.00041 XLM", "platform": "0.00" },
  "fiat": { "bankRef": "PH-BANK-2C751910", "provider": "mock-anchor", "reference": "mock_payout_7362f4d945824200" },
  "status": "settled",
  "amounts": {
    "source": { "value": "10.00", "currency": "USD" },
    "destination": { "value": "567.00", "currency": "PHP" }
  },
  "created": "2026-12-23T14:16:42.056Z",
  "onchain": {
    "asset": "USDC",
    "ledger": 6402347,
    "txHash": "d9b18c0c84e1dbd9201eb818c3b2310b31f858baeb26bcac3122839af9fadb1b",
    "proofHash": "0x5ba82bd31eeb4cfcf9e22b5c26b8a5642af40e6c879e4139107005ead3d0c848"
  },
  "privacy": { "shielded": true, "viewKeyDisclosed": false },
  "corridor": { "to": "PHP", "from": "USD" },
  "slippage": "0.0000",
  "paymentId": "cmy07ulpc00070fqsn0izldck"
}
```

The receipt's transaction is on-chain in the same ledger:
[`d9b18c0c…db1b`](https://stellar.expert/explorer/testnet/tx/d9b18c0c84e1dbd9201eb818c3b2310b31f858baeb26bcac3122839af9fadb1b).
This payment is from 23 Dec, before payments settled in USDC: the transaction records its commitment. The PHP payout is
simulated, and the rate is a demo rate.
