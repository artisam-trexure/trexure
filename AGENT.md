# AGENT.md — Trexure Engineering Guide

Instructions for anyone, human or coding agent, building and maintaining **Trexure**, the private treasury
app for Stellar payments.

Read alongside `SPEC.md` (what to build), `auto-dev.md` (how issues are picked up and turned into PRs),
`docs/migrations.md` (schema changes) and `docs/features.md` (what already exists). **This file wins on
questions of stack, structure and security.** Section numbers are stable: other docs cite them
(`AGENT §4`, `§6`, `§8`, `§10`).

---

## 0. Prime directives

1. **Trexure moves money and holds the keys that reveal it.** A bug is not a broken page: it is a payment
   sent twice, a payroll leaked to the wrong tenant, or a view key disclosed. Treat payment creation,
   reconciliation, claims, view keys and tenant scoping as safety-critical code.
2. **Never invent API surface.** If `SPEC.md` or an issue does not define an endpoint, field or status
   value, add it to the spec or issue first, then implement.
3. **Secrets are never logged, never returned twice, never stored in plaintext.** Passwords, session
   tokens, API keys, view keys, claim notes, Stellar secret seeds, webhook secrets.
4. **Tenant isolation is not optional.** Every tenant-scoped read and write goes through `forTenant()`
   (§4). A query that forgets the tenant is a data breach.
5. **Testnet only.** Nothing is deployed to, or signs for, Stellar mainnet.
6. **No mock data in production paths.** Mocks live behind explicit flags (`ENABLE_MOCK_ANCHOR`, the mock
   email provider) and say so in the UI. No hardcoded arrays standing in for a query.
7. **If a requirement is ambiguous, choose the safer interpretation and record the assumption** in the PR
   description (or ask on the issue with `needs-clarification`, per `auto-dev.md`).

---

## 1. Stack

Versions are the ranges in `package.json`; the lockfile is the source of truth. CI installs with
`--frozen-lockfile`. Never upgrade a major version mid-feature.

| Layer | Choice | Notes |
|---|---|---|
| Runtime | Node.js 22+ | `.nvmrc` = 22, `engines.node >= 22`, CI uses 22 |
| Package manager | pnpm 10 | `packageManager` field; `pnpm.overrides` pins security patches (see `docs/ci/notes.md`) |
| Framework | Next.js 16, App Router | Server Components by default; `typedRoutes` |
| UI | React 19, Tailwind CSS 4 | CSS-first config; no `tailwind.config.js` |
| Language | TypeScript 5, `strict` | No `any` in new code without a comment saying why |
| ORM | Prisma 7 | `prisma-client` generator → `lib/generated/prisma`; `@prisma/adapter-pg`; URLs in `prisma.config.ts` |
| Database | PostgreSQL | Money as `Decimal(38, 8)` |
| Queue / cache | Redis + BullMQ 5 (ioredis) | Jobs run in the separate `worker` service, never in the web process |
| Validation | Zod 4 | At every boundary: env, request bodies, query strings, webhook payloads |
| Auth | Own sessions + argon2id | `lib/auth/*`; tenant API keys (hashed) for programmatic access |
| Logging | pino | Redaction list in `lib/log.ts` |
| Stellar | `@stellar/stellar-sdk` 15, Soroban | Testnet RPC + Horizon |
| Contracts | Rust + `soroban-sdk`, target `wasm32v1-none` | `zk/verifier`; built with the Stellar CLI (`stellar contract build`) |
| ZK | circom + snarkjs (Groth16) | Circuits and scripts in `zk/`; see `docs/zk.md` |
| Testing | Vitest 3 (+ jsdom for `.tsx`), Playwright (responsive check) | §8 |
| Lint | ESLint 9 flat config | `pnpm lint` |

Local toolchain for contract work: `rustup` with the `wasm32v1-none` target and the Stellar CLI
(`brew install stellar-cli`).

---

## 2. Repository layout

```
app/                 Next.js App Router
  (auth)/            login, signup
  (app)/             authenticated company workspace (payments, payroll, pool, reports, …)
  (employee)/        employee portal
  (receiver)/        recipient claim pages
  admin/             platform admin console
  verify/            public disclosure-link verification
  api/               route handlers (payments, payroll, pool, hr, reports, webhooks, health, …)
components/          shared React components
lib/                 server-side domain code (all `import "server-only"` where it touches secrets/DB)
  auth/  crypto/  db.ts  env.ts  log.ts  http/  idempotency.ts
  payments/  payroll/  hr/  pool/  spp/  reconcile/  reports/  receiver/  stellar/  zk/  …
worker/              BullMQ worker entrypoint + jobs (watch-onchain, reconcile, spp-*)
prisma/              schema.prisma, migrations/, seed.ts
zk/                  Soroban contracts (zk/verifier), circuits, deploy manifests, scripts
sdk/                 @trexure/sdk: TypeScript client for the public payments API (npm; docs/sdk-release.md)
homepage/            static marketing site (trexure-landing service)
docs/                feature log, runbooks, deploy, CI notes, SPP integration
test/, tests/        integration suites (tenant isolation, demo flows, crypto)
scripts/             one-off and QA scripts
```

