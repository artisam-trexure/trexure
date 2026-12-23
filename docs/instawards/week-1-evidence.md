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
