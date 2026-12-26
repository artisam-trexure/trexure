# Zero-Knowledge Proofs — Trexure

Trexure uses a **real Groth16 zero-knowledge proof** verified **on-chain** by a
Soroban contract on the Stellar testnet. Nothing here is mocked: proofs are
generated with snarkjs and verified by BLS12-381 pairing checks inside a deployed
contract.

## The statement
> "I know `(secret, blinding)` that open the public commitment
> `C = secret² + blinding` (mod r)."

Only a holder of the tenant **view key** can reproduce `(secret, blinding)` — they
are derived as `Hash(tag ‖ viewKey ‖ intentId) mod r` (see `lib/zk/commit.ts`).
The secret never leaves the server and never goes on-chain; only the commitment
(`proofHash`) and the proof are public. This binds the privacy claim to the same
view key that decrypts the payload.

## Pipeline
1. **Circuit** — `zk/circuits/commit.circom`, compiled with circom over **BLS12-381**
   (`-p bls12381`) so the proof can be verified with Soroban's BLS host functions.
2. **Trusted setup** — Groth16 (`snarkjs`), producing the proving key
   (`zk/artifacts/commit_final.zkey`) and verifying key (`zk/artifacts/vk.json`).
3. **Prover** — `lib/zk/groth16.ts` (`proveCommitment`) runs snarkjs server-side.
4. **Verifier contract** — `zk/verifier/` is a Soroban contract that runs the
   Groth16 multi-pairing check via `env.crypto().bls12_381()`. Deployed to testnet;
   the id + wasm hash + encoding are recorded in `zk/deploy.json`.
5. **On-chain verify** — `lib/zk/groth16.ts` (`verifyProofOnChain`) encodes the
   proof and simulates `verify` against the contract (read-only, never mocked).

## snarkjs → Soroban encoding (the fiddly part)
Locked by brute-forcing a known-good proof on-chain (`zk/scripts/onchain-verify.mjs`):
- Field elements: **big-endian**, 48 bytes (Fp) / 32 bytes (Fr).
- G1 = `x ‖ y` (96 bytes); G2 Fp2 components are **c1-first** (`x.c1 ‖ x.c0 ‖ y.c1 ‖ y.c0`, 192 bytes).
- Proof `A` is **negated off-chain** so the contract does a single
  `pairing_check([-A, α, vk_x, C], [B, β, γ, δ]) == 1`.

## Where it runs in the app
- **Seed** sets the sample payment's `proofHash` to the real commitment.
- **`POST /api/payments/[id]/verify-proof`** regenerates the proof from the view key
  and verifies it on-chain — surfaced by the **"Verify proof on-chain"** button on
  the payment page.
- **`shield`** (new payments) generates a real proof when `ZK_PROVING=live`
  (`lib/zk/index.ts`); otherwise it uses a clearly-labeled AES-wrap fallback and
  **never fakes verification**.
- **`ZK_PROVING` defaults to `live`** (#46), validated in `lib/env.ts` as
  `"live" | "fallback"` and read via `env.ZK_PROVING` (not raw `process.env`). So
  a **user-created** payment — not just the seed — gets a real-commitment
  `proofHash` and its **"Verify proof on-chain"** returns `{ verified: true }`.
  Live proving needs `zk/artifacts/*` (committed) and a funded
  `STELLAR_SOURCE_SECRET`; if the artifacts are missing at runtime, `shield`
  catches the error and falls back with a clear log rather than crashing the
  request. Set `ZK_PROVING=fallback` for offline/CI or when no key is available.

## Reproduce / demo
```bash
# Toolchain: circom, snarkjs, stellar CLI, rustup wasm32v1-none target.
pnpm zk:demo        # generate a fresh proof, verify on testnet, show tampered → false
```
Env: `ZK_CONTRACT_ID` (from `zk/deploy.json`), a funded `STELLAR_SOURCE_SECRET`,
`ZK_PROVING=live` to enable real proving in `shield`.

## The `shielded_transfer` entrypoint (new-payment path)

The same deployed contract also exposes `shielded_transfer(sender, intent_id,
amount, source_asset, commitment)` — a **commitment recorder** used by new-payment
submission (`buildAndSubmitPrivatePayment`). It publishes a contract event with
`topics = (intent_id,)` and `data = (sender, commitment)` (the commitment is the
payment's `proofHash`; contracts deployed before #285 published it alone);
the watch-onchain worker confirms the payment from that event. It does NOT move
tokens and keeps no note/nullifier state — it anchors the payment intent
on-chain honestly without claiming to be a privacy pool.

**Deploy note:** nothing reads `zk/deploy.json` at runtime — the app resolves the
contract from `env.ZK_CONTRACT_ID` only (`deploy.json` is consumed by
`zk/scripts/zk-demo.mjs`). After a redeploy you must update `ZK_CONTRACT_ID`
*everywhere it is set outside this repo* (local `.env`, Railway `web` + `worker`
services). A stale id keeps hitting the pre-fix "non-existent contract function
shielded_transfer" failure even though `pnpm zk:demo` (which reads `deploy.json`)
still passes, so the drift is easy to miss.

**Scope / trust:** `sender` must authorize the call (`require_auth`, #285), and
the watcher accepts only events recorded by the platform operator account. Each
`intent_id` can be recorded once, whoever the sender is (#287): a repeat fails
with `VerifierError::AlreadyRecorded` (contract error `#1`) and publishes no
event. `is_recorded(intent_id)` reads that state and needs no authorization. An
account that learns an id before it is recorded could use it up, which refuses
that payment; ids are random 128-bit values, and the payment can be made again
with a new one. The record's TTL is extended once, when it is created, to the
network maximum (about 180 days on testnet). No funds move through this entrypoint.

## Redeploy the verifier (testnet)
```bash
node --env-file=.env zk/scripts/verifier-deploy.mjs     # build, upload, deploy, rewrite zk/deploy.json
node --env-file=.env zk/scripts/verifier-evidence.mjs   # normal payment, refused repeat, refused unauthorized call
```
Then switch `ZK_CONTRACT_ID` on `web` and `worker`. If the contract interface changed, do it together with the
app version that needs it: the wrong pairing makes payment creation fail. `zk/deploy.json` keeps replaced
contracts under `previous` for rollback.

## Honesty
The circuit is intentionally minimal (knowledge-of-opening of a commitment) — the
*cryptographic machinery* is what's real: a genuine Groth16 proof, a genuine
on-chain BLS12-381 pairing verification, and a tampered statement is rejected
(`false`). A richer privacy-pool circuit can be swapped in behind the same
prove/verify interface.
