#!/usr/bin/env bash
# Operator bootstrap for the Stellar Private Payments rail (#267, epic #266).
#
# Idempotent: safe to re-run. Installs a pinned `spp` CLI, registers the
# platform operator identity (derived from STELLAR_SOURCE_SECRET) with the
# Stellar CLI, onboards it to SPP (derives privacy keys, registers the public
# keys on-chain) and points the local indexer at a bootnode archive.
#
# Reads the same env the app reads (.env is sourced if present):
#   STELLAR_SOURCE_SECRET   required — the operator's Stellar secret (S…)
#   SPP_VERSION             default v0.1.2
#   SPP_BIN                 default spp          (on PATH after install)
#   SPP_DATA_DIR            default .spp/data
#   SPP_STELLAR_CONFIG_DIR  default .spp/stellar
#   SPP_CIRCUITS_DIR        default ~/.local/share/stellar-private-payments/circuits
#   SPP_ACCOUNT_ALIAS       default trexure-op
#   SPP_BOOTNODE_URL        default https://bootnode.dev-nethermind.xyz
#
# ⚠ $SPP_DATA_DIR holds the operator's NOTES (= the money) and derived keys.
#   Back it up like a wallet; never commit it (.spp/ is gitignored).
set -euo pipefail

cd "$(dirname "$0")/.."
# Load .env without `source` (values may contain spaces / shell metacharacters).
if [ -f .env ]; then
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in ''|'#'*) continue ;; esac
    key="${line%%=*}"; val="${line#*=}"
    val="${val%\"}"; val="${val#\"}"
    [ -n "${!key:-}" ] || export "$key=$val"
  done < .env
fi

: "${STELLAR_SOURCE_SECRET:?STELLAR_SOURCE_SECRET is required}"
SPP_VERSION="${SPP_VERSION:-v0.1.2}"
SPP_BIN="${SPP_BIN:-spp}"
SPP_DATA_DIR="${SPP_DATA_DIR:-.spp/data}"
SPP_STELLAR_CONFIG_DIR="${SPP_STELLAR_CONFIG_DIR:-.spp/stellar}"
SPP_CIRCUITS_DIR="${SPP_CIRCUITS_DIR:-$HOME/.local/share/stellar-private-payments/circuits}"
SPP_CIRCUITS_DIR="${SPP_CIRCUITS_DIR/#\~/$HOME}"
SPP_ACCOUNT_ALIAS="${SPP_ACCOUNT_ALIAS:-trexure-op}"
SPP_BOOTNODE_URL="${SPP_BOOTNODE_URL:-https://bootnode.dev-nethermind.xyz}"

export PATH="$PWD/.localbin:$HOME/.local/bin:$PATH"

# 1. Stellar CLI (signing + key storage). The app already pins one in .localbin.
if ! command -v stellar >/dev/null 2>&1; then
  echo "✗ stellar CLI not found on PATH (expected .localbin/stellar). Install: https://developers.stellar.org/docs/tools/cli/install-cli" >&2
  exit 1
fi

# 2. spp CLI, pinned. The installer also provisions the circuit artifacts (~52 MB).
if ! command -v "$SPP_BIN" >/dev/null 2>&1 || [ "$("$SPP_BIN" --version | awk '{print "v"$2}')" != "$SPP_VERSION" ]; then
  echo "→ installing spp $SPP_VERSION"
  curl -fsSL https://nethermindeth.github.io/stellar-private-payments/install.sh | sh -s -- --version "$SPP_VERSION"
fi
[ -f "$SPP_CIRCUITS_DIR/policy_tx_2_2_proving_key.bin" ] || { echo "✗ circuits missing at $SPP_CIRCUITS_DIR" >&2; exit 1; }
echo "✓ $("$SPP_BIN" --version) — circuits at $SPP_CIRCUITS_DIR"

# 3. Operator identity in an isolated Stellar CLI config dir.
mkdir -p "$SPP_DATA_DIR" "$SPP_STELLAR_CONFIG_DIR"
if ! stellar keys public-key "$SPP_ACCOUNT_ALIAS" --config-dir "$SPP_STELLAR_CONFIG_DIR" >/dev/null 2>&1; then
  echo "→ registering operator alias $SPP_ACCOUNT_ALIAS"
  printf '%s\n' "$STELLAR_SOURCE_SECRET" | stellar keys add "$SPP_ACCOUNT_ALIAS" --secret-key --config-dir "$SPP_STELLAR_CONFIG_DIR" >/dev/null
fi
OPERATOR="$(stellar keys public-key "$SPP_ACCOUNT_ALIAS" --config-dir "$SPP_STELLAR_CONFIG_DIR" 2>/dev/null)"
echo "✓ operator $SPP_ACCOUNT_ALIAS = $OPERATOR"

spp_() { "$SPP_BIN" --json --data-dir "$SPP_DATA_DIR" --stellar-config-dir "$SPP_STELLAR_CONFIG_DIR" --circuits-dir "$SPP_CIRCUITS_DIR" "$@"; }

# 4. Bootnode FIRST — without it every command fails RPC_SYNC_GAP (7-day RPC retention).
spp_ config set-bootnode "$SPP_BOOTNODE_URL" >/dev/null 2>&1 || true

# 5. Onboard: accept the disclaimer, derive privacy keys from a deterministic
#    Ed25519 signature over "Privacy Pool Key Derivation [v1]", register the
#    public keys in the on-chain address book. `spp keys` succeeding == onboarded.
if ! spp_ keys --account "$SPP_ACCOUNT_ALIAS" >/dev/null 2>&1; then
  echo "→ onboarding $SPP_ACCOUNT_ALIAS (derive keys + on-chain registration)"
  spp_ onboard --account "$SPP_ACCOUNT_ALIAS" --accept --register >/dev/null 2>&1
fi
echo "✓ onboarded: $(spp_ keys --account "$SPP_ACCOUNT_ALIAS" 2>/dev/null | tr -d '\n' | sed 's/ //g' | cut -c1-120)…"

# 6. Prove the whole chain works: sync via the bootnode and print the overview.
spp_ overview --account "$SPP_ACCOUNT_ALIAS" 2>/dev/null
echo "✓ SPP operator ready. Set ENABLE_SPP_RAIL=true to turn the rail on."
