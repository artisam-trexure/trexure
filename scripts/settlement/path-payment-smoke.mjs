// Live testnet check for the path-payment client (#290): one real XLM → USDC
// strict-send. The operator (STELLAR_SOURCE_SECRET) pays a new account that is
// funded by Friendbot and given a USDC trustline here. Prints the tx hash.
//
//   pnpm exec tsx --conditions=react-server scripts/settlement/path-payment-smoke.mjs [amount in XLM, default 10]
import "dotenv/config";
import { Asset, BASE_FEE, Horizon, Keypair, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { env } from "../../lib/env.ts";
import { quoteStrictSend, settlementUsdc } from "../../lib/settlement/path-payment.ts";
import { sendPathPaymentStrictSend } from "../../lib/settlement/path-payment-send.ts";
import { minReceived, slippageOf } from "../../lib/settlement/slippage.ts";

const sendAmount = process.argv[2] ?? "10";
const horizon = new Horizon.Server(process.env.STELLAR_HORIZON_URL);
const usdc = await settlementUsdc();

const recipient = Keypair.random();
const funded = await fetch(`https://friendbot.stellar.org/?addr=${recipient.publicKey()}`);
if (!funded.ok) throw new Error(`Friendbot answered ${funded.status}`);
const trust = new TransactionBuilder(await horizon.loadAccount(recipient.publicKey()), {
  fee: BASE_FEE,
  networkPassphrase: Networks.TESTNET,
})
  .addOperation(Operation.changeTrust({ asset: new Asset(usdc.code, usdc.issuer) }))
  .setTimeout(60)
  .build();
trust.sign(recipient);
await horizon.submitTransaction(trust);
console.log(`recipient ${recipient.publicKey()} (new, trusts USDC)`);

const quote = await quoteStrictSend({ sendAsset: "native", sendAmount, destAsset: usdc });
const destMin = minReceived(quote.destAmount, env.SETTLEMENT_MAX_SLIPPAGE_BPS);
console.log(`quote     ${quote.sendAmount} XLM -> ${quote.destAmount} USDC, ${quote.path.length} hops, minimum ${destMin}`);

const result = await sendPathPaymentStrictSend({
  sendAsset: quote.sendAsset,
  sendAmount,
  destination: recipient.publicKey(),
  destAsset: usdc,
  destMin,
  path: quote.path,
});
const balance = (await horizon.loadAccount(recipient.publicKey())).balances.find((b) => b.asset_code === "USDC").balance;
console.log(result);
console.log(`slippage  ${slippageOf(quote.destAmount, result.receivedAmount)}`);
console.log(`recipient balance ${balance} USDC`);
console.log(`https://stellar.expert/explorer/testnet/tx/${result.txHash}`);
if (balance !== result.receivedAmount) throw new Error("the recipient's balance does not match receivedAmount");
process.exit(0); // the signer lock's Redis connection would keep the process alive