Unit tests sit next to the code (`foo.ts` + `foo.test.ts`).

---

## 3. Code and API conventions

- **Route handlers** (`app/api/**/route.ts`): `export const dynamic = "force-dynamic"` for anything
  authenticated or tenant-scoped. Parse input with a Zod schema from `lib/validation/*`. Resolve the caller
  (session via `requireSession()` / `getSessionUser()`, or API key via `resolveApiKey()` /
  `requireApiKey()`), check roles with `requireRole()`, then call a service in `lib/`. Keep business logic
  out of route files.
- **Errors**: throw `AppError(status, title, detail)` from `lib/http/problem.ts`; responses are RFC 7807
  `application/problem+json` (`problem()`, `problemFromError()`). Never put stack traces, SQL or secrets in
  `detail`.
- **Writes are idempotent** where a client may retry: honour the `idempotency-key` header with
  `lib/idempotency.ts` (reserve → do → cache, release on failure). Reusing a key with a different body is
  a 409.
- **Rate limits**: `enforceRateLimit()` on login, signup and every API-key route (writes stricter than
  reads).
- **Money** is a string or `Prisma.Decimal` end to end. Never a JS `number`. Round explicitly
  (`ROUND_DOWN` for payouts) and state the precision (7 dp for Stellar amounts).
- **Feature flags** live in `lib/env.ts` (`ENABLE_*`), default off for anything that moves value, and are
  read only through `env`.
- **Environment**: every variable is declared and validated in `lib/env.ts` and documented in
  `.env.example`. Never read `process.env` directly elsewhere.
- **No new dependency** without a reason in the PR. Prefer what is already in `package.json`.

---

## 4. Database

Rules in full: `docs/migrations.md`. The essentials:

- Schema changes go through `pnpm db:migrate` (dev) and `prisma migrate deploy` (release). Migrations are
  append-only; never edit one that has been applied anywhere.
- Money: `Decimal @db.Decimal(38, 8)`. Enum values one per line.
- **Tenant scoping**: use `forTenant(tenantId)` from `lib/db.ts` for every tenant-owned model. A new model
  with its own `tenantId` goes in `DIRECT_TENANT_MODELS`; one scoped through a parent relation goes in
  `RELATION_TENANT_MODELS`. Registration is opt-in: an unregistered model silently returns every tenant's
  rows. Use the bare `prisma` client only for platform-level data (users, sessions, shared reference
  tables), or in a job or flow with no tenant context that is keyed by an id it already trusts (worker
  jobs such as `worker/jobs/watch-onchain.ts`, the recipient claim flow in `lib/receiver/claim.ts`).
  Say why in a comment either way.
- Encrypted material is stored as `Bytes` (ciphertext + per-record nonce), never as plaintext.
- `prisma/seed.ts` stays idempotent (deterministic ids + upserts).
- **Deploy order**: only the `web` service runs migrations (its pre-deploy `pnpm release`). The `worker`
  must never run code that expects columns the database does not have yet: `web` and `worker` deploy from
  the same branch, and a migration ships before or with the code that uses it (§10).

---

## 5. Auth, roles and tenancy

- Passwords: argon2id (`lib/auth/password.ts`); compare against a dummy hash for unknown users so timing
  does not reveal which emails exist. Login errors are generic.
- Sessions: server-side, httpOnly `__Host-` cookies; `requireSession()` in every authenticated route.
- CSRF: session-authenticated writes call `assertCsrf(req)` (double-submit token + same-origin check).
  API-key requests skip CSRF because browsers do not send bearer tokens ambiently.
- API keys: shown once at creation, stored only as a hash (`hashApiKey`), scoped to one tenant.
- Roles: `ADMIN`, `FINANCE`, `HR`, `VIEWER` (`lib/auth/roles.ts`). Money-moving actions need
  `FINANCE_ROLES`; payroll runs use maker-checker approval (the creator cannot approve).
- Platform admin routes use `requirePlatformAdmin()`.

---

## 6. Security and secrets

- **Secrets come only from the environment**, validated in `lib/env.ts`. `.env` is gitignored and never
  committed; `.env.example` holds names and safe placeholders only. Never commit a Stellar secret seed
  (`S…`), private key, API key or `.pem`.
- **Encryption at rest**: AES-256-GCM via `lib/crypto/aes.ts` (master key from env, or a 32-byte tenant
  key). Don't hand-roll a second format.
- **View keys** never leave the server: not in responses, logs, errors or client bundles. Decryption
  happens server-side and is audit-logged.
- **Logging**: use `logger` from `lib/log.ts`; extend its `redact` paths when you add a new secret-bearing
  field. Never log request bodies of auth, claim or key endpoints.
- **Webhooks**: verify the HMAC signature before parsing, reject stale timestamps, and make handlers
  idempotent.
- **Security headers / CSP** are set in `middleware.ts` (nonce-based `script-src`, `connect-src 'self'`,
  `frame-ancestors 'none'`, HSTS). Third-party scripts or endpoints (e.g. analytics) go through a
  same-origin proxy rather than widening the CSP; any CSP change needs a test in `middleware.test.ts`.
