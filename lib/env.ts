import "server-only";
import { config as loadDotenv } from "dotenv";
import { z } from "zod";
import { StrKey } from "@stellar/stellar-sdk";
import { MAX_SLIPPAGE_BPS, MIN_SLIPPAGE_BPS } from "./settlement/slippage";

// Next.js loads .env for the app, but standalone entrypoints (worker, prisma
// seed, tests) need it loaded explicitly. Safe to call repeatedly.
loadDotenv();

const boolFromString = z
  .enum(["true", "false"])
  .transform((v) => v === "true");

const base64Key32 = z.string().refine(
  (v) => {
    try {
      return Buffer.from(v, "base64").length === 32;
    } catch {
      return false;
    }
  },
  { message: "MASTER_ENCRYPTION_KEY must be 32 bytes encoded as base64" },
);

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  APP_URL: z.string().url(),

  DATABASE_URL: z.string().url(),
  SHADOW_DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),

  SESSION_COOKIE_NAME: z.string().min(1),
  MASTER_ENCRYPTION_KEY: base64Key32,
  CSRF_SECRET: z.string().min(32),

  STELLAR_NETWORK: z.literal("testnet"),
  STELLAR_RPC_URL: z.string().url(),
  STELLAR_HORIZON_URL: z.string().url(),
  STELLAR_SOURCE_SECRET: z.string().min(1),
  ZK_CONTRACT_ID: z.string().min(1),
  // Issuer of the USDC the settlement leg quotes and pays in (#286). Default is
  // Circle's testnet USDC; mainnet is out of scope for the sprint.
  SETTLEMENT_USDC_ISSUER: z
    .string()
    .refine((v) => StrKey.isValidEd25519PublicKey(v), {
      message: "SETTLEMENT_USDC_ISSUER must be a G… account id",
    })
    .default("GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5"),
  // How much less than the quoted amount a settlement may deliver, in basis
  // points (#320). 100 = 1%: a 100 USDC payment never settles below 99 USDC.
  SETTLEMENT_MAX_SLIPPAGE_BPS: z
    .string()
    .regex(/^\d+$/, "SETTLEMENT_MAX_SLIPPAGE_BPS must be a whole number of basis points")
    .transform(Number)
    .refine((v) => v >= MIN_SLIPPAGE_BPS && v <= MAX_SLIPPAGE_BPS, {
      message: `SETTLEMENT_MAX_SLIPPAGE_BPS must be from ${MIN_SLIPPAGE_BPS} to ${MAX_SLIPPAGE_BPS} (100 = 1%)`,
    })
    .default(100),
  // Settle USDC payments with a real path payment (#321): the operator swaps XLM
  // and the USDC goes to SETTLEMENT_ACCOUNT. Off by default: it moves value.
  ENABLE_USDC_SETTLEMENT: boolFromString.default(false),
  // The platform's testnet account that receives settled USDC, standing in for
  // the payout provider. Public address only; its secret never reaches the app.
  // Create it with scripts/settlement/setup-settlement-account.mjs.
  SETTLEMENT_ACCOUNT: z
    .string()
    .refine((v) => StrKey.isValidEd25519PublicKey(v), { message: "SETTLEMENT_ACCOUNT must be a G… account id" })
    .optional(),
  // ZK proving mode for `shield` (#46). "live" generates a REAL Groth16 proof
  // (snarkjs BLS12-381, local — no network) and stores a real-commitment
  // proofHash that verify-proof can check on-chain; "fallback" uses the labeled
  // AES-wrap path (offline/CI escape hatch) which never fakes verification.
  // Defaults to "live" so user-created payments carry a real commitment too,
  // not just the seed. Live proving needs the zk/artifacts/* (present); if they
  // are missing at runtime, `shield` catches and falls back with a clear log.
  ZK_PROVING: z.enum(["live", "fallback"]).default("live"),
  // Submit a REAL shielded_transfer testnet tx for the seeded/signup sample
  // payment's on-chain leg (#45). Defaults OFF so `docker compose up && pnpm
  // db:seed` and CI seeding work offline with a placeholder leg. Enable only
  // with a funded STELLAR_SOURCE_SECRET; if the real submit fails, the seed
  // falls back to the placeholder leg with a clear log (never hard-fails).
  SEED_ONCHAIN: boolFromString.default(false),

  ANCHOR_PROVIDER: z.enum(["mock-anchor", "xendit"]),
  // Webhook HMAC keys (#143 H1). ANCHOR_CALLBACK_TOKEN is the fallback/global
  // key; the dedicated per-provider secrets are optional. All require >= 32
  // chars so a 1-char HMAC key can't slip through.
  ANCHOR_CALLBACK_TOKEN: z.string().min(32),
  XENDIT_CALLBACK_TOKEN: z.string().min(32).optional(),
  CHAIN_WEBHOOK_SECRET: z.string().min(32).optional(),
  ENABLE_MOCK_ANCHOR: boolFromString,
  // Email delivery for batch claim links (#81). Mirrors the anchor mock|real
  // toggle: "mock" logs + records the message (CI stays offline); "resend" is a
  // NotImplemented stub until a real provider is wired. Both default so no new
  // env var is required to run/deploy.
  EMAIL_PROVIDER: z.enum(["mock", "resend"]).default("mock"),
  EMAIL_FROM: z.string().min(1).default("Trexure <noreply@trexure.example>"),
  // Product analytics (#291). Server-side PostHog capture, off by default. The
  // project key is PostHog's public project key (phc_…); host is the region's
  // ingestion host (US https://us.i.posthog.com, EU https://eu.i.posthog.com).
  ENABLE_ANALYTICS: boolFromString.default(false),
  POSTHOG_KEY: z.string().regex(/^phc_[A-Za-z0-9]+$/, "POSTHOG_KEY must be a PostHog project key (phc_…)").optional(),
  POSTHOG_HOST: z.string().url().default("https://us.i.posthog.com"),
  // User and workspace ids that objected to analytics (#327), separated by commas.
  ANALYTICS_EXCLUDED_IDS: z
    .string()
    .default("")
    .transform((v) => v.split(",").map((id) => id.trim()).filter(Boolean)),
  // Masked session replay for signed-in users who accept it (#327). Also needs
  // POSTHOG_KEY, and replay switched on in the PostHog project.
  ENABLE_SESSION_REPLAY: boolFromString.default(false),
  // Gate for brand-new payment submission (#32). Defaults ON now that the
  // shielded_transfer contract is deployed (#31/#36) and the create→SETTLED
  // loop runs end-to-end on testnet (#40). Set "false" as a deploy-time kill
  // switch if the on-chain leg regresses.
  ENABLE_NEW_PAYMENTS: boolFromString.default(true),
  // Gate for the "Private on-chain transfer" pool rail (#65). Defaults OFF —
  // it's a separate, self-contained rail (real XLM deposit→withdraw via the
  // ShieldedPool, #59). When off, /pool routes 404 and nothing else changes.
  ENABLE_POOL_RAIL: boolFromString.default(false),
  // Deployed ShieldedPool contract (P5, #64). Defaults to the demo deployment
  // recorded in zk/pool-deploy.json; override per environment.
  POOL_CONTRACT_ID: z.string().min(1).default("CBBCE2VKW3252CKATGTJJTV3OEUJ4CALXUO2ODY3LL6JUY5I2SRNETJX"),

  // Stellar Private Payments rail (#266, spike #223). Master gate; defaults OFF.
  // When on, the app shells out to the `spp` CLI (JSON mode) as a single
  // platform operator identity whose Stellar secret derives the SPP privacy
  // keys — server-side custody by design. Every path has a default so a
  // deployment needs only the flag (+ the operator setup script) to opt in.
  ENABLE_SPP_RAIL: boolFromString.default(false),
  SPP_BIN: z.string().min(1).default("spp"),
  SPP_DATA_DIR: z.string().min(1).default(".spp/data"),
  SPP_STELLAR_CONFIG_DIR: z.string().min(1).default(".spp/stellar"),
  // The release binary's built-in default is a GitHub-runner path, so the
  // circuits dir MUST always be passed explicitly (learned in the #223 spike).
  SPP_CIRCUITS_DIR: z.string().min(1).default("~/.local/share/stellar-private-payments/circuits"),
  SPP_ACCOUNT_ALIAS: z.string().min(1).default("trexure-op"),
  // Testnet native-XLM pool (policy `blocklist` only — no ASP approval needed).
  SPP_POOL_CONTRACT_ID: z.string().min(1).default("CD2W5LURL6GXAJTZVADMRVZPXIZTTPJH5TBMMQ5G4A6XPCMUJ2OHXZ4L"),
  // #278: fund each tenant's pool notes from its OWN Stellar identity (one
  // keypair per tenant, secret encrypted at rest + registered as a `stellar
  // keys` alias) instead of the single platform operator. Off by default —
  // existing rows keep the identity that funded them either way.
  SPP_PER_TENANT_IDENTITIES: boolFromString.default(false),
  // SPP public-key registry (address book: G… → note + encryption keys). Read
  // directly via RPC to decide transfer-vs-withdraw at payout time (#269).
  SPP_REGISTRY_CONTRACT_ID: z.string().min(1).default("CBLPKFROCJVAD33GEYNIJJSTHTBGEXQSWIUMUJZ3BRB4AO5A7RY5Z7EA"),
  // Event archive that bypasses the ~7-day RPC retention window; without one
  // every spp command fails RPC_SYNC_GAP. Self-hosted variant is #270.
  SPP_BOOTNODE_URL: z.string().url().default("https://bootnode.dev-nethermind.xyz"),

  // Treasury Float Yield (#161). Master gate for the yield feature — idle tenant
  // balance swept into a yield-bearing asset between funding and disbursement.
  // Defaults OFF; when off nothing sweeps and no yield surfaces (P1 foundation).
  ENABLE_YIELD: boolFromString.default(false),
  // Yield-bearing asset code (Figure's YLDS on Stellar). Per-tenant YieldConfig
  // may override; this is the platform default.
  YIELD_ASSET_CODE: z.string().min(1).default("YLDS"),

  S3_ENDPOINT: z.string().url(),
  S3_REGION: z.string().min(1),
  S3_ACCESS_KEY_ID: z.string().min(1),
  S3_SECRET_ACCESS_KEY: z.string().min(1),
  S3_BUCKET: z.string().min(1),
  S3_FORCE_PATH_STYLE: boolFromString,
}).refine((v) => !v.ENABLE_USDC_SETTLEMENT || v.SETTLEMENT_ACCOUNT !== undefined, {
  path: ["SETTLEMENT_ACCOUNT"],
  message: "SETTLEMENT_ACCOUNT is required when ENABLE_USDC_SETTLEMENT is true",
});

const parsed = EnvSchema.safeParse(process.env);

if (!parsed.success) {
  // Flatten without printing values (no secret leakage), then fail fast.
  const issues = parsed.error.issues
    .map((i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`)
    .join("\n");
  throw new Error(`Invalid environment configuration:\n${issues}`);
}

export const env = parsed.data;
export type Env = typeof env;
