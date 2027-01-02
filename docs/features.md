# Features — shipped log

A running, append-only log of shipped features. One entry per merged change
(newest first). Each entry links the issue/PR and summarizes what landed.

---

## Per-tenant SPP identities — #278

One platform operator owned every tenant's pool notes: fine for a demo, wrong
for a multi-tenant product (one compromised key drains everyone; tenants share
a wallet). SPP keys derive deterministically from a Stellar account's
signature, so one keypair per tenant is one SPP identity per tenant.

**What landed**

- `TenantSppIdentity` (secret AES-GCM under `MASTER_ENCRYPTION_KEY`, alias,
  public key, onboarding state) + `Payment.sppIdentityId` (null = operator);
  registered in `DIRECT_TENANT_MODELS`. Migration `add_tenant_spp_identity`.
- `lib/spp/identity.ts`: `ensureTenantIdentity` — keypair → fund (testnet
  friendbot) → `stellar keys add` (secret via stdin, never argv) → own data
  dir + bootnode → `spp onboard --accept --register`; idempotent at every step
  and resumable after a mid-way failure. `identityForPayment` resolves the
  identity a row was funded from (409 if it belongs to another deployment).
  `topUpTenantIdentity` = classic XLM payment from the operator.
- CLI/rail plumbing: `SppIdentity { account, dataDir, signAs }` threads through
  `runSpp` / deposit / withdraw / transfer / notes; the operator lock is now
  per identity (tenant A's proof no longer waits for tenant B's). `--sign-as`
  is **capability-detected** from `spp --help` (it post-dates the pinned
  release): present → platform pays fees; absent → tenant pays its own.
  `runSpp` now returns `null` for commands that print nothing on success
  (`onboard`), and `runSppRaw` exposes stderr for facts that only appear there.
- Dispatch: `createRailDeposit(…, { tenantId })` funds from the tenant identity
  when `SPP_PER_TENANT_IDENTITIES=true` (default off) and records it;
  `createRailWithdraw` pays from the recorded identity, so older operator-owned
  rows keep working unchanged.
- Tests: 5 identity cases (create/fund/alias-via-stdin/onboard/persist,
  idempotent, no-sign-as, resume half-created, identityForPayment), 3 CLI
  cases (argv, capability detection, missing binary), 3 dispatch cases;
  tenant-isolation suite green with the new model. 164 tests across the touched suites.

**Verified LIVE on testnet** (`scripts/spp-tenants-e2e.mts`): tenant A and a
second tenant B each got their own identity (A resumed from a half-onboarded
row); A's wallet shows only its 2 XLM note, B's only its 3 XLM; A's claim
paid +2 XLM to the recipient **signed by tenant A's account** (fee 0.0166 XLM
from A's balance — `--sign-as` correctly detected as unavailable on
`cli-v0.1.2`); B's wallet untouched.

---

## SPP payouts locked as "outcome unknown": worker reconciliation + admin actions — #279

#273 deliberately keeps a claim **locked** when an SPP payout's outcome cannot
be determined (CLI timeout mid-confirmation, or a non-zero exit after it
logged a submitted tx) — the only way to prevent a double payout. Until now
the only way out was a human reading logs and editing the database.

**What landed**

- Schema: `Payment.sppPayoutState` (`PENDING_RECONCILIATION`),
  `sppPayoutTxHash`, `sppPayoutLockedAt`; set at lock time by
  `createRailWithdraw` (migration `add_spp_payout_reconciliation`).
- `lib/spp/reconcile.ts`: `reconcileUnknownPayouts()` — rows with a hash are
  decided from chain state (`SUCCESS` → settle: ONCHAIN leg + `SETTLED` +
  receipt; `FAILED` or not found after a 30-min grace → release the claim);
  rows without a hash or on the bank path are left for a human; an RPC error
  never releases. `settleLockedPayout` / `releaseLockedPayout` are shared with
  the admin path and audit `spp.payout.reconciled.{settled,released}` with the
  actor.
- Worker: repeatable BullMQ job `spp-reconcile-unknown` every 5 min (no-op
  when the rail is off).
- Admin: `/admin` › "SPP payouts needing reconciliation" table with **Mark
  settled** (`POST /api/admin/spp-payouts/[id]` verifies the tx is `SUCCESS`
  on-chain first) and **Release claim** (dual-control-lite: retype the payment
  id + a reason). Platform-admin + CSRF; bank-path rows offer release only.
- Health: `spp.pendingReconciliation` count; degraded when a row is > 1 h old.
- `sppWithdraw`/`sppTransfer` accept `timeoutMs`; `createRailWithdraw` threads
  `sppTimeoutMs` (used by the E2E to force the lock).
- Tests: 8 DB-backed library cases + 4 route cases.

**Verified LIVE on testnet** (`scripts/spp-reconcile-e2e.mts`): an 11 s ceiling
killed the CLI *before* submission → locked with no hash → worker left it →
admin **release** re-opened the claim (recipient balance unchanged). A 13.5 s /
14 s ceiling killed it *after* `transaction_submitted` → locked with the hash →
pass 1 `NOT_FOUND` inside grace (left) → pass 2 `SUCCESS` → **settled
automatically**: recipient +1 XLM, ONCHAIN leg, receipt. Twice.

---

## SPP framing carried into the SCF materials, judge Q&A and homepage — #277