- **Least privilege**: the `worker` should use its own scoped database role; deploy keys and the Stellar
  operator key stay on as few machines as possible.
- **Client bundles**: only `NEXT_PUBLIC_*` values reach the browser; never put a secret in one.
- **Supply chain**: run `pnpm audit --audit-level high` (part of `pnpm ci`) before opening a PR; it is
  not a job in `.github/workflows/ci.yml` yet, so nothing enforces it automatically. Don't approve package build scripts you
  haven't checked (`pnpm approve-builds`).

---

## 7. Stellar, contracts and ZK

- **Network**: testnet only (`STELLAR_RPC_URL`, Horizon testnet). Friendbot funds test accounts.
- **Contracts** (`zk/verifier`): Rust + `soroban-sdk`. Build with `stellar contract build`; test with
  `cargo test` (add `--features pool` for the shielded pool). Every entrypoint that acts on behalf of an
  account calls `require_auth()` on that address. State changes and their refusals are covered by tests
  before the change is made.
- **Deploy manifests**: `zk/deploy.json` and `zk/pool-deploy.json` record contract ID, WASM hash, deploy
  tx and entrypoints. Update them with every redeploy, and keep the previous contract ID so a switch is a
  reversible config change (`ZK_CONTRACT_ID`).
- **Signing**: the server signs with `STELLAR_SOURCE_SECRET` (`lib/stellar/client.ts`); per-tenant
  identities exist for the SPP rail (`lib/spp/identity.ts`). Never expose a secret seed to the client.
- **Events**: the on-chain watcher (`worker/jobs/watch-onchain.ts`) matches events by topic. Changing an
  event's topics or data shape is a breaking change for the worker: support both shapes or deploy contract,
  web and worker together.
- **Evidence**: when a change is verified on testnet, record contract IDs and tx hashes (with
  stellar.expert links) in the PR and in the relevant docs.

---

## 8. Testing

`pnpm test` (Vitest) needs Postgres and Redis (`docker compose up -d`); the suite runs single-fork
because integration tests share one database. CI (`quality` and `build` jobs) runs typecheck, lint,
tests, build and the responsive check on every PR, and the `contracts` job runs the `zk/verifier` tests and WASM build; the dependency audit runs only in the local `pnpm ci`
script (§6).

Minimum coverage that must stay green (mapped in `docs/ci/notes.md`):

- **Auth**: login success/failure, throttling, session lifecycle.
- **Tenant isolation**: tenant A cannot read or write tenant B.
- **Webhooks**: valid signature accepted, invalid rejected, duplicate idempotent.
- **Reconciliation**: fiat-first and chain-first both reach `SETTLED`; double reconcile is a no-op; a
  failed leg ends `FAILED`.
- **Crypto**: AES-256-GCM round-trip and tamper detection; the view key is never serialized.

Plus, for any new work: a test for the happy path and for each refusal the change introduces (bad input,
wrong role, wrong tenant, replay). Contract changes add `cargo test` cases. Never open a PR with failing
tests; never skip or delete a test to make CI pass.

---

## 9. Git workflow

- Issues and PRs live in the internal repo. Work an issue per `auto-dev.md`: branch from `develop` with
  `gh issue develop <n> --base develop --checkout` (one issue per branch, in its own worktree), PR titled
  `Fix #<n>: <title>` with `Closes #<n>`, a `docs/features.md` entry, tests passing before the PR.
- Small, meaningful commits. No unrelated changes in a PR.
- Never auto-merge; a human merges after review.
- **No AI attribution**: no `Co-Authored-By:` trailer or "Generated with …" line naming an AI tool in
  commits, PRs, issues or comments. Commit as the repo's configured git user.
- Branch flow: feature branch → `develop` → `staging` (promoted after testing). `develop` must stay green.

---

## 10. Deployment and operations

Details: `docs/deployment.md`, `docs/deploy/railway.md`, `docs/deploy/staging-checklist.md`.

- **Railway**, Nixpacks builder: `web` (`railway.web.json`: build, pre-deploy `pnpm release` → migrations,
  start `pnpm start`, health check `/api/health`), `worker` (`railway.worker.json`: `pnpm worker:prod`, no
  inbound port), plus Postgres, Redis and MinIO. `homepage/` deploys as `trexure-landing`.
- **Both `web` and `worker` deploy from the same branch** (`staging` for app.trexure.xyz), so the worker
  never runs code newer than the database schema.
- Promote `develop` → `staging` only after the checks pass, and in an order that keeps the live app
  working (e.g. deploy a new contract and switch `ZK_CONTRACT_ID` before promoting code that calls it).
- `/api/health` reports db, redis, worker heartbeat and the SPP rail; keep it cheap and unauthenticated,
  and never include secrets in it.
- Give the `worker` a least-privilege database role via its own `DATABASE_URL`.
- `RUN_SEED_ONCE=true` only on a first deploy; remove it afterwards.
