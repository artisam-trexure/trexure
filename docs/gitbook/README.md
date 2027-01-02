# Trexure — Instawards Milestone Reports

Trexure sends business payments on Stellar without showing the public who paid whom, and turns each one into a receipt that an accountant can use. This book records the 30-day Instawards sprint against its [Statement of Work](sow.md), with links to the evidence.

| | |
| --- | --- |
| Builder | Paul Dominic Syparrado / Artisam Labs |
| Ambassador chapter | Stellar Philippines |
| Ambassador Chapter Lead | Nelson Lumbres |
| Network | Stellar Testnet only |
| Live app | [app.trexure.xyz](https://app.trexure.xyz) · [health](https://app.trexure.xyz/api/health) |
| Website | [trexure.xyz](https://trexure.xyz) |
| Public source repository | [artisam-trexure/trexure](https://github.com/artisam-trexure/trexure) |
| Screenshots and recordings | [Week 2 evidence folder](https://drive.google.com/drive/folders/1CS1AysiaDmku4-B6o4wv_oKtbURT1UP8) · [Tester recordings](reference/user-testing.md#week-2-recordings) |
| Detailed records | [Week 1](https://github.com/artisam-trexure/trexure/blob/develop/docs/instawards/week-1-evidence.md) · [Week 2](https://github.com/artisam-trexure/trexure/blob/develop/docs/instawards/week-2-evidence.md) |

## Status

As of 2 January 2027, the end of Week 2. These are the builder's suggested statuses. The Chapter Lead decides.

| Deliverable | Features done | What has evidence | Still open |
| --- | --- | --- | --- |
| [D1 — Authenticated payment rail](deliverables/d1.md) | 5 of 5 | Published contract; unauthorized and repeated calls refused; mismatched commitment rejected | None |
| [D2 — Real settlement in USDC](deliverables/d2.md) | 4 of 5 | Eight payments settled in USDC in the live app; a swap below its minimum refused; receipts with the real hash, rate and slippage | Funded testnet liquidity pool (Week 3) |
| [D3 — Seedless recipient claims](deliverables/d3.md) | 0 of 4 | Not started | All of it (Weeks 3 and 4) |
| [D4 — Published, reusable artifacts](deliverables/d4.md) | 1 of 4 | Client library on npm | Testnet proof check, proof-checking reference and example app (Weeks 3 and 4) |

Ten of the 18 planned features are done. Nothing has been cut.

For a short check, use [Verify it yourself](reference/verify.md).

## Boundaries

This is a Testnet record. It does not show production use, user growth, Mainnet readiness or an independent security audit. The USDC goes to a testnet account that we own and that stands in for the payout provider. The PHP bank payout and its exchange rate are simulated.
