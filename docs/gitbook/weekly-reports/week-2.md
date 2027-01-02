# Week 2 — USDC Settlement and Client Library

28 December 2026 – 2 January 2027. All five planned features are done. Pull request: [Week 2](https://github.com/artisam-trexure/trexure/pull/2).

| # | Feature | Result | Evidence |
| --- | --- | --- | --- |
| 5 | Commitment check | A payment with a different commitment fails and leaves an audit entry | [`21c3b9ee…9568`](https://stellar.expert/explorer/testnet/tx/21c3b9ee5836d9174989a1831ee88ef8d214c6840f9a74afe5512f03e8bd9568) confirmed · [`1852a776…2970`](https://stellar.expert/explorer/testnet/tx/1852a77674a9b2fbc22c84e9be53cb1254cedefb39ecfdf00177885449e02970) rejected by the app |
| 7 | USDC settlement | Eight payments of 25 USDC settled in the live app | [All eight](../deliverables/d2.md#live-payments) |
| 8 | Minimum received | A swap below its minimum is refused on-chain | [`cfd378d5…f7aa`](https://stellar.expert/explorer/testnet/tx/cfd378d5a98e3846f31bd755d5e44463e65fd9ed37dba20fe17b5799f3adf7aa), failed as expected |
| 9 | Real receipt | Hash, rate and slippage match the network | [Receipt PDF](https://github.com/artisam-trexure/trexure/blob/develop/docs/instawards/week-2-receipt.pdf) · [`3c8e2ec5…e0c8`](https://stellar.expert/explorer/testnet/tx/3c8e2ec58ed353f404ee2fd81cbe0d9a81aea2b06197cdd20a76acb1210ee0c8) |
| 15 | Client library | `@trexure/sdk` 0.1.0 published | [npm](https://www.npmjs.com/package/@trexure/sdk) |

The commitment check, the refused swap and the receipt in the PDF were run from a development machine on Testnet. The eight payments were made in the live app.

## Also this week

- User roles are enforced on payments, the private pool, API keys, employees and settings.
- Analytics is optional and sends nothing before a yes. There is a new privacy page.
- Packages with security advisories were updated, and dependency audits now run in the automated checks.
- A new shielded pool for private payouts: [contract](https://stellar.expert/explorer/testnet/contract/CA2YL3NG5PAAE5HEQZOR4O32FT63X5LC6MRX3EPVEPPCOZBMCDJ2XEXR).

## User testing

Two testers completed the Week 2 guide, and a third person completed a 15-minute onboarding. Two problems were fixed. Their feedback and recordings are in [User testing](../reference/user-testing.md).

Full record: [Week 2 evidence](https://github.com/artisam-trexure/trexure/blob/develop/docs/instawards/week-2-evidence.md).
