// Redeploy a fresh ShieldedPool instance when the old one fills up (TreeFull,
// Error #3). Deploys a NEW instance of the SAME installed wasm hash (identical,
// unchanged code — no rebuild/drift), initializes it (depth 4, native XLM SAC,
// existing withdraw vk), verifies it reads back as 0/16, and rewrites
// zk/pool-deploy.json. Reuses the exact vk encoding from pool-init.mjs.
//
//   STELLAR_SOURCE_SECRET=S... node --env-file=.env zk/scripts/pool-redeploy.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import {
  rpc, Contract, Keypair, TransactionBuilder, Networks, Address, BASE_FEE, Operation, xdr, scValToNative,
} from "@stellar/stellar-sdk";

const here = dirname(fileURLToPath(import.meta.url));
const RPC = process.env.STELLAR_RPC_URL || "https://soroban-testnet.stellar.org";
const SECRET = process.env.STELLAR_SOURCE_SECRET;
const DEPTH = Number(process.env.POOL_DEPTH || "4");
const NATIVE_SAC = process.env.POOL_TOKEN_SAC || "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const deployPath = resolve(here, "../pool-deploy.json");
const prev = JSON.parse(readFileSync(deployPath, "utf8"));
const WASM_HASH = process.env.POOL_WASM_HASH || prev.wasmHash;
if (!SECRET) throw new Error("set STELLAR_SOURCE_SECRET (use --env-file=.env)");

const server = new rpc.Server(RPC, { allowHttp: RPC.startsWith("http://") });
const kp = Keypair.fromSecret(SECRET);
const pub = kp.publicKey();

const submit = async (tx, label) => {
  tx = await server.prepareTransaction(tx);
  tx.sign(kp);
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") throw new Error(`${label} submission ERROR: ${JSON.stringify(sent.errorResult ?? sent)}`);
  for (let i = 0; i < 40; i++) {
    const got = await server.getTransaction(sent.hash);
    if (got.status === "SUCCESS") return { hash: sent.hash, ledger: got.ledger, returnValue: got.returnValue };
    if (got.status === "FAILED") throw new Error(`${label} FAILED on-chain: ${sent.hash}`);
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`${label} not confirmed after 40s: ${sent.hash}`);
};

// --- 1) Deploy a new instance of the installed wasm hash ---
console.log(`deployer: ${pub}`);
console.log(`wasm hash: ${WASM_HASH}`);
const salt = randomBytes(32);
const deployOp = Operation.createCustomContract({
  address: new Address(pub),
  wasmHash: Buffer.from(WASM_HASH, "hex"),
  salt,
});
let acct = await server.getAccount(pub);
let deployTx = new TransactionBuilder(acct, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
  .addOperation(deployOp).setTimeout(120).build();
const deployed = await submit(deployTx, "deploy");
const newId = Address.fromScVal(deployed.returnValue).toString();
console.log(`NEW POOL: ${newId}  (deployTx ${deployed.hash}, ledger ${deployed.ledger})`);

// --- 2) Initialize (depth, native SAC, withdraw vk) — vk encoding from pool-init.mjs ---
const P = 0x1a0111ea397fe69a4b1ba7b6434bacd764774b84f38512bf6730d2a0f6b0f6241eabfffeb153ffffb9feffffffffaaabn;
const feBE = (d) => Buffer.from((((BigInt(d) % P) + P) % P).toString(16).padStart(96, "0"), "hex");
const g1 = (p) => Buffer.concat([feBE(p[0]), feBE(p[1])]);
const g2 = (p) => Buffer.concat([feBE(p[0][1]), feBE(p[0][0]), feBE(p[1][1]), feBE(p[1][0])]);
const vk = JSON.parse(readFileSync(resolve(here, "../artifacts/withdraw_vk.json"), "utf8"));
const bytes = (b) => xdr.ScVal.scvBytes(b);
const entry = (k, v) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(k), val: v });
const vkScVal = xdr.ScVal.scvMap([
  entry("alpha", bytes(g1(vk.vk_alpha_1))),
  entry("beta", bytes(g2(vk.vk_beta_2))),
  entry("delta", bytes(g2(vk.vk_delta_2))),
  entry("gamma", bytes(g2(vk.vk_gamma_2))),
  entry("ic", xdr.ScVal.scvVec(vk.IC.map((p) => bytes(g1(p))))),
]);
const initOp = new Contract(newId).call(
  "initialize",
  new Address(NATIVE_SAC).toScVal(),
  xdr.ScVal.scvU32(DEPTH),
  vkScVal,
);
acct = await server.getAccount(pub);
let initTx = new TransactionBuilder(acct, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
  .addOperation(initOp).setTimeout(120).build();
const inited = await submit(initTx, "initialize");
console.log(`initialized (initTx ${inited.hash}, ledger ${inited.ledger})`);

// --- 3) Verify it reads back as a fresh depth-DEPTH tree, 0 leaves ---
const instKey = xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
  contract: new Address(newId).toScAddress(),
  key: xdr.ScVal.scvLedgerKeyContractInstance(),
  durability: xdr.ContractDataDurability.persistent(),
}));
const res = await server.getLedgerEntries(instKey);
const storage = res.entries[0].val.contractData().val().instance().storage() ?? [];
const read = {};
for (const e of storage) {
  const k = scValToNative(e.key());
  const name = Array.isArray(k) ? k[0] : k;
  if (name === "Depth" || name === "NextIndex") read[name] = Number(scValToNative(e.val()));
}
console.log(`verify: depth=${read.Depth} nextIndex=${read.NextIndex} (expect ${DEPTH} / 0)`);
if (read.Depth !== DEPTH || read.NextIndex !== 0) throw new Error("post-init verification failed");

// --- 4) Record ---
const record = {
  network: "testnet",
  poolContractId: newId,
  tokenSac: NATIVE_SAC,
  tokenAsset: "native",
  depth: DEPTH,
  deployLedger: deployed.ledger,
  deployTx: deployed.hash,
  initTx: inited.hash,
  wasmHash: WASM_HASH,
  note: `ShieldedPool redeployed (fresh instance of wasm ${WASM_HASH.slice(0, 8)}…) — previous pool ${prev.poolContractId} filled to ${2 ** DEPTH}/${2 ** DEPTH} leaves (TreeFull, Error #3). depth-${DEPTH} tree (#74). Demo-grade trusted setup, testnet only.`,
};
writeFileSync(deployPath, JSON.stringify(record, null, 2) + "\n");
console.log(`\nwrote ${deployPath}`);
console.log(JSON.stringify(record, null, 2));
console.log(`\nNEXT: set POOL_CONTRACT_ID=${newId} on staging (Railway web+worker) and in lib/env.ts default; then verify with: pnpm pool:demo`);
