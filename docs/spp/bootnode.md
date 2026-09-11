# Self-hosted SPP bootnode (P4, #270)

Part of epic #266 (Stellar Private Payments as the confidential rail). The
rail's overview, custody model and operator runbook live in `README.md` in
this directory (P1, #267); this page covers the event archive.

## Why

SPP rebuilds pool state from contract events, and Stellar RPC keeps them for
~7 days (`ledgerRetentionWindow` 120,960 ledgers on the SDF testnet RPC). An
operator that syncs later than that fails `RPC_SYNC_GAP` — the #223 spike hit
this on its very first command. Upstream's answer is the **bootnode**: a
narrow JSON-RPC service (`getEvents`, `getLatestLedger`, `/healthz`) that
archives every event of its compiled-in deployment (enabled pools + ASP
membership + public-key registry) into Postgres from the pools' deployment
ledger onward, serves everything with `ledger < tip − 5 days`, and answers the
first request inside that window with a `-32002` handoff (`data.fromLedger`)
so the client continues on its main RPC.

Relying on Nethermind's dev instance (`https://bootnode.dev-nethermind.xyz`)
means trusting a third party with the history our payouts are reconstructed
from — by their own docs a bootnode can forge, omit or censor events and can
observe our sync timing. So we run our own.

## Run it

```bash
docker compose --profile spp up -d bootnode      # first build compiles Rust, ~10 min
curl -s localhost:8080/healthz
# then point the operator at it (or re-run scripts/spp-setup.sh with the env set):
SPP_BOOTNODE_URL=http://localhost:8080
spp config set-bootnode http://localhost:8080
```

Nothing under the `spp` compose profile starts by default; a plain
`docker compose up` is unchanged.

- **Pinned**: the image builds from the upstream repo at a fixed commit (see
  `docker-compose.yml`). The contract set it indexes is `include_str!`-ed from
  that commit's `deployments/testnet/deployments.json` — bump the ref when the
  pool is redeployed. It only answers the exact `getEvents` filter for that
  contract set with topics `**`; anything else is `unsupported filters`.
- **Own Postgres** (`bootnode-db`, no host port; volume `bootnodepg`):
  upstream's migrations stay out of our schema.
- **Backfill starts at the pools' deployment ledger — which the public RPC no
  longer retains.** A fresh archive therefore cannot bootstrap from the public
  RPC alone (it loops on `startLedger must be within the ledger range`). Seed
  it from another archive first, then switch to the public RPC; the indexer
  persists its cursor, so the switch is seamless:

  ```bash
  # phase 1 — one-time backfill from an existing archive (Nethermind's, or our staging one)
  BOOTNODE_UPSTREAM_RPC_URL=https://bootnode.dev-nethermind.xyz docker compose --profile spp up -d bootnode
  # …until the logs show "-32002 … retention_threshold" (it has reached the other archive's cutoff; ~20 s for the current pool)
  # phase 2 — normal operation from the public RPC, resuming at the persisted cursor
  docker compose --profile spp up -d bootnode
  # …until the logs show "archive ready: ingestion crossed retention cutoff"; /healthz turns from "warming up" to "ok"
  ```

  This is the one moment we trust a third-party archive — and it is exactly
  what `scripts/spp-bootnode-verify.mjs` checks afterwards over the overlap
  window. After that, the archive is self-sustaining (keep it running; a gap
  longer than the RPC's retention would need re-seeding).
- **Staging / public**: put it behind the platform's HTTPS proxy on :8080, or
  use upstream's ACME mode (`BOOTNODE_DOMAIN` + `BOOTNODE_ACME_EMAIL`, bind
  :443, drop `BOOTNODE_DEV` / `BOOTNODE_INSECURE_HTTP`). Rate-limited (50 rps,
  burst 100) by default.

## Verify it

```bash
node scripts/spp-bootnode-verify.mjs            # BOOTNODE_URL defaults to http://localhost:8080
```

Compares `getEvents` between the archive and the public RPC over their
overlap — from the RPC's oldest retained ledger to the bootnode's cutoff — and
fails on any event that is missing, extra or differs. It also reports the
`-32002` handoff when the range enters the retention window. Run it after the
backfill and periodically on staging. On 2026-09-11: Nethermind's instance
348/348 events, 0 discrepancies; our self-hosted one 344/344, 0 discrepancies
(the window had moved by a few ledgers). And the real test: a brand-new
operator data dir synced the whole pool history through our archive in 15 s —
no `RPC_SYNC_GAP` — and recovered its notes.

## Trust model, in one line

The bootnode only ever affects **sync** (what notes the operator believes it
has); every transaction is still verified by the pool contract on-chain. A bad
archive can make us miss or mis-see notes — it cannot forge a withdrawal.
