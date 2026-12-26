// Build zk/verifier, deploy it to TESTNET as a new contract, check it answers,
// and rewrite zk/deploy.json (the replaced contract is kept there for rollback).
// Needs the Stellar CLI and Rust. It does not touch any environment variable:
// switch ZK_CONTRACT_ID by hand afterwards.
//
//   node --env-file=.env zk/scripts/verifier-deploy.mjs
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import {
  rpc, Address, BASE_FEE, Contract, Keypair, Networks, Operation, TransactionBuilder, nativeToScVal, scValToNative,
} from "@stellar/stellar-sdk";

const here = dirname(fileURLToPath(import.meta.url));
const crate = resolve(here, "../verifier");
const manifestPath = resolve(here, "../deploy.json");
const RPC = process.env.STELLAR_RPC_URL || "https://soroban-testnet.stellar.org";
const SECRET = process.env.STELLAR_SOURCE_SECRET;
if (!SECRET) throw new Error("set STELLAR_SOURCE_SECRET (use --env-file=.env)");

const server = new rpc.Server(RPC, { allowHttp: RPC.startsWith("http://") });
const network = await server.getNetwork();
if (network.passphrase !== Networks.TESTNET) throw new Error(`${RPC} is not testnet; refusing to deploy`);
const kp = Keypair.fromSecret(SECRET);

const build = async (op) =>
  new TransactionBuilder(await server.getAccount(kp.publicKey()), { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(op)
    .setTimeout(120)
    .build();

const submit = async (op, label) => {
  const tx = await server.prepareTransaction(await build(op));
  tx.sign(kp);
  const sent = await server.sendTransaction(tx);
  if (sent.status !== "PENDING") throw new Error(`${label} not accepted: ${sent.status}`);
  const got = await server.pollTransaction(sent.hash, { attempts: 60 });
  if (got.status !== "SUCCESS") throw new Error(`${label} ${got.status}: ${sent.hash}`);
  console.log(`${label}: ${sent.hash} (ledger ${got.ledger})`);
  return { hash: sent.hash, ledger: got.ledger, returnValue: got.returnValue };
};

// --- 1) Build ---
execFileSync("stellar", ["contract", "build", "--locked"], { cwd: crate, stdio: "inherit" });
const wasm = readFileSync(resolve(crate, "target/wasm32v1-none/release/groth16_verifier.wasm"));
const wasmHash = createHash("sha256").update(wasm).digest("hex");
console.log(`\ndeployer ${kp.publicKey()}\nwasm     ${wasmHash} (${wasm.length} bytes)`);

// --- 2) Upload and deploy ---
const uploaded = await submit(Operation.uploadContractWasm({ wasm }), "upload");
const deployed = await submit(
  Operation.createCustomContract({
    address: new Address(kp.publicKey()),
    wasmHash: Buffer.from(wasmHash, "hex"),
    salt: randomBytes(32),
  }),
  "deploy",
);
const contractId = Address.fromScVal(deployed.returnValue).toString();

// --- 3) Check that the new contract answers ---
const probe = new Contract(contractId).call("is_recorded", nativeToScVal("deploy_check", { type: "string" }));
const sim = await server.simulateTransaction(await build(probe));
if (rpc.Api.isSimulationError(sim)) throw new Error(`is_recorded failed on ${contractId}: ${sim.error}`);
if (scValToNative(sim.result.retval) !== false) throw new Error("a new contract must have no recorded intent");

// --- 4) Record ---
const { previous: older = [], ...prev } = JSON.parse(readFileSync(manifestPath, "utf8"));
const manifest = {
  ...prev,
  contractId,
  wasmHash,
  uploadTx: uploaded.hash,
  deployTx: deployed.hash,
  deployLedger: deployed.ledger,
  rpcUrl: RPC,
  deployer: kp.publicKey(),
  entrypoints: ["verify", "shielded_transfer", "is_recorded"],
  previous: [{ contractId: prev.contractId, wasmHash: prev.wasmHash, entrypoints: prev.entrypoints }, ...older],
};
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
console.log(`\nNEW CONTRACT ${contractId}\nwrote ${manifestPath}`);
console.log(`NEXT: set ZK_CONTRACT_ID=${contractId} on web and worker, together with the app version that needs it`);
console.log(`(previous contract, for rollback with the previous app version: ${prev.contractId})`);
