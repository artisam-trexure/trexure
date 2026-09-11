# Stellar Private Payments (SPP) rail

Trexure can move value through **Stellar Private Payments** — Nethermind's
official privacy-pool primitive for Stellar (Groth16 over BN254, Circom
circuits, Soroban contracts, developer preview on testnet) — as a confidential
rail **alongside** our own reference implementation (`lib/pool/**`,
`zk/verifier`). Epic #266; the feasibility spike is written up on #223.

| | Trexure pool (`lib/pool`) | SPP |
|---|---|---|
| Curve / verifier | BLS12-381, Soroban host functions, ours | BN254, Circom Groth16 verifier, Nethermind's |
| Anonymity set (testnet, Sep 2026) | 16 leaves (depth-4) | ~2,900 notes and growing (shared, ecosystem-wide) |
| Compliance | tenant view key (disclosure) | ASP allowlist/blocklist proofs + pool-admin Global View Key + selective-disclosure receipts |
| Custody | server-signed | server-side operator identity (see below) |
| Audit status | unaudited demo | unaudited developer preview, not mainnet-approved |
| History | our own indexer (Postgres) | RPC events (~7 days) + bootnode archive |

Neither changes the mainnet story. SPP is the better *rail*; everything that
makes Trexure a product — reconciliation of the on-chain leg against the fiat
leg, the accountant's receipt, the no-login auditor link, multi-tenant
treasury, HR/payroll, batch disbursement, reports, the anchor off-ramp — sits
above it and is unchanged.

## Custody model (decided in #266)

SPP derives a user's privacy keys (BN254 note key, X25519 encryption key, ASP
blinding) from a **deterministic Ed25519 signature** over the fixed message
`"Privacy Pool Key Derivation [v1]"` (SEP-53). Whoever holds the Stellar secret
can derive them; a wallet UI is the demo app's choice, not the protocol's.

Trexure therefore runs SPP as a **platform operator identity** whose Stellar
secret is `STELLAR_SOURCE_SECRET` — the same account that already signs our
pool transactions. The operator owns the notes in the pool; payouts are
withdrawals (or, when the recipient has registered their own SPP keys,
private transfers) from those notes. Per-tenant operator identities are a
later phase.

## Integration surface

We shell out to the `spp` CLI in `--json` mode (`lib/spp/cli.ts`). It is a
thin wrapper over the Rust SDK with SQLite state per `--data-dir`, and it
signs through `stellar keys` aliases so the secret never enters our process.
The JS SDK is a browser/OPFS build and is not a Node target.

Output contract (verified against v0.1.2, fixtures in `lib/spp/__fixtures__/`):
one pretty-printed JSON result on stdout; JSON log lines on stderr with a final
`Error: …` line on failure; exit 0/1.

## Operator runbook

```bash
# once per host — idempotent
./scripts/spp-setup.sh
# then
ENABLE_SPP_RAIL=true
```

The script installs a pinned `spp` (+ ~52 MB of circuit artifacts), registers
the operator alias in an isolated Stellar CLI config dir, onboards it (derives
keys, registers the public keys in SPP's on-chain address book) and points the
local indexer at a bootnode. `/api/health` then reports `spp: true`.

Env (all defaulted; see `.env.example`): `ENABLE_SPP_RAIL`, `SPP_BIN`,
`SPP_DATA_DIR`, `SPP_STELLAR_CONFIG_DIR`, `SPP_CIRCUITS_DIR`,
`SPP_ACCOUNT_ALIAS`, `SPP_POOL_CONTRACT_ID`, `SPP_BOOTNODE_URL`.

### ⚠ `SPP_DATA_DIR` is a wallet

It holds the operator's **notes** (the funds in the pool) and the derived keys.
Back it up like a wallet; it is gitignored (`.spp/`). Losing it is recoverable
(keys re-derive from the Stellar secret; notes re-sync from chain events) but
only while the bootnode has the history.

### Gotchas learned the hard way

- **`--circuits-dir` must be passed explicitly** — the release binary's default
  points at a GitHub-runner path. The wrapper always passes it.
- **Without a bootnode every command fails `RPC_SYNC_GAP`**: Stellar RPC keeps
  contract events ~7 days; SPP rebuilds pool state from events. The public
  archive `https://bootnode.dev-nethermind.xyz` is fine for dev; self-hosting
  is #270 (a bootnode can forge/omit history — see upstream `docs/bootnode.md`).
- A proof is ~15 s and ~135 MB RSS; an op incl. sync + confirmation is
  13–17 s and costs ~0.016 XLM. One `--data-dir` = one SQLite DB: serialise
  operations per operator (P2 adds the lock).
- The testnet native-XLM pool is policy `blocklist` only — deposits need no
  ASP approval. The EURC pool is `allowlist` and out of scope.

## Licensing

Upstream is Apache-2.0. `tools/circuit-compiler` is GPLv3 (we don't ship it).
**LGPLv3 obligations apply to anyone distributing the compiled circuits** (the
`dist/` WASM/keys) — e.g. bundling them into a browser app. We prove
**server-side**, so we don't distribute them; a legal read is still owed before
any client-side bundle.

## Phases

P1 #267 foundation (this) · P2 #268 payout path · P3 #269 private transfer ·
P4 #270 self-hosted bootnode · P5 #271 positioning.
