# Spike: passkey smart wallets for seedless recipient claims

**Issue:** #200 (part of #185) · **Status:** feasibility note, no code · **Date:** 2026-07

## Question

Can a **non-crypto recipient** claim a Trexure payout with a **biometric** (Face ID /
Touch ID / Windows Hello) — no seed phrase, no wallet extension install — using
Soroban **passkey smart wallets**? And is it worth building for demo day?

## Background (what exists today)

Since **Protocol 21**, Soroban verifies **secp256r1** signatures on-chain.
secp256r1 is the curve WebAuthn/passkeys use, so a contract can authorize actions
against a device passkey instead of an ed25519 seed/secret. This is the basis for
"smart wallets" on Stellar, and the Stellar Foundation has shipped a passkey
feature to mainnet.

The de-facto toolkit is **`passkey-kit`** (kalepail):

- Two contracts — a **factory/deployer** and the **smart-wallet** contract. Stellar
  can't deploy + initialize atomically, so the factory deploys the wallet then
  calls its `initialize` (registering the passkey's secp256r1 public key as a signer).
- A **`passkey-kit` SDK** to create wallets, register/verify passkeys, and build
  contract calls from the browser.
- A **Mercury/Zephyr** indexer program to track wallet contract events client-side.

WebAuthn flow: the browser creates a credential (biometric), the device holds the
private key, and the app gets a public key + assertions to sign transactions — no
key material touches our servers.

## How it maps to Trexure

Today a recipient claims via `ClaimForm` (`app/(receiver)/claim/`):

- **Bank** cash-out → mock PDAX off-ramp (no wallet needed). *Passkeys don't change this.*
- **Wallet** cash-out → the recipient pastes a `G…` address, or (as of #194)
  **connects Freighter** to auto-fill it. `createPoolWithdraw` then withdraws from
  the shielded pool to that address.

The friction passkeys remove: a recipient who has **no Stellar wallet at all**.
Instead of "install Freighter / paste an address," they tap **"Create wallet with
Face ID."** A passkey smart wallet is provisioned; its contract address becomes the
withdrawal destination. That is the literal "connect users to their local economy /
reduce wallet friction" demo beat.

### Where it plugs in

- **Claim page** (`ClaimForm`, wallet method): add a third option — "Create a
  passkey wallet" — alongside "paste address" and "Connect Freighter" (#194). The
  `passkey-kit` SDK runs client-side; the resulting **contract (`C…`) address** is
  the payout destination.
- **Withdraw**: `createPoolWithdraw` (`lib/pool/service.ts`) already pays out to a
  recipient key. A passkey wallet's address is a **contract address (`C…`)**, not
  an ed25519 `G…`, so the pool `withdraw` recipient handling and the `G…`-only
  validation (`walletOk` regex in `ClaimForm`, `StrKey.isValidEd25519PublicKey` in
  `claimWalletPayoutSchema`) must accept a contract address — the main code change.

## Effort & risks

| Area | Assessment |
|---|---|
| On-chain | Feasible on testnet (secp256r1 live). Requires deploying the passkey **factory + wallet** wasm (like our ShieldedPool deploy) + funding relayer for the factory call. |
| Client | `passkey-kit` SDK is browser-only (WebAuthn). Dynamic-import like the Freighter wrapper (#194) to avoid SSR. New dependency. |
| Recipient address type | Payouts must accept a **contract `C…` address**, not just `G…`. Touches `ClaimForm` validation + `claimWalletPayoutSchema` + the pool withdraw recipient path. |
| Indexer | `passkey-kit` expects a Mercury/Zephyr indexer for good UX; for a demo we can poll RPC instead. |
| Testability | WebAuthn can't be exercised in headless CI (same caveat as Freighter #194) — needs manual QA on a real device/browser. |
| Recovery / multisig | Passkey wallets support adding signers for recovery; out of scope for a demo, but a strong story to mention. |

## Recommendation

**Defer the full build; do a scoped demo spike if there's time.** It's the most
compelling "reduce friction" narrative, but the real work isn't the passkey UI — it's
making the **withdrawal path accept a contract (`C…`) recipient** end-to-end, which
touches validation and the pool withdraw. That's a genuine slice, not a doc.

**Smallest viable first step (if pursued):**

1. Land the non-passkey prerequisite first: **accept a contract `C…` address** as a
   wallet payout destination (validation + `createPoolWithdraw`) — independently
   useful and testable, and unblocks any smart-wallet.
2. Add a client-only `passkey-kit` wrapper (dynamic import, mirroring
   `lib/wallet/freighter.ts`) with a "Create passkey wallet" button that yields the
   `C…` address.
3. Deploy the passkey factory/wallet wasm to testnet; wire the button → address →
   existing withdraw. Manual QA on a real device.

For **demo day**, if time is short, the Freighter connect (#194) already delivers a
credible "reduce friction" moment; passkeys are the aspirational follow-up.

## Sources

- [Smart Wallets — Stellar Docs](https://developers.stellar.org/docs/build/apps/smart-wallets)
- [Introducing the Stellar Passkey feature (mainnet) — stellar.org](https://stellar.org/blog/foundation-news/introducing-the-new-stellar-passkey-feature-seamless-web3-smart-wallet-functionality-on-mainnet)
- [kalepail/soroban-passkey (demo)](https://github.com/kalepail/soroban-passkey)
- [WebAuthn smart wallet contract interface — stellar-protocol discussion #1499](https://github.com/stellar/stellar-protocol/discussions/1499)
- [Building a Passkey-Enabled Smart Wallet on Stellar — Cheesecake Labs](https://cheesecakelabs.com/blog/building-a-passkey-enabled-smart-wallet-on-the-stellar-network/)
