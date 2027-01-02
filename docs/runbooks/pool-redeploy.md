# Runbook: redeploy the ShieldedPool when it fills up (`TreeFull`, Error #3)

## When to run this

Pool-rail deposits (`/pool`, `/pool/batch`) fail with:

```
HostError: Error(Contract, #3)   # #3 = TreeFull
```

The `ShieldedPool` Merkle tree is **fixed-size: depth 4 → 2⁴ = 16 leaves, ever**.
The on-chain `NextIndex` is monotonic and never resets, so once 16 deposits have
been made every further `deposit` reverts with `TreeFull` — after the SAC transfer,
but the whole tx reverts atomically, so **no funds are lost**. As of the app-side
guard (PR #180) users see a clean `409 "Shielded pool full"` instead of the raw
HostError, but the pool still has to be **redeployed** to accept new deposits.

> **This does not increase capacity.** A fresh pool is still depth-4 (16 leaves)
> and will refill after 16 more pool-rail disbursements. Raising the anonymity set
> needs a new withdraw circuit + trusted setup (the depth is compiled into
> `Withdraw(4)` and its Groth16 vk; MiMC's ~19M CPU/level caps a deposit at depth 5
> — depth 6 ≈ 115M exceeds Soroban's 100M/tx budget). Tracked separately.

**Also run it** when the app answers `503 "Shielded pool unavailable"`: the RPC keeps deposit
events for about 7 days, and once any deposit of the current pool is older than that, its claims
can no longer be verified. The script's `note` assumes the pool filled up; correct it in
`zk/pool-deploy.json` if that was not the reason.

## Prerequisites

- `stellar` CLI installed and configured for testnet.
- The funded testnet key used to sign pool txs — the value of `STELLAR_SOURCE_SECRET`
  for the target environment (staging: Railway env). It must hold XLM for fees.
- Repo checked out; `pnpm install` done.

Export them once for the session:

```bash
export STELLAR_SOURCE_SECRET=S...            # the staging pool signer
export STELLAR_RPC_URL=https://soroban-testnet.stellar.org
```

## Fast path: one command

`zk/scripts/pool-redeploy.mjs` does Steps 1–4 below in one shot — deploys a fresh
instance of the installed wasm hash, initializes it (depth 4, native SAC, existing
vk), verifies it reads back as `0/16`, and rewrites `zk/pool-deploy.json`:

```bash
node --env-file=.env zk/scripts/pool-redeploy.mjs
# → prints the NEW pool id + deploy/init tx hashes, updates zk/pool-deploy.json
```

Then do **Step 3** (repoint the app — Railway env + `lib/env.ts` default) and
**Step 4** (`pnpm pool:demo`). The manual steps below document what the script does
and the archived-wasm fallback.

---

## Step 1 — Deploy a fresh pool instance (reuse the existing wasm)

The pool wasm is already installed on testnet
(`wasmHash: e60b7cd300b451c0c24db14e2dfaf577aceffd4c94ad3571bae9a4cc6880eea9`,
recorded in `zk/pool-deploy.json`). Deploying a **new instance of the same hash**
means identical, unchanged contract code — no rebuild, no drift:

```bash
stellar contract deploy \
  --wasm-hash e60b7cd300b451c0c24db14e2dfaf577aceffd4c94ad3571bae9a4cc6880eea9 \
  --source "$STELLAR_SOURCE_SECRET" \
  --network testnet
# → prints the NEW contract id (C...) and a deploy tx hash. Save both.
export POOL_CONTRACT_ID=C...NEW...
```

<details>
<summary>If the deploy fails because the wasm hash was archived (TTL expired)</summary>

Rebuild + re-upload the same code, then deploy the resulting hash:

```bash
cd zk/verifier
stellar contract build --features pool           # → target/wasm32v1-none/release/groth16_verifier.wasm
stellar contract upload \
  --wasm target/wasm32v1-none/release/groth16_verifier.wasm \
  --source "$STELLAR_SOURCE_SECRET" --network testnet   # → prints new wasm hash
cd ../..
stellar contract deploy --wasm-hash <new-hash> --source "$STELLAR_SOURCE_SECRET" --network testnet
```

Record the new wasm hash in `zk/pool-deploy.json` too.
</details>

## Step 2 — Initialize (depth 4, native XLM SAC, existing withdraw vk)

`pool-init.mjs` reuses the committed depth-4 verifying key
(`zk/artifacts/withdraw_vk.json`) and defaults `POOL_DEPTH=4`. Do **not** change
the depth — it must match the withdraw circuit/vk.

```bash
POOL_CONTRACT_ID="$POOL_CONTRACT_ID" \
STELLAR_SOURCE_SECRET="$STELLAR_SOURCE_SECRET" \
  node zk/scripts/pool-init.mjs
# → { "pool": "...", "token": "CDLZ...", "depth": 4, "initTx": "...", "ok": true }
```

Save the `initTx`. (A second run is safe — it reverts with `AlreadyInitialized`.)

## Step 3 — Point the app at the new pool

Three places (the app prefers the env var; the JSON is the source of truth for the
deploy record, and its `deployLedger` is where the deposit scan of that pool starts).
The env var and the code can be switched in either order:

1. **Railway (staging) env** — set `POOL_CONTRACT_ID` to the new id and redeploy
   the web + worker services. This is the runtime switch.
2. **`zk/pool-deploy.json`** — update `poolContractId`, `deployTx`, `initTx`, and
   `deployLedger` (the ledger the deploy tx landed in — see below), and the `note`.
3. **`lib/env.ts`** — update the `POOL_CONTRACT_ID` default so local/other envs and
   tests that don't set the env var also point at the live pool.

Find the deploy ledger for the JSON:

```bash
# Using the deploy tx hash from Step 1:
curl -s "$STELLAR_RPC_URL" -H 'Content-Type: application/json' -d '{
  "jsonrpc":"2.0","id":1,"method":"getTransaction","params":{"hash":"<deployTx>"}
}' | python3 -c 'import sys,json; print("deployLedger:", json.load(sys.stdin)["result"]["ledger"])'
```

## Step 4 — Verify end-to-end

```bash
pnpm pool:demo    # funds fresh accounts, does a real deposit → withdraw against
                  # the pool in zk/pool-deploy.json, asserts off-chain root ==
                  # on-chain get_root and that the withdraw pays out + blocks replay
```

Then, on staging, run one real `/pool` deposit and one `/pool/batch` to confirm
the `409` is gone and leaves are being inserted (index 0, 1, …).

## Notes on re-seeding

The DB seed's pool-rail rows (`payoutMethod: POOL_WALLET`) use **placeholder**
commitments (`demoTx(...)`), not real on-chain deposits, so a fresh empty pool
needs **no** DB re-seed — existing demo rows are unaffected. Only genuine deposits
made through the live UI consume leaves. Budget those 16 leaves accordingly during
a demo (each `/pool` deposit and each `/pool/batch` receiver = one leaf).

## What consumes a leaf

| Action | Leaves used |
|---|---|
| `/pool` single deposit | 1 |
| `/pool/batch` with N receivers | N |
| DB seed pool rows | 0 (placeholder commitments) |

At depth 4 that is **16 total** before the next `TreeFull`. Plan demos around it,
or run this runbook again.
