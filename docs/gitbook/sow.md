# Statement of Work

This page summarizes the Instawards SOW, which sets the scope of the sprint. Later work does not change it.

| | |
| --- | --- |
| Project | Trexure |
| Builder | Paul Dominic Syparrado / Artisam Labs |
| Ambassador chapter | Stellar Philippines |
| Ambassador Chapter Lead | Nelson Lumbres |
| Date submitted | 26 November 2026 |
| Budget | $5,000 (200 hours at $25/hour) |
| Network | Stellar Testnet only |

## Objective

By day 30, on Stellar Testnet: every new payment is recorded by a contract call that checks the sender's signature and refuses a repeat; payments settle with a real Stellar path payment in USDC, with the transaction hash on the receipt; a recipient claims a payout with a passkey and no seed phrase; and the client library and the proof-checking reference are published.

## Features

| # | Feature | Deliverable | Week | Done when |
| --- | --- | --- | --- | --- |
| 1 | Recording a payment requires the sender's authorization | [D1](deliverables/d1.md) | 1 | A call without the sender's signature is refused on testnet |
| 2 | The contract remembers recorded payments, so a repeat is refused | [D1](deliverables/d1.md) | 1 | A second call with the same intent fails; refusal hash published |
| 3 | Contract tests | [D1](deliverables/d1.md) | 1 | Tests pass in automated checks |
| 4 | Deploy and publish the updated contract | [D1](deliverables/d1.md) | 1 | Contract address and code hash published |
| 5 | The watcher compares the commitment with the stored proof hash | [D1](deliverables/d1.md) | 2 | A mismatched commitment is not reconciled; covered by a test |
| 6 | Path-payment client | [D2](deliverables/d2.md) | 1 | A real testnet path payment returns a transaction hash |
| 7 | USDC trustline and asset checks | [D2](deliverables/d2.md) | 2 | A payment is created and settled in USDC end to end |
| 8 | Minimum received and slippage limits | [D2](deliverables/d2.md) | 2 | A swap outside its bound is refused with no partial state |
| 9 | The receipt carries the real hash, rate and slippage | [D2](deliverables/d2.md) | 2 | The hash on the receipt resolves on a public explorer |
| 10 | Funded testnet liquidity pool | [D2](deliverables/d2.md) | 3 | Pool funded; a path quote returns |
| 11 | Withdrawals to a smart wallet (C…) | [D3](deliverables/d3.md) | 3 | A withdrawal pays out to a C… address on testnet |
| 12 | Passkey wallet created in the claim form | [D3](deliverables/d3.md) | 3 | A passkey wallet address is created on the device |
| 13 | Smart-wallet factory on testnet | [D3](deliverables/d3.md) | 4 | Factory contract address published |
| 14 | Claim with no seed phrase, on two devices | [D3](deliverables/d3.md) | 4 | Recording of a claim completed with a biometric only |
| 15 | Client library on npm | [D4](deliverables/d4.md) | 2 | Package page live; install works in an empty project |
| 16 | Testnet job that runs the real proof check | [D4](deliverables/d4.md) | 3 | Checks pass against the real contract address |
| 17 | Proof-checking reference that others can fork | [D4](deliverables/d4.md) | 4 | A clean checkout verifies a sample proof on testnet |
| 18 | Example app that uses the published package | [D4](deliverables/d4.md) | 4 | Example repository runs against testnet |

If work runs late, the SOW cuts the example app (18) first, then the liquidity pool (10). Any cut is reported that week.

## Out of scope

Mainnet, a third-party security audit, a real bank payout provider, settlement assets other than USDC, the yield features, full passkey recovery, marketing and events, native mobile apps and other blockchains.