Follow-up to #271. The README/rails/pitch docs already said "composes with
Stellar Private Payments"; the three documents judges and SCF reviewers
actually read (#208 proposal, #215 intent form, #212 grand-finals Q&A) and the
homepage still carried the older "we built our own pool / in build" framing.

**What landed**

- Comments on **#208**, **#215** and **#212** with quoted-current → drop-in
  replacement text, every claim sourced to the README comparison table /
  `docs/spp/README.md`, keeping the unaudited/testnet-only caveat. #212 also
  gains three new Q&A pairs — *"Did you build your own privacy pool?"*,
  *"SPP is unaudited — aren't you swapping one demo rail for another?"*,
  *"What if SPP changes its API or is abandoned?"* — and a trap note ("we
  composed; we did not replace"). The issue owners lift the text; the bodies
  were not rewritten.
- `homepage/index.html`: one sentence in the "Shielded by default" card naming
  Stellar Private Payments (developer preview) with our reference pool as
  fallback. Verified no horizontal scroll at 320px / 390px.

---

## Stellar Private Payments rail — P5: positioning — "composes with SPP" — #271

Last phase of epic #266. With P1 (#272) merged and the payout path (#273) and
self-hosted bootnode (#274) LGTM'd, the docs and pitch now say what is true:
Trexure **composes with** Stellar's own privacy-pool primitive rather than
reinventing it, and our hand-rolled pool is the published reference
implementation.

**What landed**

- README **Architecture**: Rail A is "live", runs on Stellar Private Payments
  behind `ENABLE_SPP_RAIL`, with a sourced comparison table (curve/verifier,
  anonymity set 16 vs ~2,900, compliance primitives, who maintains
  circuits/keys, custody, history, audit status) and the "what is ours"
  paragraph. **Trexure vs. Confidential Tokens**: the build-vs-reuse decision is
  recorded as made ("compose, don't reinvent"); roadmap paragraph updated.
  **Current state** row for the privacy pool flipped from 🔭 roadmap to ✅ real
  on testnet, with the unaudited/testnet caveat kept.
- `docs/payment-rails.md` status table: Rail A live (own pool or SPP).
- `docs/demo/pitch-deck-script.md`: a ready answer to *"did you build your own
  privacy pool?"* — built one as the reference, then composed with the
  ecosystem primitive; moat is the layer above; caveat volunteered.
- `docs/spp/README.md`: "What stays ours" section (reconciliation, receipt,
  auditor link, multi-tenant treasury, payroll, anchor).
- `.env.example`: the local-bootnode hint promised on #274.

Every number in the comparison table is footnoted to the #223 spike comment or
an upstream source file. SCF/pitch *issues* (#208, #212, #215) are left for
the humans who own those submissions; the README/pitch-script wording is what
they can lift.

---

## Stellar Private Payments rail — P4: self-hosted bootnode — #270

Stellar RPC retains contract events ~7 days (120,960 ledgers on the SDF
testnet RPC) and SPP rebuilds pool state from events, so any operator that
syncs later fails `RPC_SYNC_GAP`. Upstream's answer is the **bootnode** — a
narrow `getEvents`/`getLatestLedger` archive with a `-32002` handoff into the
RPC's retention window. Until now we relied on Nethermind's dev instance, a
single third party that can forge, omit or censor the history our payouts are
reconstructed from.

**What landed**

- `docker-compose.yml`: `bootnode` + `bootnode-db` under the opt-in **`spp`
  compose profile** (`docker compose --profile spp up -d bootnode`; a plain
  `up` is unchanged). The image builds from the upstream repo at a **pinned
  commit** via a git build context — the contract set it indexes is
  compiled in from that commit's `deployments/testnet/deployments.json`. Own
  Postgres, no host port, health check on `/healthz`.
- **Two-phase bootstrap, discovered the hard way:** a fresh archive backfills
  from the pools' *deployment* ledger, which the public RPC no longer has, so
  it cannot start from the public RPC alone. `BOOTNODE_UPSTREAM_RPC_URL` is
  overridable: seed once from an existing archive until it reports the
  `-32002` handoff (~20 s: 6,028 events from ledger 4343843), then restart on
  the public RPC — the indexer resumes from its persisted cursor, reaches the
  tip (7,051 events) and logs "archive ready". Documented in
  `docs/spp/bootnode.md` with the trust model (the archive only affects sync;
  it cannot forge a withdrawal — the pool contract verifies every tx).
- `scripts/spp-bootnode-verify.mjs`: compares `getEvents` between an archive
  and the public RPC over their overlap (RPC oldest retained ledger → bootnode
  cutoff), requesting the exact deployment contract set the bootnode serves,
  and fails on anything missing/extra/differing; reports the handoff.
- Staging checklist section E (bootnode → verify → operator → back up `.spp/`).

**Verified:** cross-check against Nethermind's archive 348/348, against ours
344/344, 0 discrepancies, `-32002` handoff observed at the cutoff; a
**brand-new operator data dir synced the whole pool history through our
bootnode in 14.6 s** and recovered its 15.5 XLM note — the exact scenario that
fails `RPC_SYNC_GAP` without an archive.

---

## Stellar Private Payments rail — P3: private transfer to registered recipients — #269

P2 paid every SPP claim with `spp withdraw --to G…`: the payer is hidden in
the pool, but the credit shows on the recipient's public balance. When the
recipient has onboarded to SPP themselves, `spp transfer` can instead create a
note **for them** inside the pool — nothing lands on the public ledger until
they choose to withdraw. Fully private both ends.

**What landed**

- `lib/spp/rail.ts`: `sppIsRegistered(address)` — a pure RPC read of the
  registry contract's persistent `Registration(Address)` entry (no CLI,
  ~100 ms; new `SPP_REGISTRY_CONTRACT_ID` env, defaulted) — and
  `sppTransfer({amount, recipient})` under the operator lock.
- `lib/pool/service.ts`: `chooseSppPayoutMode(recipient, forcePublic)` →
  `createRailWithdraw` dispatches `transfer` for registered addresses,
  `withdraw` otherwise; the **bank/custody path forces a withdraw** (custody
  needs public XLM to off-ramp, and the operator is itself registered); a
  registry-lookup failure falls back to withdraw and logs. The mode is recorded
  atomically with the claim mark (`Payment.sppPayoutMode`, migration
  `add_spp_payout_mode`) and cleared if a clean pre-submission failure gives
  the claim back.
- Receipt `pool.payoutMode`; employee portal "How you get paid" gains a
  **Receive privately** card (flag-gated) linking to SPP registration.
- Tests: registry read (present/absent/RPC error), transfer argv + lock, and
  five dispatch cases (registered → transfer, unregistered → withdraw,
  forcePublic, lookup-failure fallback, mode cleared on rollback).

**Verified LIVE on testnet:** claim to **Bob** (registered in the spike) →
`spp transfer` `53617874…`: his public balance unchanged, his SPP wallet shows a
new 1.5 XLM note at leaf 2960; receipt `payoutMode: "transfer"`. Claim to a
fresh unregistered address → `spp withdraw` `5bdf86d5…`: +1.5 XLM public,
`payoutMode: "withdraw"`; double-claim 409.

---

## Stellar Private Payments rail — P2: deposit + withdraw on the payout path — #268

Second phase of epic #266. With `ENABLE_SPP_RAIL=true` the product money paths
— batch disbursement, payroll runs, receiver wallet/bank claims — move value
through Stellar Private Payments instead of our own 16-leaf pool, without
changing any caller's contract.

**What landed**

- Schema: `enum PayoutRail { TREXURE_POOL, SPP }`, `Payment.rail` (default
  `TREXURE_POOL`), `Payment.sppCommitment`, `Payment.sppDepositTxHash`
  (migration `add_payment_rail`).
- `lib/spp/rail.ts` — `sppDeposit(amount)` / `sppWithdraw({amount, recipient})`
  over the P1 wrapper. The CLI returns only `[{ txHash }]` (fixture captured), so
  the ledger is read back from RPC and the new note's commitment is found as
  the note that appeared at the deposit's ledger. Operations on one operator
  are serialised: in-process mutex + Redis lock `spp:op:<alias>` (180 s TTL,
  compare-and-delete release) — one `--data-dir` is one SQLite wallet.
- `lib/pool/service.ts` — rail-aware `createRailDeposit` / `createRailWithdraw`
  used by `createPoolBatch` and the claim paths. On SPP the deposit goes into
  the **operator's** pool balance and a fresh Trexure note is minted as the
  claim credential, so the Payment row is keyed on its commitment exactly as
  before (claim links, receiver login, in-app inbox unchanged). Withdraw
  dispatches on the *Payment's* rail, so switching rails keeps paying old rows
  from the pool that holds their money. **The Payment row is the nullifier set
  on SPP**: the claim is marked atomically before the withdraw and rolled back
  if it throws; a concurrent second claim gets 409. `assertPoolCapacity` is a
  no-op on SPP. The standalone `/pool` demo cards stay on our own pool (no
  Payment row to act as the nullifier set) — documented.
- Receipt: pool-wallet receipts gain `pool: { kind, contractId, depositTxHash?,
  commitment? }`; the ONCHAIN leg's `contractId` is the SPP pool on SPP rows.
  `/pool` shows which pool is active.
- Tests: 9 (rail module, lock) + 8 DB-backed dispatch cases (atomic claim,
  double-claim 409, rollback on failure, flag-off 409, own-pool dispatch with
  the flag on) + batch persistence cases; 407 tests across the touched suites.
- `scripts/spp-e2e.mts` — opt-in live run.

**Verified LIVE on testnet through the product path:** 1-receiver batch →
SPP deposit `1ab92343…` (19 s) → wallet claim = SPP withdraw `40701c70…`
(16 s) → recipient balance 10000 → **10001.5 XLM**, Payment `SETTLED`,
`rail=SPP`, both commitments + both txs persisted, receipt `pool.kind="spp"`,
double-claim → 409. Flag off: existing pool suites byte-identical.

---

## Stellar Private Payments rail — P1 foundation — #267

First phase of epic #266: adopt **Stellar Private Payments** (Nethermind's
official privacy pool for Stellar — BN254 Groth16, testnet developer preview)
as a confidential rail alongside our own depth-4 pool. The #223 spike proved it
works headless from a server (deposit → private transfer → withdraw on
testnet, ~15 s/op, ~0.016 XLM, anonymity set ~2,900 vs our 16) and that
custody is a non-issue: SPP keys derive deterministically from the Stellar
secret, so a platform operator identity holds them server-side.

**What landed**

- `lib/spp/cli.ts` — typed, server-only wrapper around `spp --json`: always
  passes the isolated `--data-dir` / `--stellar-config-dir` / `--circuits-dir`
  (the release binary's default circuits path is a GitHub-runner path), parses
  the single JSON result on stdout, maps non-zero exit / no-JSON / timeout /
  missing binary to `AppError(502)` with the operator alias scrubbed from the
  detail. Helpers `sppOverview` / `sppNotes` / `sppKeys`; deposit/transfer/
  withdraw arrive in P2. Fixtures captured from real v0.1.2 runs.
- Env: `ENABLE_SPP_RAIL` (default off) + `SPP_*` paths/ids, all defaulted;
  `.spp/` gitignored (it is the operator's wallet).
- `scripts/spp-setup.sh` — idempotent operator bootstrap: pinned `spp`
  install, `stellar keys add` from `STELLAR_SOURCE_SECRET` into an isolated
  config dir, bootnode config (without one every command fails
  `RPC_SYNC_GAP`), `spp onboard --accept --register`. First run ~27 s, second
  run a 3.5 s no-op. Re-derived exactly the same operator keys as the spike.
- `/api/health` gains `checks.spp`: `null` when the rail is off, `true` when
  the operator is registered and the configured pool is reachable, `false`
  otherwise (degraded, never fatal).
- `docs/spp/README.md` — comparison table, custody model, runbook, gotchas,
  licensing (server-side proving avoids the LGPLv3 distribution obligation).

**Verified:** 12 unit tests (wrapper + health, `child_process` mocked); live
`/api/health` with the flag on → `"spp": true` in 4.4 s against testnet.

---

## Responsive regression check in CI: 320px / 390px, no horizontal scroll — #258

Last child of the mobile-responsiveness epic #254 — locks in #255/#256/#257
so a careless `className` can't silently revert them. There was no responsive
test anywhere in the app; horizontal-scroll bugs are invisible in code review.

**What landed**

- `test/e2e/responsive.mjs` (`pnpm test:responsive`) — Playwright/Chromium,
  behavioural not visual. For 28 routes × {320, 390}px it asserts:
  (1) `document.scrollWidth <= clientWidth` (the page never scrolls sideways);
  (2) **no visible element extends past the viewport's right edge**, except
  inside an intentional scroller (`.overflow-x-auto` = `<TableScroll>`) or an
  `aria-hidden` region (the closed drawer); (3) zero console errors (browser
  "Failed to load resource" status lines are ignored — `/api/health` reports a
  missing worker as 503, which is dependency status, not a page error).
  Assertion (2) is what catches the #255 class: a table clipped by an
  `overflow-hidden` card passes (1) but its cells still sit past the edge.
  Waits for `networkidle` + `document.fonts.ready` so fonts/animation can't flake.
- Routes: public `/login`, `/signup`, `/claim/login`, `/portal/login`,
  `/verify/[token]`, `/invite/[token]`; tenant (as the seeded admin) dashboard,
  payments list/new/**detail**, employees list/new/**detail**, payroll list/new,
  reports ×5, settings ×4, `/pool`, `/admin`, `/admin/webhooks`; receiver
  `/claim` (as the seeded freelancer). Detail ids are resolved from the list
  pages' first row link, so the check doesn't depend on seed ids.
- **CI:** steps appended to the existing `quality` job (not a third job — per
  #222): `pnpm build` → `playwright install chromium` → `pnpm db:seed` (after
  `pnpm test`, which wipes the DB) → `next start` in the background with
  `ENABLE_POOL_RAIL`/`ENABLE_YIELD` on → `pnpm test:responsive`; server log
  dumped on failure. Cost is one build (~1.5 min) + the check (~1 min); #222 can
  fold the separate `build` job into this one now that both exist here.
- **Seed:** one demo employee ("Dev Reyes", via `onboardEmployee` — idempotent
  by email) so `/employees/[id]` exists on a freshly seeded CI database.

**Verified:** 56/56 page×width checks green against both `next dev` and a
production `next start` build. **Reverting the #255 fix** (swapping the payments
`<TableScroll>` for a plain `<div>`) turns it red: `FAIL 320px /payments — 67
element(s) past the viewport edge: table.w-full … right=579`.

---

## Login-CSRF guard on every session-minting endpoint — #237

Raised in review of #227 and re-scoped after Workstream D shipped two more
endpoints of the same shape. Five API routes authenticate with a credential in
the request **body** and are therefore rightly exempt from the double-submit
CSRF token — a cross-site page has no cookie to forge with. But the token
exemption protects the *resource*; these routes also **set a session cookie**,
so an attacker holding a valid credential to their own workspace could make a
victim's browser POST it and swap the victim's session for one the attacker
controls (login-CSRF). The victim then works inside the attacker's workspace —
and after #245/#249 an employee session reads payslips and can file a salary
advance.

**What landed**

- One shared guard, `assertSameSiteForSessionMint(req)` in `lib/auth/csrf.ts`,
  decided once for every endpoint that mints a session from a body credential:
  reject when `Sec-Fetch-Site` says cross-site, or when an `Origin` is present
  and ≠ `APP_URL` (covers older browsers and the opaque `null` origin a
  redirected cross-site form sends). Requests carrying neither header (curl,
  SDKs) are not browser-driven, cannot be CSRF, and pass. The rejected request
  is refused outright (403) rather than "completed without a cookie", so the
  invite / activation token stays unspent for the real user.
- Applied, before any other work, to **all five** session-minting routes:
  `/api/auth/login`, `/api/auth/signup` (not in the issue's table — `completeSignup`
  mints the new workspace's session), `/api/team/invitations/accept`,
  `/api/employee/activate`, `/api/employee/login`. The server-action
  equivalents (`login`, `signup`, employee `login`/`activate`, receiver login)
  already called `assertSameOrigin` and are unchanged.
- `/api/claim` documented rather than changed: its claim-link branch **never
  mints a session** — the token authorizes one claim submission and the response
  sets no cookie — so there is no identity to swap. The session branch already
  ran `assertCsrf`. The account-free contractor path (#184) is untouched.
- Tests: 7 unit cases on the guard; cross-site + foreign-Origin + same-origin
  cases on all five routes (new suites for `employee/login`, `employee/activate`,
  `auth/signup`, which had none); the invite-accept "token-exempt" test kept.

**Verified live** against the dev server: `curl` with `Origin: https://evil.example`,
with `Sec-Fetch-Site: cross-site`, and with `Origin: null` → 403 on every route;
same-origin → 200/201; no headers → passes the guard. In headless Chromium: a
page on a foreign origin auto-submitting a form to `/api/team/invitations/accept`
and `/api/employee/login` → 403 (browser sent `Origin: null`); the real tenant
login page still signs in; and a **real invitation link** (`/invite?t=…`) accepted
from the browser → 201 and the new member lands on the dashboard signed in.

---

## Responsive pass on content: padding, forms, KPI rows and panels — #257

Third child of the mobile-responsiveness epic #254 (the app shell's drawer
navigation was already correct and is untouched). Two signals said the content
layer was desktop-first: `AppShell` applied `p-margin-desktop` (32px)
unconditionally — a 320px phone got 64px of gutter — and several pages *also*
set `p-margin-desktop` on their own `<main>`, doubling it. Only ~30 responsive
breakpoints existed across ~20 routes, so headers, filter rows and two-column
form grids simply overflowed.

**What landed**

- **Padding set once, on the shell:** `p-margin-mobile md:p-margin-desktop`
  (16px → 32px) on the `AppShell` content wrapper; the per-page
  `p-margin-desktop` on settings / api-keys / team / activity / payroll pages
  removed (they were double-padding). `/admin/*` has no shell, so it carries the
  same responsive pair itself. A ≥16px side gutter now holds at every width.
- **Forms stack on phones:** `payments/new` and admin create-user two-column
  grids → `grid-cols-1 sm:grid-cols-2`; API-key create row → column on `xs`.
- **Headers and control rows wrap** instead of pushing past the edge: page
  title/action headers on 12 routes (`flex-wrap … gap-3`), payments filters,
  settings links, disclosure-pack downloads, payroll flow-map legend, employees
  onboarding CTA.
- **Panels reflow:** `ReconciliationRow` (on-chain leg · matcher · fiat leg)
  stacks vertically under `md:`; `KpiStat` tiles `p-6 md:p-8`.
- **Touch targets:** a `@media (pointer: coarse)` rule in `globals.css` gives
  inputs, selects, textareas and form buttons/links a 44px minimum height on
  touch devices; inline icon buttons and table links are deliberately excluded.

**Verified** in headless Chromium at **320px and 390px** across 41 routes —
every authenticated tenant route (dashboard, payments list/new/detail
pending+settled, receipt, employees list/new/detail, payroll list/new/run,
all six report pages, settings ×4, pool ×4, yield, admin ×2), the receiver
`/claim` flow (logged in as the seeded freelancer), and the public
`/login`, `/signup`, `/claim/login`, `/portal/login`, `/verify/[token]`,
`/invite/[token]` pages: `document.scrollWidth == clientWidth` and **zero
visible elements extend past the viewport's right edge** (elements inside a
`TableScroll` excluded) on all 82 page × width combinations. Before the pass
the same sweep flagged 7 routes (payments filters, pending payment
lifecycle, employees header, payroll report legend, disclosure downloads,
settings links, API-key create).

---

## Long identifiers no longer break mobile layout: shared `<Hash>` — #256

Second child of the mobile-responsiveness epic #254. The app renders a lot of
unbreakable 56–64 character strings — Stellar addresses, tx hashes, `0x…`
commitments/proofHashes, API keys, webhook secrets, claim notes — and handled
them ad hoc: three copies of a private `short()` helper (pool rail, batch rail,
pool payment detail), `truncateHash` in one place, `break-all` in a dozen others,
nothing at all in some. An unbroken 64-char string in a flex/grid child forces
the container wider than a 320px viewport — the most common cause of whole-page
horizontal scroll and the hardest to spot in review.

**What landed**

- `components/ui/Hash.tsx` — one component for every identifier:
  - default **middle-truncates** (`GA6N25U5…I3P6CQ`, head 8 / tail 6) with the
    full value in `title` and a `data-full-value` attribute;
  - `full` renders the whole value with `break-all` (receipts, verify/disclosure
    pages — where the entire value must be visible);
  - `copy` adds an inline copy icon that **always copies the complete value**,
    never the ellipsised one;
  - prose / short values (anything with whitespace, or ≤ head+tail+1 chars) are
    passed through untouched, so it is safe on mixed label/value rows;
  - the root is `min-w-0 max-w-full` so it can shrink inside a grid/flex child.
- Applied across every surface that renders these values: payment detail
  (`PaymentLifecycle` on-chain rows, `PublicLedgerView` proofHash, `EnclavePanel`
  decrypted sender/recipient, `TransactionCard`), `ReceiptPanel` + `PoolReceiptCard`
  (full), public `/verify/[token]` (full + copy), pool rails + `PoolPaymentDetail`
  (replacing the three `short()` copies), `ReconciliationRow`, activity feed and
  admin webhooks tables, and the reveal-once API-key / webhook-secret panels.
  Parent `dd`/`span`/`td` cells got `min-w-0` where they sit in a flex row.
- Tests: `Hash.test.tsx` (truncation + title, full variant, prose passthrough,
  copy yields the full string); existing `ReceiptPanel` / `PoolReceiptCard`
  suites unchanged and green.

**Verified** in headless Chromium at 320px and 390px: payment detail, receipt,
pool batch detail, `/settings/activity`, `/admin/webhooks`, `/reports` — no
page-level horizontal scroll on any of them.

---

## Tables scroll on mobile: `<TableScroll>` on all 19 table screens — #255

First child of the mobile-responsiveness epic #254, and the one with a confirmed
data-unreachable bug: `/payments` wrapped its table in an `overflow-hidden` card
with no inner scroll container, so on a 390px phone the trailing columns
(Corridor, Created, Settled) were clipped with no way to reach them — on the
most-used screen in the product. The dashboard, `/settings/*`, `/admin/*` and
the employee portal had the same shape.

**What landed**

- `components/ui/TableScroll.tsx` — a one-line `overflow-x-auto trx-scroll`
  wrapper, the pattern `employees/page.tsx` and `reports/payroll` already used
  by hand. Cards keep their `overflow-hidden` (it clips the rounded corners);
  the table nests inside `TableScroll` so it scrolls *within* the card and the
  page itself never scrolls horizontally.
- Applied to **every `<table>` in the app layer** — 19 files, 22 tables (the
  issue listed 13; payroll, team, activity feed and the employee portal shipped
  more since). Hand-rolled `overflow-x-auto` divs were replaced with the
  component so there is one pattern, not two.
- Payments list + dashboard cells step from `px-4` to `px-6` at `sm:` so the
  table needs less scrolling on a phone.
- **Regression lock:** `components/ui/__tests__/TableScroll.test.tsx` walks
  `app/**` and `components/**` and fails if any `<table` is not preceded by
  `<TableScroll>` — so a new screen can't quietly regress. #258 will add the
  browser-level 320/390px assertion on top of this.

**Verified** in headless Chromium at 320px and 390px against the dev server
(logged in as the seeded admin) across `/`, `/payments`, `/employees`,
`/payroll`, `/reports{,/payroll,/fx,/yield}`, `/settings/{api-keys,team,activity}`,
`/admin`, `/admin/webhooks`: every table is wider than its card (so the fix is
load-bearing) and every one sits in a scrollable container; `scrollWidth ==
clientWidth` on the document at both widths on every route.

---

## Employee portal: how you get paid — #251

The last sub-bullet of #225's Workstream D. An employee could see what they
earned and what was deducted, and nothing about **where the money went** — their
payslip says "Paid as 683.7606838 XLM at 6.24 PHP", which gives the amount and
the rate but not how to reach it.

- **Derived the way the payment routes.** Nothing in the payout path reads
  `Employee.receiverId`: `executeRun` hands `createPoolBatch` the employee's
  **email**, and `notifyOnPlatformReceiver` decides on-platform versus
  claim-link by looking that email up in the global `Receiver` table. A page
  derived from the FK can name an inbox the money never reaches — reintroducing
  the exact failure the claim-link copy exists to prevent — so both this page
  and the employer-side view in `/employees/[id]` resolve by email, and stay in
  agreement with each other and with what runs.
- **Both states are real answers.** An on-platform email means pay lands in that
  account. No linked account means each payment arrives as a claim link emailed to
  them (#184) and they choose where it lands — and that is the case that matters
  more, because an employee in it whose pay looks "missing" is actually looking
  for an email. The copy says which inbox, and to check spam before asking their
  employer.
- **The claim-link token is never surfaced.** It is a bearer credential for one
  payment; the page says a link was sent, never what it is. A test asserts
  nothing token-shaped is in the payload at all.
- **"Last sent" comes from the payslips**, so it needs no new query and cannot
  disagree with them — and a payslip with no FX snapshot was computed rather
  than paid, which reads as no payout rather than a zero one.
- **Session-scoped like everything else on the portal**, with a forged
  cross-tenant session resolving to nothing.
- **Changing the destination is not offered here.** That is a money-movement
  change and belongs behind the employer's approval, the same separation #249
  kept for advances — and the page says so rather than leaving the absence to be
  read as an oversight.

**Verification:** `pnpm typecheck`, `pnpm lint`, `next build` clean; 1,022 tests
green, 7 new in `lib/employee/payout-destination.test.ts` against real Postgres
— including an employee whose `receiverId` points at a different address than
their own, verified to fail if the derivation goes back to the FK.

---

## Employee portal: request a salary advance — #249

The last of #225's Workstream D, and the only thing on the portal an employee
can *do* rather than read. The advance flow already existed end to end; what was
missing was a door an employee could reach — `POST /api/hr/advances` is
FINANCE-only and takes `employeeId` from the body, so an employee had to ask a
human to file it for them.

- **The employee comes from the session**, never the body: there is no
  `employeeId` field on `POST /api/employee/advances` to substitute. Employment
  is checked first, so someone who is no longer ACTIVE gets a 409 saying why
  rather than an eligibility of zero, which reads like a cap.
- **A caller of the existing flow, not a second implementation.**
  `requestAdvance` already owns eligibility, the fee, and the tenant's
  auto-approve threshold, and the portal honours all three identically —
  including landing APPROVED under the threshold and REQUESTED over it.
- **`createdByUserId` is null when the employee asked.** The column has always
  been nullable, and "they asked" versus "HR filed it for them" is worth keeping
  in the record.
- **The fee is shown before submitting**, from the same policy percentage the
  server charges. An advance whose cost you discover afterwards is a worse
  product than one you decline.
- **Approving and disbursing stay on the employer's side.** An employee
  requests; the existing FINANCE path approves. That separation is the point.

### The input is validated at the function, not at the door

`AdvanceRequestInput` was only a *type*: a caller that built the object by hand
rather than parsing it got no validation. The portal was that caller, and a
**negative amount** walked straight through — `amount.gt(eligible)` is false for
a negative, so the cap check passes, the row lands with a negative `outstanding`,
and the next eligibility calculation *subtracts* that negative from the maximum,
**raising** the employee's cap by the amount they asked for. No approval needed
for the first step: a REQUESTED row already counts toward outstanding.

`requestAdvance` now parses its own input, so the guarantee holds regardless of
how many doors there are, and the portal route derives its schema from the HR
one rather than declaring a second. A non-numeric amount is a 400 now instead of
a `DecimalError` surfacing as a 500. Employment is re-read inside the
transaction, under the lock, so a termination landing mid-request cannot still
produce an advance.

### A pre-existing concurrency bug, found by this change's test

`requestAdvance` claimed that recomputing eligibility inside the creating
transaction meant "two concurrent requests can't both pass the eligibility check
and commit the employee past the earned-wage cap". At Postgres' default READ
COMMITTED that is not true: both transactions read the outstanding total before
either inserts, both see the same headroom, and both commit — leaving the
employee over the cap with two valid-looking rows. The concurrent test written
for the portal failed on it three runs out of three.

Fixed with a `SELECT … FOR UPDATE` on the employee row at the top of the
transaction, which serializes requests for that one employee — the narrowest
thing that makes the existing check mean what it says. It was always reachable
from the HR path; the portal makes it reachable by the employee themselves.

**Verification:** `pnpm typecheck`, `pnpm lint`, `next build` clean; 1,015 tests
green, 12 new in `lib/employee/advances.test.ts` against real Postgres — the
negative-amount and concurrency cases were each verified to fail without the
code that guards them.

---

## Payroll run wizard at /payroll — #246

#232 built the whole run lifecycle behind four API routes and no UI, and the nav
item from #234 still pointed at `/reports/payroll` with a note saying it would
move once the run engine landed. It had. Until now a finance user could not run
payroll without curl.

- **The DRAFT run *is* the preview.** #232 computes every line and commits
  nothing, so `/payroll/new` takes a period, creates the draft, and lands on the
  run — rather than showing a throwaway preview and asking someone to confirm
  the same numbers twice. What is on screen before approval is exactly what gets
  paid after it.
- **The Approve control is not rendered for the run's own creator**, who is told
  why. The server refuses a self-approval with a 409 regardless; not showing the
  button is so the UI does not offer an action that cannot succeed, and the copy
  says the guarantee is the server's.
- **A SKIPPED line does not read as an error.** It means a non-positive net —
  #230 deliberately does not clamp — so it shows as "Nothing to pay" with an
  explanation, in neutral rather than error styling. A test asserts the two
  treatments differ, because that is exactly the kind of thing a later
  refactor collapses.
- **Execute is behind a confirmation that states what it will do** — "Pay
  ₱1,284,300.00 to 27 employees", not "are you sure?", because a generic prompt
  trains people to click through it. This is the only irreversible control in
  the stack (#232 is explicit that a paid line is final and there is no
  reversal), and it appears where the Approve button sat a refresh earlier — so
  a hand repeating the last click lands on a confirmation rather than a
  disbursement. The figures count only lines with a positive net, since a
  skipped line disburses nothing.
- **A draft can be recomputed** against today's employee data. `previewRun`
  freezes each line's computation, which is what makes approval mean something —
  and also means a draft computed on Monday and approved on Friday pays Monday's
  numbers. Recompute is the only way to pick up a raise, a new hire, or an
  advance since.
- **A partially-failed run says it is recoverable**: how many lines failed, that
  everyone else was paid, each line's `failureReason` inline, and a per-line
  Retry.
- **PROCESSING shows as in-flight** and offers no Execute, matching a lifecycle
  that would refuse it.
- **The UI re-decides nothing.** Every action is a thin caller of an endpoint
  that owns the rule, and surfaces the server's own refusal text rather than
  guessing at a more specific one.
- Nav now points Payroll at `/payroll`; the payroll register stays under
  Reports. `NavItem.href` is typed `Route`, so the old path would have failed to
  compile once the route existed — which is what that typing was for.

**Verification:** `pnpm typecheck`, `pnpm lint`, `next build` clean; 1,003 tests
green, 17 new covering the status presentation, peso formatting and the run
controls — including that Execute does not pay on the first click — plus the
updated nav assertion.

---

## Employee portal: payslips and pay history — #245

#233 built the portal and #231 built payslips; the two were never joined, so
`/portal` showed an employee their package and a placeholder where their
payslips belong. That placeholder was the portal's whole stated purpose.

- **The id in the URL authorizes nothing.** `getPortalPayslip` filters on the
  session's `employeeId` **and** `tenantId`, so a colleague's payslip id in the
  same workspace resolves to null and renders the same 404 as an id that does
  not exist. A 403 would confirm the id is real — a small thing to leak and a
  free one not to. Tested from both sides: Alice cannot open Bob's payslip, and
  Bob can, so it is the pairing that fails rather than the id.
- **The PDF route is scoped identically.** A download route that took the id at
  face value would be the weaker of two doors into the same record, which is the
  only door that then matters.
- **Employer contributions are their own section**, labelled "paid by your
  employer on top of your pay — not deducted from it". The #231 line kind stores
  them with `amountPhp` of zero, and a test asserts the deductions rows still
  total exactly `deductionsPhp`.
- **Every deduction shows the schedule version that produced it**, so a figure
  stays explainable after #229's tables move on.
- **A payslip's YTD is cumulative through its own pay period**, not through
  today. Without that bound, opening January's payslip in June shows June's
  totals on a January document, and printing it twice gives two different
  documents — which is not a record of anything, and it is what an employee
  reconciles against their BIR 2316. The portal index deliberately omits the
  bound, because "the year so far" is what a dashboard means. Both are summed
  from stored payslips rather than recomputed, so they agree with the documents
  the employee was given.
- A shared `peso`/`day` formatter so a figure reads identically on the page and
  in the PDF, including a negative net, which #230 deliberately does not clamp.

**Verification:** `pnpm typecheck`, `pnpm lint`, `next build` clean; 986 tests
green, 13 new in `lib/employee/portal-payslips.test.ts` against real Postgres —
including an as-of YTD case verified to fail without its bound.

---

## Payroll run lifecycle: preview → approve → execute → retry — #232

This is where the money actually moves, so the shape is dual control plus
per-line recovery.

- **Nothing leaves the system in DRAFT.** A preview computes every eligible
  employee's payslip through the #230 pipeline and persists the lines;
  recomputing replaces them, because a preview is a view of current facts and
  stale lines from an earlier attempt are worse than none. An approved run
  refuses to recompute — its numbers are what was approved.
- **Maker-checker is enforced in code and in the `where`.** Postgres cannot
  express "this column must differ from that one across a transition", so
  `approveRun` refuses a self-approval with a 409 and the status guard is in the
  update, so two approvals racing cannot both land. FINANCE/ADMIN only.
- **Executing twice does not double-pay.** Two guards, not one: the
  APPROVED → PROCESSING transition is a conditional update, so a second call
  finds the run no longer APPROVED and is refused; and every line already
  carrying a `paymentId` is skipped even if somehow reached again. **Retrying a
  line claims it the same way** — a read-then-write would let two concurrent
  retries both pay, leaving the second payment real, funded and orphaned, with
  no line referencing it.
- **Approval freezes the payslip, not just the total.** The full itemised
  computation is stored on the line at preview and handed to `createPayslip`
  unchanged at payout. Recomputing at settlement would read the employee's
  *current* package and *current* advances — so a raise or an advance landing
  between approval and payday would put a `netPhp` on the payslip that disagrees
  with the `paidAmount` printed beside it, in the one document the employee is
  given as the record of their pay. Money crosses the JSON column as decimal
  strings; JSON has one number type and it is a float.
- **A failed retry releases the line**, for the same reason and by the same
  mechanism. A throw between claiming a FAILED line and recording its outcome
  used to leave it PENDING forever — `retryLine` needs FAILED to claim, and
  `executeRun` only runs on an APPROVED run, which by then it is not. Capacity
  is pre-checked there too, since retrying against a full pool is exactly the
  situation in which payouts failed in the first place.
- **A failed execution releases the run.** Anything throwing after the
  APPROVED → PROCESSING claim used to strand the run in PROCESSING forever —
  nothing else writes that column. The realistic trigger is the fixed-capacity
  shielded pool having fewer free leaves than the run has employees, where
  `createPoolBatch` throws for the whole batch before any deposit, and the
  operator's fix is to redeploy the pool and re-run — which a stranded run made
  impossible. Capacity is now pre-checked *before* the claim so the common case
  is a clean 409 on an untouched run, and any other throw releases the claim.
- **One failing line does not abort the run.** It lands FAILED with its reason,
  the rest are paid, the run finishes PARTIALLY_FAILED, and that line is
  individually retryable. A failing employee must never strand everyone else's
  pay.
- **A non-positive net is SKIPPED, not FAILED.** #230 deliberately does not clamp
  a net that an advance repayment has taken below zero; there is nothing to
  disburse and nothing to retry, so the line says so rather than pretending the
  rail refused it.
- **No new settlement path.** Payouts go through the existing `createPoolBatch`
  spine — the same one the salary-advance payout already uses. A retry is a
  one-row batch through the same call, which gives it its own `PaymentBatch`:
  the honest record, since the retry really was a separate settlement.
- **One FX quote per execution**, snapshotted onto every payslip and liability it
  produces. Re-quoting per line would convert two employees in the same run at
  different rates, which is a reconciliation problem nobody asked for.
- **The paperwork follows the money.** The payslip (#231) and the liability
  accrual are written *after* the payout, so a run that dies mid-flight never
  leaves a payslip for money that did not move — and they are best-effort, so a
  failure to write them cannot mark a paid line as failed. It is logged loudly
  instead.
- **Every transition is audited**: `payroll.run.preview`, `.approve`, `.execute`,
  `.line.retry`.

**Verification:** `pnpm typecheck`, `pnpm lint`, `next build` clean; 973 tests
green, 27 in `lib/payroll/run/` against real Postgres with the payout rail
mocked at `createPoolBatch` — the state machine around the money is what these
pin, and it lives in the rows rather than in Stellar. The concurrent-retry and
line-release tests were each verified to fail without the code they guard.

**Follow-up, not in this change:** the `/payroll` UI (the nav item from #234
still points at `/reports/payroll`), and the year-end annualisation adjustment
#230 scoped out.

---

## Payslip snapshots + PDF + StatutoryLiability ledger — #231

`Receipt` is a **payment** receipt — corridor, FX, legs. A payslip is a
different document with a different owner, and deductions withheld in
**stablecoin** against an obligation denominated in **PHP** need a ledger that
survives until the fiat anchor lands.

- **Payslips are written once and never recomputed.** #230's computation is a
  pure function of the rule sets in force at the time, and those change —
  annually, sometimes retroactively. Recomputing a historical payslip would
  silently restate what someone was paid. A test issues a payslip, then doubles
  the PhilHealth rate in a later schedule, confirms the new schedule really does
  produce a different net, and asserts the issued payslip and its
  `ruleSetVersion` are untouched.
- **The employer share is stored in its own column on its own line kind**, with
  `amountPhp` set to zero. No sum over the employee column can pick it up,
  whatever is written later. On the PDF it gets its own table, headed
  "not deducted from your pay".
- **PHP is authoritative in the ledger; the stablecoin is what was held.**
  `amountPhp` and `heldAmount` are two columns, not one plus a derivation,
  because between withholding and remittance the rate moves and the held
  stablecoin may not cover the peso obligation. `liabilityReport` returns
  `fxGapPhp` as its **own field** — positive when the held asset now covers more
  than the debt, negative when the employer absorbs a shortfall — and reports an
  unknown gap as `null`, never as zero. Both directions have tests.
- **Accrual accumulates per `(tenant, period, agency)`**, uniquely constrained,
  in a transaction — a period has many employees and each payslip adds to the
  same row, so a partially-accrued payroll is not a state the ledger can be left
  in. The held amount is derived at the rate current **when it was set aside**;
  re-deriving it later at a newer rate is exactly the drift the ledger exists to
  expose.
- **Concurrent accruals collapse into one row.** Two payslips racing to open the
  same generation both try to create it; one loses on the unique key, and a
  unique violation **aborts the whole Postgres transaction** — so the recovery
  is a retry of the transaction from outside, not a catch within it, which
  cannot work. The retry finds the winner's open row and increments it. Both the
  first-obligation and the after-remittance races have tests that fail without
  the retry.
- **A remitted row is never restated.** Accrual carries a `settlementSeq`: a
  payslip accrued after a period was remitted — a back-dated hire, an off-cycle
  run, a correction — opens the **next** generation instead of incrementing the
  settled one. Incrementing it would leave a row marked REMITTED whose
  `amountPhp` no longer matches what was actually paid, and would hide the new
  obligation from every `status = ACCRUED` query an operator uses to find what
  still needs paying.
- **Remittance is a `where` guard, not a read-then-write**, so two concurrent
  remittances cannot both claim the same liability. When the fiat anchor lands,
  remitting is "convert held → PHP, pay the agency, clear the row" — no schema
  migration.
- **The three new models are registered in `DIRECT_TENANT_MODELS`.** Every read
  in `lib/payroll/payslip/` filters `tenantId` explicitly, but `forTenant` is
  the repo's isolation mechanism and it is opt-in by registration — an
  unregistered model makes an unfiltered `forTenant(x).payslip.findMany(...)`
  return every tenant's rows while looking exactly like the correctly-scoped
  calls elsewhere. (`StatutoryRuleSet` is the deliberate opposite: shared
  reference data, where scoping would make it invisible to everyone.)
  `tests/tenant-isolation.test.ts` pins it.
- **The PDF reuses `renderReportPdf`** rather than adding a second renderer, and
  takes a `PayslipView` — already a projection — so there is no path for a stray
  column, token or view-key fragment to reach the output. It carries period,
  gross, itemised deductions with the schedule that produced each, employer
  share, net, and YTD.
- **YTD is summed from the stored payslips**, not recomputed, so what an employee
  sees agrees with the payslips they were given even after a schedule changes.

**Verification:** `pnpm typecheck`, `pnpm lint`, `next build` clean; 946 tests
green — 25 in `lib/payroll/payslip/` and 2 new tenant-isolation cases, all
against real Postgres.

**Note on precision:** the issue sketched `Decimal(23,7)`; these columns use
`Decimal(38,8)` to match `PayrollRunLine` and every other money column in the
schema. Mixing precisions across money columns that are summed together is a
worse outcome than deviating from the sketch.

---

## Employee auth: tenant-scoped employee session — #233

The third persona. `User` is the employer's staff, `Receiver` is a **global**
payout identity shared across tenants, and `EmployeeUser` is an employee's login
to **their own records inside one tenant**. A separate model rather than a role
on `User` because the blast radius is different: a `User` reads the whole
workspace, an `EmployeeUser` reads exactly one employee's rows.

- **Three personas, three `__Host-` cookies.** Each area checks its own cookie
  and no other, so there is no request where the wrong persona is "close
  enough". `middleware.test.ts` now asserts all six directions: a tenant session
  and a receiver session are both refused at `/portal`, and an employee session
  is refused at both `/payments` and `/claim`.
- **The identity IS the session.** Every portal read takes the whole session
  (`{ employeeId, tenantId }`) and filters on both. There is no id in the URL to
  tamper with. `forTenant` alone would not be enough here — a colleague in the
  same workspace passes a tenant filter — so the employee scope is applied
  explicitly, in one module. Tested with a forged session pairing one tenant with
  another's employee: it resolves to nothing.
- **Activation is the claim-link shape** (#81, #227): the emailed token is the
  credential, only its sha256 is stored, it expires in 7 days, and it works once
  — the token hash is part of the `WHERE` of the update that sets the password,
  so two concurrent submissions cannot both win. Unknown, expired and
  already-used return the same message; a test asserts the two details are
  byte-identical, because distinguishing them tells a guesser which guesses were
  close.
- **Login gives nothing away.** Throttled per IP and per account, an argon2
  verify against a dummy hash when the email is unknown so the timing does not
  answer either, and one 401 for unknown email, wrong password, never-activated
  and terminated alike. The check lives in `verifyEmployeeCredentials` and is
  shared by the API route and the server action — two copies of an auth check is
  two chances for one to drift into being lenient.
- **The same email can exist in two workspaces**, with two separate passwords.
  Whichever hash verifies decides which account is signed in; there is a test for
  that, because a naive `findUnique` on email would have signed the wrong one in.
- **Only TERMINATED loses portal access**, decided identically in all three
  places that touch it (`setEmploymentStatus`, `getEmployeeSession`,
  `verifyEmployeeCredentials`). Someone ON_LEAVE is still employed and still
  wants their payslips — parental leave is not a reason to be locked out of your
  own pay records. Revoking sessions for a status the readers still let log in
  would be a logout that a page refresh undoes: it looks like access ended and
  behaves like it did not.
- **Termination is immediate.** `setEmploymentStatus` revokes every session in
  the same call, and the session reader re-checks employment on every request.
  The two are not redundant: the check is what makes the guarantee true, the
  revocation is what makes it immediate.
- **A termination at one workspace does not block another that still employs
  them.** The candidate loop skips a terminated match rather than ending on it —
  otherwise someone employed by two tenants with the same password, terminated at
  one, would be locked out of the other depending on row order, and told only
  "invalid email or password".
- **No password or token is ever logged** — asserted by a test that spies on the
  logger through a full invite → activate cycle.

`/portal` shows the employee's own compensation and advances today; payslips are
what it is ultimately for and land with #231, into the slot already there.

**Verification:** `pnpm typecheck`, `pnpm lint`, `next build` clean; 919 tests
green — 18 in `lib/employee/auth.test.ts` (against real Postgres) and 9 new
persona-isolation cases in `middleware.test.ts`.

---

## Nav / IA restructure: People & Payroll first — #234

The nav opened with Payments, Private Transfer and Treasury Yield, so an HR or
finance buyer saw a crypto treasury tool. It is a payroll product. The
capability did not change — the emphasis did.

```
Dashboard · People · Payroll · Payments · New Payment · Reports · Settings · Admin
  └ Advanced (collapsed):  Private Transfer · Batch payments · Treasury Yield
```

- **Nothing was deleted or gated further.** `/pool`, `/pool/batches` and `/yield`
  keep their existing `ENABLE_POOL_RAIL` / `ENABLE_YIELD` flags and their route
  guards, stay reachable by direct URL, and still work in a demo. They moved in
  the nav; that is all.
- **Advanced is a `<details>`, not component state.** It collapses without
  JavaScript, its summary is focusable and toggles on Enter for free, and it
  opens itself when the current route is inside — nobody should have to hunt for
  the page they are already on. It does not render at all when every item inside
  it is unavailable to the current role or flags.
- **The nav is declarative now.** It was nine near-identical `Link` blocks whose
  active-state logic had drifted: two compared `pathname` exactly while the rest
  used `startsWith`, so a nested route kept or lost its highlight depending on
  which link you looked at. One `activeHref` now picks the **deepest** matching
  item, which fixes two real bugs — `/payments/new` used to highlight both
  itself and Payments, and `/pool/batches` used to highlight Private Transfer.
- **Role gating matches the route guards**, item by item: People is HR, Payroll
  and Reports are FINANCE, Payments and Settings are anyone signed in (which is
  what those pages actually allow). Tests assert the exact visible set for HR,
  FINANCE and VIEWER, so a link that a role cannot open cannot appear.
- **Fixed: the Admin link 404'd for every workspace owner.** `/admin` gates on
  `isPlatformAdmin`, the platform-operator boundary; the sidebar gated on
  `TEAM_ROLES` (`["ADMIN"]`), the per-tenant role that **every self-signup
  receives**. Two different boundaries, and `lib/auth/roles.ts` says so in as
  many words. The item now gates on `isPlatformAdmin`, threaded from the session
  through `AppShell` — carried as its own field beside `role` rather than folded
  into it, because conflating them is what caused this.
- **Payroll points at `/reports/payroll`** until the run engine (#232) provides
  `/payroll`. `NavItem.href` is typed `Route` rather than `string`, so
  `typedRoutes` checks all nine paths in the table — including that one going
  stale when `/payroll` lands.
- **Employee detail gained a Payout destination section** — the linked claim
  account, or an explanation that pay reaches them by claim link (#184) instead.
  Not missing data, a real state. Payslips join this view with #231.

**Verification:** `pnpm typecheck`, `pnpm lint`, `next build` clean; 827 tests
green (13 new in `components/shell/__tests__/Sidebar.test.tsx` covering the
order, the Advanced disclosure, per-role visible sets and the four active-state
cases).

---

## Statutory deduction calculation pipeline — #230

`StatutoryRuleSet` (#229) answers "what does this schedule say for amount X".
This is the module that decides which X, in what order, and what comes out the
other end — as a **pure function**, no DB and no clock, so the ordering property
it exists to protect is testable in isolation.

```
gross
  → less mandatory employee contributions (SSS, PhilHealth, Pag-IBIG)
  → less non-taxable (13th month up to ₱90,000 aggregate, de minimis)
  → = taxable income
  → withholding tax on THAT base
  → less post-tax deductions (salary advances)
  → = net pay
```

- **The order is load-bearing, and pinned by a test that fails if reversed.**
  Contributions come out before the tax base is computed. Compute tax first and
  every employee is overtaxed — plausibly, and by an amount nobody would query.
  One test states the property directly; a second computes the wrong-order tax
  and asserts the real one is lower, so the guard says what it is guarding.
- **The employer share is returned separately and never subtracted from net.**
  SSS 10% + EC, PhilHealth 2.5%, Pag-IBIG 2% are a company liability for #231's
  ledger, not a deduction. `netPhp = grossPhp − deductionsPhp` where
  `deductionsPhp` is employee-side only.
- **Which compensation each scheme assesses lives here, not in the rule set.**
  SSS on total compensation, PhilHealth and Pag-IBIG on monthly basic. That is a
  fact about the schemes rather than about the tables, and #229 deliberately
  owns only the tables.
- **13th month and de minimis are non-taxable, not removed from gross.** They are
  pay; they are simply not taxed. The ₱90,000 exemption is an annual aggregate,
  so the caller passes what the year has already used — a period that ignores
  that exempts the same ₱90,000 twice.
- **The withholding tax is PROVISIONAL, not the annual position.**
  Annualise-and-divide reproduces the monthly table exactly for level pay — the
  TRAIN monthly schedule *is* the annual one over 12 — but the arithmetic asserts
  "this period repeats 12 times", which a 13th month or any lump-sum bonus makes
  false: the lump sum annualises as though it were paid every month and lands in
  a higher bracket. On ₱50,000/month with a ₱200,000 13th month that
  over-withholds by ~₱4,507 across the year, which is why BIR requires a year-end
  annualisation adjustment. That adjustment is deliberately **not** computed here
  — it needs the whole year, and this function sees one period — and the gap is
  pinned by a test so it stays a measured quantity.
- **A negative net is a real answer.** Post-tax deductions exceeding what is left
  produce a negative `netPhp` rather than a clamp: clamping would silently
  under-collect and lose the remainder. #232 decides whether to reject the line
  or carry the balance.
- **Inputs it cannot answer are refused, not approximated.** `periodsPerYear`
  must be a positive integer (0 produced a `NaN` payslip, which serializes and
  totals; a negative read back as a legitimate-looking ₱0 of tax), and a rule set
  whose `shape` cannot be read for its `kind` throws a `RuleShapeError` naming the
  row — nothing in the schema ties the two together, so an SSS row declared
  PROGRESSIVE is a valid database row.
- **Money is `Prisma.Decimal` PHP at the boundary and integer centavos inside.**
  Centavos are the domain #229's readers are defined over and the only one where
  bracket boundaries behave; the conversion rounds half-up exactly once, on the
  way in. No float touches the path. Every output is asserted to be whole
  centavos.
- **`earningsForPeriod`** maps a `CompensationPackage` onto one period: monthly
  in full, annual spread across the year, one-off in full. Non-monetary benefits
  are excluded — notional value is not pay until #135 converts it, and counting
  it would inflate gross and every contribution computed on it.

**Verification:** `pnpm typecheck`, `pnpm lint` and `next build` clean. 55 new
tests in `lib/payroll/compute/` — the pipeline order, statutory bases and caps,
employer-share isolation, the exemption aggregate, post-tax advances, a
gross − deductions = net balance check across five salaries, plus the whole
pipeline replayed over #229's golden vectors (transcribed from the circulars,
not generated by this code).

**Follow-up, not in this change:** the **year-end annualisation adjustment**
that reconciles the provisional per-period withholding against what the year
actually owes (needs a whole year; belongs to whoever runs December, and is not
#231's ledger or #232's lifecycle); the run engine that assembles these into a
`PayrollRun` and decides which one-offs fall in which period (#232); and the
payslip snapshot and liability ledger the employer lines feed (#231).

---

## StatutoryRuleSet schema + PH seed data + golden vectors — #229

Workstream C of #225. Statutory rates change annually and sometimes
retroactively. In code, every change is a deploy and every historical payslip
silently becomes wrong — so they land as **versioned, effective-dated data with a
mandatory citation**.

- **`StatutoryRuleSet`** — `jurisdiction` (multi-country from day one), `kind`
  (`SSS | PHILHEALTH | PAGIBIG | WITHHOLDING_TAX`), `shape`, `version`,
  `effectiveFrom` / `effectiveTo`, a **mandatory `source`**, and `rules` as JSON.
  `@@unique([jurisdiction, kind, effectiveFrom])` is the natural key the seed
  upserts on. **Deliberately NOT in `DIRECT_TENANT_MODELS`** — it is shared
  reference data, and tenant scoping would make it invisible to every tenant.
- **The `shape` discriminator is load-bearing.** SSS is a `BRACKET_TABLE` over
  the Monthly Salary Credit and cannot be expressed as `rate × gross`;
  PhilHealth and Pag-IBIG are `PERCENTAGE_BOUNDED`; tax is `PROGRESSIVE`.
  `lib/payroll/statutory/shapes.ts` holds the three readers, pure and DB-free,
  in **integer centavos** — a float drifts on exactly the ₱0.005 boundaries that
  separate two SSS brackets.
- **PH schedules seeded** (`ph-rule-sets.ts`), each citing its primary source:
  SSS 15% of MSC ₱5,000–₱35,000 in ₱500 steps + the ₱10/₱30 EC premium
  (Circular 2024-006); PhilHealth 5% split evenly, ₱10,000 floor / ₱100,000
  ceiling (Circular 2020-0005 Rev. 1); Pag-IBIG 1%/2% employee, 2% employer on a
  ₱10,000 Maximum Fund Salary (HDMF Circular 460); withholding tax on the TRAIN
  second-phase annual table (RA 10963 / RR 8-2018). The 61 SSS rows are generated
  from the rate, step and EC threshold rather than hand-typed — 61 transcribed
  rows is 61 chances to fat-finger a peso — and pinned by the golden vectors.
- **`resolveRuleSet(jurisdiction, kind, asOf)`** — effective-dated lookup, so a
  payslip regenerated for March 2024 gets March 2024's schedule. Overlapping rows
  resolve to the latest `effectiveFrom` (a retroactive correction supersedes what
  it corrects). `requireRuleSet` throws 422 rather than letting payroll quietly
  skip a deduction because nobody loaded next year's table.
- **Golden vectors** (`ph-golden.json`, mirroring `zk/artifacts/mimc-golden.json`)
  — transcribed from the published tables, *not* generated by the readers they
  test. Each kind covers below floor, at floor, mid-range, at ceiling and above
  ceiling, plus every boundary where a rule changes shape: the last centavo of an
  SSS bracket, the ₱14,500/₱15,000 EC threshold, Pag-IBIG's ₱1,500 tier step.

**⚠️ Not yet compliance-reviewed.** Every figure is traceable to the cited
circular, but nobody with PH payroll-compliance responsibility has signed them
off. That has to happen before real salaries run through them — flagged in the
module docstring and in the fixture itself. The ₱2M–₱8M tax bracket is **30%**;
the 32% that secondary sources still repeat is the pre-2023 rate, and there is a
test pinning it.

**Verification:** `pnpm typecheck`, `pnpm lint`, `pnpm test` (148 files, 724
tests) and `next build` green against real Postgres — 33 golden vectors and 7
lookup tests, including one asserting the rule sets read identically from two
different tenants' clients.

---

## Audit log surfaced as an activity feed — #226

`recordAudit` (`lib/audit/log.ts`) has been writing to `AuditLog` since #143 —
across the admin, report, settings, key and disclosure paths — and nothing ever
surfaced it. Companies evaluating a payroll product expect to see who did what,
and much of it was already being captured. Read-only: no new writes, no new
audited actions, so the feed shows exactly the coverage that exists today (login
and payment creation, among others, are not yet among the call sites — see
Follow-up).

- **`GET /api/audit`** — newest-first, cursor-paginated, filterable by `actor`
  and `action`. **ADMIN/FINANCE only** (`FINANCE_ROLES`): the audit log says who
  did what with the company's money and its access, which is neither a VIEWER's
  nor HR's surface. The query schema is `.strict()`, so `?tenantId=…` is a 400,
  not a smuggled scope — the tenant only ever comes from the session and is
  injected by `forTenant`.
- **`/settings/activity`** — the feed, with actor/action filters and Load more.
  First page rendered server-side; filtering and paging re-query the same
  role-gated endpoint. A non-ADMIN/FINANCE user gets a 404, matching
  `/settings/team`, and `/settings` only renders the link to a role that can open
  it.
- **`metadata` and `ip` are never projected.** `metadata` is an untyped JSON bag
  written by ~20 call sites, so a feed that rendered it would be one careless
  `recordAudit` away from putting a token or view-key fragment on a screen.
  Withholding it is a property of the query rather than a filter someone has to
  remember — the same choice `recentAuditLogs` already makes for the platform
  console. A test asserts the projection carries exactly
  `id, action, actor, actorId, target, createdAt` and nothing else.
- **The filter lists are a `GROUP BY`, not a full scan.** Prisma only pushes
  `findMany({ distinct })` down to SQL under the `nativeDistinct` preview
  feature, which this schema does not enable — so `distinct` fetches every row
  and de-duplicates in Node. The audit log is append-only and never pruned, and
  this page renders the filter lists on every load, so `groupBy` is what keeps
  the query flat as the log grows.
- **A page cursor must name a row the tenant owns.** `forTenant` injects
  `tenantId` into `where` but not into `cursor`, which Prisma resolves with its
  own unfiltered `SELECT ... WHERE id = $1`. A foreign id never returns a foreign
  row, but it would position this tenant's page at that row's `createdAt` — a
  timestamp oracle. The cursor is read through the scoped client first, so a
  foreign, stale or invented cursor is a 400 rather than a silently empty feed.
- **Timestamps render in the reader's timezone.** The first page is
  server-rendered, so the cell paints an explicitly-labelled UTC value and swaps
  to local time on mount, with the exact ISO instant on hover — rather than an
  unmarked wall clock eight hours off from every other timestamp in the app.
- **Actor names are resolved tenant-scoped.** `AuditLog.userId` is a bare column
  with no relation, so usernames come from a second lookup filtered to the
  caller's tenant. A row attributed to a foreign user id — the shape a platform
  operator acting cross-tenant leaves behind — resolves to `null`, not to another
  workspace's username. There's a test for exactly that.

**Verification:** `pnpm typecheck`, `pnpm lint`, `pnpm test` (154 files, 751
tests) and `next build` green against real Postgres. New coverage:
`lib/audit/feed.test.ts` (10 cases — ordering, cross-tenant invisibility,
projection shape, actor resolution, both filters, cursor paging without repeats
or gaps, filter options), `app/api/audit/route.test.ts` (8 — the role matrix
including HR, limit clamping, strict query), and a case in
`tests/tenant-isolation.test.ts`.

**Follow-up, not expanded here:** the feed shows what is audited today. Actions
that aren't currently audited (login, payment creation, most read paths) are a
gap at the `recordAudit` call site, and widening them is its own change.

---

## Team invitations, expanded roles & /settings/team — #227

Signup always provisioned a **new tenant** (`provisionTenant`), so there was no
way to add a colleague to an existing workspace — a finance team had to share one
password. This is Workstream A of #225, and it unblocks the rest of it.

- **Role model expanded** — `Role` goes from `ADMIN | MEMBER` to
  `ADMIN | FINANCE | HR | VIEWER`. The migration maps every existing `MEMBER` to
  **VIEWER**: `MEMBER` never implied write intent, so mapping it into a writing
  role would have silently granted access. `isPlatformAdmin` is untouched — it
  remains the cross-tenant operator boundary that self-signup (and now an
  invitation) can never grant.
- **`Invitation` model** — `tenantId`, `email`, `role`, `tokenHash`, `expiresAt`,
  `acceptedAt`, `invitedByUserId`, plus `acceptedUserId` / `revokedAt`. Only the
  **sha256** of the token is stored, so a database read alone can't redeem an
  invite — the shape already proven by `ClaimLink` (#81/#184).
- **`POST /api/team/invitations`** — ADMIN only, CSRF-gated, rate-limited 20/h
  per tenant (it sends mail to a third party). The token is never returned in the
  response; it exists only in the email. Re-inviting an address rotates the
  token, so the earlier link stops working.
- **`POST /api/team/invitations/accept`** — the token rides in the **body**, so
  the endpoint is **CSRF-exempt by construction** (no ambient cookie for a
  cross-site page to forge with — the same reasoning as the claim-token path in
  `app/api/claim/route.ts`) and rate-limited 10/10min per IP. It creates a `User`
  on the **existing** tenant and never calls `provisionTenant`. Single-use is
  enforced inside the transaction by claiming the row with a conditional update,
  so two concurrent redemptions of one token still produce exactly one user.
- **`DELETE /api/team/invitations/[id]`** — revoke, tenant-scoped; a foreign id
  returns 404 rather than confirming another workspace's invite exists.
- **`PATCH /api/team/members/[id]`** — change role or deactivate. Two invariants:
  you cannot modify **yourself**, and the workspace must keep at least one active
  ADMIN. Deactivating deletes that member's live sessions, and `getSessionUser`
  + both login paths reject a deactivated user (with the same generic message as
  a bad password — never confirming the account exists).
- **`requireRole(session, roles)`** (`lib/auth/roles.ts`) with the groups
  `FINANCE_ROLES` (money movement + reports), `HR_ROLES` (people + compensation)
  and `TEAM_ROLES` (ADMIN only). Applied across every HR/report/disclosure/yield
  endpoint and their page guards, replacing the blanket `requireAdmin`, so
  FINANCE and HR get exactly the surface they need and VIEWER stays read-only.
  The sidebar now gates Reports/Yield on FINANCE and Employees on HR.
- **`/settings/team`** — ADMIN-only (404 otherwise): members with role selects and
  deactivate, pending invitations with revoke, and the invite form.
  **`/invite?t=…`** is the public landing page — the invitee has no session by
  definition, so, like `/claim/access`, the page authenticates the token itself.
- **Deactivation is reversible** — `deactivate` is a boolean, `false` clears
  `deactivatedAt`, and a deactivated row keeps a Reactivate button. An admin who
  deactivates the wrong member undoes it in the product, not with a manual
  `UPDATE` against production. Reactivating can never trip the last-admin guard.
- **`requireAdmin` is gone** — every production caller moved to `requireRole`;
  leaving the coarse gate exported would only invite a future route to reach for
  it. `requirePlatformAdmin` (the cross-tenant boundary) is untouched.
- **Email HTML is escaped** — `escapeHtml` in `lib/email/templates.ts` now wraps
  every interpolated value in both the invitation and the (pre-existing) claim
  template. Tenant names are user-supplied at signup and these messages go to
  third parties.

**Verification:** `pnpm typecheck`, `pnpm lint`, `pnpm test` (151 files, 725
tests) and `next build` all green against real Postgres. New coverage:
`lib/auth/roles.test.ts` (the gate matrix), `lib/team/invitation.test.ts`
(hash-only storage, same-tenant accept, single-use, expiry, revoke, cross-tenant
revoke refused), the three route suites, `middleware.test.ts` (invite public,
rest of `/api/team` gated), `lib/auth/session.test.ts` (deactivation kills a live
session) and `tests/tenant-isolation.test.ts` (a tenant can neither read nor
revoke another tenant's invitations).

---

## PayrollRun + PayrollRunLine schema and migration — #228

The foundation for the payroll run engine (Workstream B of #225). Until now the
product had per-employee `pay-salary` and a generic `PaymentBatch`, but no object
representing *"October payroll for all 40 active employees"* — no pay period, no
lifecycle, no per-line recovery. Schema + migration only; the API, UI and the
approve→execute engine land in #232.

- **`PayrollRun`** — `periodStart` / `periodEnd` / `payDate`, a
  `PayrollRunStatus` lifecycle (`DRAFT → PENDING_APPROVAL → APPROVED →
  PROCESSING → COMPLETED | PARTIALLY_FAILED | CANCELLED`), maker-checker fields
  (`createdByUserId`, `approvedByUserId`, `approvedAt` — the approver must differ
  from the creator, enforced in the approve path since Postgres can't express
  it), and `batchId` linking to the **existing** `PaymentBatch` on execute rather
  than inventing a second settlement path. Indexed `@@index([tenantId, periodStart])`.
- **`PayrollRunLine`** — one row per employee per run, cascade-deleted with its
  run, carrying `grossPhp` / `deductionsPhp` / `netPhp`, an optional `paymentId`
  set when the payout is created, and `PayrollRunLineStatus`
  (`PENDING | PAID | FAILED | SKIPPED`) + `failureReason` so a single failed
  payout is retried without re-running the whole batch.
  `@@unique([runId, employeeId])` — an employee appears at most once per run.
- **Tenant-scoped.** Both models carry their own `tenantId` and are registered in
  `DIRECT_TENANT_MODELS` (`lib/db.ts`), so `forTenant()` forces the scope on every
  read and write.
- **Money is `Decimal`, never a float.** All amounts are PHP at this layer;
  stablecoin conversion happens at payout with a snapshotted FX rate (#231).

**Verification:** `pnpm typecheck`, `pnpm lint` and `pnpm test` (146 files, 684
tests) green against real Postgres; migration
`20260910004702_add_payroll_run` applies cleanly. `tests/tenant-isolation.test.ts`
gains three cases: cross-tenant reads of runs and lines are invisible, a Tenant-B
run can't be fetched by id from a Tenant-A session, and the per-run employee
uniqueness constraint rejects a duplicate line.

**Notable deviation from the issue:** money columns use `Decimal(38, 8)`, not the
`Decimal(23, 7)` written in the issue body — (38, 8) is the actual money
convention across the schema (`Payment`, `PaymentBatch`, `SalaryAdvance`,
`YieldPosition`, …) and `docs/migrations.md`, and the acceptance criterion asks
for consistency with it.

---

## Link-only recipient claim — no account between a contractor and their pay — #184

Closes the last gap in the recipient surface: a contractor who has **never signed
up** opens the emailed link and cashes out. Previously `/claim/access?t=…` was
behind a receiver login wall (middleware bounced to `/claim/login?next=…`), so
the "user-facing" flow still demanded an account — the criterion #190 explicitly
left as a security-sensitive follow-up.

- **`authorizeClaimLink(token)`** (`lib/receiver/claim-link.ts`) — the token is the
  credential. Validates the sha256 lookup + 14-day expiry and returns the single
  `paymentId` it was minted for, plus the `Receiver` id **if** that email happens
  to have an account (so an existing user's claim still gets attributed) and
  `null` if not.
- **`/claim/access` is public** (`middleware.ts`) — the page authenticates `?t=`
  itself via `revealClaimLink`, exactly like the no-login disclosure pages
  (`/verify/…`, #128). Every other receiver page stays session-gated.
- **`POST /api/claim`** accepts either auth: a `claimToken` in the body, or the
  existing receiver session. The token path is **CSRF-exempt by construction** —
  the credential rides in the body, not as an ambient cookie, so a cross-site
  page has nothing to forge with (same reasoning as the bearer API-key path on
  `/api/payments`, #202) — and **rate-limited 10/min per token** so it can't be
  used to grind notes.
- **Scoped to one payout.** `submitClaim` now takes a `ClaimAuth`
  (`{ receiverId: string | null, paymentId? }`); `resolveClaimablePayment` rejects
  any note that doesn't resolve to the granted payment, as a 404 rather than a
  403 so a link holder can't probe which notes exist. `Payment.receiverId` was
  already nullable, so an account-free claim settles unattributed — no schema
  change.
- Tests: `authorizeClaimLink` (grant, attribution once an account exists, unknown
  + expired), the route's four token cases (claims without session/CSRF, 401 on a
  dead token, 429 under the grinder, 422 still validates), the binding + null-
  receiver settlement against a real DB, the reworked middleware expectation, and
  `ClaimForm` sending/omitting the token — 11 new cases.

> A leaked link exposes exactly the one payout it was minted for: no tenant data,
> no other recipients, and it dies after 14 days or on first settlement.

Also fixed a latent, order-dependent test flake the new cases surfaced: with
`globals: false` Testing Library's auto-cleanup is off and the whole suite shares
one jsdom document (`pool: forks`, `singleFork`), so
`tests/demo/replay-controller.test.tsx` and `components/ui/__tests__/StatusBadge.test.tsx`
were leaving mounted trees behind. That made the *next* jsdom file's `getByText`
fail with "found multiple elements" whenever file scheduling put them adjacent
(reproduced ~2 runs in 15; 20/20 green after adding `afterEach(cleanup)` to both).

## Multi-wallet connect — Freighter / LOBSTR / xBull / … — #185

The recipient claim flow's "Connect wallet" now opens a wallet picker (Freighter,
LOBSTR, xBull, Albedo, and other SEP-43 wallets) instead of Freighter-only —
supersedes the bespoke Freighter connect (#194) with the Stellar Wallets Kit.

- `lib/wallet/wallet-kit.ts` — thin, **client-only** `connectWallet()` over
  `@creit.tech/stellar-wallets-kit`, **dynamically imported** so the (heavy)
  wallet/WalletConnect stack never evaluates during SSR; uses `defaultModules()`
  (browser wallets only — no Ledger/Trezor native deps). Returns the connected
  `G…` address; `WalletError` on cancel/no-address. No private key touches our
  servers.
- `ClaimForm.tsx` — the wallet cash-out button now reads "Connect wallet" and
  fills the address from any picked wallet.
- Removed the superseded `lib/wallet/freighter.ts` + the `@stellar/freighter-api`
  dep (the kit bundles its own Freighter module).
- Tests: `lib/wallet/wallet-kit.test.ts` (kit mocked — init/testnet, address,
  cancel, no-address) + `ClaimForm` connect. Live picker is manual-QA only
  (can't drive a wallet extension in headless CI).

## Webhook-out — signed settlement events for partners — #206

Partners can subscribe to `payment.settled` events instead of polling. Completes
the composability story alongside the public API + SDK.

- **`WebhookEndpoint`** model (migration `20260720000000_add_webhook_endpoint`) —
  tenant-scoped; the HMAC secret is **encrypted at rest** (ciphertext + nonce,
  never plaintext). Added to `DIRECT_TENANT_MODELS`.
- **`lib/webhooks/outbound.ts`** — `buildSettlementEvent` + `signEvent` (reuses the
  same `signHmac`/`verifyHmac` as inbound anchor webhooks, so partners verify with
  a shared secret over the raw body).
- **`lib/webhooks/deliver.ts`** — loads a tenant's active endpoints on settlement,
  signs, and POSTs `X-Trexure-Signature` with retry/backoff + timeout. **Never
  throws** — a dead partner endpoint can't affect reconciliation.
- **`lib/reconcile/matcher.ts`** — fires delivery fire-and-forget on the genuine
  `→ SETTLED` transition (not on the concurrent-settle no-op).
- **`/api/webhooks/endpoints`** (POST create → secret shown once; GET list without
  secrets) + `[id]` DELETE — session-authed, tenant-scoped, audit-logged.
- Docs: partner-facing "Subscribe to settlement webhooks" in
  `docs/api/quickstart.md` (register + verify signature + payload).
- Tests: outbound round-trip vs `verifyHmac`, delivery (sign/retry/give-up/skip/
  never-throw), both routes, and matcher unchanged — 21 new cases, all offline.

> Migration is hand-written to the repo's SQL conventions but **not applied in
> the sandbox** (no DB); CI's `prisma migrate` + DB-backed suite validate it.

## Public API — create + list payments via API key — #202 (part of #189)

Completes the public API's create→fetch loop: a third party can now **create** and
**list** payments with a tenant API key, not just fetch receipts.

- `app/api/payments/route.ts` — `POST`/`GET` authenticate via **session (CSRF-gated)**
  OR a **tenant API key** (`Authorization: Bearer`). The API-key path bypasses CSRF
  (bearer tokens aren't sent ambiently by browsers) and is **rate-limited per
  tenant** (writes 30/min, reads 120/min → `429`); `401` when neither authenticates.
  `createPayment`/`listPayments` are tenant-scoped already, so no schema change.
  Idempotency-Key handling unchanged.
- `docs/api/openapi.yaml` — documented `POST`/`GET /api/payments` (+ `CreatePaymentRequest`/`Payment` schemas); `docs/api/quickstart.md` gained a create example.
- Tests: `app/api/payments/route.test.ts` — session vs API-key vs none, CSRF-exempt
  bearer, rate-limit 429 short-circuits create, tenant scoping (7 cases, no DB).

## Recipient claim confirmation — "₱ received" + friendly status — #190 (part of #184)

The recipient cash-out now ends on a warm, consumer confirmation instead of a
developer-oriented "settled + explorer link", and the inbox speaks pending →
claimed → paid instead of raw `PaymentStatus` enums. Presentational only — no
auth, middleware, or chain changes (the link-only-auth criterion of #184 stays a
separate, security-sensitive follow-up).

- `lib/receiver/claim-status.ts` — pure `recipientStatus(status, { claimed })`
  mapping `Payment.status` → `{ pending | claimed | paid | failed }` with
  recipient-facing labels; shared by the confirmation and the inbox so a raw enum
  never leaks to a claimant.
- `components/receiver/ClaimConfirmation.tsx` — success screen: a **bank**
  cash-out leads with **"₱{amount} received"** (from the fiat receipt's
  destination); a **wallet** payout confirms "{amount} XLM sent to your wallet".
  Explorer link + on-chain receipt kept as secondary proof.
- `ClaimForm.tsx` renders `ClaimConfirmation`; removed the now-dead `501 "coming
  soon"` branch (the `/api/claim` route is fully wired — corrected its stale
  comment too).
- `NotificationItem.tsx` — inbox rows show the friendly label.
- Tests: `lib/receiver/claim-status.test.ts` (pure mapping) + jsdom
  `components/receiver/ClaimConfirmation.test.tsx` (₱-received, wallet, fallback,
  explorer link). Offline; no DB.

## Public API — thin embeddable TypeScript SDK — #198 (part of #189)

A tiny, dependency-free client other Stellar apps can embed to consume Trexure's
public API — the composability story, paired with the OpenAPI/quickstart (#196).

- `sdk/trexure.ts` — `TrexureClient({ apiKey, baseUrl?, fetch? })` with
  `getReceipt(paymentId)`; `TrexureApiError` on non-2xx (carries HTTP status +
  problem `detail`). Uses global `fetch` (Node 18+/browser); `fetch` is
  injectable for tests/proxies. Never ship a tenant key in a browser bundle.
- `sdk/README.md` — copy-in usage.
- Tests: `sdk/trexure.test.ts` — Bearer header + URL, trailing-slash + id
  encoding, 429/detail, non-JSON error body. Fully offline (injected fetch).

## Recipient wallet connect — Freighter in the claim form — #194 (part of #185)

The recipient claim flow's wallet cash-out lets a claimant **connect Freighter**
and auto-fill their payout address instead of pasting a raw `G…` key — the
smallest friction-reducing slice of #185. Additive: manual paste still works, and
no private key ever reaches our servers (Freighter signs client-side).

- `lib/wallet/freighter.ts` — thin, client-only wrapper over
  `@stellar/freighter-api` (`isFreighterAvailable`, `connectFreighter`),
  **dynamically imported** so it never evaluates during SSR; friendly
  `FreighterError` for not-installed / rejected.
- `ClaimForm.tsx` — a "Connect Freighter" button on the wallet method fills the
  address field and surfaces connect errors inline.
- Tests: `lib/wallet/freighter.test.ts` (jsdom, SDK mocked — available/connect/
  reject/no-address) + a `ClaimForm` connect case. The live extension path needs
  manual QA (not exercisable in headless CI); the wrapper logic is covered.

## Public API — rate-limited receipt endpoint + OpenAPI/quickstart — #196 (part of #189)

First published slice of the public API. `GET /api/payments/{id}/receipt` already
accepts a tenant API key (`Authorization: Bearer <key>`); this rate-limits the
programmatic path and documents it.

- `app/api/payments/[id]/receipt/route.ts` — the **API-key path** is now throttled
  per tenant (`enforceRateLimit`, 120/min → `429 problem+json`) before any DB hit;
  interactive session reads are unaffected.
- `docs/api/openapi.yaml` — OpenAPI 3.1 spec (receipt endpoint, `bearerAuth`
  scheme, `Receipt`/`Problem` schemas), validated well-formed.
- `docs/api/quickstart.md` — get a key → curl the receipt; documents only what
  works today and lists what's still tracked in #189 (create-via-key, SDK,
  webhook-out).
- Tests: extended `route.test.ts` — asserts the API-key path rate-limits (429
  short-circuits before the DB) and session reads don't.

## Batch disbursement — bulk CSV/paste import of recipients — #192 (part of #187)

Pay N recipients at scale without typing each row. The shielded-pool batch
(`/pool/batch`) already disburses to N recipients in one action with per-recipient
reconciliation, receipts, and claim links (#187's acceptance criteria) — this adds
bulk entry.

- `lib/pool/batch-import.ts` — pure, client-safe `parseBatchRecipients(text)` →
  `{ ref, amount, email }[]` from pasted CSV/TSV (documented order `ref, amount,
  email`); skips blanks, an optional header row, and invalid/over-cap lines
  (capped at 50 to match `poolBatchSchema`), returning a `skipped` count. Server
  validation stays authoritative.
- `BatchRail.tsx` — an "Import CSV" panel: paste rows → "Add rows" appends them
  (dropping the empty starter row) with an "imported X · skipped Y" note.
- Tests: `lib/pool/batch-import.test.ts` (parser: comma/tab, header, skips, cap)
  + jsdom `BatchRail.test.tsx` (paste → rows populate). Offline; no DB/API change.

## Treasury Float Yield — demo video

A Playwright screen-recording of the Treasury Float Yield feature, mirroring the
other `demo:record:*` recorders.

- `scripts/seed-yield-demo.mts` — seeds a deterministic demo scenario for the HQ
  tenant (yield enabled, 2 positions in yield + 2 unwound with accrued yield + fee;
  in-yield 6500, accrued 60, fee 0.15). Idempotent.
- `scripts/record-yield.mjs` + `pnpm demo:record:yield` — records the walkthrough
  to `docs/demo/trexure-yield.mp4` (~23s, 1080p): login → Treasury Yield dashboard
  (in-yield balance · accrued yield · effective APY) → enable + configure yield
  (real persisted settings action) → Reports → Yield Attribution report
  (per-position principal / accrued / fee / net + CSV/PDF export). Needs
  `ENABLE_YIELD=true pnpm dev`.
- README + `docs/demo/runbook.md` (new "Act 4 — Treasury Float Yield") link it.

## Treasury Float Yield — P6 attribution + platform fee + E2E — #167 (epic #161, COMPLETE)

The finale: platform-fee accounting, a per-tenant yield attribution report, and an
end-to-end tie-out. **Completes epic #161** (P1–P6).

- **Platform fee recorded per position**: `sweepOut` now computes `feeAmount =
  feeBps × accrued` (rate snapshotted at sweep-in) and persists it on the
  `YieldPosition` (P3 left it 0). Default 0 bps → 0 fee. The dashboard sums the
  **recorded** `feeAmount` (not a re-derivation from the current rate).
- **Yield Attribution report** `lib/reports/yield-attribution.ts`
  (`buildYieldAttribution`): per-position rows (principal, accrued, feeBps,
  platform fee, net-to-tenant, both swap tx) + roll-up by asset and status counts,
  read straight from stored positions (no drift). Reuses the R1–R5 csv/pdf/scope
  foundation. Route `GET /api/reports/yield?from&to&format=csv|pdf` (`requireAdmin`
  + audit + stream); ADMIN-gated `/reports/yield` page (preview + download) + a
  gated card on `/reports` (shown when `ENABLE_YIELD`).
- **E2E verified** against real Postgres — fund → sweep-in → sweep-out → settle →
  receipt + attribution + dashboard — every figure ties out across all three
  surfaces (accrued 49.5, platform fee 0.12375, net 49.37625). The buffer-fallback
  path is covered by the P3 unit test.
- Tests: DB-backed attribution builder + rollup, CSV snapshot, route RBAC/audit/
  stream, `feeAmount` persistence in `sweepOut`, dashboard summing recorded fee.

**Epic #161 done** — P1 #162 (schema) · P2 #163 (sweep-in) · P3 #164 (sweep-out +
liquidity-sacred fallback) · P4 #165 (receipt/reconciliation) · P5 #166
(settings + dashboard) · P6 #167 (attribution + fee + E2E). ZK privacy path
unchanged throughout; simulated swap leg (a real testnet DEX path payment can
replace `lib/yield/swap.ts` without touching the engine).

## Treasury Float Yield — P5 settings UI + treasury dashboard — #166 (epic #161)

An ADMIN-only, `ENABLE_YIELD`-gated `/yield` page: configure yield and see the
numbers. Gated exactly like `/reports` + the pool rail (`if (!env.ENABLE_YIELD)
notFound()`, then `role !== "ADMIN" → notFound()`).

- **Dashboard read model** `lib/yield/dashboard.ts` `loadYieldDashboard`: sums in
  the DB (bounded, exact Decimal) — in-yield balance (Σ principal where
  `SWEPT_IN`), realized accrued yield (Σ `accruedYield`), platform fee + net,
  active/unwound/failed counts, and effective APY (the demo `YIELD_APY_BPS`).
- **Settings action** `lib/yield/actions.ts` `saveYieldConfigAction`: `requireAdmin`
  (tenantId from the session, never the form) → `saveYieldConfig` (validates) →
  `recordAudit("yield.config.update")`. Server-action pattern (`useActionState`,
  no CSRF token — Next's built-in origin protection), mirrors `lib/settings`.
- **UI**: `app/(app)/yield/{page,YieldSettingsForm}.tsx` — KPI cards (`KpiStat`),
  enable/buffer/threshold/fee form, disabled-state banner. Gated **"Treasury
  Yield"** sidebar link (new `yieldEnabled` prop threaded layout → AppShell →
  Sidebar; shown only for ADMIN + flag on).
- Tests: DB-backed dashboard aggregate, server-action (session-tenant/audit/422/
  non-admin), Sidebar link visibility (ADMIN+flag vs member vs flag-off). 50 yield/
  shell tests green. **Live-verified**: admin renders the page (APY 5.00% + form);
  a member gets the not-found page (gate holds).

## Treasury Float Yield — P4 receipt & reconciliation integration — #165 (epic #161)

The two swap hops and the accrued yield now **appear** in the Stripe-style receipt
and tie out in reconciliation — never hidden.

- **Receipt yield block** (`lib/reconcile/receipt.ts`): `buildReceipt` attaches an
  optional `yield` block when the payment had a `YieldPosition` — asset, status,
  swept principal, gross accrued, platform fee (`feeBps` × accrued), net-to-tenant,
  round-trip swap slippage, and both swap tx refs. Every figure is **derived from
  the stored position** (no re-derivation drift), via the new exported
  `buildYieldBlock`. Absent when there's no position (existing receipt shape
  unchanged).
- **Renderers** (defensive, hidden when absent): `lib/pdf/receipt.ts` adds a yield
  line group; `components/ReceiptPanel.tsx` shows a "Treasury Yield" card;
  `lib/ui/types.ts` `Receipt` gains the optional `yield`.
- **Reconciliation** (`lib/reports/reconciliation.ts`): settled rows carry
  `yieldAccrued` (read from the stored receipt, position fallback); totals gain
  `yieldBySymbol`; CSV/PDF get a Yield column + yield totals. New exception
  reasons — *float still in yield position* (non-settled `SWEPT_IN`) and *yield
  unwind failed — served from buffer* (a settled payment with a `FAILED` position
  is surfaced as a drift to reconcile).
- Tests: receipt yield-block (present/absent + exact derivation), DB-backed
  reconciliation (accrued surfacing, yield totals, both new exception reasons),
  updated CSV snapshot. 16 receipt/recon tests green; live-verified `buildReceipt`
  + PDF against real Postgres.

## Treasury Float Yield — P3 sweep-out + liquidity-sacred fallback — #164 (epic #161)

At disbursement, the payment's yield position is unwound (YLDS → USDC), the
accrued yield is recorded, and the liquid funds back the payout. **Liquidity is
sacred**: a failed unwind never blocks or delays the payout.

- **`lib/yield/accrual.ts`** — `accrueYield`: simulated linear accrual at a demo
  5% APY over the hold (funding → disbursement). Pure Decimal, deterministic.
- **`lib/yield/sweep.ts`** — `sweepOut(tenantId, paymentId, { now? })`: unwinds a
  `SWEPT_IN` position (simulated swap on `principal + accruedYield`), persists
  sweep-out (tx, ledger, returned amount, `accruedYield`) and flips the position
  + payment to `SWEPT_OUT`, in one `$transaction`. Idempotent (replays the prior
  outcome); flag- and position-gated. **Never throws.**
- **Liquidity-sacred fallback**: if the unwind throws, the position is marked
  `FAILED`, an alert is raised (`recordAudit` `yield.unwind.failed` + `logger.error`),
  and a `fallback` result is returned with the `shortfall` the caller draws from
  the liquid `minIdleBuffer` — the payout window is never missed.
- **Wiring**: the disbursement trigger (`POST /api/mock-anchor/payout`) unwinds
  before paying out, symmetric with P2's sweep-in at funding. Flag-gated (default
  off → no-op).
- Tests: accrual (linear/full-year/zero), DB-backed sweep-out (unwind + accrual +
  transition, flag-off/no-position skips, idempotency, **failed-unwind → fallback +
  audit alert + no re-alert**). 33 yield tests green.

## Treasury Float Yield — P2 sweep-in engine — #163 (epic #161)

When a yield-enabled tenant funds a payment intent, the eligible idle balance is
swept into the yield asset and the payment advances to `SWEPT_IN`. Flag-gated
(`ENABLE_YIELD`, default off) so it's a pure no-op for everyone else.

- **`lib/yield/eligibility.ts`** — `computeSweepAmount`: keeps `minIdleBuffer`
  liquid, only sweeps the remainder once it clears `sweepThreshold` (pure Decimal
  math, no floats).
- **`lib/yield/swap.ts`** — `simulateSwap`: a **simulated** USDC↔YLDS swap
  (maintainer decision on #163) — deterministic 1:1 peg minus a small demo-grade
  slippage (5 bps), stable pseudo tx-hash/ledger from the seed. No network, no
  funds move; a real testnet DEX path payment can replace this module later
  without touching the engine.
- **`lib/yield/sweep.ts`** — `sweepIn(tenantId, paymentId)`: records a
  `YieldPosition` (`SWEPT_IN`, principal + acquired amount + fee snapshot + swap
  refs) and transitions the payment `PENDING → SWEPT_IN` in one `$transaction`.
  Idempotent (unique-constraint race → treated as done); flag/config gated.
- **Wiring**: `createPayment` calls `sweepIn` after funding, **best-effort** — a
  sweep failure never fails the payment (funds stay liquid). Off by default.
- Tests: eligibility (buffer/threshold branches), swap (determinism/slippage),
  DB-backed sweep (flag-off no-op, config-off no-op, sweep+transition,
  below-threshold, idempotency). 23 green.

## Treasury Float Yield — P1 schema & config foundation — #162 (epic #161)

The additive, offline foundation for routing idle tenant balances into a
yield-bearing asset (YLDS) between funding and disbursement. No sweeps yet —
this phase is data model, per-tenant config, feature flag, and state-machine
states that unblock P2–P6.

- **`PaymentStatus`** gains `SWEPT_IN` / `SWEPT_OUT` (funds in yield / unwound
  back to liquid). Additive — existing fiat/pool flows never enter them and no
  transition logic changed.
- **`YieldConfig`** (per-tenant, `@@unique tenantId`): `enabled`, `yieldAsset`
  (default `YLDS`), `minIdleBuffer`, `sweepThreshold` (`Decimal(38,8)`), and a
  platform management fee `feeBps` (`Decimal(5,2)`, default 0 → 100% of yield to
  the tenant). Registered in `DIRECT_TENANT_MODELS`.
- **`YieldPosition`** (per-payment, `@@unique paymentId`) with `YieldStatus`
  (`PENDING → SWEPT_IN → SWEPT_OUT → UNWOUND`, or `FAILED` when served from the
  liquid buffer). All swap columns nullable — written in P2/P3.
- **`ENABLE_YIELD`** flag (default off) + `YIELD_ASSET_CODE` in `lib/env.ts` /
  `.env.example`; `lib/yield/config.ts` (`loadYieldConfig` / `saveYieldConfig`,
  money-as-string, 422 on bad amounts/bps).
- Migration `add_treasury_yield_foundation` (purely additive). Tenant-isolation
  cases for both models + a DB-backed config round-trip test.

## Security: per-tenant webhook secret (H1) — #143

A High finding. Both webhook handlers verified with one process-wide token, and
the per-tenant `AnchorConfig.webhookSecret` the settings UI stores was never read
— so anyone holding the single shared token could forge settlement events for
**any** tenant, and rotating a tenant's secret had zero effect.

- **Fiat webhook** (`/api/webhooks/fiat`) now resolves the referenced payment's
  tenant and verifies the HMAC against **that tenant's** stored
  `AnchorConfig.webhookSecret` (new `lib/anchor/secret.ts` — handles both stored
  layouts: settings `nonce||ciphertext` and seed/signup `ciphertext` + `config.nonce`).
  Falls back to the global env token for unconfigured tenants / unmatched events,
  so the demo and first boot keep working. Live-verified: the seed-stored secret
  decrypts back to the global token, so the mock anchor still verifies.
- **Chain webhook** stays a single global service, but its secret is formalized
  in the env schema.
- **`lib/env.ts`:** `ANCHOR_CALLBACK_TOKEN` raised to `min(32)`; added optional
  `XENDIT_CALLBACK_TOKEN` / `CHAIN_WEBHOOK_SECRET` (both `min(32)`), replacing the
  bare `process.env` reads.

## Security: rate-limit expensive authenticated endpoints — #143

A Medium finding. Only login / signup / webhooks / verify-token were throttled, so
an authenticated user could pin CPU and run up RPC/testnet cost on the expensive
endpoints. Added a shared `enforceRateLimit(key, {limit, windowSec})` helper
(returns a 429 `problem+json` with `Retry-After`, or null) and applied it
**per-tenant, after auth**, on:

- `POST /api/payments/[id]/verify-proof` (Groth16 + Soroban RPC) — 15/min
- `POST /api/payments/[id]/decrypt` (view-key AES) — 30/min
- `GET /api/reports/disclosure` (decrypts every shielded payment in range) — 10/min
- `POST /api/pool/{deposit,withdraw,batch}` (real testnet tx) — 15 / 15 / 10 per min

## Security: login-action anti-enumeration + `X-Powered-By` off (lows) — #143

Two low-severity hardening items from the audit.

- **Login server action** (the form path users actually hit) now matches the
  `/api/auth/login` route: it throttles per-IP (10/5min) and per-username
  (5/5min), and **always runs an argon2 verify** — against a shared dummy hash
  when the username is unknown — so response timing no longer reveals whether a
  username exists. The dummy-hash helper is extracted to `lib/auth/password.ts`
  (`getDummyHash`) and shared by the route and the action. (Signup already had
  rate-limiting.)
- **`poweredByHeader: false`** in `next.config.ts` — stop advertising the
  framework via `X-Powered-By`.

## Performance: bounded/aggregated dashboard KPIs (H4) — #143

Part of the H4 finding (unbounded reads). The dashboard — the most-hit page —
did `findMany({ where: { status: "SETTLED" } })` with **no `take`** and summed /
averaged in JS, so it grew linearly with lifetime settled volume forever (and
accumulated `volumeSettled` as a `Number` float).

- **Volume** is now a DB `aggregate({ _sum: { sourceAmount } })` — bounded and
  exact (no more `Number(...)` reduce).
- **Settlement-time average** samples a bounded most-recent window
  (`orderBy: updatedAt desc, take: 200`) instead of every settled row ever. A
  timestamp-difference average has no Prisma `_avg`, and this keeps the "no raw
  SQL" property; the trade-off is that the average reflects recent activity
  rather than all-time (well-suited to a live KPI).

Still open in H4: cursor-batching the report builders (`reconciliation` / `fx` /
`disclosure`) so a wide date range doesn't load every row + leg + receipt into
memory at once.

## Correctness: money as Decimal string, not float (H2) — #143

A High finding. The pool + HR payout path ran money through JS `number`:
`BigInt(Math.round(amount * 1e7))` (float × 1e7), `z.coerce.number()` amount
schemas, and `successTotal += receiver.amount` (float accumulation). Safe only
because `/pool` caps at 10 000 XLM — but the **HR salary/advance/conversion
payouts bypass that cap** and cast `Prisma.Decimal → Number`, so a large salary
could exceed 2^53 stroops and silently lose precision.

Money now threads a **Decimal string** end-to-end, never a float:

- **`lib/validation/pool.ts`:** a shared `xlmAmount` schema — normalizes a JSON
  number to its string form, then validates with `Prisma.Decimal` (positive,
  ≤ 10 000, ≤ 7 dp). Used by the deposit / demo / batch-receiver schemas.
- **`lib/pool/service.ts`:** new `xlmToStroops(amount: string)` converts via
  `Prisma.Decimal` (exact above the 2^53 boundary) and **throws** on sub-stroop
  (> 7 dp) precision rather than rounding money away. `PoolDepositResult.amount`
  is now a string.
- **`lib/pool/batch.ts`:** accumulates the batch total as `Prisma.Decimal`;
  result `amount` / `totalSourceAmount` are strings.
- **HR routes** pass the Decimal string straight through (dropped `Number(...)`).
- **Pool client** (`PoolRail` / `BatchRail`) sends the raw string on the wire.

Tests: `xlmToStroops` stays exact at `9007199254740993` stroops where
`Math.round(amount*1e7)` loses it; schema rejects > 7 dp / over-cap / non-positive;
batch total accumulates as a string.

## Correctness: atomic idempotency on payment creation — #143

A Medium finding. `POST /api/payments` did check-then-act (`getCachedIdempotent`
→ `createPayment` → `setCachedIdempotent`), so two concurrent requests with the
same `Idempotency-Key` both missed the cache and both submitted a real Soroban tx
+ created duplicate `Payment`s.

Now `lib/idempotency.ts` exposes `reserveIdempotent` (`SET NX` with a short
placeholder TTL): exactly one caller wins the reservation and reaches
`createPayment`; a loser returns the finalized id (200, idempotent) or, if the
winner is still in flight, **409** to retry. The reservation is released on a
`createPayment` failure so a legitimate retry isn't locked out, and auto-expires
(5 min) if the request crashes mid-flight.

## Security: audit trail on money-moving HR routes — #143

A Medium finding. `recordAudit` covered admin/report/settings actions but not the
HR payout paths, so a successful disbursement left no queryable actor+amount
record. Added a structured audit row (with caller IP) on the success path of:

- `POST /api/hr/advances/[id]/approve` → `hr.advance.disburse`
- `POST /api/hr/conversions/[id]/approve` → `hr.conversion.disburse`
- `POST /api/hr/employees/[id]/pay-salary` → `hr.salary.payout`

Each records the actor, tenant, target, and money metadata (amount / net /
gross-deduction-repaid) only **after** the payout succeeds — a failed payout
(502) or CSRF/flag rejection writes nothing.

## Security: harden the demo-gated mock-anchor routes — #143

A Medium finding. Both `mock-anchor` routes are behind `ENABLE_MOCK_ANCHOR`, but
tightened before that flag is ever on outside dev:

- **`POST /api/mock-anchor/payout`** now calls `assertCsrf(req)` — it's a
  state-changing POST that was authenticated but had no CSRF check.
- **`GET /api/mock-anchor/payouts`** is tenant-scoped: `WebhookEvent` is a global
  model, so it returned every tenant's payout payloads to any signed-in member.
  It now filters events to those whose `payload.intentId` maps to a payment the
  caller's tenant owns (via `forTenant`).

## Correctness: guard salary-advance settlement against concurrent double-settle — #143

Third slice of the #143 audit (a Medium). `settleAdvancesForPayout`
(`lib/hr/advances.ts`) read the employee's DISBURSED advances **outside** any
transaction and then updated each **by `id` alone** — no status/outstanding
guard. Two concurrent `pay-salary` runs for one employee both read the same
outstanding and both wrote, silently losing one update (the ledger dropped once
though the employee was charged twice; a partial deduction could also leave a
stale outstanding).

Fix: do the read **and** the guarded writes in one interactive `$transaction`,
each write a **compare-and-set** (`updateMany where { id, status: "DISBURSED",
outstanding: <as-read> }`). If a concurrent run already moved the advance, the
stale write matches 0 rows → the whole settlement throws (409) and rolls back
instead of double-decrementing. Matches the existing approve/disburse/reject
guard pattern in the same file; the `pay-salary` route already surfaces a
settle-time throw for reconciliation. Regression test drives two racing
settlements and asserts the total repaid equals the true outstanding (not 2×).

## Demo: HR-payroll video walkthrough — #144

Recorded walkthrough of the employee / HR-payroll suite (#133/#134/#135) so it
can sit alongside the other demo recordings. New `scripts/record-hr.mjs` +
`pnpm demo:record:hr` (Playwright → ffmpeg, mirroring `record-audit-link.mjs`)
drives one continuous ADMIN flow: onboard an employee with a base salary and a
convertible non-monetary benefit → request a salary advance, **approve & pay** it
through the pool rail, **Run salary payout** (advance netted FIFO, marked
repaid) → convert part of the benefit to cash and **approve & pay** it.

The approve-&-pay / salary-run / convert steps settle on the pool rail (real
testnet), so the recorder needs `ENABLE_POOL_RAIL=true` + a funded
`STELLAR_SOURCE_SECRET`; it also pre-warms the authed routes (Next dev compiles
on first hit) so the recorded pass is smooth. Output committed to
`docs/demo/trexure-hr.mp4` (~50s); linked from the README and the demo runbook.

## Performance: missing database indexes — #143

Second slice of the #143 audit — the High/Medium **missing-index** findings.
Adds four indexes (migration `add_perf_indexes`), all additive, no behavior
change:

- **`Payment(poolCommitment)`** (H3) — `lib/receiver/claim.ts` looks up the
  disbursement by note commitment with **no** tenant filter, so it couldn't ride
  the `[tenantId, …]` composites and did a full table scan on **every** claim.
  Confirmed via `EXPLAIN`: now an index scan.
- **`Notification(paymentId)`** — `markNotificationsClaimedForPayment` updateMany's
  by `paymentId` on every claim (the FK column isn't auto-indexed in Postgres).
- **`WebhookEvent(provider, createdAt)`** — provider-filtered, newest-first
  scans (mock-anchor payouts view).
- **`AuditLog(createdAt)`** — the platform-operator audit list reads newest-first
  with no tenant filter, which the `[tenantId, createdAt]` composite can't serve.

Deliberately **not** indexed: `Payment.poolNullifierHash` — it's only ever
written / read on an already-loaded row, never a `where` key, so an index there
would only add write cost. (H4 unbounded reads, H1 webhook trust model, and H2
money-as-float remain open in #143.)

## Security C1: platform-admin boundary closes cross-tenant takeover — #143

First slice of the #143 security audit — the **critical** finding (C1). The
`/admin` console was built as a cross-tenant *operator* view (enumerate every
tenant, create users in any tenant, read the global webhook/audit logs) but was
gated only by `requireAdmin()`, i.e. `role === "ADMIN"`. Since self-signup makes
every user an ADMIN of its own tenant, any tenant admin could enumerate a victim
tenant and mint an ADMIN inside it → full multi-tenant account takeover.

- **New `User.isPlatformAdmin` flag** (`Boolean @default(false)`, migration
  `add_platform_admin_flag`). `role` stays a per-tenant role; this is the
  cross-tenant operator boundary.
- **New `requirePlatformAdmin()`** in `lib/auth/session.ts` (requires the flag,
  not just ADMIN). The `/api/admin/{users,tenants,webhook-events}` routes now use
  it (403 for non-operators); the `/admin` + `/admin/webhooks` pages use
  `requireSession()` + `notFound()` so the console's existence isn't disclosed.
- **Seed:** the HQ operator (`SEED_ADMIN_USERNAME`) is the sole `isPlatformAdmin`,
  so the console keeps working in demos while self-signup admins stay confined to
  their own tenant. Tenant-scoped admin operations (HR, reports) are unchanged —
  they remain on `requireAdmin`.

## UI polish slice 1: App Router state files + silent-failure fixes — #141

First slice of the #141 UX audit (P0-1 and P0-4). The app previously had zero
`error.tsx`/`loading.tsx`/`not-found.tsx` files — any server error rendered
Next's unstyled default screen — and two recovery actions failed silently.

- **State files:** root `app/global-error.tsx` (self-contained, inline-styled —
  renders when the root layout itself throws), root `app/not-found.tsx`
  (branded 404 for unmatched URLs and the 21 `notFound()` role/flag gates, with
  a back-to-dashboard path), `app/(app)/error.tsx` (branded boundary inside the
  shell with **Try again** via `reset()` + error digest), `app/(app)/loading.tsx`
  (skeleton of the common page shape; `motion-reduce` respected).
- **Silent failures fixed:** `RetryReconcileButton` and `RevokeKeyButton` now
  check `res.ok`, catch network errors, and show an inline `role="alert"`
  message instead of failing invisibly; `DemoReplayController` surfaces a
  visible "Replay failed" message (previously only a `data-beat` attribute).
- **Tests:** 8 new jsdom tests (success/non-ok/network per button, error
  boundary render + reset). Live-verified the branded 404 on the dev server.

## Salary advance / earned wage access — #134

Employees draw against earned-but-unpaid salary; the advance (+fee) is disbursed
via the existing pool payout rail and then **netted out of a later salary
payout** and marked repaid. Built on the #133 compensation model; supplies the
"payroll cycle" the repayment settles against via a per-employee **pay-salary**
action (a full multi-employee payroll run remains future work).

- **Models** (`prisma/schema.prisma`, migration `add_salary_advance`, additive):
  `AdvancePolicy` (per-tenant `maxPercentAccrued`, `perCycleCap`, `feePercent`,
  `autoApproveUnder`) and `SalaryAdvance` (amount/fee/`outstanding`, status,
  disbursement + repayment payment refs). Enum `AdvanceStatus`. Tenant-scoped via
  `DIRECT_TENANT_MODELS`.
- **Library** — `lib/hr/advances.ts`: accrual-based `computeEligibility`
  (monthly base pro-rated to date × policy − outstanding), `requestAdvance`
  (auto-approves under the policy threshold, charges the fee), a **guarded**
  lifecycle (approve/disburse are `updateMany` compare-and-sets so a money
  movement can't double-run), and `computeSalaryPayout` + `settleAdvancesForPayout`
  (nets the deduction **FIFO** across outstanding advances, partial/multi-cycle
  supported, marks each REPAID as its balance clears). All `forTenant()`-scoped.
- **API** (ADMIN mutations, CSRF; session reads; payout routes guard on
  `ENABLE_POOL_RAIL`): `GET/POST /api/hr/advances`,
  `POST /api/hr/advances/[id]/approve` (approves + pays the principal via
  `createPoolBatch`), `POST /api/hr/advances/[id]/reject`,
  `GET /api/hr/employees/[id]/advance-eligibility`,
  `POST /api/hr/employees/[id]/pay-salary` (pays net, then settles advances),
  `GET/POST /api/hr/advance-policy`.
- **UI** — an advance panel on the employee detail page: eligibility summary,
  request advance, approve-&-pay / reject, and a **Run salary payout** action
  that nets outstanding advances.

**Verification:** `pnpm typecheck`, `pnpm lint`, `pnpm build` clean; `pnpm test`
511 pass / 1 skip. New tests cover policy, pro-rata eligibility, over-limit +
auto-approve, guarded transitions, reject-clears-outstanding, full and **partial
FIFO** repayment netting, and tenant isolation.

_Note:_ payout reuses the pool rail (XLM); large nominal salaries are subject to
the rail's per-payout testnet cap. Multi-employee automated payroll runs and
non-XLM currency handling are follow-ups.

## Convert non-monetary package items into withdrawable money — #135

Liquidates the convertible portion of a compensation package item (from #133)
into a cash payout via the existing pool payout rail. Closes the loop:
onboarding *defines* package items; this *cashes out* the convertible ones.

- **Models** (`prisma/schema.prisma`, migration `add_package_conversion`,
  additive): `ConversionPolicy` (per-tenant `ratePercent` haircut, `feePercent`,
  `perConversionCap`), `PackageConversion` (notional/cash/fee, status, linked
  payout `paymentId`), and `PackageItem.convertedValue` tracking the cumulative
  converted notional (remaining = `notionalValue − convertedValue`). Enum
  `ConversionStatus`. Tenant-scoped via `DIRECT_TENANT_MODELS`.
- **Library** — `lib/hr/conversions.ts`: deterministic `valuation` (notional ×
  rate − fee, rounded down to 7 dp), policy get/set, `listConvertibleItems`
  (remaining balance + estimated cash), and a lifecycle that **reserves the
  balance at request** (increments `convertedValue` in a transaction so
  concurrent requests can't over-convert) — `requestConversion` →
  `approveConversion` → `markConversionDisbursed`, with `rejectConversion`
  releasing the reservation. All `forTenant()`-scoped.
- **API** (ADMIN mutations, CSRF; session reads): `GET/POST /api/hr/conversions`,
  `POST /api/hr/conversions/[id]/approve` (approves **and** pays out the net cash
  via `createPoolBatch`, then marks disbursed), `POST /api/hr/conversions/[id]/reject`,
  `GET /api/hr/employees/[id]/convertible`, `GET/POST /api/hr/conversion-policy`.
- **UI** — a conversions panel on the employee detail page: convertible items
  with remaining balance + estimated cash and a convert-&-withdraw action, plus
  a conversions table with approve-&-pay / reject.

**Verification:** `pnpm typecheck`, `pnpm lint`, `pnpm build` clean; `pnpm test`
495 pass / 1 skip. New tests cover valuation math, policy upsert, balance
reservation + over-convert refusal, non-convertible refusal, reject-releases-
balance, approve→disburse lifecycle, tenant isolation, and route ADMIN-gating.

_Note:_ the payout reuses the pool rail (`createPoolBatch`), so net cash is paid
in XLM; large notionals are subject to the rail's per-payout testnet cap.

## Employee onboarding: roles, salary, compensation packages — #133

The durable HR data foundation that payroll, salary advance (#134), and
non-monetary → cash conversion (#135) read from. An ADMIN can onboard an
employee with a role, base salary, and non-monetary package items; package
changes are **effective-dated** (a new version supersedes the prior, which is
retained as auditable history).

- **Models** (`prisma/schema.prisma`, migration `add_employee_onboarding`):
  `EmployeeRole`, `Employee` (optionally linked to a `Receiver`),
  `CompensationPackage` (effective-dated; `supersededAt`), `PackageItem`
  (monetary `amount`/`currency` or non-monetary `notionalValue`, `cadence`, and
  a `convertible` flag that feeds #135). Enums `EmploymentStatus`,
  `PackageItemType`, `PayCadence`. All tenant-scoped via a direct `tenantId`
  and registered in `DIRECT_TENANT_MODELS` (`lib/db.ts`).
- **Library** — `lib/hr/employees.ts`: Zod-validated `createRole` / `listRoles`,
  `onboardEmployee` (employee + initial package + items in one create),
  `listEmployees` / `getEmployee` (current package + full history), and
  `setPackage` (supersede-then-create versioning). All `forTenant()`-scoped.
- **API** (ADMIN for mutations, session for reads; CSRF-checked):
  `GET/POST /api/hr/employees`, `GET /api/hr/employees/[id]`,
  `POST /api/hr/employees/[id]/package`, `GET/POST /api/hr/roles`.
- **UI** — `/employees` (list), `/employees/new` (onboard form with a package
  builder for monetary + non-monetary items), `/employees/[id]` (detail with
  current package + effective-dated history). New ADMIN "Employees" nav item.

**Verification:** `pnpm typecheck`, `pnpm lint`, `pnpm build` clean; `pnpm test`
480 (479 pass, 1 skip). New tests cover onboarding (role + salary + non-monetary
item), effective-dated versioning retaining the prior package, cross-tenant
isolation, and route ADMIN-gating. Browser-verified end-to-end (onboard →
persisted → appears in the tenant-scoped list).

## Verifiable Disclosure Link — no-login, live-verifying auditor proof — #128

The external half of R2 (#101) / R4 (#103): those produce documents the tenant
downloads and hands over; this produces a **live, independently-verifiable link**
an outsider opens with no login and re-verifies against testnet. Closes the
"tokenized read-only link" R4 explicitly deferred (now that the app is deployed).

- **Token model** — new `DisclosureLink` (`prisma/schema.prisma`, migration
  `add_disclosure_link`): one active link per payment, persisting only
  `sha256(rawToken)` (raw token lives in the shared URL, never in the DB), with
  `expiresAt` + `revokedAt`. Registered in `DIRECT_TENANT_MODELS` (`lib/db.ts`).
- **Library** — `lib/reports/disclosure-link.ts`: `createDisclosureLink`
  (mint/rotate; reuses `buildAttestation` to enforce tenant-ownership + SETTLED
  before minting), `resolveDisclosureLink` (public; returns the R4 attestation or
  a uniform `invalid`), `verifyDisclosureOnChain` (loads the tenant view key,
  runs the real Groth16/Soroban check, zeroizes), `revokeDisclosureLink`.
- **Mint/revoke API** — `POST`/`DELETE /api/payments/[id]/disclosure-link`
  (ADMIN + CSRF); the raw token is returned once.
- **Public page** — `app/verify/[token]/page.tsx` (no session, `noindex`) renders
  only that one payment's attestation + issuer-signature validity, with a
  "Verify on-chain" button (`VerifyOnChain.tsx` → `POST /api/verify/[token]`,
  rate-limited per IP). Expired/revoked/unknown tokens all render an identical
  safe "link is no longer valid" state.
- **UI** — "Share verifiable link" on the settled-payment detail
  (`components/payments/ShareDisclosureButton.tsx`).
- **Auditable** — every issue/view/verify/revoke writes an `AuditLog` row.
- **Middleware** — `/verify/*` + `/api/verify/*` added to the public allowlist
  (they authenticate by URL token in-handler).

**Verification:** `pnpm typecheck`, `pnpm lint`, `pnpm test` green; new tests
cover token mint→resolve, expired/revoked/unknown refusal, cross-tenant and
non-settled mint refusal, audit rows, and route ADMIN-gating.

## Email claim details to off-platform receivers — #81

Follow-up to batch epic **#80** and sibling to the in-app notification (**#82**).
When a batch row has an email but no matching Trexure account, the send now
**emails that receiver an auth-gated claim link** — never the raw bearer note.

- **Delivery model (safe link, not the note)** — the email carries only the
  amount, payer, and a one-time link to `/claim/access?t=<token>`. At send time
  the note is stored in a new **`ClaimLink`** row **encrypted under a key derived
  from the raw token** (only its sha256 is persisted); a DB read alone can't
  recover the note. Reveal is gated twice: the caller must hold the token (from
  the email) AND be an authenticated receiver. Links expire in 14 days. Migration
  `add_claim_link`.
- **Provider seam** — `lib/email/{provider,mock,templates}.ts` mirror the anchor
  `mock|real` toggle via `EMAIL_PROVIDER` (default `mock` → logs, keeps CI
  offline; `resend` is a NotImplemented stub until a real client is wired).
  `EMAIL_FROM` also defaulted, so no new env var is required.
- **Routing (finalizes #82's decision)** — on-platform (email matches a
  `Receiver`) → in-app notification; off-platform (email, no account) → this
  email. A receiver is never both notified in-app and emailed. Per-row
  `notifiedInApp` / `emailedClaim` flags surface in the payer batch UI.
- **Login round-trip fixes** — the emailed link lands on a receiver-gated page,
  so two gaps had to be closed for it to work: middleware now preserves the full
  **path + query** in `next` (the token survives login), and the receiver login
  now honors a sanitized `next` (open-redirect–guarded, confined to `/claim…`)
  instead of always dropping the user on `/claim`.
- **Landing** — `/claim/access` reveals the note behind `requireReceiver` and
  pre-fills the claim form (`ClaimForm` gained an `initialNote`); an
  invalid/expired/tampered token shows a friendly dead-end, never a 500.

Tests: DB-backed `claim-link.test.ts` (encrypt-at-rest, reveal round-trip,
unknown/tampered/expired → null, email send status), extended `batch.test.ts`
(off-platform emailed / on-platform not / none), `safe-next.test.ts` (open-redirect
guard), `email/provider.test.ts`, jsdom `ClaimForm` prefill, and a middleware case
for the `next` token-preservation. `pnpm typecheck` / `lint` / `build` green;
verified live end-to-end (unauth link → login `next` carries the token → authenticated
reveal pre-fills the note; bogus token → dead-end).

---

## In-app claim notification for on-platform receivers — #82

Follow-up to the batch-payments epic **#80**. When a batch row's email matches an
existing Trexure **Receiver** account, the disbursement now surfaces in that
receiver's in-app inbox on login instead of relying solely on an out-of-band note.

- **`Notification` model** (new) — links a global `Receiver` to a disbursement
  `Payment`, with `readAt` / `claimedAt` and a `@@unique([receiverId, paymentId])`
  so send-time creation is idempotent on retry. Not tenant-scoped (mirrors
  `Receiver`/`ReceiverSession`), so it's reached via plain `prisma`. Migration
  `add_notification_model`.
- **Send-time match** — `createPoolBatch` (#84) now matches each row's email
  (case-insensitive) to a `Receiver`; on a hit it creates the notification and
  reports `notifiedInApp: true` on that row. Never throws — a notification hiccup
  can't fail an already-persisted disbursement.
- **Receiver inbox** — `lib/receiver/notifications.ts` (list / unread-count /
  mark-all-read / mark-claimed), a new `/claim/inbox` page (receiver-session gated
  by middleware like the rest of `/claim/*`), an unread badge + Inbox link on the
  claim page, and a `NotificationItem` component.
- **Claim clears it** — `submitClaim` marks the disbursement's notification(s)
  `claimedAt` + `readAt` on a successful claim (best-effort), so the badge drops
  and the inbox shows "Claimed".
- **Privacy** — a notification references the disbursement only (payer, amount,
  status). The bearer note is never persisted anywhere, so it is never in a
  notification; the receiver still supplies the privately-delivered note to claim.
- **Routing decision (with #81)** — on-platform (email matches a `Receiver`) →
  in-app notification (this issue). Off-platform (no match) → email delivery, the
  **#81** follow-up. `notifiedInApp` on the batch result is the signal #81 will use
  to decide who still needs an email, so a receiver isn't double-notified.

Tests: DB-backed `notifications.test.ts` (idempotent create, list, unread count,
mark-all-read, mark-claimed), extended `batch.test.ts` (on-platform match notifies,
off-platform / no-email don't), extended `claim.test.ts` (claim clears the
notification), and jsdom `NotificationItem.test.tsx`. `pnpm typecheck` / `lint` /
`build` green; verified live on a fresh dev server (inbox renders the notification,
badge shows unread, claiming flips it to "Claimed").

---

## UI/UX: consistent logo, mobile-responsive shell, logout — #115

Three shell/branding fixes for the demo/first-run experience.

- **Consistent logo** — a shared presentational `components/ui/Logo.tsx` (brand
  mark + optional wordmark) is now the single source of truth, used by the tenant
  Sidebar, the login/signup pages, and the receiver claim shell (previously only
  the Sidebar showed a logo; auth/receiver were text-only). Favicon set via
  `metadata.icons` → `/logo.png` in the root layout.
- **Mobile-responsive tenant shell** — new `components/shell/AppShell.tsx` client
  wrapper. Desktop (md+) keeps the original static Sidebar; below md it collapses
  into a hamburger-triggered off-canvas drawer with a backdrop + a compact top bar
  carrying the logo. The drawer closes on backdrop tap, on its X button, when a nav
  link is followed (`onNavigate`), and on any route change (render-time
  previous-value comparison — no effect, so no `set-state-in-effect` lint churn).
  `app/(app)/layout.tsx` now renders `<AppShell>`.
- **Tenant logout** — the Sidebar footer gained a logout control wired to a new
  `app/(app)/actions.ts` `logoutAction` server action (mirrors the existing
  receiver `receiverLogoutAction`): clears the session cookie + DB row via
  `destroySession()` then redirects to `/login`. Works without JS (`<form action>`).
  The receiver interface already had its own logout.

Tests: `components/ui/__tests__/Logo.test.tsx` (mark/wordmark/alt), extended
`Sidebar.test.tsx` (logout control present only with an action; close button only
with `onClose`), `AppShell.test.tsx` (drawer opens on the menu button, closes on the
backdrop). `pnpm typecheck` / `lint` / `build` green.

---

## Reset DB + rich demo seed — #107

A one-command database reset + a deterministic, offline, **rich demo seed** so
every screen looks real in a demo (payments across both rails + all states, a
batch with claimed/unclaimed receivers, a populated reconciliation report, view-key
decrypt, receiver logins). Previously `prisma/seed.ts` created a single sample
payment.

- **`pnpm db:reset`** (`scripts/db-reset.mjs`) — drops → re-migrates → reseeds
  (`prisma migrate reset --force` runs the seed). **Guarded**: refuses when
  `NODE_ENV=production` unless `ALLOW_DB_RESET=true` / `--force`; loudly logs the
  masked target + env.
- **Rich seed** (`prisma/seed.ts`, extended) — **deterministic** (fixed IDs + a
  fixed clock via `SEED_BASE_DATE`, default `2026-07-08`, never `Date.now()`;
  createdAt spread across ~40 days) and **idempotent** (demo rows are marked with
  an `intent_demo_` prefix / `DEMO_BATCH_ID` / `ip="seed-script"` and deleted →
  recreated each run — the Demo Replay sample `intent_seed_demo_` is untouched) and
  **offline** (plausible sha256 tx hashes + bank refs as data; no live testnet).
  Seeds a **MEMBER** user + **3 receiver personas** (argon2id logins), **14
  payments across every `PaymentStatus` and both rails** each with matching legs +
  a shape-correct `Receipt` (fiat `buildReceipt` shape vs. `pool-wallet` shape),
  including the reconciliation exceptions (drift, funds-in-custody, pending,
  reconciling, draft), a **`PaymentBatch`** of 5 (3 claimed / 2 unclaimed), and
  **AuditLog** rows. Every payment is shielded under the tenant view key so
  `/decrypt` round-trips.
- **`docs/demo/demo-credentials.md`** — documented logins (admin / member / 3
  receivers); plaintext only in the seed log + this doc, never in the DB.

**Verification:** `pnpm typecheck` / `lint` / `build` green. Seed runs clean on the
dev DB and is idempotent (re-run → identical counts, no duplicate-key errors).
Live-verified the seeded data reads end-to-end: reconciliation statement (settled +
all six exception reason types incl. drift + funds-in-custody + non-zero PHP/XLM
totals), payroll register (batch 3 claimed / 2 unclaimed), **view-key decrypt
round-trip**, receiver argon2 login, and audit rows. The `db:reset` production
guard refuses (exit 1) and `ALLOW_DB_RESET=true` overrides.

## Reporting R5: FX Realized Gain/Loss & Fees Summary — #104 (epic #98, final phase)

The treasury/tax view and the **last phase of the corporate reporting epic
(#98)**: for a period, over every settled payment that off-ramped to fiat, what
rate it realized, the spread vs. the intent-time quote, and the fees — with
per-corridor aggregates for cost tracking and realized-FX tax. Reuses R1's
`lib/reports/**` foundation.

- **The summary** (`lib/reports/fx.ts`) — `buildFxSummary(tenantId, range)`,
  tenant-isolated via `forTenant`. Scoped to **settled payments with a FIAT leg**
  (POOL_BANK / anchor payouts); pool-wallet XLM→XLM settlements are excluded (no
  FX). All figures **read from the stored fiat `Receipt.json`** (destination
  amount, realized `fx.rate`, `fees`, `slippage`) — never recomputed — with the
  intent-time quote (`Payment.targetAmount`) as the reference. Per payment:
  realized amount/rate, reference amount/rate, **realized gain/loss** (realized −
  reference), anchor + network fees (numeric, parsed from the formatted receipt
  fee strings), slippage, tx + bank refs. **Aggregates per corridor**: totals
  (source, realized, reference, fees), **weighted-average realized + reference
  rate**, and total realized gain/loss. `fxSummaryToCsv` / `fxSummaryToPdf` render
  it.
- **`/reports/fx` UI** — **ADMIN-only** (treasury/tax data; `role !== "ADMIN"` →
  `notFound()`), date-range picker, per-corridor aggregate + per-payment tables
  (gain/loss colored), and CSV / PDF download. Gated card on `/reports`.
- **API** `GET /api/reports/fx?from&to&format=csv|pdf` — `requireAdmin` (403/401),
  tenant-scoped, audit-logs every generation (`report.generate`, `report:fx`),
  streams the file.

**Verification:** 10 tests — a DB-backed builder test (reads realized figures
from the stored receipt; **gain vs. loss** vs. the intent quote; per-corridor
aggregation incl. **weighted-average rate** and total gain/loss; excludes
pool-wallet / pending / out-of-range / other tenants; **zero-fiat period without
dividing by zero**), a CSV snapshot, and route RBAC/audit/streaming tests. `pnpm
typecheck` / `lint` / `build` green (`/reports/fx`, `/api/reports/fx` registered).
Live-verified end-to-end against the dev DB: 2 fiat off-ramps (a +6 gain and a −3
loss) → correct per-payment rows, aggregate totals (weighted-avg 6.26, total G/L
+3, fees 75), valid PDF + CSV, and a clean zero-fiat period.

## Reporting R4: Proof-of-Payment Attestation — #103 (epic #98)

A single shareable, tamper-evident document a company sends a vendor (or keeps
for its records) as evidence that **one specific payment happened and settled** —
without exposing the rest of the ledger. "Signed proof of payment", not the full
R2 disclosure pack. Reuses R1's `lib/reports/**` foundation.

- **The attestation** (`lib/reports/attestation.ts`) — `buildAttestation(tenantId,
  paymentId)`, tenant-isolated via `forTenant`. Only issued for a **SETTLED**
  payment the tenant owns (else `AppError` 409 / 404). Assembled entirely from the
  already-stored `Receipt.json` + settlement legs (both the fiat `buildReceipt` and
  on-chain-only `pool-wallet` shapes), so it never re-derives figures: date,
  amounts/corridor/FX, on-chain tx + `proofHash` (with stellar.expert link),
  settlement legs, bank ref, receipt id.
- **Verifiability, two ways** — (1) **third-party**: the on-chain tx + proofHash a
  vendor can independently confirm on-chain; (2) **issuer tamper-evidence**: an
  **HMAC-SHA256 over the immutable payment facts** (excludes `issuedAt` so the
  signature is stable across re-downloads), keyed by a signing key **derived from
  `MASTER_ENCRYPTION_KEY`** (domain-separated — the raw master key is never used to
  sign; no new env var). `verifyAttestation()` recomputes and constant-time
  compares. A public *asymmetric* signature is intentionally out of scope for this
  release (noted on the document).
- **Shareable** — a self-contained **PDF** (`attestationToPdf` via the R1
  `renderReportPdf`) plus a machine-readable **JSON** (`attestationToJson`) a
  verifier can script against.
- **API** `GET /api/reports/attestation?paymentId&format=pdf|json` —
  `requireSession` (**ADMIN or MEMBER** — it's the tenant's own payment),
  tenant-isolated, audit-logged (`report.generate`, `report:attestation`), streams
  the file. Only the one payment is exposed — no ledger leakage.
- **UI** — a "Proof of payment (PDF)" + JSON download on the **payment detail
  page** for settled payments, plus a card on `/reports` linking to settled
  payments.

**Verification:** 12 tests — a DB-backed builder test (fiat + on-chain-only
pool-wallet attestation content matches the stored receipt/legs; **HMAC
sign/verify roundtrip + tamper detection**; `issuedAt` not signed;
non-settled → 409, cross-tenant/unknown → 404; JSON + `%PDF` render) and route
auth/validation/streaming/audit tests. `pnpm typecheck` / `lint` / `build` green
(`/api/reports/attestation` registered). Live-verified end-to-end against the dev
DB: a settled fiat payment → attestation with correct amounts + on-chain proof,
signature verifies, a tampered amount fails, a re-issued `issuedAt` still
verifies, valid PDF + JSON, and 409/404 refusals.

## Reporting R3: Disbursement / Payroll Register — #102 (epic #98)

The register a finance/HR team keeps for batch payroll (#80): who was paid, how
much, by which rail, and — the actionable bit — **whether each freelancer has
claimed**. Reuses R1's `lib/reports/**` foundation.

- **The register** (`lib/reports/payroll.ts`) — `buildPayrollRegister(tenantId,
  { batchId? | range? })`, tenant-scoped by an explicit `tenantId` filter. Scoped
  to **one `PaymentBatch`** (from the batch UI) or a **date range across batches**
  (from `/reports`, on `PaymentBatch.createdAt`). One row per child `Payment`:
  receiver (`recipientRef`), amount, `payoutMethod` (wallet/bank), status, **claim
  state** (SETTLED→`claimed`, FAILED→`failed`, else→`unclaimed`), claim
  destination (bank ref for POOL_BANK; "on-chain wallet" for a settled wallet
  claim — the address lives in the withdraw tx), deposit commitment, withdraw tx,
  and receipt id (from `Receipt.json.id`, matching R1/R2). **Roll-up** per batch +
  overall: claimed / unclaimed / failed counts and per-symbol totals (all +
  claimed-only). `payrollRegisterToCsv` / `payrollRegisterToPdf` render it.
- **`/reports/payroll` UI** — **ADMIN-only** (`role !== "ADMIN"` → `notFound()`),
  batch-scoped (`?batchId=`) or date-range mode, with a stat row
  (disbursements / claimed / unclaimed / failed), a disbursements table, and CSV /
  PDF download. Discoverable via a card on `/reports` **and** an ADMIN-only
  "Payroll register" link on the batch detail page (`/pool/batches/[id]`).
- **API** `GET /api/reports/payroll?batchId&from&to&format=csv|pdf` —
  `requireAdmin` (403/401), tenant-scoped, audit-logs every generation
  (`recordAudit({ action: "report.generate", metadata: { report: "payroll" } })`),
  streams the file as an attachment. A `batchId` scope ignores the date range.

**Verification:** 11 tests — a DB-backed register test (a batch with mixed
statuses → correct rows / destinations / receipt ids + claimed/unclaimed/failed
roll-up + per-symbol totals; out-of-range + cross-tenant exclusion; a
cross-tenant batch id returns empty), a CSV snapshot, and route
RBAC/scope/audit/streaming tests. `pnpm typecheck` / `lint` / `build` green
(`/reports/payroll`, `/api/reports/payroll` registered). Live-verified end-to-end
against the dev DB: a 3-receiver batch (2 claimed / 1 unclaimed) with wallet +
bank destinations, correct totals, and a valid PDF + CSV; range-mode across
batches confirmed.

## Reporting R2: Compliance & Audit Disclosure Pack — #101 (epic #98)

The report **only Trexure can produce**: a period (and optionally
single-counterparty) package a company hands to its external auditor, the BIR, or
AMLC that proves each payment is real, settled, and to whom — revealed **only via
the tenant's view key** — while the public ledger stays shielded. Reuses R1's
`lib/reports/**` foundation.

- **The Disclosure Pack** (`lib/reports/disclosure.ts`) —
  `buildDisclosurePack(tenantId, range, { counterparty?, actorUserId })` reads
  through `forTenant()` (tenant-isolated) and, per payment, assembles:
  - **Decrypted details** — `sender`/`recipient`/`asset`/`amount`/`targetCurrency`
    /`memo` revealed by decrypting `encryptedPayload` with the tenant view key
    (`loadViewKey` + `decryptWithViewKey`, the same path as
    `app/api/payments/[id]/decrypt`). The key is loaded **lazily** (only when the
    period has something shielded), used in-process, and **zeroized in a `finally`**;
    it is never returned or logged. Non-shielded / undecryptable payments are still
    listed with `disclosed: null` + a note.
  - **Proof it happened** — the on-chain tx hash + `proofHash` (ZK commitment) with
    a stellar.expert link an auditor can verify independently.
  - **Proof it settled** — both legs (ONCHAIN + FIAT) with statuses, realized FX,
    and bank ref; the receipt id (pulled from the stored `Receipt.json`).
- **Self-auditing disclosure** — every reveal writes a `viewkey.decrypt` AuditLog
  row (payment as target) and the pack writes one `report.disclosure` row, so a
  regulator can see exactly what was revealed, by whom, and when.
- **Renderers** — a signed-looking **PDF** (`disclosurePackToPdf`: cover summary
  with tenant/period/counterparty/generated-by/count + verification note, then a
  disclosed-details table and a proof-of-settlement table) plus machine-readable
  **CSV** (`disclosurePackToCsv`) and **JSON** (`disclosurePackToJson`) appendices
  auditors can script against — all via R1's `csv`/`pdf` foundation.
- **`/reports/disclosure` UI** — an **ADMIN-only** page (decrypting is the most
  sensitive action in the app; a non-admin gets `notFound()`) with a
  period + counterparty picker, a **non-decrypting scope preview**
  (`previewDisclosureScope` — counts + opaque counterparty refs, **no reveal, no
  audit**), and Generate PDF / CSV / JSON buttons. Discoverable via a card on
  `/reports`.
- **API** `GET /api/reports/disclosure?from&to&counterparty&format=pdf|csv|json`
  — `requireAdmin` (403/401 otherwise), tenant-scoped, streams the file as an
  attachment. The decryption + audit logging live in the builder, so the route
  only gates, generates, and streams.

**Verification:** 16 tests — a DB-backed `disclosure` test (real view-key
encrypt/decrypt round-trip, reveal correctness, non-shielded handling, tenant
isolation incl. a same-`recipientRef` other-tenant decoy, counterparty filter,
audit-row counts, non-auditing preview, CSV/JSON renderers) + route
RBAC/streaming/format/actor tests. `pnpm typecheck` / `lint` / `build` green
(`/reports/disclosure`, `/api/reports/disclosure` registered). Live-verified
end-to-end against the dev DB: a shielded payment revealed under the view key,
on-chain proof + explorer link, both settlement legs + FX + bank ref, both audit
rows written, and a valid PDF + CSV + JSON pack rendered.

## Reporting R1: Reconciliation / Settlement Statement (+ reporting foundation) — #100 (epic #98)

The month-end finance export — every settled payment for a period plus the
exceptions finance chases — and the **reusable reporting foundation** the rest of
the corporate-reporting epic (#98, R2–R5) builds on.

- **Foundation `lib/reports/**`** (report-agnostic, reused by R2–R5):
  - `scope.ts` — period date-range parsing/scoping (`parseDateRange`,
    `currentMonthRange`, inclusive end-of-day, reversed-range swap; keyed on
    `Payment.createdAt`). Pure — testable without the DB.
  - `csv.ts` — a generic RFC-4180 CSV serializer (`toCsv`, `csvRow`,
    `joinCsvBlocks`; quotes/commas/newlines escaped, CRLF rows). Greenfield —
    no CSV utility existed.
  - `pdf.ts` — a generic report PDF renderer (`renderReportPdf`) modeled on
    `lib/pdf/receipt.ts` (pdfkit core fonts, title + summary grid + paginated
    tables), landscape A4.
- **The Reconciliation Statement** (`lib/reports/reconciliation.ts`) —
  `buildReconciliationStatement(tenantId, range)` reads through `forTenant()`
  (tenant-isolated) and splits the period into **settled rows** (date,
  counterparty, corridor, source/target amounts, FX, fees, slippage, on-chain
  tx, bank ref, receipt id) and an **exceptions list** (in-flight
  PENDING/ONCHAIN_CONFIRMED/RECONCILING, FAILED incl. bank-claim
  **funds-in-custody**, and **on-chain-leg-without-fiat drift**), plus **totals**
  (settled count + sums per source asset / target currency). Figures are pulled
  from the stored `Receipt.json` when present (both the fiat `buildReceipt` and
  the on-chain-only `pool-wallet` shapes) so the statement **never re-derives and
  therefore never drifts** from the receipt the customer holds; it falls back to
  the `Payment` columns otherwise. `reconciliationToCsv` / `reconciliationToPdf`
  render it.
- **`/reports` UI** (`app/(app)/reports`) — an **ADMIN-only** area (reports are
  sensitive financial data; a non-admin gets `notFound()`, matching the pool
  rail's gating) with a date-range picker, live server-rendered preview
  (settled + exceptions tables, per-currency stat cards), and **CSV / PDF
  download** buttons. A gated **Reports** sidebar link (ADMIN only).
- **API** `GET /api/reports/reconciliation?from&to&format=csv|pdf` — `requireAdmin`
  (403 otherwise), tenant-scoped, streams the file as an attachment, and
  **audit-logs every generation** (`recordAudit({ action: "report.generate" })`).

**Verification:** 32 tests — pure `csv`/`scope` units, a DB-backed
`reconciliation` test (tenant isolation, settled/exceptions split, stored-receipt
figures, pool-wallet + funds-in-custody handling, totals), a CSV snapshot, a PDF
smoke test, route RBAC/audit/streaming, and Sidebar link visibility.
`pnpm typecheck` / `lint` / `build` green (`/reports`, `/api/reports/reconciliation`
registered). Live-verified against the dev DB: 4 settled / 4 exceptions with
real stored-receipt figures, drift detected on a real ONCHAIN_CONFIRMED payment,
CSV + valid PDF rendered.

## Batch payments P6: end-to-end payment-details UI — #88 (closes epic #80)

The demonstrable end-to-end view and the **final phase of the batch epic (#80)**:
from a batch send, through on-chain receive + reconciliation, to a Stripe-like
receipt — one screen a judge can follow, for both wallet (P4) and bank (P5) claims.

- **Batch overview** `app/(app)/pool/batches` — every `PaymentBatch` for the
  tenant with a live per-status **roll-up** (PENDING / ONCHAIN_CONFIRMED /
  RECONCILING / SETTLED / FAILED), totals, and created-by; drills into a batch
  detail listing each child disbursement, which links to its payment detail.
  New read model `lib/pool/batch-data.ts` (`listPoolBatches` / `getPoolBatchDetail`,
  tenant-scoped by explicit `tenantId`).
- **Per-payment detail** `app/(app)/pool/batches/[id]/[paymentId]` — a dedicated,
  self-contained surface (the fiat `PaymentLifecycle`/`ReceiptPanel` are coupled to
  the fiat receipt shape and would break on the on-chain-only pool receipt):
  - **Timeline** (`components/pool/Timeline.tsx`) PENDING → ONCHAIN_CONFIRMED →
    RECONCILING → SETTLED (+ FAILED).
  - **Legs** (ONCHAIN + FIAT) with stellar.expert tx links, bank ref, amounts.
  - **View-key decrypt** — reuses `POST /api/payments/[id]/decrypt`. Made possible
    by shielding batch disbursements at send time: `lib/pool/batch.ts` now encrypts
    `{sender, recipient, asset, amount}` under the tenant view key (the canonical
    enclave payload shape), so the payer can selectively reveal receiver details
    (the accountant story). Guarded — a tenant without a view key skips shielding.
  - **Receipt** (`components/pool/PoolReceiptCard.tsx`) — renders BOTH the
    on-chain-only wallet receipt and the full fiat receipt (defensive field reads);
    **PDF export** reuses `POST /api/payments/[id]/receipt/pdf`.
- **Navigation** — a gated **Batch payments** sidebar link; the batch-send results
  now link straight to the batch overview.
- **Tests** — `PoolReceiptCard.test.tsx` (jsdom: both receipt shapes + timeline
  step/failed states), `batch-data.test.ts` (DB-backed roll-up + cross-tenant
  isolation). typecheck/lint/build green. Verified **live**: batch of 2 (shielded)
  → decrypt reveals the receiver → wallet claim (`9806a2c9…`) → roll-up `SETTLED 1 /
  PENDING 1`, settled child carries a receipt.

**Epic #80 complete** (P1 schema → P2 batch send → P3 receiver persona → P4 wallet
claim → P5 bank claim → P6 end-to-end UI): a payer sends one private batch to many
freelancers, each gets a claimable note, receivers claim to a wallet or PH bank
through a separate interface, the bank path reconciles to a Stripe-style receipt,
and the whole journey is demonstrable in the app. [[trexure-real-zk]]

## Batch payments P5: bank claim path — mock PDAX off-ramp → reconcile → receipt — #87

The loop-closer (epic #80): a receiver claims a note to a **PH bank account**. The
pool `withdraw` moves XLM into custody (ONCHAIN leg); a **mock PDAX off-ramp**
sells XLM→PHP and pays the bank (FIAT leg); the two legs **reconcile by `intentId`**
into a `SETTLED` payment + a Stripe-style receipt with the fiat block. Fills the P3
`claimToBank` stub; wires the pool rail into the existing reconcile/receipt spine.

- **`lib/receiver/claim.ts#claimToBank`** — looks up the disbursement `Payment` by
  the note's `poolCommitment`, runs the real ZK `createPoolWithdraw` into a
  **custody address** (the server/relayer account), then in one transaction writes
  the `ONCHAIN` leg + `poolNullifierHash`/`receiverId` and finalizes the corridor as
  fiat: `payoutMethod=POOL_BANK`, `corridorTo=PHP`, `targetAmount` = quoted PHP,
  status `ONCHAIN_CONFIRMED`.
- **Mock off-ramp** — drives the existing `lib/anchor/mock.ts#triggerMockPayout`,
  which POSTs the **real signed fiat webhook** (`/api/webhooks/fiat`, HMAC-verified,
  same seam as real PDAX #69) carrying the same `intentId` → writes the `FIAT` leg
  with the realized PHP amount + `bankRef`.
- **Reconcile** — the existing `lib/reconcile/matcher.ts#tryReconcile` matches
  ONCHAIN + FIAT by `intentId` (corridor + 1% FX) → `SETTLED` → `buildReceipt` (the
  fiat receipt, fiat block populated: FX/fees/net + on-chain tx + bank ref). Called
  synchronously in the claim so the receiver gets the receipt in one response
  (idempotent — the webhook also enqueues a worker reconcile).
- **FX** — added `XLM:PHP` (demo 6.24) to `lib/fx.ts` so the quote, target, and
  payout amounts stay coherent (state: `PENDING → ONCHAIN_CONFIRMED → SETTLED`).
- **Failure routing** — the withdraw happens FIRST (funds in custody); if the
  off-ramp then fails, the webhook marks the FIAT leg + payment `FAILED` and the
  claim throws **502** — the XLM sits in custody for a manual refund (real PDAX #69
  would automate the reversal). Documented in code.
- **Tests** — `lib/receiver/claim.test.ts` gains 2 DB-backed bank cases (happy:
  both legs + SETTLED + fiat receipt with bank ref; failure: FAILED + 502, ONCHAIN
  leg still present) with the mock off-ramp writing the FIAT leg (what the webhook
  does). typecheck/lint/build green. Verified **live on testnet**: deposit → bank
  claim withdraw-to-custody (`cbe8b64c…`) → real signed webhook → reconciled
  **SETTLED**, XLM→PHP `12.48 PHP`, fiat receipt with `bankRef`.

## Batch payments P4: wallet claim path (withdraw → settle → on-chain receipt) — #86

The simplest claim path (epic #80): a receiver claims a note straight to a
**crypto wallet**. The pool `withdraw` **is** settlement (Rail A — no two-leg
fiat match), so this path settles on tx confirm and emits an on-chain-only
receipt. Fills the P3 `claimToWallet` stub.

- **`lib/receiver/claim.ts#claimToWallet`** — looks up the disbursement `Payment`
  by the note's public `poolCommitment` (`0x`+32-byte hex), runs the real ZK
  `createPoolWithdraw` to the receiver's address, then in one transaction writes
  the `ONCHAIN` `PaymentLeg` (CONFIRMED, tx/ledger, mirroring
  `worker/jobs/watch-onchain.ts`), sets `poolNullifierHash`, links `receiverId`,
  and advances the `Payment` to `SETTLED`. **Double-claim** rejected twice over:
  a DB pre-check (`SETTLED`/nullifier already set → 409) and the on-chain spent
  nullifier.
- **On-chain-only receipt** — `lib/reconcile/receipt.ts#buildPoolWalletReceipt`
  (new, alongside the untouched fiat `buildReceipt`): no `fiat` block, no FX/anchor
  fee, `rail: "pool-wallet"`, XLM→XLM. Persisted to `Receipt` and returned to the
  receiver in the claim response; the claim UI shows the settled amount + withdraw
  tx link + "receipt issued".
- **Pool sync fix (`lib/pool/sync.ts`)** — `syncPoolLeaves` now **paginates
  `getEvents` by cursor** until the scan reaches `latest`. The RPC bounds each
  scan to a ~10k-ledger window, so the old single-call sync silently dropped
  recent deposits once the pool had been alive longer than that window — the
  mirror root drifted from on-chain and **every** withdraw failed with "not in
  the pool". This repairs P4 **and** the standalone pool rail (#65) on the
  now-aged demo pool.
- **Tests** — `lib/receiver/claim.test.ts` (DB-backed, mocked withdraw): happy
  path (leg + SETTLED + nullifier + receiver link + on-chain-only receipt shape),
  double-claim 409 without re-withdrawing, unknown-note 404. `pnpm typecheck`/
  `lint`/`build` green. Verified **live on testnet**: batch deposit → wallet claim
  ZK withdraw (`99c5a7d4…`) → SETTLED + receipt, double-claim rejected.

## Batch payments P3: receiver (freelancer) auth + interface + claim form — #85

The receiver-facing side of the batch epic (#80): a **separate login + interface**
where a freelancer claims their pay, fully isolated from the tenant `(app)` shell.
This phase ships the persona's auth, layout, and validated claim **form**; the
actual payout execution is P4 (wallet) / P5 (bank).

- **Receiver auth** (`lib/receiver/**`) — a parallel to `lib/auth/**` for the P1
  global `Receiver` persona: argon2id (reusing `lib/auth/password`), a distinct
  **`__Host-trexure_receiver_session`** cookie + `ReceiverSession` table with the
  same sliding/absolute TTL policy, `registerReceiver`/`verifyReceiverCredentials`
  (email login; duplicate email → 409). CSRF reuses the shared double-submit
  token. Cookie name lives in a dependency-free `lib/receiver/cookie.ts` so the
  edge middleware can import it.
- **Isolation** — `middleware.ts` gains a receiver-area branch: `/claim*` pages
  require the **receiver** session (a tenant `User` session grants nothing → a
  tenant user is bounced to `/claim/login`), and a receiver session grants
  nothing in the tenant app (bounced to `/login`). `/api/claim` defers to its
  handler's `requireReceiver`. Proven by `middleware.test.ts` (both directions).
- **Interface** `app/(receiver)/**` — a distinct minimal shell (NOT the sidebar):
  `/claim/login` (combined log-in / create-account form, one server action
  branching on a hidden `intent`) and `/claim` (the claim form, receiver-gated,
  with a logout button). Both gated by `ENABLE_POOL_RAIL`.
- **Claim form + schema** — note (validated for `NOTE_PREFIX` **and** round-trip
  `parseNote`) + a **discriminated payout choice** (`claimSchema` in
  `lib/validation/pool.ts`): **wallet** (`StrKey` Stellar `G…`) or **bank**
  (bankCode / accountName / accountNumber, mock PDAX until #69). Inline client
  validation; the note is a bearer credential (never logged).
- **P4/P5 boundary** — `POST /api/claim` does auth + CSRF + validation, then
  dispatches to `lib/receiver/claim.ts` stubs that return **501** with a clear
  "wired in P4 (#86)/P5 (#87)" message (the form surfaces it as an informational
  notice). P4/P5 fill `claimToWallet`/`claimToBank`.
- **Tests** — `claim.test.ts` (schema: valid wallet/bank, bad prefix/length,
  non-Stellar address, missing bank field, unknown method), `route.test.ts`
  (flag-off 404, no-receiver 401, CSRF 403, 422, 200 dispatch, 501 boundary),
  middleware isolation (6 cases). Verified **live** (real DB + argon2 + MiMC):
  register → login (correct/wrong) → duplicate 409 → both claim paths hit the
  501 boundary. typecheck/lint/build green.

## Batch payments P2: batch send API + service + payer UI — #84

The payer-side batch flow (epic #80): submit N receivers once → N pool deposits →
N claimable notes, each persisted as a first-class child `Payment` under a
`PaymentBatch`. Builds on P1's schema (#83).

- **Service** `lib/pool/batch.ts#createPoolBatch(tenantId, userId, input)` —
  creates a `PaymentBatch`, then for each row calls `createPoolDeposit`
  (`lib/pool/service.ts`) to mint a note and persists a child `Payment`
  (`payoutMethod=POOL_WALLET`, `status=PENDING`, public `poolCommitment`, XLM→XLM
  corridor, fresh `intentId`). Deposits run **sequentially** so a partial failure
  leaves a clean per-row audit trail; a throwing row is reported `ok:false` and
  **successful notes are preserved**. The batch roll-up (`count`/
  `totalSourceAmount`) is reconciled to the rows that actually landed.
- **Bearer safety** — only the public commitment is persisted; the note is echoed
  **once** in the response and never stored (`encryptedNote` stays null, reserved
  for a later opt-in re-reveal). Everything tenant-scoped via `forTenant()`.
- **API** `POST /api/pool/batch` — session + CSRF, gated behind `ENABLE_POOL_RAIL`
  (404 when off), Zod-validated `{ receivers: [{ amount, ref, email? }] }` (1–50
  rows). Mirrors `/api/pool/deposit`. `email` is captured but unused (#81/#82).
- **Payer UI** `app/(app)/pool/batch` — a multi-row form (add/remove receivers,
  amount + label + optional email) reached via a **Batch send** link on the pool
  page; on submit, a results view lists each receiver's **copy-pasteable claim
  details** (note + claim URL + amount + pool contract id) with a bold
  bearer-credential warning, per-row **Copy note** / **Copy claim details**
  buttons, deposit tx links, and per-row success/failure.
- **Tests** — route tests (flag-off 404, CSRF 403, happy path 201, empty list &
  bad row 422) + a DB-backed service test (batch + N children persisted; partial
  failure preserves successes). Verified **live on testnet**: a 1-receiver batch
  did a real deposit (tx `4a84b0be…`), minted a note, and persisted the child
  `Payment` (POOL_WALLET/PENDING). typecheck/lint/build green.

## Batch payments P1: schema — Receiver persona + PaymentBatch + pool payout fields — #83

Foundation schema for the **batch private payments epic (#80)** — the tables
that let a pool payment become a first-class `Payment` (reconcilable, receiptable)
and give freelancer receivers their own identity. Schema/migration only; the
service, API, and UI land in P2–P6.

- **`Receiver` persona** — a **global** identity (NOT tenant-scoped: any tenant
  can pay any receiver), isolated from the tenant `User`/`Session`. Carries an
  `email` login identity + argon2id `passwordHash`, with its own
  **`ReceiverSession`** table (mirrors `Session`) so the tenant app shell and the
  receiver claim interface never share a session. Chose a separate model over
  `Role.RECEIVER` because receivers aren't tenant members.
- **`PaymentBatch`** — groups the child `Payment`s of one batch-send
  (`tenantId`, `createdByUserId`, `count`, `totalSourceAmount`). Tenant-scoped:
  added to `DIRECT_TENANT_MODELS` in `lib/db.ts` so `forTenant()` forces/filters
  `tenantId` (covered by a new case in `test/tenant-isolation.test.ts`).
- **`Payment` extensions (all optional/additive)** — `batchId?`, `payoutMethod?`
  (`POOL_WALLET | POOL_BANK` enum), `poolCommitment?`, `poolNullifierHash?`,
  `receiverId?`. **No plaintext bearer notes:** only the public
  commitment/nullifierHash are stored; if the note must be re-shown to the payer
  it lands in `encryptedNote`/`noteNonce` (Bytes, view-key encrypted). Indexed on
  `batchId` and `receiverId`; existing fiat/reconcile payments untouched.
- **Migration** `add_batch_payments_receiver_persona` applies cleanly on a fresh
  DB; `prisma generate` + typecheck + lint + `next build` green.

## Shielded pool P6: app rail UI (Private on-chain transfer) — #65

Surfaces the pool as a **new "Private on-chain transfer" rail** in the app,
feature-flagged behind `ENABLE_POOL_RAIL` (default **off**) — the existing
fiat/mock-anchor + reconcile flow is untouched. Final phase of the epic (#59).

- **Flag + gating**: `ENABLE_POOL_RAIL` (default off) + `POOL_CONTRACT_ID`
  (defaults to `zk/pool-deploy.json`) in `lib/env.ts`. When off, `/pool` and
  `/api/pool/*` **404** and the sidebar link is hidden.
- **API** (`app/api/pool/**`, session + CSRF like the payment routes):
  `deposit` (shield XLM → returns the one-time note), `withdraw` (claim a note to
  an address), `demo` (one-click deposit→withdraw to a fresh address). Thin routes
  → `lib/pool/service.ts` (+ `sync.ts` rebuilds the tree from on-chain events,
  `demo.ts` orchestrates the one-click flow).
- **UI** (`app/(app)/pool/`): a gated page with three cards — shield (reveals the
  note once with a save-it warning), claim (note + recipient → withdraw tx), and a
  one-click demo that runs the full flow on-screen and shows both txs + the
  unlinkability note. Sidebar gains a gated "Private Transfer" link.
- **Tests**: deposit + withdraw route tests (flag-off 404, auth/CSRF, happy path,
  invalid note/recipient) + Sidebar link tests. Server-signed for the demo
  (real-wallet signing out of scope; noted in the UI).

Built TDD (46 tests across the rail + lib). The server path (`service`/`sync`/
`demo`) was **verified live on testnet** against the deployed pool
`CB5FU3DB…`. Demo-grade (16-leaf set, demo trusted setup). Completes #59.

## Shielded pool P5: testnet E2E deposit→withdraw demo — #64

Proves the whole pool works **on Soroban testnet with real XLM**, end to end, and
demonstrates the privacy property. The `ShieldedPool` contract (P3, `--features
pool`) was deployed + initialized (depth 4, native XLM SAC) — its first live run,
confirming the depth-4 tree fits Soroban's **real** per-tx budget, not just the SDK
harness.

- `zk/scripts/pool-demo.mjs` + `pnpm pool:demo` — funds a fresh depositor A and
  recipient B (Friendbot), deposits N XLM from A via `lib/pool/deposit.ts`
  (prints the note), rebuilds the tree from on-chain `deposit` events and asserts
  **off-chain root == on-chain `get_root`**, withdraws to B via
  `lib/pool/withdraw.ts` using only the note, then asserts: B received exactly N,
  a replay is rejected (nullifier spent), and the deposit/withdraw are unlinkable
  (A signs the deposit; the server relays the withdraw to B; the withdraw envelope
  never references the deposit or A). Runs headless (`process.exit`), prints
  stellar.expert links.
- `zk/scripts/pool-init.mjs` — one-time `initialize(token, depth, vk)` (the vk is
  a Soroban struct, built by hand in the locked BE / Fp2-c1-first encoding).
- `zk/pool-deploy.json` — deployed `POOL_CONTRACT_ID`, native SAC, depth, deploy
  ledger + tx hashes (the demo reads it).
- `lib/pool/deposit.ts` — `submitDeposit` gained an optional `fromSecret` so the
  demo can deposit from a *fresh* account (faithful unlinkability).

**Verified live on testnet** (10 XLM, depth-4 tree, leaf index 2 of 3):
deposit [`ea37b3b5…`](https://stellar.expert/explorer/testnet/tx/ea37b3b5eab5676cd80842b90e59664b5f56bf1e2207a4cb3e4b6425d3d22024)
→ withdraw [`c7d13eaf…`](https://stellar.expert/explorer/testnet/tx/c7d13eaf3b9a8d7db4ef373a62e2c44ebeb9e3eea488b29925b94ed293f54444).
Pool `CB5FU3DBINAZXGT3KG3BIHXWA4SKN6VQUTJSBRBN4VHQBV2IIE7RLZT4`. Demo-grade
(unaudited, demo trusted setup). Event-sync is bounded by RPC retention (a
production mirror would persist to a DB). **Unblocks P6 (#65, app rail UI).**

## Shielded pool P4: off-chain TS library (`lib/pool/**`) — #63

The TypeScript layer that turns the circuit (P2) + contract (P3, deployable at
depth 4 per P3.5) into usable operations: mint notes, mirror the tree, generate
withdrawal proofs, and submit deposits/withdrawals. Built TDD (32 tests).

- `note.ts` — `generateNote(amount)` mints `{ secret, nullifier }`, derives
  `commitment` + `nullifierHash` (via P1 `mimc.ts`), and serializes a portable
  `trexure-note-v1-<hex>` bearer claim string; `parseNote` round-trips it.
- `tree.ts` — `PoolMerkleTree` (depth 4), an off-chain incremental Merkle mirror
  that **reproduces the on-chain root** (locked by a test asserting the demo
  deposit's root == the committed proof's public root) and builds
  `pathElements`/`pathIndices` for any leaf.
- `proof-encoding.ts` — snarkjs proof → Soroban `withdraw` args (big-endian,
  Fp2 c1-first, A pre-negated); **cross-checked byte-for-byte against the Rust
  contract fixture** (`withdraw_fixture.rs`).
- `withdraw.ts` (server-only) — `buildWithdrawProof` generates the Groth16 proof
  from a note + tree (verified off-chain against `withdraw_vk.json`);
  `submitWithdraw` sends `pool.withdraw`.
- `deposit.ts` (server-only) — `prepareDeposit` mints the note + commitment;
  `submitDeposit` sends the SAC transfer + `pool.deposit`.
- Widened `types/snarkjs.d.ts` so `fullProve` accepts real array circuit signals.

Live on-chain submit (deposit/withdraw) is exercised by **P5** (testnet E2E) — no
Soroban CLI in this env — so P4 validates everything up to `sendTransaction`:
note round-trip, tree↔on-chain-root agreement, and real proof gen→encode→verify.
**Unblocks P5 (#64) / P6 (#65).**

## Shielded pool P3.5: on-chain pool made network-deployable (depth-4 tree) — #74

Resolves the P3 budget blocker: 220-round MiMC over `Fr` costs ~19M CPU per tree
level, so `deposit`/`initialize` (which do `depth` hashes) blew Soroban's 100M
per-tx budget at depth 12. **Measured** the cost by depth and dropped the tree to
**depth 4** (16-leaf anonymity set), where each op ≈ 77M CPU — inside the default
budget with ~22% headroom. Keeps Approach A fully **trustless** (no operator roots).

- `zk/circuits/withdraw.circom` → `Withdraw(4)`; trusted setup regenerated at
  **2^15** ptau (~13.2k constraints). New committed `withdraw.wasm` /
  `withdraw_final.zkey` / `withdraw_vk.json` + proof/public fixtures.
- `zk/verifier/src/withdraw_fixture.rs` regenerated from the real depth-4 proof.
- `zk/verifier/src/pool.rs` — inits at depth 4; new test
  `initialize_and_deposit_fit_default_budget_at_depth_4` asserts each call
  succeeds under `budget().reset_default()` (the real deployability guarantee).
- `docs/zk-mimc.md` — the measured depth→CPU table + resolution supersede the
  old "not deployable" finding. **Unblocks P4 (#63) / P5 (#64) / P6 (#65).**

Still a feature-gated spike (demo-grade trusted setup, unaudited). A larger set
later is a one-line depth bump paired with fewer MiMC rounds or a cheaper hash.

## Shielded pool P3: ShieldedPool Soroban contract — #62

Third slice of the shielded-pool epic (#59): the on-chain contract that
custodies the token, maintains the Merkle tree + nullifier set, and gates
payouts on the P2 ZK proof.

- `zk/verifier/src/pool.rs` — `ShieldedPool`: `initialize` (token/depth/vk +
  precomputed zero subtrees), `deposit` (SAC transfer in + Merkle insert),
  `withdraw` (reuse `groth16::verify` + nullifier check + SAC transfer out),
  `get_root`/`is_spent` views. Root-history ring; persistent nullifier set.
- `zk/verifier/src/mimc.rs` (+ generated `mimc_constants.rs`) — MiMC over BLS12-381
  `Fr` reproducing the P1 golden vectors (Rust cross-check test).
- `zk/verifier/src/groth16.rs` — the pairing verify **extracted from `lib.rs`**
  and reused by both contracts (no duplication).
- Tests (`cargo test`, 4 pass): MiMC == golden; **the real P2 proof verifies
  in-contract** (on-chain tree root == proof root); double-spend + unknown-root
  rejected. Deployable wasm builds.
- Generators: `zk/scripts/gen-mimc-rust-constants.mjs`,
  `gen-withdraw-soroban-fixture.mjs` (Fp2 order **c1c0**, the working Soroban
  BLS12-381 encoding).

**⚠️ Finding:** 220-round MiMC over `Fr` **exceeds Soroban's default tx budget**
for tree ops (deposit/init) — the Approach-A on-chain tree is correct + tested
but not network-deployable as-is. Withdraw (pairing only) is fine. Fallbacks
(off-chain tree / fewer rounds / shallower tree) in `docs/zk-mimc.md`. Testnet
deploy also pending a Soroban CLI in the agent env. DEMO-GRADE, not audited.
*(→ Superseded by P3.5 (#74): the shallower-tree fallback was taken — depth 4 now
fits the budget and IS network-deployable.)*

**Scoped as a spike (review of PR #73):** the pool is **feature-gated** (`pool`,
default off) so the production Groth16Verifier wasm is unchanged; build/test with
`--features pool`. The deployable pool decision (Approach C off-chain tree, or
fewer MiMC rounds) gates P4/P5 — recorded in `docs/zk-mimc.md`.

## Shielded pool P2: withdraw circuit + trusted setup — #61

Second slice of the shielded-pool epic (#59): the zero-knowledge withdraw
statement that makes payouts unlinkable — prove ownership of a deposit note in
the Merkle tree + a fresh nullifier, without revealing which deposit.

- `zk/circuits/withdraw.circom` — Tornado-style: `commitmentHash(secret,
  nullifier, amount)` leaf, `nullifierHash` check, MiMC Merkle membership to a
  public `root`; public signals `[root, nullifierHash, recipient, amount]`.
  **Depth 4** (16-leaf set) — bounded by on-chain MiMC cost (P3.5, #74), not the
  trusted setup; fits a small 2^15 BLS12-381 ptau.
- `zk/circuits/mimcsponge.circom` + `mimc_constants.circom` (auto-generated from
  P1's `mimc-golden.json`) — MiMCSponge matching `lib/pool/mimc.ts` exactly; the
  in-circuit hashes reproduce every P1 golden vector
  (`zk/scripts/mimc-circuit-crosscheck.mjs`). One documented last-round deviation
  from stock circomlib to match P1 (the source of truth).
- `lib/pool/address.ts` — `recipientToField` encodes a Stellar key as the
  circuit's `recipient` field element (reused by P3/P4).
- Committed artifacts in `zk/artifacts/`: `withdraw.wasm`, `withdraw.r1cs`,
  `withdraw_final.zkey`, `withdraw_vk.json`, and a proof fixture
  (`withdraw_proof.json` / `withdraw_public.json`).
- `zk/withdraw-circuit.test.ts` — fast (zkey-free) verify of the fixture
  (positive + tampered-recipient negative), vk shape, and constant transcription.
- `zk/scripts/build-withdraw.sh` — reproducible compile + demo-grade setup +
  prove/verify. **Trusted setup is demo-grade (single contributor), not a
  ceremony — not for real value.**

No runtime/product surface changes (ZK tooling + artifacts only).

## Shielded pool P1: MiMC golden vectors (circom / Rust / TS) — #60

First slice of the shielded-pool epic (#59). Establishes the MiMC hash as a
single cross-language source of truth **before** the circuit (P2) and Soroban
contract (P3) consume it — cross-language hash agreement is the whole system's
#1 risk.

- `lib/pool/mimc.ts` — reference MiMC over BLS12-381 `Fr`: circomlib MiMCSponge
  (Feistel, S-box `x^5`, 220 rounds, SHA256-seeded constants). Exposes
  `hash2` (Merkle node), `commitmentHash` (deposit leaf), `nullifierHash`.
  Dependency-free (only `node:crypto`); relative `FR` import so `tsx` scripts
  (P4/P5) can use it.
- `zk/artifacts/mimc-golden.json` — the spec: params + all 220 round constants +
  golden input→output vectors; regenerate via `zk/scripts/gen-mimc-golden.mjs`.
- `lib/pool/mimc.test.ts` — locks the reference to the golden file (10 tests:
  vector reproduction, exponent-is-a-permutation, canonical outputs, order
  sensitivity, domain separation).
- `docs/zk-mimc.md` — parameters + how P2/P3 transcribe the constants.

Exponent `5` chosen because `gcd(5, r-1) = 1` over BLS12-381 `Fr` (3 and 11 are
invalid). No runtime/product surface changed.

## Real on-chain leg for the sample payment (`SEED_ONCHAIN`) — #45

The sample payment behind Demo Replay (and every self-serve signup's demo
payment) had a hardcoded **fake** on-chain leg (`demo_tx_…` / `ledger: 1234567`)
duplicated across `prisma/seed.ts` and `lib/auth/signup.ts` — the one honesty
caveat a judge could catch. Now the shielded_transfer contract is live (#31/#36,
#40), so it can be a genuine testnet tx.

- **Guard flag** — `SEED_ONCHAIN` (validated in `lib/env.ts`, default **false**,
  documented in `.env.example`). When `true` **and** a funded
  `STELLAR_SOURCE_SECRET` is present, the sample payment submits a REAL
  `shielded_transfer` tx via `buildAndSubmitPrivatePayment` and records the real
  `txHash`/`ledger`/`contractId`. Otherwise the offline `demo_tx_…` placeholder
  is used, so `docker compose up && pnpm db:seed` and CI seeding still work with
  no network / no key. Logs which path ran (`onchain: real` vs `placeholder`)
  and falls back to the placeholder (never hard-fails) if the submit errors.
- **One shared code path** — new `lib/payments/sample-onchain-leg.ts`
  (`buildSampleOnchainLeg`) is used by **both** the seed and signup, so the leg
  can't drift; the duplicated hardcoded literals are gone. The seed now runs via
  `tsx --conditions=react-server` (like the worker) so it can share the
  server-only-guarded lib modules.
- **Tradeoff (first cut)** — the real leg is written synchronously as
  `CONFIRMED` (the submit polls to inclusion and returns a real ledger), rather
  than `PENDING` + `watch-onchain`. Simpler for the seed; the tx is genuinely
  confirmed on submission.
- **Docs** — `docs/deploy/railway.md` + `docs/demo/runbook.md` note
  `SEED_ONCHAIN=true`.
- **Tests** — `test/lib/payments/sample-onchain-leg.test.ts`: default placeholder
  (no submission), real submit when enabled + funded, fallback on submit error,
  and placeholder when the key isn't a valid secret.

**Verification:** `pnpm run ci` (233 tests) + `pnpm build` + `pnpm zk:demo` green.
With `SEED_ONCHAIN=true`: the seeded sample payment's on-chain leg is a real tx
(`f7dd6a72…`, ledger 3393385) that resolves `successful: true` on Stellar
testnet, and Demo Replay reconciled it (trigger payout → SETTLED) against the
real hash. Default seeding stays fully offline.

---

## Real Groth16 proving by default (`ZK_PROVING=live`) — #46

`shield()` only produced a real Groth16 commitment when `ZK_PROVING=live`, and
that flag was read straight from `process.env` (unvalidated, undocumented) with
the fallback as the effective default. So "Verify proof on-chain" worked on the
seeded sample payment (its `proofHash` is a real commitment) but **failed on a
payment a signed-up user created themselves** — the ZK story was only real for
the seed.

- **Validated + documented** — `ZK_PROVING` is now a `z.enum(["live","fallback"])`
  in `lib/env.ts` (**default `live`**), documented in `.env.example`, and
  consumed via `env.ZK_PROVING`. `isSppAvailable()` reads `env.*`, not raw
  `process.env`.
- **Real for everyone** — with the default, a user-created payment's `proofHash`
  is the real `hexCommitment(deriveCommitment(...))`, so on-chain verify passes
  for the self-serve path, not just the seed.
- **Safe fallback preserved** — the labeled AES-wrap path is unchanged and never
  presents a mocked verification as real. Live proving is local snarkjs (no
  network); if `zk/artifacts/*` are missing at runtime, `shield` catches and
  falls back with the existing clear log instead of crashing.
- **Deploy docs** — `docs/deploy/railway.md` + `staging-checklist.md` note
  `ZK_PROVING=live` on both `web` and `worker`; `docs/zk.md` explains the default
  and its requirements.
- **Tests** — `test/lib/env.test.ts` covers the `live` default, an explicit
  `fallback`, and rejection of an unknown value. `lib/zk/index.test.ts` covers
  proving-live → real-commitment `proofHash` vs fallback → labeled sha256.

**Verification:** `pnpm run ci` + `pnpm build` green; `pnpm zk:demo` unaffected;
a user-created payment's "Verify proof on-chain" returned `{ verified: true }` on
testnet.

---

## Staging branch + Railway deploy dry-run — #41

The MVP checkpoint treats a `staging` branch as the signal that a deploy is
being prepared, and the Railway config (`railway.*.json`, `nixpacks.toml`,
`scripts/release.sh`) had never been exercised. This validates it end-to-end
locally and documents the runbook.

- **`staging` branch** cut from `develop` and pushed to origin.
- **Deploy config validated locally** against docker-compose Postgres+Redis,
  using a throwaway `trexure_staging_dryrun` DB (dev DB untouched):
  `scripts/release.sh` runs `prisma migrate deploy` + the `RUN_SEED_ONCE`-guarded
  seed cleanly on a fresh DB (and skips the seed when unset); `pnpm run ci`
  green; `pnpm build` succeeds; `pnpm worker:prod` boots + heartbeats;
  `GET /api/health` → `200 {"status":"ok","checks":{"db":true,"redis":true,"worker":true}}`.
- **`docs/deploy/staging-checklist.md`** — a checkable runbook enumerating every
  Railway service variable (cross-referenced to `.env.example`), the web/worker
  start/health/release commands, the volume mount, internal-networking
  references (`${{Postgres.DATABASE_URL}}` / `${{Redis.REDIS_URL}}`), and the
  intended `ENABLE_MOCK_ANCHOR=false` + `ENABLE_NEW_PAYMENTS=true` (#40) values.
  Credential-gated steps (project/DB/Redis/volume/secrets/first deploy) are
  clearly separated from the automatable ones.
- **Gotcha documented:** `pnpm ci` collides with pnpm's reserved (unimplemented)
  `ci` verb — use `pnpm run ci`. GitHub Actions runs the steps individually, so
  CI is unaffected.

---

## Public landing page at `homepage/index.html` — #39

The app was login-gated at `/`, so a visitor with no credentials saw only a
sign-in box. Added a standalone, self-contained marketing page.

- **`homepage/index.html`** — plain HTML + inline CSS, no framework, no build
  step, and **zero external network dependencies** (renders offline). Reuses the
  brand tokens from `app/globals.css` (violet `#8E44AD`, gold `#D4AF37`, ink
  `#1A1025`, off-white `#F7F9FB`; Geist/Inter/JetBrains Mono stacks) and an
  inline-SVG logo mark built from the `LOGO.md` concept (shield · two converging
  streams · keyhole notch).
- **Content, all traceable to `README.md`/`SPEC.md`** — the four-beat hero flow
  (Shield → Decrypt → Reconcile → Receipt), the problem framing, the three-part
  moat (Stellar-native · ZK-private · locally reconciled), and an honest
  "what's real vs. mocked" table (ZK verification is genuinely on-chain; the
  Mock Anchor is the only stand-in). No fabricated features, metrics, or partners.
- **CTAs** — Sign in (`/login`), Create a workspace (`/signup`), and a link to
  the recorded demo (`../docs/demo/trexure-demo.mp4`, resolved when served from
  the repo root). README documents how to serve it.

**Verification:** served from the repo root (`python3 -m http.server`) → HTTP
200, `/login` + `/signup` + demo-video links all resolve; headless Chrome render
shows no console errors and no missing assets.

---

## New-payment submission enabled by default — #40

The gate from #32 was correct while the `shielded_transfer` contract was
undeployed. Now that #31/#36 are merged and the create→SETTLED loop runs
end-to-end on testnet, the SPEC's primary user action ships **on**.

- **Flag flip** — `ENABLE_NEW_PAYMENTS` now defaults to **true** in `lib/env.ts`
  and `.env.example`. `/payments/new` renders the real form (no `soon` badge)
  and `POST /api/payments` accepts valid submissions. `false` remains a
  deploy-time kill switch if the on-chain leg regresses.
- **Contract drift caveat** — the app resolves the contract from
  `env.ZK_CONTRACT_ID` only (`zk/deploy.json` is used solely by `pnpm zk:demo`).
  Documented in `docs/deploy/railway.md` that both `web` and `worker` must carry
  `ENABLE_NEW_PAYMENTS=true` and the #31 contract id
  (`CBCYXVZCNMQEHLN6NN375KUK2IK54PF3XUB6FMZG2J26K7A4WH2ZVTSG`); a stale id
  reproduces the "non-existent contract function shielded_transfer" failure.
- **Tests** — new `test/lib/env.test.ts` asserts the default is `true` and that
  an explicit `false` is still honored. The existing `test/api/payments.test.ts`
  keeps both the gated-503 and enabled-201 paths covered.

**Verification:** `pnpm ci` green (typecheck/lint/test/audit) + `pnpm build`;
`pnpm zk:demo` still passes; end-to-end from the UI a brand-new payment reaches
**SETTLED** with an on-chain leg whose `txHash` resolves on Stellar testnet.

---

## New Payment flow env-gated until the transfer contract is live — #32

"New Payment" sat in the main nav while submission 500'd (see #29/#30/#31) —
a judge could hit an unhandled error on the most inviting button in the UI.

- **Flag** — `ENABLE_NEW_PAYMENTS` (default **false**; flip to `true` once the
  `shielded_transfer` contract from #31 is deployed). No code churn to re-enable.
- **API** — `POST /api/payments` returns a clear **503 problem+json**
  ("New payments unavailable") when gated off — gate runs first, so no
  unhandled 500 is reachable. GET/list unaffected.
- **UI** — `/payments/new` renders an explanatory card ("Shielded transfer
  contract — in progress") with a Demo Replay link instead of the form; the
  sidebar nav item gets a `soon` badge with a tooltip. Seeded Demo Replay
  unaffected.
- **Tests** — gated 503 route test; Sidebar badge tests (jsdom).

**Verification:** `typecheck`/`lint`/`test`/`build` green. Live check with the
flag off: POST → `503 application/problem+json`; `/payments/new` renders the
card (no form); badge visible.

---

## Fix: New Payment CSRF 403 (duplicate cookie) — #29

The New Payment server action (`app/(app)/payments/new/actions.ts`) forwarded
the browser's cookie jar and *appended* a freshly issued CSRF cookie, so the
header carried two `__Host-trexure_csrf` cookies; `readCsrfCookie()` picked the
stale login-time one and `assertCsrf()` rejected every submission with 403
"Invalid CSRF token."

- **Fix** — new `forwardedCookieHeader()` helper in `lib/auth/csrf.ts` drops any
  existing CSRF cookie from the jar before appending the fresh double-submit
  token; the action now uses it.
- **Tests** — regression coverage in `lib/auth/csrf.test.ts` for the
  duplicate-cookie scenario and the helper's dedupe behavior.

**Verification:** `typecheck`/`lint`/`test`/`build` green.

---

## New payments run end-to-end on testnet (`shielded_transfer`) — #31

Brand-new payments previously died at simulation: the client invoked
`shielded_transfer` on a contract that only exposed `verify`. Only the seeded
demo payment could complete its lifecycle.

- **Contract** — added a `shielded_transfer(intent_id, amount, source_asset,
  commitment)` entrypoint to the Groth16 verifier contract (`zk/verifier/`),
  publishing a contract event (`topics=(intent_id,)`, `data=commitment`). It is
  a clearly-labeled **commitment recorder** — no token movement, no
  notes/nullifiers (future work). Rust unit test covers the event shape.
- **Deploy** — rebuilt + deployed to testnet:
  `CBCYXVZCNMQEHLN6NN375KUK2IK54PF3XUB6FMZG2J26K7A4WH2ZVTSG`
  (`zk/deploy.json` updated; `verify` behavior unchanged — `pnpm zk:demo`
  passes against the new id).
- **Client** — `buildAndSubmitPrivatePayment` now passes the payment's
  `proofHash` as the recorded commitment; `getContractEvents` filters by the
  intentId topic as an XDR-encoded ScVal (raw text never matched on the real
  RPC) and decodes event values via `scValToNative`.
- **Docs** — README "What's not yet wired", pitch deck "What's next", and
  `docs/zk.md` updated to reflect the live path + the honest scope.

**Verification:** `typecheck`/`lint`/`test`/`build` + `cargo test` green.
Live E2E on a fresh local stack: `POST /api/payments` → real testnet tx →
watch-onchain confirmed from the contract event (stored `proofHash` = the real
commitment) → mock payout → reconcile → **SETTLED** with receipt and an
explorer-linkable tx hash.

---

## Fix: Soroban submission rejected classic memo — #30

Every brand-new payment failed at creation: `buildAndSubmitPrivatePayment`
attached the reconciliation `intentId` via `Memo.text`, and the stellar-sdk
rejects classic memos on Soroban transactions at `prepareTransaction`.

- **Fix** — the Soroban tx no longer carries a memo (`lib/stellar/client.ts`);
  the `intentId` already travels as the first contract-call argument and the
  watch-onchain worker matches on contract events, so reconciliation is
  unaffected. The optional user memo now rides in the shielded payload only
  (`lib/payments/service.ts`).
- **Docs** — stale "intentId in the tx memo" claims corrected in `README.md`,
  `SPEC.md`, and code comments.
- **Tests** — regression test asserting no memo is ever attached.

**Verification:** `typecheck`/`lint`/`test` green; live testnet probe passes
`prepareTransaction` (next failure is the missing `shielded_transfer` contract
function — tracked in #31).

---

## Self-serve signup — outside users can try Trexure — #33

There was no self-serve registration: users had to be provisioned by an admin
into an existing tenant, so an outside user (e.g. a hackathon judge) couldn't
try the product without being handed credentials.

- **Provisioning service** (`lib/auth/signup.ts`) — one transaction creates a
  Tenant, an ADMIN user (argon2id), a tenant view key (AES-256-GCM under the
  master key, mirroring `prisma/seed.ts`), a default mock-anchor
  `AnchorConfig`, and a **demo-ready sample shielded payment** (payload
  encrypted under the tenant view key; `proofHash` = the real ZK commitment;
  CONFIRMED on-chain leg, no fiat leg) so Demo Replay runs on first landing.
- **API** — `POST /api/auth/signup`: zod-validated (admin password policy,
  min 12 chars), per-IP rate-limited (5/hour — stricter than login),
  audit-logged (`auth.signup`), session created on success; problem+json
  errors (422/429/409/500, generic detail — no internals leaked).
- **UI** — `/signup` page + form mirroring the login screen (same-origin
  check, CSRF cookie seeded like the login action, field-level errors);
  `/login` ↔ `/signup` cross-links. Both routes public in the middleware.
- **Tests** — service-level DB tests (provisioning completeness, duplicate
  username → 409 with full rollback, `forTenant()` isolation between two
  signed-up tenants), route tests (201/422/429/409/500), middleware coverage.

**Verification:** `typecheck`/`lint`/`test`/`build` green (60 files, 201
passed). Live: `POST /api/auth/signup` → session → tenant-scoped payments list
shows only the new tenant's sample payment → `/decrypt` round-trips under the
new tenant's own view key.

---

## Real Zero-Knowledge Proofs (Groth16 on Soroban testnet)

Replaced the placeholder ZK story (AES + a SHA-256 hash, with the real
prover/verifier not wired) with a **genuine** zero-knowledge proof system.

- **Circuit + setup** — `zk/circuits/commit.circom` (knowledge-of-opening of a
  public commitment), compiled over **BLS12-381**; Groth16 trusted setup via
  snarkjs (`zk/artifacts/`).
- **On-chain verifier** — a Soroban contract (`zk/verifier/`) running the Groth16
  multi-pairing check with BLS12-381 host functions, **deployed to testnet**
  (`zk/deploy.json`).
- **Prover + bridge** — `lib/zk/groth16.ts` (real snarkjs proving + the
  snarkjs→Soroban byte encoding, locked by brute-forcing a known-good proof).
- **App integration** — `POST /api/payments/[id]/verify-proof` regenerates the
  proof from the tenant view key and verifies it on-chain; surfaced by a
  **"Verify proof on-chain"** button. The seed binds the sample payment's
  `proofHash` to the real commitment. `shield` does real proving when
  `ZK_PROVING=live`, else a labeled fallback that never fakes verification.
- **Runnable proof** — `pnpm zk:demo`: a fresh proof verified live on testnet,
  with a tampered statement rejected (`false`).

**Verification:** `typecheck`/`lint`/`build` green; suite green (added
`lib/zk/commit.test.ts`); live `verify-proof` → `{ verified: true }`. See `docs/zk.md`.

---

## [Phase 9] Demo Replay, Export & Deploy — #10 (final phase)

The demo orchestration, failure path, PDF export, Railway deploy config, and the
SPEC §15 acceptance map — the finishing layer over the full spine.

- **Demo reset** (`lib/demo/reset.ts` + `POST /api/payments/[id]/demo-reset`) —
  idempotent reset of the sample payment (drop FIAT leg + receipt → PENDING,
  keep the on-chain leg) so replay can repeat.
- **Demo Replay controller** (`components/demo/DemoReplayController.tsx`) — paced
  4-beat orchestration (reset → decrypt → mock payout → poll until SETTLED →
  receipt), wired into the dashboard and the sample payment page; drives RSC
  re-reads via `router.refresh()`.
- **Failure path** — `RetryReconcileButton` shown on `FAILED`, plus an
  integration test proving a FAILED leg fails the payment and a reset-then-RECEIVED
  leg settles.
- **Receipt PDF export** (`lib/pdf/receipt.ts`, `POST /api/payments/[id]/receipt/pdf`)
  — server renders the §6.4 receipt with `pdfkit` → `lib/storage` → signed URL,
  wired into the receipt page (`pdfkit` added to `serverExternalPackages`).
- **Railway deploy config** — `railway.json`/`railway.web.json`/`railway.worker.json`,
  `nixpacks.toml`, `scripts/release.sh` (migrate deploy + guarded one-time seed),
  `docs/deploy/railway.md`.
- **CI notes + SPEC §15 acceptance map** (`docs/ci/notes.md`) + an AGENT §8
  view-key-never-serialized test; **demo-day runbook** (`docs/demo/runbook.md`).

**Verification:** `pnpm typecheck`, `pnpm lint`, `pnpm test` (188 passing, 1
guarded MinIO test skipped), and `next build` all green. `worker:prod` (tsx)
boots and writes the Redis heartbeat; `/api/health` → `ok`.

**Notes / deviations:**
- **CSRF correctness fix:** the Phase 7 payment-detail page issued a *fresh*
  CSRF token (which wouldn't match the login-set `__Host-trexure_csrf` cookie);
  switched it (and all new islands) to read the cookie value. Demo/retry/export
  buttons take a `csrfToken` prop (not the plan's nonexistent meta tag).
- **Task 5 skipped** — DB+Redis+worker-heartbeat in `/api/health` was already
  delivered by Phase 5, and Phase 8's HealthPanel consumes that shape; the plan's
  rewrite would have broken it.
- **Worker prod via `tsx`** (`worker:prod`) instead of `node dist/...`: the worker
  imports `lib/` through the `@/*` alias, which a plain `tsc` build can't resolve
  at runtime. `tsx` resolves the paths + `react-server` condition.
- `vitest.config` kept as-is (the plan's `include: tests/**` would have dropped
  all co-located suites; its global DB-wipe `setup.ts` would have destabilized
  passing tests). PDF export wired through `ReceiptActions` rather than two
  separate button components. `FAILED` is terminal in our matcher, so the
  failure-path recovery runs through a reset.

---

## [Phase 8] Admin, Settings & API-Key UI — #9

Tenant Settings (write-only ViewKey, anchor config, webhook-secret rotation),
the API-keys management page, the ADMIN-only console + webhook log, the
supporting admin API routes, and audit-log surfacing — all tenant-scoped or
role-gated, Zod-validated, problem+json, and audited.

- **Foundations** (`lib/audit/log.ts` `recordAudit` best-effort; `lib/admin/queries.ts`
  global reads; `lib/validation/{admin,settings}.ts` `.strict()` schemas).
- **Admin API** — `GET /api/admin/tenants`, `POST /api/admin/users`
  (requireAdmin + CSRF + Zod + argon2id; never echoes passwordHash),
  `GET /api/admin/webhook-events` (verification + idempotency). All audited.
- **Settings** (`lib/settings/{load,actions}.ts`) — redacted `getSettingsView`
  (no key material; only a sha256 fingerprint chip) + Server Actions:
  `saveViewKeyAction` / `saveAnchorConfigAction` / `rotateWebhookSecretAction`.
  tenantId always from the session, never the form; webhook secret stored
  AES-256-GCM nonce-prefixed; rotation reveals the new secret once.
- **Pages** — `/settings` (write-only ViewKey + anchor + rotation),
  `/settings/api-keys` (create-once / list / revoke), `/admin` (tenants, create
  user, live worker/db/redis health, webhook summary, audit read view),
  `/admin/webhooks` (raw inbound event log). ADMIN pages role-gated by
  `requireAdmin`.

**Verification:** `pnpm typecheck`, `pnpm lint`, `pnpm test` (181 passing, 1
guarded MinIO test skipped), and `next build` all green; new routes present
(`/settings`, `/settings/api-keys`, `/admin`, `/admin/webhooks`, + 3 admin APIs).

**Notes / deviations from the plan (adapted to real prior-phase code):**
- CSRF: the plan's client islands read a JS-readable `csrf_token` cookie, but the
  real double-submit cookie is `__Host-trexure_csrf` and **HttpOnly**. The RSC
  pages read it server-side and pass the token as a `csrfToken` prop to the
  islands (which echo it in `x-csrf-token`). Settings forms use Server Actions
  (Next origin-checks them) — no manual token.
- `storeViewKey` takes a `Buffer` (not the string the plan assumed); the action
  converts the form text via `Buffer.from(text, "utf8")`.
- Anchor `webhookSecret` (Bytes) + tenant-scoped `upsert`/`update` via `forTenant`
  use `as unknown as Prisma.AnchorConfig{Unchecked…Input}` casts (Buffer→Bytes +
  injected tenantId), runtime values unchanged.
- `HealthPanel` reads the real `/api/health` shape (`checks.{db,redis,worker}` +
  `worker.lastBeatMs`), not the plan's `{ db, redis, worker.alive/lastHeartbeatAt }`.
- `createUserSchema.tenantId` is `z.string().min(1)` (not `.cuid()`) because the
  seed HQ tenant id (`seed_tenant_trexure_hq`) isn't a cuid.
- `admin/users` route projects only safe response fields (never echoes
  passwordHash regardless of the row shape).
- Create-key/revoke islands use `router.refresh()` (not `window.location.reload()`)
  so the shown-once secret survives the list refresh.
- Several plan test mocks adjusted: `vi.hoisted()` for module-scope mock vars;
  the rotate test's `forTenant` mock gained `update`; `storeViewKey` expectation
  is a Buffer; the admin page-guard / webhooks-page tests assert the
  `requireAdmin` gate is invoked (the 403 path is covered by the admin route
  tests) to avoid a vitest unhandled-rejection artifact when invoking the async
  Server Component default export in the reject path.

---

## [Phase 7] Frontend Shell & Payment Lifecycle — #8

The authenticated app shell, brand component library, and the four-state
payment lifecycle (Shield → Decrypt → Reconcile → Receipt), all wired to the
Phase 1/3/4/5/6 APIs and styled strictly from BRAND.md (Plum & Gold, semantic
tokens only, mono for hashes/amounts/refs, motion with `prefers-reduced-motion`).

- **Shell & primitives** — `app/(app)/layout.tsx` (session-guarded sidebar +
  scroll main), `components/ui/{Icon,Button,KpiStat,CopyButton,StatusBadge,Stepper}`,
  `components/shell/{Sidebar,DemoReplayButton}`, motion/icon/scrollbar CSS.
- **Pure logic (TDD)** — `lib/ui/status.ts` (BRAND §8 status→badge mapping),
  `lib/ui/stepper.ts` (node state + fill math), `lib/ui/{types,format}.ts`.
- **Data + client** — `lib/data/payments.ts` (server-only tenant-scoped reads),
  `lib/api/client.ts` (CSRF-aware `apiGet`/`apiPost`), `lib/validation/payment-ui.ts`.
- **Routes** — `/login` (form + server action), `/` dashboard (KPI strip +
  recent payments + Demo Replay placeholder), `/payments` (filter + pagination),
  `/payments/new` (create form → `POST /api/payments`), `/payments/[id]`
  (the four-beat `PaymentLifecycle` orchestrator: `PublicLedgerView` →
  `EnclavePanel` decrypt → `ReconciliationRow` line-draw → `ReceiptPanel`, with
  gated steps + Advanced drawer), `/receipts/[id]` (standalone shareable receipt).

**Verification:** `pnpm typecheck`, `pnpm lint`, `pnpm test` (157 passing, 1
guarded MinIO test skipped — includes new React component tests under jsdom),
and `next build` all green; all routes present (`/`, `/login`, `/payments`,
`/payments/[id]`, `/payments/new`, `/receipts/[id]`).

**Notes / deviations:**
- vitest config: added `*.test.tsx` to `include` and jsdom + @testing-library/react;
  component tests use a per-file `// @vitest-environment jsdom` docblock so the
  node/DB suites keep their node environment.
- `EnclavePanel` reads `res.payload` — the Phase 6 decrypt route returns
  `{ payload, proofHash, privacy }`, not the bare payload the plan assumed.
- Removed Phase 0's placeholder `app/page.tsx` (it conflicted with the authed
  dashboard at `app/(app)/page.tsx`; both resolved to `/`, and the static
  placeholder was winning — now the dynamic dashboard owns `/`).
- `Sidebar` casts the forward-referenced `/settings` and `/admin` hrefs to
  `Route` (those pages land in Phase 8; `typedRoutes` rejects unknown routes at
  build time even though plain `tsc` passes).
- Dropped an unused `truncateHash` import the plan included in `ReceiptPanel`.

---

## [Phase 6] ZK Shield/Decrypt Layer — #7

The ZK differentiator: `lib/zk` wrappers over the (vendored) forked-SPP stack,
real on-chain proof verification, and the server-side decrypt endpoint. No
circuits authored; proof verification is never mocked.

- **SPP isolation** (`lib/zk/spp-client.ts`) — lazy WASM-prover load
  (`isSppAvailable`/`sppProve`), tenant view-key resolution (`getShieldKey`),
  and `sppVerifyOnChain` (a **real** Soroban simulate call to the Groth16
  verifier `ZK_CONTRACT_ID`; a simulation error throws — never silently passes).
  Vendoring documented in `vendor/spp/README.md` + a `.gitmodules` placeholder.
- **Public surface** (`lib/zk/index.ts`) — frozen `ShieldedPayload`, `shield`
  (real SPP path **or** a clearly-labeled AES-wrap fallback under the tenant view
  key, SPEC §14.5), `decryptWithViewKey` (server-side AES-256-GCM),
  `verifyProofOnChain` (delegates to the real on-chain verify). Replaces the
  Phase 3 stub (now removed) — `lib/payments/service` auto-uses it via `@/lib/zk`.
- **`decryptSchema`** (`lib/validation/zk.ts`) — `.strict()`.
- **`POST /api/payments/[id]/decrypt`** — `requireSession` + `assertCsrf`,
  tenant-scoped lookup, `loadViewKey` → `decryptWithViewKey`, audit-log
  `viewkey.decrypt`; the view key is zeroized, never returned, never logged.

**Verification:** `pnpm typecheck`, `pnpm lint`, `pnpm test` (143 passing, 1
guarded MinIO test skipped), and `next build` all green. `shield → decrypt`
round-trips; a wrong view key fails (tag mismatch); `verifyProofOnChain` invokes
the on-chain path (asserted, not bypassed). **End-to-end:** a payload shielded
under the seed tenant's real view key and stored on a payment decrypts via the
HTTP endpoint (session + CSRF) → `200` returning the exact payload,
`viewKeyDisclosed:false`, and a `viewkey.decrypt` audit row written.

**Notes / deviations:**
- Added `types/spp.d.ts` (`declare module "@trexure/spp"`) so the dynamic import
  of the not-yet-wired vendored prover typechecks (runtime try/catch → fallback).
- Task 5 adaptation: in our Phase 3, `shield` is called inside
  `lib/payments/service.ts` (not the route) — both import `@/lib/zk`, so swapping
  `lib/zk/index.ts` to the real impl wires it with no route/service change; the
  orphaned `lib/zk/stub.ts` was removed.
- `sppVerifyOnChain` casts the simulation `retval` (`unknown`) to the
  `scValToNative` parameter type; spp-client test mocks use `vi.hoisted()`.

---

## [Phase 5] Worker & Reconciliation — #6

The reconciliation engine: a standalone BullMQ worker, the order-independent
matcher, the §6.4 receipt builder, and the receipt endpoint.

- **Receipt builder** (`lib/reconcile/receipt.ts`) — `buildReceipt(paymentId)`
  recomputes FX/fees/slippage from on-chain + anchor data into the exact §6.4
  shape (amounts as decimal **strings**, never JS `number`); idempotent upsert.
- **Matcher** (`lib/reconcile/matcher.ts`) — `tryReconcile` requires both legs,
  matches on the intent-id join **plus** corridor **plus** amount-within-1%-FX
  (never amount alone), settles idempotently (`SETTLED`/`FAILED` terminal),
  order-independent (fiat-first and chain-first converge), `FAILED` on a failed leg.
- **Heartbeat + health** (`lib/worker/heartbeat.ts`) — Redis key with TTL;
  `/api/health` now reports `{ db, redis, worker }` (503 when degraded).
- **`watch-onchain` job** — polls `getContractEvents` for the payment's
  intentId topic; on match upserts the `CONFIRMED` ONCHAIN leg + enqueues
  `reconcile`; capped exponential backoff; timeout → `FAILED`.
- **`reconcile` job** — thin wrapper over `tryReconcile`, logs the result.
- **Worker entrypoint** (`worker/index.ts`) — attaches both BullMQ workers,
  heartbeat interval, graceful SIGTERM/SIGINT shutdown. Worker scripts pass
  `--conditions=react-server` so `server-only` is a no-op in plain Node.
- **`GET /api/payments/[id]/receipt`** — session **or** Bearer API key →
  tenant-scoped §6.4 JSON; problem+json on 401/404.

**Verification:** `pnpm typecheck`, `pnpm lint`, `pnpm test` (134 passing, 1
guarded MinIO test skipped), and `next build` all green. Reconciliation
converges for both orderings; double-reconcile is a no-op; intent/amount
mismatch → `WAITING`; failed leg → `FAILED`. **End-to-end:** `pnpm worker:dev`
boots, logs `worker started`, writes the heartbeat, and `/api/health` returns
`{"status":"ok","checks":{"db":true,"redis":true,"worker":true}}`.

**Notes / deviations:**
- `receipt.ts`/`matcher.ts` import `Prisma` from `.../generated/prisma/client`
  (the generated dir has no index; the plan's bare `.../generated/prisma`
  wouldn't resolve).
- The `tryReconcile` test mock is typed `Promise<"SETTLED"|"WAITING"|"FAILED">`
  so `mockResolvedValueOnce("WAITING")` typechecks (the plan's `as const`
  narrowed it to `"SETTLED"`).

---

## [Phase 4] Webhooks & Mock Anchor — #5

Fiat/chain payout webhook ingestion over a raw-body HMAC contract, plus a
flag-gated Mock Anchor that fires a *real* signed webhook at the real endpoint.

- **Schemas** (`lib/validation/webhooks.ts`) — strict `fiatWebhookSchema`
  (§8.1 event), `chainWebhookSchema`, `mockPayoutSchema`.
- **HMAC verifier** (`lib/webhooks/verify.ts`) — `signHmac` + timing-safe
  `verifyHmac` over the **exact raw bytes** (a re-serialized body must not verify).
- **`POST /api/webhooks/fiat`** — reads `await req.text()` before parsing; HMAC
  verify → Zod → idempotency via `WebhookEvent(provider, externalId)` (duplicate
  → 200 no-op) → upsert FIAT leg keyed by `(paymentId, legType)` (`RECEIVED`, or
  `FAILED` + `Payment.status=FAILED` on `payment.failed`) → enqueue `reconcile`;
  unverified → logged for admin + 401, no leg; rate-limited.
- **`POST /api/webhooks/chain`** — same contract, writes the `ONCHAIN` leg
  (`CONFIRMED`) and backfills `Payment.proofHash` when absent.
- **Mock Anchor** (`lib/anchor/mock.ts`) — `triggerMockPayout` invents
  refs/FX/fee, builds a Xendit-shaped event, HMAC-signs it with
  `ANCHOR_CALLBACK_TOKEN`, and POSTs it to the real `/api/webhooks/fiat`
  (mock the provider, never the verification path). `import "server-only"`.
- **Mock routes** — `POST /api/mock-anchor/payout` + `GET /api/mock-anchor/payouts`,
  gated by `ENABLE_MOCK_ANCHOR` (**404 first**, before any session check).

**Verification:** `pnpm typecheck`, `pnpm lint`, `pnpm test` (110 passing, 1
guarded MinIO test skipped), and `next build` all green. **End-to-end** against
the dev stack: a signed event POSTed to the real `/api/webhooks/fiat` → `200` +
a `RECEIVED` FIAT leg in the DB; a duplicate event id → `200` no-op; a bad
signature → `401`.

**Notes / deviations:**
- `fiat/route.ts` annotates the shared `legData` with
  `satisfies Prisma.PaymentLegUncheckedUpdateInput` so the literal `status`
  isn't object-literal-widened to `string` (which wouldn't match the `LegStatus`
  enum); the chain route avoids this with `as const`.
- Test `.mock.calls[0]` indexing uses `!` for `noUncheckedIndexedAccess`.
- Skipped the plan's `vitest.config.ts` rewrite / `server-only` stub creation —
  Phase 0 already configured both (the plan's excerpt would have clobbered the
  richer config).

---

## [Phase 3] Stellar Client & Payments — #4

The payment spine: a tenant submits a server-signed Soroban private payment that
persists as `PENDING` with a shielded payload and enqueues the watch-onchain job.

- **Queue** (`lib/queue/index.ts`) — single ioredis connection + `watchOnchain`/
  `reconcile` BullMQ queues + frozen `QUEUE` constants.
- **ZK stub** (`lib/zk/stub.ts` + `index.ts`) — clearly-labeled `shield()`
  matching the frozen Phase 6 contract (`encryptedPayload`/`payloadNonce`/
  `proofHash`); never presented as a verified proof.
- **Stellar client** (`lib/stellar/client.ts`) — testnet Soroban
  `buildAndSubmitPrivatePayment` (server-signed, intentId in the tx memo),
  `getContractEvents`, `fundWithFriendbot`.
- **Validation** (`lib/validation/payments.ts`) — strict `createPaymentSchema`
  (amount kept as a decimal string), `listPaymentsQuerySchema` (limit clamped to
  100), `corridorFor`.
- **Idempotency** (`lib/idempotency.ts`) — tenant-scoped Redis Idempotency-Key
  cache.
- **Payment service** (`lib/payments/service.ts`) — `createPayment` (shield →
  Soroban submit → `Payment(PENDING)` + `ONCHAIN` leg as Prisma `Decimal` →
  enqueue), `listPayments` (cursor pagination), `getPaymentById`,
  `enqueueReconcile`; all tenant-scoped via `forTenant`.
- **Routes** — `POST`/`GET /api/payments`, `GET /api/payments/[id]`,
  `POST /api/payments/[id]/retry-reconcile` (session + CSRF + Idempotency-Key,
  `force-dynamic`).

**Verification:** `pnpm typecheck`, `pnpm lint`, `pnpm test` (87 passing, 1
guarded MinIO test skipped), and `next build` all green. Stellar SDK + queue are
mocked in tests (never hit testnet/Redis); the payment-service tests run against
the real dev DB and assert tenant isolation + `Decimal` storage.

**Notes / deviations:**
- Added a `pnpm.overrides` for **`ioredis` → 5.10.1**: BullMQ pins exactly
  5.10.1 while our `^5.4.2` resolved to 5.11.1, so the `Redis` instance didn't
  match BullMQ's `ConnectionOptions` type. The override dedupes to one copy.
- `payments/service.ts` casts the `payment.create` data to
  `Prisma.PaymentUncheckedCreateInput` (covers the `forTenant` tenantId
  injection + the AES `Buffer`→`Bytes` strictness in one assertion).
- `listPaymentsQuerySchema.limit` transforms (clamps) to 100 rather than `.max()`
  rejecting, per the plan's "clamps to 100" intent.
- Extended `test/helpers/db.ts#resetDb` to delete `ViewKey`/`AnchorConfig`/
  `ApiKey`/`Session` before tenants (the Phase 0 seed's ViewKey FK blocked the
  wipe). Generated-client imports point at `.../generated/prisma/client` (no
  index in the generated dir).

---

## [Phase 2] Crypto, Storage & API Keys — #3

At-rest cryptography, tenant ViewKey storage, the S3/MinIO abstraction, and
hashed tenant API keys that later phases (3, 5, 6, 8) consume.

- **AES-256-GCM** (`lib/crypto/aes.ts`) — `aesEncrypt`/`aesDecrypt` using
  `MASTER_ENCRYPTION_KEY`; 12-byte per-call nonce, 16-byte auth tag appended;
  decrypt verifies the tag (tamper detection).
- **ViewKey at-rest** (`lib/crypto/viewkey.ts`) — write-only `storeViewKey`
  (AES-encrypt + upsert) / server-side `loadViewKey` (decrypt, `AppError(404)`
  if absent); the plaintext key is never serialized into the record or a response.
- **Storage** (`lib/storage/index.ts`) — S3 client for MinIO (dev) / Railway
  (prod): `putObject`/`getObject`/`getSignedDownloadUrl` (default 900s TTL)/
  `ensureBucket`. Added `@aws-sdk/s3-request-presigner`.
- **API keys** (`lib/auth/api-key.ts`) — `generateApiKey` (`trx_sk_`-prefixed,
  shown once) + SHA-256 `hashApiKey` (hash-only persistence) + `resolveApiKey`
  (strips Bearer, looks up non-revoked key, stamps `lastUsedAt`).
- **Bearer helper** (`lib/auth/bearer.ts`) — `requireApiKey(req)` → tenant scope
  or `AppError(401)`, for programmatic routes.
- **Routes** — `POST /api/keys` (session + CSRF + strict Zod + audit
  `apikey.create`, plaintext returned once) and `DELETE /api/keys/[id]`
  (tenant-scoped revoke + audit `apikey.revoke`); shared
  `lib/http/respond.ts#problemFromError` mapper.

**Verification:** `pnpm typecheck`, `pnpm lint`, `pnpm test` (60 passing, 1
guarded MinIO test skipped), and `next build` all green. AES round-trips and
detects tamper; ViewKey is never serialized as plaintext; API-key hash
lookup/revoke work. Real MinIO round-trip (put → get → presigned URL) confirmed
against the dev stack.

**Notes / deviations:**
- `viewkey.ts` asserts the AES `Buffer` to `Uint8Array<ArrayBuffer>` at the
  Prisma `Bytes` boundary (frozen `aesEncrypt` returns `Buffer`; Prisma 7's
  input type is stricter — the value stays a Buffer at runtime).
- `app/api/keys/route.ts` casts the `create` data to
  `Prisma.ApiKeyUncheckedCreateInput` because `forTenant` injects `tenantId` at
  runtime but the static type still requires it.
- Test mocks that eagerly reference module-scope vars use `vi.hoisted()`
  (aes/viewkey/bearer/keys-route) to avoid the vitest TDZ hoisting error.

---

## [Phase 1] Auth, Sessions & Middleware — #2

The authentication spine. Stacks on Phase 0 (#1).

- **Passwords** (`lib/auth/password.ts`) — argon2id hashing (OWASP baseline
  params) + constant-time `verifyPassword` that returns `false` (never throws)
  on a malformed hash.
- **Rate limiting** (`lib/auth/rate-limit.ts`) — Redis fixed-window counter
  (`INCR`/`EXPIRE`/`TTL`) returning `{ allowed, retryAfterSec }`.
- **Sessions** (`lib/auth/session.ts`) — opaque 256-bit token; only its SHA-256
  hash stored in `Session.tokenHash`; `__Host-`cookie (`HttpOnly`, `Secure`,
  `SameSite=Lax`, `Path=/`, no Domain); 24h sliding + 7d absolute expiry; logout
  deletes the row. `getSessionUser`/`requireSession`/`requireAdmin` (401/403 via
  `AppError`).
- **CSRF** (`lib/auth/csrf.ts`) — signed double-submit token (HMAC-SHA256 over
  `CSRF_SECRET`) + `Origin`/`Sec-Fetch-Site` check; timing-safe compares.
- **Login schema** (`lib/validation/auth.ts`) — `.strict()` Zod `loginSchema`.
- **Auth routes** — `POST /api/auth/login` (per-IP + per-username throttle,
  anti-enumeration dummy-hash verify, generic 401, `auth.login` audit log,
  429 + `Retry-After`), `POST /api/auth/logout` (session + CSRF), `GET
  /api/auth/session`.
- **Middleware** (`middleware.ts`) — Edge auth-presence gate (public allowlist:
  `/login`, `/api/auth/login`, `/api/webhooks/*`, `/api/health`; page → 307
  `/login`, API → 401 problem+json) + nonce-based CSP, HSTS, and the standard
  security headers; forwards an `x-nonce` request header for RSC.
- **Tests** — 39 passing: unit suites for each primitive, the login route
  (success / generic-fail / unknown-user / 400 / 429), middleware, and a
  cross-tenant isolation integration test under a `requireSession` context.

**Verification:** `pnpm typecheck`, `pnpm lint`, `pnpm test` (39), and
`next build` all green. End-to-end smoke confirmed: `POST /api/auth/login`
(seeded admin) → 200 + `__Host-` session cookie; `GET /api/auth/session` with
that cookie → the admin `SessionUser`; missing cookie / wrong password → 401.

**Notes / deviations:**
- Phase 0's `vitest.config.ts` only matched `test/**`; broadened `include` to
  `**/*.test.ts` (excluding `node_modules`/`.next`/`lib/generated`/`dist`) so the
  co-located Phase 1 suites run.
- Login route test rewritten to create its mock fns via `vi.hoisted()` (the
  plan's version hit a TDZ error because `vi.mock` is hoisted above the
  top-level `const` mock declarations). Added a `user-agent` header to that
  test request so the `createSession` UA arg is asserted meaningfully.
- Next 16.2 deprecates the `middleware.ts` convention in favor of `proxy.ts`
  (still builds/runs as "Proxy (Middleware)"). Kept `middleware.ts` per the
  plan/AGENT; migration to `proxy.ts` is a tracked follow-up.

---

## [Phase 0] Foundation & Scaffolding — #1

Repo scaffold that boots from a clean checkout. Establishes the stack, the
database, and the cross-cutting libs every later phase consumes.

- **Tooling:** pnpm 10 workspace, Node ≥22, TypeScript 5 strict (`@/*` alias),
  `.gitignore`/`.npmrc`/`.nvmrc`.
- **Next.js 16.2 App Router** (Turbopack) scaffold with native flat ESLint
  config (`eslint-config-next` 16), `serverExternalPackages` for native modules.
- **Tailwind v4** CSS-first theme (BRAND §3 `@theme` tokens) + `next/font`
  typography (Geist / Inter / JetBrains Mono) + Material Symbols loader.
- **Local dev stack:** `docker-compose.yml` (postgres:17, redis:7, minio).
- **Env:** `.env.example` (all SPEC §11 keys) + `lib/env.ts` Zod fail-fast
  validation (validates the 32-byte `MASTER_ENCRYPTION_KEY`).
- **Cross-cutting libs:** `lib/log.ts` (pino with redaction paths) and
  `lib/http/problem.ts` (RFC-9457 `application/problem+json` + `AppError`).
- **Prisma 7:** full SPEC §7 schema (4 enums + 11 models), `prisma.config.ts`
  (connection URLs + seed), `@prisma/adapter-pg` driver adapter, and a
  `forTenant()` query extension that forces `tenantId` on every tenant-scoped
  read/write.
- **Migration + seed:** initial migration; idempotent seed (tenant, argon2id
  admin, encrypted ViewKey, mock-anchor AnchorConfig, one shielded sample
  Payment with an on-chain leg).
- **`/api/health`:** liveness route pinging DB + Redis + worker heartbeat
  placeholder; `503` problem+json when a dependency is down.
- **Tests (Vitest):** RFC-9457 `problem()`/`AppError` unit tests and the
  SPEC §15 cross-tenant isolation proof (Tenant A cannot read Tenant B).
- **CI (GitHub Actions)** — `.github/workflows/ci.yml` on push/PR to
  `main`/`develop`: a `quality` job (postgres:17 + redis:7 services →
  `prisma generate` → `migrate deploy` → typecheck → lint → test), a `build`
  job (`next build`), and a gating `audit` job (`pnpm audit --audit-level high`).
  `packageManager` pinned to `pnpm@10.6.4` for deterministic installs.
- **axios override** — `pnpm.overrides` forces `axios@^1.16.0` (resolves
  1.18.1), clearing the 11 high-severity advisories transitively pulled by
  `@stellar/stellar-sdk` (which pins axios 1.15.0). Verified the SDK still works
  end-to-end: Keypair sign/verify, TransactionBuilder XDR roundtrip, and live
  Horizon (`feeStats`) + Soroban RPC (`getLatestLedger`) axios calls. Audit now
  reports 0 high (2 moderate remain).

**Verification:** `pnpm typecheck`, `pnpm lint`, and `pnpm test` (6 tests) all
green; `/api/health` returns `200 {"status":"ok",...}` against the dev stack.

**Notable deviations from the plan (Prisma 7.8 / Next 16.2 reality):**
- Connection URLs moved from the schema `datasource` block into
  `prisma.config.ts` (`datasource: { url, shadowDatabaseUrl }`) — Prisma 7.8
  no longer accepts `url`/`shadowDatabaseUrl` in the schema.
- Enums expanded to one value per line (7.8 parser rejects single-line enums).
- `lint` script switched from `next lint` (removed in Next 16) to `eslint .`
  using the native flat config; dropped `FlatCompat`.
- `typedRoutes` moved out of `experimental` to top-level in `next.config.ts`.
- Seed writes `Bytes` columns as `Uint8Array<ArrayBuffer>` (Prisma 7 `Bytes`
  type) instead of Node `Buffer`.

## [Docs] AGENT.md engineering guide — #293
- Adds `AGENT.md`, the stack, conventions and security guide that `SPEC.md` and the deploy/CI/migration docs already cite (`AGENT §4`, `§6`, `§8`, `§10`).
- Records the rule that `web` and `worker` deploy from the same branch so the worker never runs code newer than the database schema.

## [Instawards W1 · D1] shielded_transfer requires the sender's authorization — #285
- **Contract** (`zk/verifier/src/lib.rs`): `shielded_transfer(sender, intent_id, amount, source_asset, commitment)` calls `sender.require_auth()` before recording. The event topic stays `(intent_id,)`; the data is now `(sender, commitment)`.
- **Who is the sender** (decision on #285): the platform operator account (`STELLAR_SOURCE_SECRET`). It is also the transaction source, so the source-account authorization from simulation satisfies `require_auth` and no extra signature is needed. The contract accepts any address, so per-tenant senders later are an app-side change.
- **App** (`lib/stellar/client.ts`): passes the operator as `sender`; `getContractEvents` decodes both the old (`commitment`) and new (`[sender, commitment]`) event values, so the watcher works across the contract switch.
- **Watcher** (`worker/jobs/watch-onchain.ts`): confirms a payment only from an event whose sender is the operator (or a sender-less event from a pre-#285 contract). The contract accepts any authorizing sender, so another account's event for a known intent id is skipped instead of being taken as the confirmation.
- **Tests**: contract tests for the authorized path, a call with no authorization, and authorization from a different account (removing `require_auth` fails all three); client tests for the sender argument and both event shapes.
- **Testnet check** on a scratch deployment of this build (`CDKX75GKUER3G2OWNMGWQIA3GXZ5MCET2PYOEYH7A7UYGT3O7WXWBXVH`, not the live contract): the app's own call recorded the intent (tx `508c6035d063cadbe46c84011b695783fea1425d3734303203c8fe5a46ee6e28`) and the event decoded with the operator as sender; a call from another account naming the operator as sender failed on-chain (tx `3d33c5f812aa28e203610ba7cccf2b736333532fb6ce56aa6af981bc66328f6c`).
- **Deploy order**: the live contract (`ZK_CONTRACT_ID`) still has the old 4-argument signature. Promote this to `staging` only together with the new contract deployment and `ZK_CONTRACT_ID` switch (#289).

## [Instawards W1 · outside SOW hours] Privacy-safe product analytics (PostHog) — #291
- **Server-side capture** (`lib/analytics/index.ts`) to PostHog's capture API: no browser script, so the CSP stays `connect-src 'self'` and page URLs, tokens and form fields cannot leak into events. No autocapture, no session replay.
- **Off by default**: `ENABLE_ANALYTICS=false`; also needs `POSTHOG_KEY` (`phc_…`) and `POSTHOG_HOST` (US or EU). Fire-and-forget with a 3 s timeout; never throws or delays a request.
- **Identity**: `distinct_id = user:<userId>` when a user acted (else `tenant:<tenantId>` for API-key calls and recipient claims), with `$groups.tenant` on every event. Properties pass an allowlist (`source`, `rail`, `role`, `method`) of short lowercase identifiers; `$ip` nulled, GeoIP off. No emails, names, addresses or amounts.
- **12 events** after success: signup, teammate invite, employee added, treasury deposit, payroll run created/approved/executed, payment created, receipt downloaded, disclosure link created, portal activated, claim completed. Catalogue and setup in `docs/analytics.md` (a test keeps it in sync).
- **Design change from the issue**: the issue proposed `posthog-js` behind an `/ingest` proxy with a URL sanitiser. Server-side capture meets the same goals with no new dependency, no client code and nothing page-derived to sanitise; the property allowlist replaces the URL sanitiser.

## [Instawards W1 · D2] Path-payment client: quote through the built-in exchange — #286
- **`lib/settlement/path-payment.ts`**: `quoteStrictSend({ sendAsset, sendAmount, destAsset })` and `quoteStrictReceive({ sendAsset, destAsset, destAmount })` call Horizon's `/paths/strict-send` and `/paths/strict-receive` and return the best path (most delivered / least spent), both amounts at 7 places, the intermediate hops and the implied rate (`destAmount / sendAmount`, rounded down). Read-only: nothing is signed or sent (sending is #290). `lib/fx.ts` demo rates are unchanged for now.
- **Errors**: `NoPathError` (422, names both assets and the amount) when the exchange has no path; `InvalidAssetError` / invalid amount (422) before any request; `HorizonQuoteError` (502) when Horizon answers with an error (its reason is included), sends an unreadable response, can't be reached or takes longer than 10 s.
- **`lib/settlement/assets.ts`**: parses `native` (or `XLM`) and `CODE:ISSUER` (code 1–12 alphanumerics, issuer a valid `G…` key), and renders Horizon's asset query parameters.
- **Env**: `SETTLEMENT_USDC_ISSUER` (validated as a `G…` key in `lib/env.ts`), defaulting to Circle's testnet USDC `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`, so no Railway change is needed. `settlementUsdc()` returns that asset.
- **Tests**: recorded testnet responses in `lib/settlement/__fixtures__/` (no network in CI): path found, best-path choice and hop decoding, no path, invalid asset, invalid amount, Horizon error, unreachable Horizon, unreadable response, zero-amount records.
- **Testnet check (22 Dec 2026)**: 100 XLM strict-send → 215.6040614 USDC (direct, rate 2.1560406); 10 USDC strict-receive ← 4.6381234 XLM (direct). Testnet order books do not track real prices.

## [Instawards W1 · D1] Refuse a repeated intent and add is_recorded — #287
- **Contract** (`zk/verifier/src/lib.rs`): after `require_auth`, `shielded_transfer` checks a persistent `VerifierKey::Recorded(sha256(xdr(intent_id)))` entry. If it exists the call fails with the typed `VerifierError::AlreadyRecorded` (contract error `#1`) and publishes nothing; otherwise it sets the entry, extends its TTL once to the network maximum and publishes the event as before.
- **Key choice**: the key is the SHA-256 of the XDR encoding of `intent_id` (soroban-sdk 22 has no `String` → `Bytes` conversion), so it is 32 bytes whatever the id's length. It covers every sender, as the SOW specifies; the accepted trade-off is that an account that learns an id before it is recorded could use it up. Callers never compute it: they use `is_recorded`.
- **`is_recorded(intent_id) -> bool`**: new read-only entrypoint, no authorization required.
- **App** (`lib/stellar/contract-errors.ts`, `lib/stellar/client.ts`): simulation runs the contract, so `buildAndSubmitPrivatePayment` maps `Error(Contract, #1)` from `prepareTransaction` to `IntentAlreadyRecordedError` (an `AppError` 409, `retryable = false`) and submits nothing. `createPayment` submits before it writes, so a refusal creates no payment row and no watcher job, and is not retried; the route releases the Idempotency-Key reservation as for any failure, and a retry of an already-created payment with the same key still returns the original payment.
- **Seed** (`prisma/seed.ts`, `lib/demo/replay.ts`): the contract refuses the fixed sample intent id on a second on-chain seed, so `SEED_ONCHAIN=true` now gives the sample payment a new `intent_seed_demo_usd_php_…` id per run and updates the same row. Offline seeds keep the fixed id.
- **Tests**: contract tests for the refused second call (typed error, no event), a different intent still recorded, `is_recorded` before/after, and the TTL extension; app tests for the error matcher and for `createPayment` not creating a row or retrying on a refusal.
- **Deploy order**: this changes the contract the app calls. Promote to `staging` only together with the testnet deployment and `ZK_CONTRACT_ID` switch (#289), same as #285.

## [Instawards W1 · D1] Contract tests in CI: unauthorized call, repeated intent, normal path — #288
- **CI** (`.github/workflows/ci.yml`): new `contracts` job. Installs a pinned Rust toolchain with the `wasm32v1-none` target, caches cargo, runs `cargo test` in `zk/verifier` (default and `--features pool`) and builds the release WASM, so a broken contract or build fails the PR.
- **Tests** (`zk/verifier/src/lib.rs`): the matrix now also covers a sender who authorized different arguments (refused) and a refused unauthorized call not using up the intent id; the no-authorization case also checks `is_recorded` stays false. Normal path, wrong signer, repeated intent and `is_recorded` before/after were added with #285 and #287.
- **Mutation check** (local): removing `require_auth` fails 5 tests; removing the recorded-intent check fails 2.
- **Setting to change by hand**: make "Contract tests & WASM build" a required check on `develop`, next to the existing ones.

## [Instawards W1 · D2] Path-payment client: send a real testnet path payment — #290
- **`lib/settlement/path-payment-send.ts`**: `sendPathPaymentStrictSend({ source?, sendAsset, sendAmount, destination, destAsset, destMin, path })` builds, signs (operator key by default) and submits one strict-send, and returns `{ txHash, ledger, sentAmount, receivedAmount }`. `receivedAmount` is read from the transaction result, not from the quote. Nothing in the app calls it yet.
- **Typed errors**: `NoPathError`, `UnderfundedError`, `UnderDestMinError` (422, nothing sent); `PathPaymentRejectedError` (502) keeps the network's code for any other refusal.
- **Underfunded is checked before submitting** (balance less open offers, reserve and fee). On testnet an XLM payment the source cannot cover gets `TRY_AGAIN_LATER` and Horizon answers 504, so the result code never arrives.
- **Never paid twice by accident**: a transaction is submitted once. After a timeout, lost connection or 5xx it is looked up by hash past its 60 s validity; if still unsettled, `PathPaymentOutcomeUnknownError` carries the hash, and callers must check it before paying again. This can take a bit over a minute, so call it from the worker rather than a request.
- **Testnet check (23 Dec 2026)**: `scripts/settlement/path-payment-smoke.mjs` sent 10 XLM and delivered 21.1793985 USDC to a new account, tx `f99fd088519df36efcecadda5697408d68f4a7d85244246dc8a9a8a2e1ef1a1f` (`docs/instawards/week-1-evidence.md`). The three refusals were also produced live.

## [Instawards W1 · D1] Build, deploy to testnet and publish the updated contract — #289
- **New testnet contract** `CDIKKMLDGIFZQ4ZIQ674FHYTQ2PW6IQDGAGFIFZZUWEXAYZTLZ7PI25H`, code hash `797ffbf046283bd9eeefc284162b93e9b555dea5772da7a86555da9223992d6f`, with sender authorization (#285) and the repeated-intent refusal and `is_recorded` (#287). Recorded in `zk/deploy.json`, which now keeps replaced contracts under `previous`.
- **`zk/scripts/verifier-deploy.mjs`**: builds, uploads and deploys, checks `is_recorded` answers, and rewrites the manifest. Refuses any network but testnet and changes no environment variable.
- **`zk/scripts/verifier-evidence.mjs`**: sends a normal payment, a repeated intent and an unauthorized call as real transactions and fails if any outcome differs. Results and links are in `docs/instawards/week-1-evidence.md`.
- **Checked against the new contract**: the app's `buildAndSubmitPrivatePayment` and event decoding, its 409 on a repeat, and `pnpm zk:demo` (valid proof accepted, tampered one rejected).
- **Deploy order**: until the switch below, the live app used the previous contract. Set `ZK_CONTRACT_ID` to the new id on `web` and `worker` **together with** promoting this code to `staging`: the old app cannot call the new contract, nor the new app the old one. Rolling back needs both the old id and the old app version.
- **Switched over on 23 Dec 2026**: `ZK_CONTRACT_ID` and this code went live together. First live payment through the new contract: tx `af69e8908892a024f6a2b45ca02258a894e412a4455e2eb68792652a0f5a67ca`, settled.

## [Fix] Wallet logos in the claim picker, and the Trexure logo when logged out
- **Wallet logos**: the CSP (`img-src 'self' data:`) blocked the wallet kit's third-party images. `GET /api/claim/wallet-icons/[id]` now serves them from our origin; the CSP is unchanged. The URL comes from a fixed list (`lib/wallet/wallet-icons.ts`), only PNGs up to 200 KB pass, and results are cached for a day. A new wallet in the kit needs a line in that list.
- **Trexure logo**: middleware redirected `/logo.png` to `/login` without a workspace session, so the logo and favicon were broken on login, claim and portal pages. It is now public.

## [Fix] API keys work on the public payments API
- **Problem**: middleware answered 401 to every `/api/*` request without a session cookie, so the API-key calls in `docs/api/quickstart.md` and `sdk/trexure.ts` never reached the code that checks the key. Route tests missed it because they call the handlers directly.
- **Fix** (`middleware.ts`): a request with a `Bearer` header now reaches the two routes whose handlers accept a key, `/api/payments` and `/api/payments/{id}/receipt`. The handler still checks the key, so an invalid or revoked one gets a 401. Every other route still needs a session.
- **Creating a payment** (`lib/zk`): `shield` read the workspace from the session, so it also refused API-key calls. `createPayment` now passes the workspace it was given, which is the authenticated one in both cases.
- **Checked** on a local production build with `sdk/trexure.ts` and real keys: list, receipt and create work; invalid and revoked keys get 401; another workspace's receipt is 404.

## [Security] Dependency updates: Next.js, Stellar SDK dependencies, wallet kit
- **Audit result**: `pnpm audit` goes from 10 critical / 92 high / 98 moderate / 13 low to 0 / 0 / 1 / 0 (`cron-parser`, inside BullMQ 5). Next.js 16.2.9 → 16.5.3, zod 4.4.3 → 4.6.7, axios → 1.23.0, sharp → 0.35.6, vitest 3 → 5.
- **Why now**: two Next.js denial-of-service advisories apply to any app with server actions, which the public login and signup pages use.
- **Overrides** (`pnpm.overrides`): `toml`, `effect`, `mysql2`, `es-toolkit`, `semver` 7 and the wallet kit's own `zod` are pinned to patched versions, because the packages that bring them in have not updated yet. Drop each one when its parent does. The HOT wallet SDK (NEAR and Solana code, about 130 packages) is removed from the wallet kit: our picker never loads that wallet, and it brought in `elliptic`, `uuid` 8 and `stream-json`. Offering HOT wallet later means removing that override.
- **HR packages** (`lib/hr/employees.ts`): a compensation package now takes at most 50 items; the list had no limit.
- **Visible change**: the wallet picker lists Freighter under its new name, **Varial**, and adds the wallets new in kit 2.8.0 (MetaMask, Scopuly, GHOSTSIG). The existing Freighter extension is detected through the same `@stellar/freighter-api`.
- **vitest 5**: files run one at a time (`maxWorkers: 1`), as before. Constructor mocks must be `function`s, not arrow functions.

## [Security] BullMQ 5 → 6
- Clears the last `pnpm audit` advisory (`cron-parser` 4, which BullMQ 5 needs). The audit now reports no known vulnerabilities.
- **SPP reconcile schedule** (`lib/queue/index.ts`): BullMQ 6 removed repeatable jobs, so the 5-minute pass is now a job scheduler. Startup deletes the schedule BullMQ 5 left in Redis; otherwise the pass would run twice every 5 minutes.
- **Hand-over tested on one Redis**: jobs queued by BullMQ 5 (immediate and delayed) run once under 6, retries with our custom backoff work, and going back to 5 still processes jobs queued by 6.

## [Fix] Shielded pool sync on testnet's current protocol
- **Crash**: `syncPoolLeaves` (`lib/pool/sync.ts`) used the SDK's `getLatestLedger()`, which also decodes the ledger header. SDK 15.1 cannot decode the header testnet now uses, so pool deposits, claims, batches and payroll on our own pool failed. It now takes the number from `getHealth()`. `zk/scripts/pool-demo.mjs` has the same change.
- **Incomplete history**: the RPC keeps deposit events for about 7 days. With older ones gone, the off-chain tree has the wrong root: claims fail, and a new deposit could not be withdrawn. The sync now compares the events with the contract's own deposit counter and answers 503 "Shielded pool unavailable" if any are missing.
- **Replaced pool**: `CCEQ6AY2…LKDH` had 10 deposits and none of their events were left, so it could not be used any more. The SPP rail is not affected.

## [Ops] Fresh shielded pool on testnet (23 Dec 2026)
- **New pool** `CBBCE2VKW3252CKATGTJJTV3OEUJ4CALXUO2ODY3LL6JUY5I2SRNETJX`: same code (wasm `e60b7cd3…`), empty, 16 slots. Recorded in `zk/pool-deploy.json`; the `POOL_CONTRACT_ID` default in `lib/env.ts`, `.env.example` and the README follow it.
- **Checked first on a throwaway pool**: a 10 XLM deposit, a claim to a new account and a refused second claim (`pnpm pool:demo`), so the new pool keeps all 16 slots.
- **Deploy order**: set `POOL_CONTRACT_ID` on `web` and `worker` together with promoting this code. Claim links issued for the old pool do not work on the new one.
- **Limits**: 16 payouts in total, and it becomes unavailable about 7 days after its first deposit, when the RPC drops that event. Keeping deposits in the database would remove the second limit.

## [Fix] Payments made at the same moment no longer get stuck
- **Problem**: every workspace's payments are signed by one platform account, and Stellar takes one waiting transaction per account. The others got `TRY_AGAIN_LATER`, which the code ignored: it polled for 30 s and then saved the payment as sent, with ledger 0. It stayed PENDING for good.
- **One at a time** (`lib/stellar/signer-lock.ts`): submissions take turns through a Redis lock per signing account, across `web` and `worker`. Each takes about 5 s. After 60 s of waiting the caller gets 503 "Network busy" and nothing is sent.
- **Only applied transactions count as sent** (`lib/stellar/submit.ts`): `TRY_AGAIN_LATER` sends the same signed transaction again (it can be applied at most once), a stale sequence number rebuilds it, and an expired transaction is a 503 "Not sent". Used by payments, pool deposits and pool claims. If a deposit's result cannot be confirmed, its note is still returned, because it is the only way to get the money back.
- **watch-onchain** now really retries up to `MAX_WATCH_ATTEMPTS`; the queue stopped at 5, so a payment without an event was never marked FAILED.
- **Checked on testnet**: five payments and one pool payment submitted at the same moment were all applied, in 8 to 32 s.
- **Not covered**: `lib/settlement/path-payment-send.ts` signs with the same account by default but nothing calls it yet; wrap it in `withSignerLock` when it is wired in. The SPP rail's own CLI submissions (off by default) are unchanged. Payments already stuck are not repaired.

## [Fix] Payroll tax tables are loaded on every deploy
- **Problem**: on the live app, previewing a payroll answered "No SSS rule set is on file for PH". The schedules were only loaded by the one-time demo seed, which had run there before payroll existed.
- **Fix**: `scripts/release.sh` now runs `pnpm db:seed:statutory` (`prisma/seed-statutory.ts`) after the migrations. It loads only the four PH schedules and can be repeated safely. A new schedule added to `ph-rule-sets.ts` now reaches every environment with its deploy.

## [Fix] Unconfirmed transactions are kept and picked up again

- **Payments**: when the network could not say whether a payment's transaction was applied, the payment was dropped and its `Idempotency-Key` released, so a retry could record a second one. It is now saved as `PENDING` with the transaction hash, and `watch-onchain` confirms it or marks it `FAILED`.
- **Claims** (`lib/receiver/claim.ts`): a pool withdraw with an unknown outcome leaves its hash on a `PENDING` on-chain leg. The next claim attempt looks it up. If it was applied, that payout is finished (never a second one, and never by the other method); if not, it withdraws again. Simultaneous attempts start one bank payout.
- **Signer lock** (`lib/stellar/signer-lock.ts`): renewed while the work runs, so a slow submission cannot lose it. Path payments now take it too.
- **Seed**: exits when done. With `SEED_ONCHAIN=true` the lock's Redis connection kept it, and the deploy running it, alive.

## [Fix] Unconfirmed wallet claims settle without a retry

- **Problem**: a wallet claim the network was slow to confirm was only finished when the recipient claimed again. Someone who already has the money has no reason to, so the payment stayed unsettled.
- **Fix** (`lib/receiver/claim-reconcile.ts`): the worker's new `claim-reconcile` job looks at these claims every 5 minutes for 7 days. If Horizon says the withdraw was applied, the claim is settled as a retry would have done it: on-chain leg, spent nullifier (read from the transaction), receipt and notification. If it failed, is unknown or cannot be looked up, nothing changes and the recipient can still claim.
- **Races**: the job only writes if the claim is still the one it looked up, so it never overrides a recipient who is retrying.
- **Not covered**: unconfirmed bank claims. Their payout still has to be made and the bank details are not stored, so they need the retry.

## [Fix] Nine fixes from the Week 1 alpha test

- **Privacy wording**: the payment page, website and README said the public ledger hides the amount. It does not: the amount and asset are plain arguments of `shielded_transfer`. The page now shows the amount as public and lists only the company and recipient as hidden.
- **Sign-up**: an error keeps the workspace name and username. The password is never sent back.
- **Receipt on the payment page**: the Export PDF button that did nothing is gone. The working Proof of payment (PDF) button now appears as soon as the payment settles, without a refresh.
- **PDFs** (`lib/reports/pdf.ts`, `lib/pdf/receipt.ts`): rows grow with their text, so long hashes no longer print over the next line.
- **Times** (`components/ui/Timestamp.tsx`): the dashboard, payments, batches and advances show the reader's own time, as Activity already did, instead of the server's time without a label.
- **Bank claim result**: one status, and it says the bank payout is simulated.
- **Smaller**: wider amount field when onboarding an employee, Batch payments is highlighted on the new-batch page, and the Activity filter text no longer runs under its arrow.

## [Instawards W2 · D2] Slippage policy: minimum received for a settlement quote — #320
- **`lib/settlement/slippage.ts`** (pure, integer stroops): `minReceived(amount, bps)` is the least that may arrive, rounded **up** to the stroop so rounding never loosens the limit; `slippageOf(expected, received)` is `(expected − received) / expected` at 7 places, negative when more arrived than expected, rounded so a loss is never understated.
- **Env**: `SETTLEMENT_MAX_SLIPPAGE_BPS`, a whole number from 1 to 500, default 100 (1%), so a 100 USDC payment never settles below 99 USDC. Anything else stops the app at start with a message naming the variable. The default means no Railway change is needed.
- **Limitation**: the limit is relative to the exchange's own quote. It bounds what changes between quoting and sending, not whether the quote was fair; there is no check against an outside reference price.
- The smoke script uses the module instead of its own arithmetic. The payment flow does not call it yet (#321).
- **Testnet check (28 Dec 2026)**: 10 XLM → 16.1063839 USDC, minimum 15.9453201, slippage 0, tx `19ade490516457d9a07825cd92f0151aa61c70f89afa3373ebbd40346df62712`.

## [Instawards W2 · D2] USDC payments settle with a real path payment — #321
- **What moves**: with `ENABLE_USDC_SETTLEMENT=true`, `createPayment` for a USDC payment swaps the operator's XLM through Stellar's built-in exchange and delivers the USDC to `SETTLEMENT_ACCOUNT`, a platform-owned testnet account standing in for the payout provider. XLM payments, and every payment with the flag off (the default), behave as before.
- **`lib/settlement/settle.ts`**: trustline check → `quoteStrictReceive` for the payment's amount → `minReceived` (#320) → one `sendPathPaymentStrictSend`. It runs after the proof is made and **before** the commitment is recorded, so a refusal leaves no payment, no contract call and no job.
- **`lib/settlement/trustline.ts`**: `assertCanReceive(account, asset, amount)` has a typed 422 for each case: account missing, no trustline, trustline not authorized, limit too low (open offers counted). USDC from another issuer does not count. If Horizon cannot be read it is a 502, not "no trustline".
- **`PaymentSettlement`** (migration `add_payment_settlement`, only adds): status, assets, amount sent, expected, minimum and received, limit, path, tx hash, ledger. One per payment, scoped to the workspace through the payment.
- **Reconcile**: a payment with a settlement does not reach `SETTLED` until that settlement is `CONFIRMED`.
- **Validation** (API and form): the source asset is `USDC` or `XLM`, and an amount has at most 7 decimal places. Before, the API took any text and any number of decimals.
- **`scripts/settlement/setup-settlement-account.mjs`**: creates and funds the account, adds the trustline and prints the address. Safe to run again. The secret goes to `~/.trexure/settlement-account.testnet.secret`, readable only by that user, and the app never needs it.
- **Switching it on** (after #322): run the setup script, set `SETTLEMENT_ACCOUNT` to the printed address and `ENABLE_USDC_SETTLEMENT=true` on `web` and `worker`, and keep XLM in the operator account. The app refuses to start with the flag on and no account.
- **Failures after the swap** are handled since #322; do not switch it on with an older version.
- **Creating a USDC payment takes about 10 seconds** with the flag on (swap, then record).
- **Testnet check (28 Dec 2026)**, local app and worker: 10 USDC, swap `ba9d1744ab4cc7472ef24fbfdf7d6bdcee87551565de8c7707ae2c9c96783459`, record `d034d133365227ffcc5a801032ebca595e4ed65f6b3b90bc13d95f59e1c77955`, `SETTLED`. The PHP payout is simulated.

## [Instawards W2 · D2] A refused swap leaves nothing; a completed one is never paid twice — #322
- **Refused** (below the minimum, no path, insufficient balance): no payment, leg or settlement row, no contract call, and the `Idempotency-Key` works again. The message is plain, for example "The exchange would deliver less than 99.00 USDC, so nothing was sent."
- **Swap done, record call failed**: the payment and its settlement are saved and the request answers as created. `watch-onchain` records the commitment (`lib/settlement/finish.ts`). The contract takes an intent once, so repeating is safe; `AlreadyRecorded` counts as done only when the event has our sender and our commitment. Otherwise the payment is `FAILED` with an error in the log, and the settlement stays `CONFIRMED` because the money did move.
- **Swap outcome unclear**: saved with a `PENDING` settlement and its hash, and not recorded yet. The worker looks the hash up (`lookupPathPayment`): applied → record it; refused, or not found once the network is past its validity → `FAILED`; Horizon unavailable → try again.
- **No giving up**: a payment that moved USDC is never failed for want of an event. The new `settlement-reconcile` job queues unconfirmed ones again every 5 minutes, from 15 minutes to 7 days after creation. The event search starts at the swap's ledger and reads every page, so a long outage does not hide an event.
- **Crash-safe**: the payment is saved, with the swap's hash, after the swap is signed and before it is sent. If it cannot be saved, nothing is sent. If the process dies at any later point, the worker looks the hash up and finishes the payment or marks it `FAILED`. A refusal removes the saved payment again, so one can show as pending for a few seconds first.
- **Idempotency-Key**: for these payments the reservation lasts 24 hours instead of 5 minutes, so a retry after a crash gets a 409, not a second swap. The New Payment form now sends a key, one per page load, so submitting the same form again never pays twice. The same key with different details gets a 422 instead of the first payment.
- **Limitation**: reloading the page gives a new key. After a crash the payment is in the list as pending; the form's messages say to check there first.
- **`scripts/settlement/refused-swap.mjs`**: makes a real refused swap on testnet and checks that the settlement balance did not change. Evidence: `docs/instawards/week-2-evidence.md`.
- **`ENABLE_USDC_SETTLEMENT`** may now be switched on; the steps are in the #321 entry. It is still off by default.

## [Instawards W2 · D4] Client library packaged for npm as `@trexure/sdk` — #323
- **`sdk/package.json`**: version 0.1.0, MIT, ES module with type definitions, Node 18+, no dependencies. Only the build output, README and licence are packed. `sdk/` stays outside the pnpm workspace, so the lockfile and the Railway builds do not change.
- **Public text**: the README is written for npm (install, a receipt in under ten lines, retries, errors, keys never in a browser, testnet only) with full links to the public repo. Internal issue numbers and wording are gone from everything that ships. The client's methods are unchanged.
- **`pnpm sdk:check`** (`scripts/sdk-pack-check.mjs`): builds, packs, checks the packed files, installs the tarball in an empty project, compiles the README's examples and runs one against a local mock server. Passes on Node 18, 22 and 24.
- **Published on 29 Dec 2026** as [`@trexure/sdk` 0.1.0](https://www.npmjs.com/package/@trexure/sdk). Later versions are published by hand, with 2FA, by an owner of the `trexure` npm organisation; steps in `docs/sdk-release.md`. Evidence: `docs/instawards/week-2-evidence.md`.

## [Security] Roles are enforced on payments, the pool, keys and settings — #336
- **Problem**: many handlers only checked that someone was signed in. A Viewer could create payments, pool payouts and API keys, change the payout provider and webhooks, and replace the view key, after which earlier payments cannot be decrypted.
- **Admin and Finance**: create a payment, pool deposit / withdraw / batch / demo, mock payout, retry reconcile, reset the sample payment.
- **Admin only** (`SETTINGS_ROLES`): view key, payout provider, webhook secret, API keys, webhook endpoints.
- **Employee list and details** through the API need Admin or HR, like the page. Advances, conversions, advance eligibility and convertible items need Admin, Finance or HR.
- **Every role** can still read payments: decrypt, verify the proof, receipts and proof of payment.
- **Mock payout**: only for a payment of the caller's own workspace. Intent ids are public on-chain, so before this a user could settle another workspace's payment.
- **Sample reset**: only resets the sample payment. Before this it accepted any payment of the workspace and deleted its receipt.
- **API keys** work as before: a key belongs to the workspace and has no role.
- **Screens**: controls a role cannot use are hidden, and their pages answer "not found", like Reports.
- **Guard test** (`test/api/role-checks.test.ts`): tries every role on every guarded action, and fails when any handler, reads included, has no role check and is not a listed exception.

## [Analytics] Opt-in, masked session replay, with a privacy page — #327
- **Off by default**: `ENABLE_SESSION_REPLAY` (and `POSTHOG_KEY`). With the flag off, nothing is loaded or shown.
- **Consent banner** in the signed-in workspace. No PostHog code or request before Accept or after Decline. The choice is per user and can be changed on `/privacy`.
- **Masked in the browser**: text, inputs and every element attribute except class names and style sheets, which come from our code and show the layout. Figures, inputs and attributes get a mask of one fixed length, so the size of an amount does not show. No console, network, canvas or autocapture. Addresses are templates (`/payments/[id]`).
- **Allowlist of pages** (`lib/replay/pages.ts`). The payroll and disclosure reports are left out too: one is payroll, the other creates proof links.
- **Relay** (`/api/replay`): needs a session and an accepted choice, limits size and rate, forwards only the recording body and answers PostHog's remote config with a fixed one. The CSP is unchanged.
- **`/privacy`**: public page in plain words: who runs Trexure, what is recorded and why, where it is stored and for how long, and people's rights. Linked from the sidebar, sign-up, invites, claim pages and the employee portal. A lawyer still has to confirm it.
- **Objecting**: `ANALYTICS_EXCLUDED_IDS` stops the server-side events for a user or a workspace.
- **`pnpm test:replay`** (`test/e2e/session-replay.mjs`): records a real browser session on seeded data, decodes it and looks for every word that was readable on the pages.
- **New dependency**: `posthog-js` 1.467.8, pinned exactly because the masking is checked against this version. It is a separate chunk, loaded only after Accept.
- Details and how to switch it on: `docs/analytics.md`.

## [Instawards W2 · D1] A payment is confirmed only by its own commitment — #325
- **Problem**: the watcher took the operator's first event for an intent and overwrote the stored `proofHash` with the event's value, so a mismatch was hidden. The chain webhook ignored a different hash, filled in a missing one and accepted any contract.
- **`lib/reconcile/commitment.ts`**: one check for both. The event's commitment must equal the stored one, and its contract, when the event names it, must be the one the payment was recorded on. An event never changes `proofHash`.
- **Watcher**: looks for the operator's event with the right commitment. If the operator's events all differ, the payment is `FAILED` at once, because the contract takes an intent only once. No confirmed leg, no reconcile job. Events from other senders are still ignored, and no event still means trying again.
- **Webhook**: a mismatch is answered with 200 and marked processed, and changes nothing else. The watcher decides about the payment.
- **Audit**: `payment.commitment_mismatch` with both hashes, the transaction and the reason. Activity shows it as "On-chain record does not match the payment" (`lib/audit/labels.ts`).
- **No stored commitment**: such a payment cannot be verified, so it is not confirmed. Every payment the app creates has one.
- **Not covered**: a payment that moved USDC and then fails this check keeps its `CONFIRMED` settlement. Getting that money back needs a person; the audit entry is the flag.

## [Instawards W2 · D2] The receipt shows the real settlement: hash, rate and slippage — #324
- **`settlement` block** (`lib/reconcile/receipt.ts`): optional, built only from the saved `PaymentSettlement` once it is confirmed: transaction hash, ledger, explorer link, amounts sent, expected, minimum and received, rate and slippage. The demo PHP rate has no influence on it. All earlier fields are still there, and `onchain` is still the commitment record.
- **Receipt panel and PDF**: a "Settlement on Stellar" section with a clickable hash. On these receipts the other transaction is labelled "Commitment record" and the old slippage "Payout slippage".
- **Source amount** carries the payment's asset (`USDC`), not the corridor's currency (`USD`). It moved on Stellar only when the receipt has a `settlement` block. The corridor is unchanged. Reports read the label from the receipt, so a period with receipts from before and after this change lists USD and USDC separately, each with a correct total.
- **Anchor fee**: "Not charged (demo)" unless the workspace has `anchorFeeFlat` in its anchor settings. Before, every receipt listed PHP 50.00 that was in no total. The FX report counts it as 0. Stored receipts keep their old text.
- **Labels**: with the Mock Anchor, the panel and PDF say that the payout is simulated and the rate is a demo rate. The network fee is marked as an estimate. These labels also appear on older receipts, because they were always true.
- **Public ledger view** says that a USDC settlement and its amounts are public too.
- **PDF layout**: a section stays together on a page, and the footer no longer lands on an empty extra page.
- **Phone width**: the intent id on the payment page wraps at 320 px.
- **API document**: `Settlement` schema in `docs/api/openapi.yaml`.
- **Testnet check**: `docs/instawards/week-2-evidence.md`.

## [Analytics] One consent choice for events and session replay — #343
- **Before**: only session replay asked for consent. The server-side events were sent for everyone.
- **One banner** in the signed-in workspace, "Help us improve Trexure", shown when `ENABLE_ANALYTICS` or `ENABLE_SESSION_REPLAY` is on. The choice (cookie `trexure_analytics_consent`, per user) covers both and can be changed on `/privacy`.
- **On the server**: `track()` takes the request, reads the choice from it and sends nothing before a yes, after a no, or with another user's yes.
- **Events removed**: `signup_completed`, `portal_activated`, `claim_completed` and payments made with an API key, because nobody can have accepted at that point. The properties `source`, `method` and `role` went with them.
- **`/privacy`**: everything is optional and based on consent, with a Cookies section: the site sets only cookies it needs. Sign-up, invites, claims and the employee portal have a plain link to it.
- **Removed**: `ANALYTICS_EXCLUDED_IDS`, because declining does the same.
- **Not covered**: events sent before this change stay in PostHog until they are deleted there or expire.

## [Security] Dependency updates and an audit in CI — #346
- **npm**: `minimatch` 11.0.22 → 11.0.31 through an override (it comes in with the lint setup). `pnpm audit` reports no known vulnerabilities.
- **Rust** (`zk/verifier`): `serde_json` 1.0.157 and `curve25519-dalek` 4.1.4. The compiled contract is unchanged: `stellar contract build` still gives `797ffbf0…`, the deployed code hash.
- **CI**: `quality` runs `pnpm audit --audit-level=high` and `contracts` runs `cargo audit`. An advisory we accept needs a reason in `zk/verifier/.cargo/audit.toml`.
- **Not fixed**: `stellar-xdr` 22 (GHSA-x57h-xx53-v53w, moderate) and `soroban-env-host` 22 (GHSA-pm4j-7r4q-ccg8, low), and `crypto-bigint` 0.5 (RUSTSEC-2026-0387). None of them is compiled into the contract; its tests use them, and the `soroban-sdk` macros use `stellar-xdr` at build time. The first two need a newer `soroban-sdk`, which changes the code hash, so the contract would have to be deployed again.
- Removed `shot.mjs`, a leftover screenshot script.

## [Ops] Fresh shielded pool on testnet (deployed 29 Dec 2026) — #347
- **New pool** `CA2YL3NG5PAAE5HEQZOR4O32FT63X5LC6MRX3EPVEPPCOZBMCDJ2XEXR`: same code (wasm `e60b7cd3…`), 16 slots. Recorded in `zk/pool-deploy.json`; the `POOL_CONTRACT_ID` default in `lib/env.ts`, `.env.example` and the README follow it.
- **Why now**: the 23 Dec pool had its first deposit on 23 Dec at 12:29 UTC. The RPC drops that event around 30 Dec 12:30 UTC, and the pool then stops accepting payouts and claims.
- **Checked on 30 Dec**: code hash, verifying key, token and depth are the same as in the 23 Dec pool, where a payout, a claim and a refused second claim ran the same day. All 5 deposits in the old pool have been claimed.
- **Switching**: set `POOL_CONTRACT_ID` on `web` and `worker` before promoting this code. The variable also works with the previous version, but this version with the old address answers 503, because the deposit scan starts at the new pool's deploy ledger. Claim links issued for the old pool do not work on the new one.
- **Limits**: 16 payouts in total. The first deposit was on 30 Dec at 06:19 UTC, so the pool has to be replaced before about 6 Jan 06:19 UTC.

## [Fix] Pool deposit scan starts in the right place for any pool — #349
- **Problem**: `syncPoolLeaves` (`lib/pool/sync.ts`) started at the `deployLedger` in `zk/pool-deploy.json`, even when `POOL_CONTRACT_ID` pointed at another pool. After recording a new pool, a deployment still on the old one missed its earlier deposits and answered 503.
- **Fix**: that ledger is only used for the recorded pool. Any other pool is scanned from the start of the RPC's history (about 7 days).
- **Effect**: at the next redeploy, `POOL_CONTRACT_ID` and the code can be switched in either order. This replaces the order given in the entry above.

## [Docs] Homepage, documentation and user testing for the last two weeks
- **Homepage** (`homepage/index.html`): a "New in December 2026" section on USDC settlement, receipts, the payment contract, the commitment check, the npm library, and roles and analytics consent. It says that all of this runs on testnet and that the bank payout is simulated.
- **Documentation page** (`homepage/docs.html`): client library, how a USDC payment settles, the receipt's `settlement` block, sender authorization and repeated intents. It no longer says that the source is private and that the SDK is not on npm.
- **README and `docs/`**: brought in line with the current contract, settlement, roles, environment variables and pool limits. `docs/payment-rails.md` said that the ledger reveals only a commitment; the amount and asset are public too.
- **`user-testing/`**: the guides, the Week 1 answers without personal details, and what changed because of them. Names, recordings and screenshots stay out, because this repository is mirrored publicly.

## [Fix] Sign-up says how long to wait, and a taken username does not count
- **Problem**: after 5 attempts in an hour from one IP address, sign-up said only "Try again later". Each "username is already taken" answer used up one of the 5, so picking a common username could lock a new person out. A Week 2 tester was locked out.
- **Message**: the form and `POST /api/auth/signup` give the remaining wait, for example "Try again in 42 minutes".
- **Limits** (`checkSignupLimit`, `lib/auth/signup.ts`): still 5 per hour per IP address, but a taken username gives its attempt back. A second limit of 20 attempts per hour counts everything, so the form cannot be used to look up usernames without end. When both limits block, the message gives the longer wait.
- **Taken usernames** are looked up first, before the password hash and the sample on-chain payment.

## [Fix] Payroll includes employees added after the period they started in — #353
- **Problem**: the onboarding form saved the start date, but the first compensation package started on the day the employee was added. A payroll run only includes packages in force by the end of its period, so a December run left out employees added in January and showed 0 employees and ₱0.00. A Week 2 tester found it.
- **Fix** (`onboardEmployee`, `lib/hr/employees.ts`): without its own date, the first package starts on the employee's start date. Later package changes still start on the day they are made.
- **Screens**: the Payroll list says "No one eligible" instead of 0, and an empty run explains which date to check.
- **Not covered**: employees added before this change keep their package date. Payroll does not prorate, so someone who started in the middle of a period is paid the full month, as before.

## [Docs] Which IP address PostHog can record
- **Correction**: `docs/analytics.md` and `user-testing/analytics/README.md` could be read as if PostHog had received users' IP addresses, or no address at all. The raw export of 17 to 31 December has an address on every event. For the 23 live events it is our hosting provider's, because the server sends them; `$ip: null` does not stop PostHog from recording the sender.
- **No change in the app**: users' IP addresses are not sent, as `/privacy` says.

## [Security] ws updated to 8.23.4
- **Problem**: four new high advisories for `ws` 8 (denial of service: GHSA-rx28-c24h-x234, GHSA-w7p6-25gg-jppr, GHSA-8862-65x6-997w, GHSA-25qv-j4h4-x525) made the dependency audit in CI fail.
- **Fix**: a pnpm override, `ws@8` → `^8.23.4`. It comes in through the wallet connection packages (`viem`, and Trezor and Solana packages). `ws` 7, used by WalletConnect, is already at 7.5.16, the patched release of that line, and stays as it is.

## [Docs] GitBook milestone reports and Week 2 user testing
- **`docs/gitbook/`**: a readable path through the Instawards sprint for the Chapter Lead: status, SOW summary, weekly reports, one page per deliverable, user testing and a short verification path. `gitbook-docs.yaml` maps it to a GitBook site. Update the status table and add a weekly page at the end of each week.
- **Evidence**: the Week 2 record lists all eight live USDC payments.
- **`user-testing/week-2/`**: answers, actions and events, with IDs instead of names. Recordings and the original files are linked, with the testers' permission, and stay out of the repository.
