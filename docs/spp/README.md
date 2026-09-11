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

## What stays ours

SPP is a **rail**. It does not do any of this, and none of it changes when the
rail underneath is swapped:

- automatic reconciliation of the on-chain leg against the fiat leg into one
  settled payment (`intentId` stays off-chain; the leg keys on txHash /
  recipient / amount, which SPP exposes);
- the Stripe-style **receipt** an accountant can use, and its PDF;
- the no-login **auditor disclosure link** that re-verifies a single payment;
- multi-tenant treasury SaaS, HR/payroll (statutory deductions, payslips,
  employee portal), batch disbursement, reporting;
- the anchor integration and fiat off-ramp.

"Private to the world, provable to your auditor": SPP delivers the first half
far better than a pool we run alone; the second half is entirely this layer.

## Custody model (decided in #266)

SPP derives a user's privacy keys (BN254 note key, X25519 encryption key, ASP
blinding) from a **deterministic Ed25519 signature** over the fixed message
`"Privacy Pool Key Derivation [v1]"` (SEP-53). Whoever holds the Stellar secret
can derive them; a wallet UI is the demo app's choice, not the protocol's.

Trexure runs SPP as a **platform operator identity** whose Stellar secret is
`STELLAR_SOURCE_SECRET` — the same account that already signs our pool
transactions — and, with `SPP_PER_TENANT_IDENTITIES=true` (#278), as **one
identity per tenant**: a fresh Stellar keypair is generated on the tenant's
first SPP deposit, stored AES-GCM-encrypted under `MASTER_ENCRYPTION_KEY`
(`TenantSppIdentity`, same envelope as `ViewKey`), registered as a `stellar
keys` alias `tenant-<tenantId>` in `SPP_STELLAR_CONFIG_DIR`, given its own
`spp` data dir (`$SPP_DATA_DIR/tenants/<tenantId>`), funded (friendbot on
testnet), onboarded and registered. Tenant A's pool notes are then
cryptographically separate from tenant B's and from the operator's; every
payout records which identity holds its note (`Payment.sppIdentityId`, null =
operator), and the withdraw pays from that identity — so rows funded before the
flag keep working from the operator wallet.

**Fees.** Upstream added `--sign-as` (a separate fee-payer account) on
2026-09-10, *after* the pinned `cli-v0.1.2` release. `lib/spp/cli.ts` detects
it from `spp --help` once per process: when present, the platform operator
pays every tenant transaction's fee while the tenant owns the notes; when
absent, the tenant identity pays from its own public balance — fund it on
mainnet with `topUpTenantIdentity(tenantId, amountXlm)` (a classic payment
from the operator). Deposits also come from the tenant identity's public
balance, so the same top-up covers them.

**Two operational consequences of per-tenant identities:**

- The **web and worker processes need the Stellar CLI on `PATH`** (not just
  the one-time setup script): provisioning a tenant runs `stellar keys add`
  from the app. The repo pins one at `.localbin/stellar`; on the platform put
  it on the service's `PATH` (staging checklist § E).
- `SPP_STELLAR_CONFIG_DIR` holds every identity's secret **in plaintext**
  (`identity/<alias>.toml` — that is how `stellar keys add` stores it; the AES
  envelope protects only the database copy). Treat that directory, and every
  data dir under `SPP_DATA_DIR`, as a wallet: `0700`, on an encrypted volume,
  never in an image layer, backed up together with the database (the secrets
  are recoverable from the DB; the notes re-sync from chain via the bootnode).
- An identity that has funded payments **cannot be deleted** (`ON DELETE
  RESTRICT`): its notes are live money. If it ever needs retiring, drain it
  first.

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

## How money moves on the SPP rail (P2, #268)

The product paths — batch disbursement, payroll, receiver claims — call two
rail-aware service functions in `lib/pool/service.ts`:

- **`createRailDeposit(amount)`** — on SPP: `spp deposit` from the operator's
  public balance into the pool (the operator's note IS the pool balance), then
  mint a fresh **Trexure note** used purely as the claim credential. The
  Payment row is keyed on the Trexure note's commitment exactly as on our own
  pool, so the claim flow (claim link, receiver login, in-app inbox) is
  unchanged; the SPP facts (`sppCommitment`, `sppDepositTxHash`) sit beside it
  and `rail = SPP` says which pool holds the money.
- **`createRailWithdraw({ payment, note, recipient })`** — dispatches on the
  **Payment's** rail, not the flag, so switching rails keeps paying old rows
  from the pool that has their funds. On SPP: `spp withdraw --to <recipient>`
  spends whichever operator notes cover the amount (2-in/2-out with change) —
  deposits and withdrawals are not 1:1 on-chain. There is no on-chain nullifier
  tied to the Trexure note, so **the Payment row is the nullifier set**: the
  claim is marked atomically (`poolNullifierHash` null → set) before the
  withdraw. It is rolled back **only on a clean pre-submission failure** (the
  CLI exited non-zero without ever logging a submitted tx). On a **timeout**
  (killing the CLI mid-confirmation does not un-submit its transaction) or a
  failure after `transaction_submitted`, `runSpp` throws
  `SppOutcomeUnknownError` and the claim **stays locked**: the caller gets a
  distinct 502 "Payout outcome unknown … do not retry", and an error log with
  the paymentId + txHash for an operator to reconcile. A concurrent second
  claim gets 409 either way. Reading the ledger back from RPC is best-effort
  (a `0` ledger on a leg is logged, never a reason to fail a confirmed payout).

  **Reconciliation of locked payouts (#279).** A locked row carries
  `sppPayoutState = PENDING_RECONCILIATION`, the submitted tx hash when the
  CLI got that far, and a lock timestamp. The worker's `spp-reconcile-unknown`
  job (every 5 min) decides rows *with* a hash from chain state: `SUCCESS` →
  settled exactly like the happy path (ONCHAIN leg, `SETTLED`, receipt, audit
  `spp.payout.reconciled.settled`); `FAILED`, or **never seen by Horizon** after
  a 30-minute grace → the claim is **released**. Soroban RPC only retains
  transactions for hours and answers `NOT_FOUND` for anything older — exactly
  what a row locked during a worker outage looks like — so an RPC `NOT_FOUND`
  is always confirmed against Horizon (full history); if neither source can
  answer the row is `UNKNOWN` and is never touched (nullifier/mode cleared, audit
  `spp.payout.reconciled.released`) so the receiver can claim again. Rows
  *without* a hash (killed before submission) and bank-path rows (the off-ramp
  steps after the withdraw never ran) are left for a human: `/admin` lists
  them with **Mark settled** (the hash is verified on-chain first) and
  **Release claim** (retype the payment id + a reason). `/api/health` reports
  `spp.pendingReconciliation` and turns degraded when a row is older than an
  hour. Live E2E: `scripts/spp-reconcile-e2e.mts` (forces a post-submission
  timeout with `SPP_E2E_TIMEOUT_MS`).

**Transfer vs. withdraw (P3, #269).** At claim time the recipient's `G…`
address is looked up in SPP's **public-key registry** (a persistent
`Registration(Address)` entry, read straight from RPC — no CLI, ~100 ms):

- **registered** → `spp transfer --to G…`: a note is created *for the
  recipient* inside the pool. Their public balance does not move; nothing is on
  the public ledger until *they* withdraw. Private at both ends.
- **not registered** → `spp withdraw --to G…`: public XLM to the address (the
  payer is still hidden in the pool).
- the **bank/custody path always withdraws** (`forcePublic`): custody needs
  public XLM to off-ramp, and the operator is itself registered — a transfer
  would hand the note back to ourselves.
- a registry-lookup failure falls back to withdraw (money still arrives;
  logged as `spp.registry_lookup_failed`).

The choice is recorded as `Payment.sppPayoutMode` and surfaced on the receipt
(`pool.payoutMode`). The employee portal's "How you get paid" card tells
employees they can register their address with SPP to receive privately.

The standalone `/pool` cards (single deposit → claim by note, `runPoolDemo`)
stay on our own pool on purpose — they have no Payment row to act as the
nullifier set.

Operations on one operator are serialised (in-process mutex + a Redis lock
`spp:op:<alias>`, 180 s TTL) because one `--data-dir` is one SQLite wallet.

Receipts: the pool-wallet receipt keeps `rail: "pool-wallet"` and gains a
`pool` block — `{ kind: "spp" | "trexure", contractId, depositTxHash?,
commitment? }` — so an auditor can follow both the funding deposit and the
payout on the explorer.

Live E2E (opt-in): `ENABLE_SPP_RAIL=true pnpm exec tsx --conditions=react-server
scripts/spp-e2e.mts` — batch deposit → wallet claim → recipient balance rises →
double-claim 409.

## Phases

P1 #267 foundation (this) · P2 #268 payout path · P3 #269 private transfer ·
P4 #270 self-hosted bootnode · P5 #271 positioning.
