// Live testnet check that a swap outside its bound is refused (#322): submits a
// real XLM → USDC strict-send whose minimum is twice the quote. The network must
// refuse it on-chain, and the settlement account's USDC must not change.
//
//   SETTLEMENT_ACCOUNT=G... pnpm exec tsx --conditions=react-server scripts/settlement/refused-swap.mjs [amount in XLM, default 10]
import "dotenv/config";
import { Horizon } from "@stellar/stellar-sdk";
import { env } from "../../lib/env.ts";
import { fromStroops, quoteStrictSend, settlementUsdc, toStroops } from "../../lib/settlement/path-payment.ts";
import { sendPathPaymentStrictSend, UnderDestMinError } from "../../lib/settlement/path-payment-send.ts";

const sendAmount = process.argv[2] ?? "10";
const destination = env.SETTLEMENT_ACCOUNT;
if (!destination) throw new Error("Set SETTLEMENT_ACCOUNT (scripts/settlement/setup-settlement-account.mjs prints it)");
const horizon = new Horizon.Server(env.STELLAR_HORIZON_URL);
const usdc = await settlementUsdc();
const balance = async () => {
  const line = (await horizon.loadAccount(destination)).balances.find(
    (b) => b.asset_code === usdc.code && b.asset_issuer === usdc.issuer,
  );
  if (!line) throw new Error(`${destination} has no USDC trustline`);
  return line.balance;
};

const quote = await quoteStrictSend({ sendAsset: "native", sendAmount, destAsset: usdc });
const destMin = fromStroops(toStroops(quote.destAmount) * 2n);
const before = await balance();
console.log(`quote     ${quote.sendAmount} XLM -> ${quote.destAmount} USDC, minimum set to ${destMin}`);

const refusal = await sendPathPaymentStrictSend({
  sendAsset: quote.sendAsset, sendAmount, destination, destAsset: usdc, destMin, path: quote.path,
}).then(
  (sent) => { throw new Error(`the swap was NOT refused: ${sent.txHash}`); },
  (err) => err,
);
if (!(refusal instanceof UnderDestMinError)) throw refusal;
console.log(`refused   ${refusal.detail}`);

const tx = await horizon.transactions().transaction(refusal.txHash).call();
const after = await balance();
console.log(`on-chain  ledger ${tx.ledger_attr}, successful: ${tx.successful}`);
console.log(`balance   ${before} USDC before, ${after} USDC after`);
console.log(`https://stellar.expert/explorer/testnet/tx/${refusal.txHash}`);
if (tx.successful || before !== after) throw new Error("the refused swap changed something");
process.exit(0); // the signer lock's Redis connection would keep the process alive
