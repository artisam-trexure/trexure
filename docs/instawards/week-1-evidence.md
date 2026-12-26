# Instawards Week 1: testnet evidence

Everything here is on the Stellar **testnet**. Links go to stellar.expert.

## D2: first real path payment

One strict-send path payment through Stellar's built-in exchange, made on 23 Dec 2026 with
`scripts/settlement/path-payment-smoke.mjs`:

| | |
|---|---|
| Transaction | [`f99fd088519df36efcecadda5697408d68f4a7d85244246dc8a9a8a2e1ef1a1f`](https://stellar.expert/explorer/testnet/tx/f99fd088519df36efcecadda5697408d68f4a7d85244246dc8a9a8a2e1ef1a1f) |
| Ledger | 6392963 |
| Sent | 10.0000000 XLM |
| Quoted | 21.1793985 USDC, direct (no intermediate hops) |
| Minimum accepted | 20.9676045 USDC (1% below the quote) |
| Received | 21.1793985 USDC, equal to the recipient's balance afterwards |
| Recipient | `GAVWORJ3MNW6W6CQ7MDQMPWZCVSXVPSC7ANWK4SB6VVA3H3L5FSHCPCU` (new account) |
| USDC issuer | `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5` (Circle, testnet) |

Testnet order books do not track real prices.

## D1: updated contract, deployed 23 Dec 2026

| | |
|---|---|
| Contract | [`CDIKKMLDGIFZQ4ZIQ674FHYTQ2PW6IQDGAGFIFZZUWEXAYZTLZ7PI25H`](https://stellar.expert/explorer/testnet/contract/CDIKKMLDGIFZQ4ZIQ674FHYTQ2PW6IQDGAGFIFZZUWEXAYZTLZ7PI25H) |
| Code hash (WASM SHA-256) | `797ffbf046283bd9eeefc284162b93e9b555dea5772da7a86555da9223992d6f` |
| Upload transaction | [`7f8d4f1c…27b4`](https://stellar.expert/explorer/testnet/tx/7f8d4f1cf8e5a7a2f8d39263452f1eabd984e7aea07835421b061cffd80927b4) |
| Deploy transaction | [`f7527789…2b35`](https://stellar.expert/explorer/testnet/tx/f75277895d515da8549efb4010bdf9c9d120f5bdc8a1142f90cb5da662ea2b35), ledger 6393040 |
| Entrypoints | `verify`, `shielded_transfer`, `is_recorded` |
| Build | `stellar contract build --locked` in `zk/verifier` (Stellar CLI 30.1.0, Rust 1.100.1) |
| Replaces | `CBCYXVZCNMQEHLN6NN375KUK2IK54PF3XUB6FMZG2J26K7A4WH2ZVTSG` |

### Outcomes

Produced by `zk/scripts/verifier-evidence.mjs`. Each is a real transaction.

| Call | Result | Transaction |
|---|---|---|
| Normal payment, authorized by the sender | Recorded; `is_recorded` returns true | [`e5c8b0d5…c0e5`](https://stellar.expert/explorer/testnet/tx/e5c8b0d5cdf60a415a0ae789f1d39e7d9fb4b1b566da47e40051b38c2b7ec0e5) |
| The same intent again | Refused on-chain: `AlreadyRecorded` (contract error 1) | [`f501eb11…3e87`](https://stellar.expert/explorer/testnet/tx/f501eb118c2579f53f001da35c1ba597b13c14e786cd0849f8aba230432a3e87) |
| Another account naming the sender without its authorization | Refused on-chain; `is_recorded` stays false | [`d104cb46…08d2`](https://stellar.expert/explorer/testnet/tx/d104cb462b126945422a6679aa62a88fd59d4c512f1227c2deff0e7bc5f808d2) |

The app's own payment code was also run against this contract from a development machine:
[`43ca7f4d…cd59`](https://stellar.expert/explorer/testnet/tx/43ca7f4d54ce737c18064bb4b652f2462cb4e3a95557626aa69d2e2d9852cd59).

The live testnet app was switched to this contract on 23 Dec 2026. A 10.00 USDC → PHP payment created there was
recorded in [`af69e890…67ca`](https://stellar.expert/explorer/testnet/tx/af69e8908892a024f6a2b45ca02258a894e412a4455e2eb68792652a0f5a67ca) (ledger 6400741) and then settled
in the app. The PHP payout is simulated.
