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
