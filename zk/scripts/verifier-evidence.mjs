// Produce the testnet evidence for the contract in zk/deploy.json: one normal
// recorded payment, one refused unauthorized call and one refused repeated
// intent, each a real transaction. Exits non-zero if any outcome differs.
//
//   node --env-file=.env zk/scripts/verifier-evidence.mjs
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  rpc, Address, BASE_FEE, Contract, Keypair, Networks, TransactionBuilder, nativeToScVal, scValToNative,
} from "@stellar/stellar-sdk";

const { contractId, rpcUrl } = JSON.parse(readFileSync(new URL("../deploy.json", import.meta.url), "utf8"));
const SECRET = process.env.STELLAR_SOURCE_SECRET;
if (!SECRET) throw new Error("set STELLAR_SOURCE_SECRET (use --env-file=.env)");
const server = new rpc.Server(rpcUrl);
const contract = new Contract(contractId);
const operator = Keypair.fromSecret(SECRET);
const str = (s) => nativeToScVal(s, { type: "string" });

const call = (account, fn, ...args) =>
  new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(contract.call(fn, ...args))
    .setTimeout(120)
    .build();
const transfer = (account, intentId) =>
  call(account, "shielded_transfer", new Address(operator.publicKey()).toScVal(), str(intentId), str("1.00"), str("USDC"), str("evidence"));

const isRecorded = async (intentId) => {
  const sim = await server.simulateTransaction(call(await server.getAccount(operator.publicKey()), "is_recorded", str(intentId)));
  if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  return scValToNative(sim.result.retval);
};
const send = async (tx, signer) => {
  tx.sign(signer);
  const sent = await server.sendTransaction(tx);
  if (sent.status !== "PENDING") throw new Error(`not accepted: ${sent.status}`);
  const got = await server.pollTransaction(sent.hash, { attempts: 60 });
  // What the host reported along the way, including why a call was refused.
  const log = (got.diagnosticEventsXdr ?? []).flatMap((e) => scValToNative(e.event().body().v0().data()));
  return { hash: sent.hash, status: got.status, ledger: got.ledger, log };
};
const expect = (label, ok, detail) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${label}: ${detail}`);
  if (!ok) process.exitCode = 1;
};

console.log(`contract ${contractId}`);
const intent = `intent_evidence_${randomUUID()}`;

// Both transactions are simulated before either is sent: once the intent is
// recorded, simulation refuses it and there would be nothing to submit.
const account = await server.getAccount(operator.publicKey());
const first = await server.prepareTransaction(transfer(account, intent));
const second = await server.prepareTransaction(transfer(account, intent));

const normal = await send(first, operator);
expect("normal payment recorded", normal.status === "SUCCESS" && (await isRecorded(intent)), `${normal.hash} (ledger ${normal.ledger})`);

const repeated = await send(second, operator);
expect("repeated intent refused", repeated.status === "FAILED", `${repeated.hash} (ledger ${repeated.ledger})`);
const sim = await server.simulateTransaction(transfer(await server.getAccount(operator.publicKey()), intent));
const reason = rpc.Api.isSimulationError(sim) ? sim.error.split("\n")[0] : "accepted";
expect("  reason is AlreadyRecorded", reason.includes("Error(Contract, #1)"), reason);

// Another account names the operator as sender, without the operator's signature.
const stranger = Keypair.random();
const funded = await fetch(`https://friendbot.stellar.org/?addr=${stranger.publicKey()}`);
if (!funded.ok) throw new Error(`Friendbot answered ${funded.status}`);
const forged = `intent_evidence_${randomUUID()}`;
const unauthorized = await send(await server.prepareTransaction(transfer(await server.getAccount(stranger.publicKey()), forged)), stranger);
expect(
  "unauthorized call refused",
  unauthorized.status === "FAILED" && !(await isRecorded(forged)),
  `${unauthorized.hash} (ledger ${unauthorized.ledger}), called by ${stranger.publicKey()}`,
);
const denial = unauthorized.log.find((v) => typeof v === "string" && v.startsWith("failed account authentication"));
expect("  reason is the missing authorization", denial !== undefined, denial ?? "no authentication failure reported");
