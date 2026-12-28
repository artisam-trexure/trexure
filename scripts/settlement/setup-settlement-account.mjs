// Set up the testnet account that receives settled USDC (#321): create its key,
// fund it from Friendbot and add the USDC trustline. Prints the public address
// for SETTLEMENT_ACCOUNT. Safe to run again: whatever is already done is skipped.
//
// The secret is written to a file only this user can read, outside the repo, and
// is never printed. The app does not need it: receiving takes only the address.
//
//   pnpm exec tsx --conditions=react-server scripts/settlement/setup-settlement-account.mjs [key file]
import "dotenv/config";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { Asset, BASE_FEE, Horizon, Keypair, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { env } from "../../lib/env.ts";

const keyFile = path.resolve(process.argv[2] ?? path.join(homedir(), ".trexure", "settlement-account.testnet.secret"));
const horizon = new Horizon.Server(env.STELLAR_HORIZON_URL);
const usdc = new Asset("USDC", env.SETTLEMENT_USDC_ISSUER);

let account;
if (existsSync(keyFile)) {
  account = Keypair.fromSecret(readFileSync(keyFile, "utf8").trim());
  console.log(`key       reused from ${keyFile}`);
} else {
  account = Keypair.random();
  mkdirSync(path.dirname(keyFile), { recursive: true, mode: 0o700 });
  // "wx" never overwrites an existing key.
  writeFileSync(keyFile, `${account.secret()}\n`, { mode: 0o600, flag: "wx" });
  console.log(`key       created in ${keyFile} (keep it private)`);
}

const load = () =>
  horizon.loadAccount(account.publicKey()).catch((err) => {
    if (err?.response?.status === 404) return null;
    throw err;
  });

let loaded = await load();
if (loaded) {
  console.log("account   already exists");
} else {
  const funded = await fetch(`https://friendbot.stellar.org/?addr=${account.publicKey()}`);
  if (!funded.ok) throw new Error(`Friendbot answered ${funded.status}`);
  loaded = await load();
  if (!loaded) throw new Error("Friendbot funded the account, but Horizon does not show it yet; run this again");
  console.log("account   created and funded by Friendbot");
}

if (loaded.balances.some((b) => b.asset_code === usdc.code && b.asset_issuer === usdc.issuer)) {
  console.log("trustline already there");
} else {
  const tx = new TransactionBuilder(loaded, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.changeTrust({ asset: usdc }))
    .setTimeout(60)
    .build();
  tx.sign(account);
  const { hash } = await horizon.submitTransaction(tx);
  console.log(`trustline added for USDC:${usdc.issuer} (tx ${hash})`);
}
console.log(`\nSETTLEMENT_ACCOUNT=${account.publicKey()}`);
