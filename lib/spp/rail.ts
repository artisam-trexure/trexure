import "server-only";

import { rpc, xdr, Address, Contract } from "@stellar/stellar-sdk";

import { env } from "@/lib/env";
import { AppError } from "@/lib/http/problem";
import { logger } from "@/lib/log";
import { redisConnection } from "@/lib/queue";
import { runSpp, sppNotes, operatorIdentity, type SppNote, type SppIdentity } from "./cli";

/**
 * The SPP implementation of the two things the pool-wallet payout spine does
 * (#268, epic #266): put value into the pool (deposit) and pay it out to a
 * public address (withdraw). Both act as the platform operator identity, whose
 * notes ARE the pool balance — an SPP withdraw spends whichever operator notes
 * cover the amount (2-in/2-out with change), so deposits and withdrawals are
 * not 1:1 on-chain. We still deposit per payout row for the audit trail.
 *
 * CLI result contract (fixtures in `__fixtures__/deposit.json`): `deposit`,
 * `transfer` and `withdraw` print `[{ "txHash": "…" }]`. The CLI does NOT
 * return the ledger or the spent nullifier; the ledger is read back from RPC
 * (`getTransaction`), and the new note's commitment from `spp notes`.
 */

export type SppDepositResult = {
  txHash: string;
  ledger: number;
  /** `null` when the deposit confirmed but the new note could not be identified (logged; money is in the operator balance either way). */
  commitment: string | null;
  explorerUrl: string;
};
export type SppWithdrawResult = { txHash: string; ledger: number; explorerUrl: string };

const explorerUrl = (txHash: string) => `https://stellar.expert/explorer/testnet/tx/${txHash}`;

type TxResult = Array<{ txHash: string }>;

function txHashOf(result: unknown, op: string): string {
  const hash = Array.isArray(result) ? (result as TxResult)[0]?.txHash : undefined;
  if (!hash || !/^[0-9a-f]{64}$/.test(hash)) {
    throw new AppError(502, "SPP rail error", `spp ${op} returned no transaction hash`);
  }
  return hash;
}

/**
 * Ledger of a confirmed tx, read back from Soroban RPC. BEST-EFFORT and never
 * throws: by the time we have a tx hash the CLI has already confirmed the
 * transaction, so an RPC hiccup here must not be reported as a failed payout
 * (a caller would roll back a claim whose money already moved). `0` means
 * "unknown" and is logged so a 0 on a leg is traceable.
 */
