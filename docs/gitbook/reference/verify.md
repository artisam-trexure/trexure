# Verify It Yourself

These checks need only a browser. No account or wallet is required, except for step 5.

1. **Open the contract.** Go to the [payment contract](https://stellar.expert/explorer/testnet/contract/CDIKKMLDGIFZQ4ZIQ674FHYTQ2PW6IQDGAGFIFZZUWEXAYZTLZ7PI25H) and compare its code hash with the one on the [D1 page](../deliverables/d1.md).
2. **See a refusal.** Open the [repeated payment](https://stellar.expert/explorer/testnet/tx/f501eb118c2579f53f001da35c1ba597b13c14e786cd0849f8aba230432a3e87). Its status is Failed, which is the expected result.
3. **Check a settlement.** Pick a payment from the [live payments](../deliverables/d2.md#live-payments) and open its settlement. Compare the XLM sent and the USDC received.
4. **Open the package.** Go to [`@trexure/sdk` on npm](https://www.npmjs.com/package/@trexure/sdk).
5. **Try the app.** Create a workspace at [app.trexure.xyz](https://app.trexure.xyz/signup), or follow the [testing guide](https://github.com/artisam-trexure/trexure/blob/develop/user-testing/week-2/testing-guide.docx).
6. **Read what is open.** The [status table](../README.md#status) lists what each deliverable still needs.

Stellar Testnet is reset from time to time. After a reset, the transaction links stop working.
