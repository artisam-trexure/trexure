import "server-only";

import { BASE_FEE, Networks, TransactionBuilder, type Keypair, type rpc, type xdr } from "@stellar/stellar-sdk";
import { AppError } from "../http/problem";
import { logger } from "../log";
import { withSignerLock } from "./signer-lock";

/** The network cannot apply a transaction later than this after it is built. */
const VALID_SECONDS = 60;
/** Lookups go on this long past the validity: time for the last ledger to close and reach the RPC. */
const LOOKUP_MARGIN_MS = 15_000;
/** Rebuilds after a stale sequence number (something outside this code used the account). */
const MAX_BUILDS = 3;

/** The transaction expired without being applied, so it never will be. Safe to try again. */
export class TransactionNotAppliedError extends AppError {
  constructor(readonly txHash: string) {
    super(503, "Not sent", "The Stellar network did not accept this in time. Nothing was sent. Please try again.");
    this.name = "TransactionNotAppliedError";
  }
}

/** Sent, but the network could not be asked what happened. Check `txHash` before sending again. */
export class TransactionOutcomeUnknownError extends AppError {
  constructor(readonly txHash: string) {
    super(502, "Result unknown", `Transaction ${txHash} was sent but could not be confirmed. Check it before trying again.`);
    this.name = "TransactionOutcomeUnknownError";
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Build, simulate, sign and submit one contract call, and wait until the
 * network has applied it. Submissions from the same account queue up (see
 * signer-lock.ts). Returns only for an applied transaction: a call that was
 * turned away, failed or expired throws, so callers never record one as sent.
 * Errors from simulation are passed on unchanged.
 */
export async function submitContractCall(args: {
  server: rpc.Server;
  keypair: Keypair;
  operation: xdr.Operation;
  /** For logs and error messages, e.g. "ShieldedPool.deposit". */
  label: string;
  /** Delay between retries and lookups. Default 1 s. */
  pollMs?: number;
}): Promise<{ txHash: string; ledger: number }> {
  const { server, keypair, operation, label, pollMs = 1000 } = args;
  return withSignerLock(keypair.publicKey(), async () => {
    for (let build = 1; ; build++) {
      const account = await server.getAccount(keypair.publicKey());
      const draft = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
        .addOperation(operation)
        .setTimeout(VALID_SECONDS)
        .build();
      const validUntil = Date.now() + VALID_SECONDS * 1000;
      const tx = await server.prepareTransaction(draft);
      tx.sign(keypair);

      // TRY_AGAIN_LATER means it was not taken. Sending the same signed
      // transaction again is safe: the network applies it at most once.
      let sent: rpc.Api.SendTransactionResponse | null;
      for (;;) {
        sent = await server.sendTransaction(tx).catch((err: unknown) => {
          logger.warn({ label, err }, "no answer to the submission; looking the transaction up");
          return null;
        });
        if (sent?.status !== "TRY_AGAIN_LATER" || Date.now() >= validUntil) break;
        await sleep(pollMs);
      }
      const txHash = sent?.hash ?? tx.hash().toString("hex");
      if (sent?.status === "ERROR") {
        const code = sent.errorResult?.result().switch().name ?? "unknown";
        if (code === "txBadSeq" && build < MAX_BUILDS) {
          logger.warn({ label, build }, "stale sequence number; rebuilding");
          await sleep(pollMs);
          continue;
        }
        logger.error({ label, code }, "stellar submission rejected");
        throw new Error(`${label} submission rejected (${code})`);
      }

      // Looked up even after TRY_AGAIN_LATER to the end: an earlier attempt that
      // got no answer may have been taken.
      let expired = false;
      do {
        const got = await server.getTransaction(txHash).catch(() => null);
        if (got?.status === "SUCCESS") return { txHash, ledger: got.ledger };
        if (got?.status === "FAILED") {
          logger.error({ label, txHash }, "stellar tx failed on-chain");
          throw new Error(`${label} ${txHash} failed on-chain`);
        }
        // Not found, and the RPC has already seen a ledger that closed after the validity ended.
        expired = got !== null && got.latestLedgerCloseTime * 1000 > validUntil;
        if (!expired) await sleep(pollMs);
      } while (!expired && Date.now() < validUntil + LOOKUP_MARGIN_MS);
      logger.error({ label, txHash, expired }, "stellar tx not confirmed");
      throw expired ? new TransactionNotAppliedError(txHash) : new TransactionOutcomeUnknownError(txHash);
    }
  });
}