export async function ledgerOf(txHash: string): Promise<number> {
  try {
    const server = new rpc.Server(env.STELLAR_RPC_URL, { allowHttp: env.STELLAR_RPC_URL.startsWith("http:") });
    for (let i = 0; i < 10; i++) {
      const got = await server.getTransaction(txHash);
      if (got.status === rpc.Api.GetTransactionStatus.SUCCESS) return got.ledger ?? 0;
      if (got.status === rpc.Api.GetTransactionStatus.FAILED) {
        // The CLI reported success; RPC says failed. Record 0 and shout — never silently.
        logger.error({ txHash }, "spp.tx.rpc_reports_failed");
        return 0;
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
  } catch (err) {
    logger.warn({ txHash, err: err instanceof Error ? err.message : String(err) }, "spp.tx.ledger_lookup_failed");
    return 0;
  }
  logger.warn({ txHash }, "spp.tx.ledger_unknown");
  return 0;
}

// ---------------------------------------------------------------------------
// Serialisation. One `--data-dir` is one SQLite wallet + indexer; two proofs
// against it at once is unsupported. In-process mutex for the common case,
// plus a Redis lock so the web process and the worker (separate Node
// processes sharing the operator) never overlap.
// ---------------------------------------------------------------------------

const chains = new Map<string, Promise<void>>();
const LOCK_KEY = (alias: string) => `spp:op:${alias}`;
const LOCK_TTL_MS = 180_000;

async function withOperatorLock<T>(fn: () => Promise<T>, alias: string = env.SPP_ACCOUNT_ALIAS): Promise<T> {
  // One chain per identity: tenant A's proof need not wait for tenant B's (#278).
  const prev = chains.get(alias) ?? Promise.resolve();
  let release!: () => void;
  chains.set(alias, new Promise<void>((r) => (release = r)));
  await prev;
  try {
    const token = `${process.pid}-${Date.now()}-${Math.random()}`;
    const deadline = Date.now() + LOCK_TTL_MS;
    while ((await redisConnection.set(LOCK_KEY(alias), token, "PX", LOCK_TTL_MS, "NX")) !== "OK") {
      if (Date.now() > deadline) throw new AppError(503, "SPP rail busy", "Another SPP operation is still running; retry shortly.");
      await new Promise((r) => setTimeout(r, 500));
    }
    try {
      return await fn();
    } finally {
      // Release only our own lock (compare-and-delete).
      await redisConnection.eval(
        `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`,
        1,
        LOCK_KEY(alias),
        token,
      );
    }
  } finally {
    release();
  }
}

/** Exported for tests. */
export const _internal = { withOperatorLock };

/** Serialise work on one identity (alias): its wallet is one SQLite DB, and provisioning must not race (#278). */
export const withIdentityLock = <T>(alias: string, fn: () => Promise<T>): Promise<T> => withOperatorLock(fn, alias);

// ---------------------------------------------------------------------------

/**
 * Deposit `amountXlm` (decimal string) from the operator's public balance into
 * the SPP pool. Returns the tx + the commitment of the note it created, found
 * as the newest unspent operator note whose ledger is the deposit's ledger.
 */
export async function sppDeposit(amountXlm: string, identity: SppIdentity = operatorIdentity()): Promise<SppDepositResult> {
  return withOperatorLock(async () => {
    const before = await sppNotes({ unspent: true, identity });
    const seen = new Set(before.notes.map((n) => n.commitment));

    const result = await runSpp<TxResult>(["deposit", env.SPP_POOL_CONTRACT_ID, amountXlm], { account: identity.account, dataDir: identity.dataDir, signAs: identity.signAs });
    const txHash = txHashOf(result, "deposit");
    const ledger = await ledgerOf(txHash);

    // The money has moved at this point. Identifying the new note is
    // bookkeeping — best-effort, never a reason to fail the deposit.
    let commitment: string | null = null;
    try {
      const after = await sppNotes({ unspent: true, identity });
      const created = after.notes.filter((n) => !seen.has(n.commitment) && n.pool_contract_id === env.SPP_POOL_CONTRACT_ID);
      commitment = pickDepositNote(created, ledger)?.commitment ?? null;
      if (!commitment) logger.error({ txHash, ledger, created: created.length }, "spp.deposit.note_not_found");
    } catch (err) {
      logger.error({ txHash, ledger, err: err instanceof Error ? err.message : String(err) }, "spp.deposit.note_lookup_failed");
    }
    logger.info({ txHash, ledger, commitment }, "spp.deposit.ok");
    return { txHash, ledger, commitment, explorerUrl: explorerUrl(txHash) };
  }, identity.account);
}

/** Prefer the note created at the deposit's ledger; fall back to the single new note. Exported for tests. */
export function pickDepositNote(created: SppNote[], ledger: number): SppNote | undefined {
  return created.find((n) => n.created_at_ledger === ledger) ?? (created.length === 1 ? created[0] : undefined);
}

/** Pay `amountXlm` from the operator's pool notes to the public `recipient` (G…). */
export async function sppWithdraw(args: { amountXlm: string; recipient: string; timeoutMs?: number; identity?: SppIdentity }): Promise<SppWithdrawResult> {
  const identity = args.identity ?? operatorIdentity();
  return withOperatorLock(async () => {
    const result = await runSpp<TxResult>(
      ["withdraw", env.SPP_POOL_CONTRACT_ID, args.amountXlm, "--to", args.recipient],
      { account: identity.account, dataDir: identity.dataDir, signAs: identity.signAs, timeoutMs: args.timeoutMs },
    );
    const txHash = txHashOf(result, "withdraw");
    const ledger = await ledgerOf(txHash);
    logger.info({ txHash, ledger }, "spp.withdraw.ok"); // never the recipient
    return { txHash, ledger, explorerUrl: explorerUrl(txHash) };
  }, identity.account);
}

// ---------------------------------------------------------------------------
// Private transfer (#269). When the recipient has onboarded to SPP and
// registered their keys in the public-key registry, `spp transfer --to G…`
// creates a note FOR THEM inside the pool — nothing lands on the public
// ledger until they choose to withdraw. Fully private at both ends.
// ---------------------------------------------------------------------------

export type SppTransferResult = { txHash: string; ledger: number; explorerUrl: string };

/**
 * Is `address` registered in SPP's public-key registry? A pure RPC read of the
 * contract's persistent `Registration(Address)` entry — no CLI, ~100 ms.
 * Throws on RPC failure; callers decide whether to fall back to a withdraw.
 */
export async function sppIsRegistered(address: string): Promise<boolean> {
  const server = new rpc.Server(env.STELLAR_RPC_URL, { allowHttp: env.STELLAR_RPC_URL.startsWith("http:") });
  const key = xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Contract(env.SPP_REGISTRY_CONTRACT_ID).address().toScAddress(),
      key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Registration"), new Address(address).toScVal()]),
      durability: xdr.ContractDataDurability.persistent(),
    }),
  );
  const res = await server.getLedgerEntries(key);
  return res.entries.length > 0;
}

/** Private transfer of `amountXlm` from the operator's pool notes to the recipient's SPP keys (looked up by G… address). */
export async function sppTransfer(args: { amountXlm: string; recipient: string; timeoutMs?: number; identity?: SppIdentity }): Promise<SppTransferResult> {
  const identity = args.identity ?? operatorIdentity();
  return withOperatorLock(async () => {
    const result = await runSpp<TxResult>(
      ["transfer", env.SPP_POOL_CONTRACT_ID, args.amountXlm, "--to", args.recipient],
      { account: identity.account, dataDir: identity.dataDir, signAs: identity.signAs, timeoutMs: args.timeoutMs },
    );
    const txHash = txHashOf(result, "transfer");
    const ledger = await ledgerOf(txHash);
    logger.info({ txHash, ledger }, "spp.transfer.ok"); // never the recipient
    return { txHash, ledger, explorerUrl: explorerUrl(txHash) };
  }, identity.account);
}
