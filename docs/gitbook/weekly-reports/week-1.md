# Week 1 — Payment Contract and First Path Payment

21–26 December 2026. All five planned features are done. Pull request: [Week 1](https://github.com/artisam-trexure/trexure/pull/1), merged.

| # | Feature | Result | Evidence |
| --- | --- | --- | --- |
| 1 | Sender's authorization required | A call without it is refused | [`d104cb46…08d2`](https://stellar.expert/explorer/testnet/tx/d104cb462b126945422a6679aa62a88fd59d4c512f1227c2deff0e7bc5f808d2), failed as expected |
| 2 | Repeats refused | The same payment sent again is refused | [`f501eb11…3e87`](https://stellar.expert/explorer/testnet/tx/f501eb118c2579f53f001da35c1ba597b13c14e786cd0849f8aba230432a3e87), failed as expected |
| 3 | Contract tests | Pass in the automated checks | [Checks](https://github.com/artisam-trexure/trexure/pull/1/checks) |
| 4 | Updated contract published | Deployed on 23 December; the live app uses it | [Contract](https://stellar.expert/explorer/testnet/contract/CDIKKMLDGIFZQ4ZIQ674FHYTQ2PW6IQDGAGFIFZZUWEXAYZTLZ7PI25H) · [`f7527789…2b35`](https://stellar.expert/explorer/testnet/tx/f75277895d515da8549efb4010bdf9c9d120f5bdc8a1142f90cb5da662ea2b35) |
| 6 | Path-payment client | 10 XLM sent, 21.1793985 USDC received | [`f99fd088…1a1f`](https://stellar.expert/explorer/testnet/tx/f99fd088519df36efcecadda5697408d68f4a7d85244246dc8a9a8a2e1ef1a1f) |

The first payment from the live app through the new contract is [`af69e890…67ca`](https://stellar.expert/explorer/testnet/tx/af69e8908892a024f6a2b45ca02258a894e412a4455e2eb68792652a0f5a67ca).

Two testers used the live app this week. See [User testing](../reference/user-testing.md).

Full record: [Week 1 evidence](https://github.com/artisam-trexure/trexure/blob/develop/docs/instawards/week-1-evidence.md). Next: [Week 2](week-2.md).
