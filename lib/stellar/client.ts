import "server-only";

import {
  rpc,
  Address,
  Keypair,
  Contract,
  nativeToScVal,
  scValToNative,
} from "@stellar/stellar-sdk";
import { env } from "../env";
import { logger } from "../log";
import { submitContractCall } from "./submit";
import { AppError } from "../http/problem";
import { IntentAlreadyRecordedError, isAlreadyRecordedError } from "./contract-errors";

/** Shared Soroban RPC server (testnet). */
const server = new rpc.Server(env.STELLAR_RPC_URL, {
  allowHttp: env.STELLAR_RPC_URL.startsWith("http://"),
});

const sourceKeypair = (): Keypair => Keypair.fromSecret(env.STELLAR_SOURCE_SECRET);

/**
 * The platform operator's public key: the account `buildAndSubmitPrivatePayment`
 * passes as `sender` (#285). The watcher accepts only events recorded by it.
 */
export const operatorAddress = (): string => sourceKeypair().publicKey();

/**
 * Build, server-sign (STELLAR_SOURCE_SECRET) and submit a Soroban private-payment tx.
 * The contract requires the sender's authorization (#285). The sender is the
 * platform operator account — the same account that is the transaction source —
 * so the source-account authorization from simulation satisfies `require_auth`
 * and the tx signature covers it. The intentId — the reconciliation join key —
 * is the second argument; the contract publishes an event
 * (topics=(intentId,), data=(sender, commitment)) that watch-onchain confirms
 * against. Soroban transactions reject classic memos, so none is attached (#30).
 * Returns the testnet tx hash, settling ledger, and the ZK contract id used, and
 * only once the network has applied the transaction (see submit.ts).
 */
export async function buildAndSubmitPrivatePayment(args: {
  intentId: string;
  amount: string;
  sourceAsset: string;
  /** The payment's proofHash — recorded on-chain as the event payload (#31). */
  commitment: string;
}): Promise<{ txHash: string; ledger: number; contractId: string }> {
  const contractId = env.ZK_CONTRACT_ID;
  const keypair = sourceKeypair();
  const contract = new Contract(contractId);

  const operation = contract.call(
    "shielded_transfer",
    // #285: the operator is the sender (decision recorded on the issue).
    new Address(keypair.publicKey()).toScVal(),
    nativeToScVal(args.intentId, { type: "string" }),
    nativeToScVal(args.amount, { type: "string" }),
    nativeToScVal(args.sourceAsset, { type: "string" }),
    nativeToScVal(args.commitment, { type: "string" }),
  );

  // Simulation runs the contract, so a repeated intent is refused before
  // anything is sent, with a typed error (#287).
  const { txHash, ledger } = await submitContractCall({
    server, keypair, operation, label: "shielded_transfer",
  }).catch((err: unknown) => {
    if (isAlreadyRecordedError(err)) {
      logger.warn({ intentId: args.intentId }, "intent already recorded on-chain; not resubmitting");
      throw new IntentAlreadyRecordedError(args.intentId);
    }
    throw err;
  });

  logger.info({ intentId: args.intentId, txHash, ledger }, "stellar private payment submitted");
  return { txHash, ledger, contractId };
}

/** About 11 hours of ledgers; one getEvents call scans at most about 10,000. */
const RECENT_LEDGERS = 8_000;

/**
 * Where to start looking for a transaction in an unknown ledger: `notBefore` when
 * it is known to be no older than that, otherwise about 11 hours back. Never
 * earlier than what the RPC still has.
 */
export async function recentStartLedger(notBefore?: number | null): Promise<number> {
  const { latestLedger, oldestLedger } = await server.getHealth();
  return Math.max(oldestLedger, notBefore ?? latestLedger - RECENT_LEDGERS);
}

/**
 * The ledger that applied `txHash`, or null when the network knows no successful
 * transaction with that hash. Throws a 503 when the network cannot be asked.
 */
export async function appliedInLedger(txHash: string): Promise<number | null> {
  const got = await server.getTransaction(txHash).catch((err: unknown) => {
    logger.warn({ txHash, err }, "could not look the transaction up");
    throw new AppError(503, "Network unavailable", "An earlier attempt could not be checked, so nothing was sent. Please try again in a minute.");
  });
  return got.status === "SUCCESS" ? got.ledger : null;
}

/**
 * Wrap Soroban RPC getEvents for a contract/topic from a starting ledger up to
 * the latest one. One call scans at most about 10,000 ledgers, so an older start
 * is read page by page.
 * The topic filter is the intentId as an XDR-encoded ScVal string (the RPC
 * matches base64 ScVals, not raw text). The event value decodes to the
 * commitment the contract recorded — mapped to the reconciliation shape
 * [{txHash, ledger, proofHash, sender?}].
 *
 * Two value shapes are accepted, so the watcher keeps working across the
 * contract switch (#285):
 *   - `commitment`             — contracts deployed before #285
 *   - `[sender, commitment]`   — contracts with sender authorization
 */
export async function getContractEvents(args: {
  contractId: string;
  topic: string;
  startLedger: number;
}): Promise<Array<{ txHash: string; ledger: number; proofHash: string; sender?: string }>> {
  const filters: rpc.Api.EventFilter[] = [
    {
      type: "contract",
      contractIds: [args.contractId],
      topics: [[nativeToScVal(args.topic, { type: "string" }).toXDR("base64")]],
    },
  ];
  let res = await server.getEvents({ startLedger: args.startLedger, filters });
  const events = [...(res.events ?? [])];
  const { latestLedger } = res;
  // The cursor's first part holds the ledger scanned up to, in its high 32 bits.
  while (res.cursor && Number(BigInt(res.cursor.split("-")[0]!) >> 32n) < latestLedger) {
    const { cursor } = res;
    res = await server.getEvents({ cursor, filters });
    events.push(...(res.events ?? []));
    if (res.cursor === cursor) break; // no progress: the RPC has nothing further
  }

  return events.map((e: { txHash: string; ledger: number; value: unknown }) => {
    // Let a decode failure (or an unexpected non-string shape) propagate rather than
    // swallowing it into "[object Object]" — the contract records a string commitment,
    // so anything else is SDK/RPC shape drift the watcher should retry, not persist as
    // a corrupted proofHash.
    const decoded: unknown = scValToNative(e.value as Parameters<typeof scValToNative>[0]);
    if (typeof decoded === "string") {
      return { txHash: e.txHash, ledger: e.ledger, proofHash: decoded };
    }
    if (
      Array.isArray(decoded) &&
      decoded.length === 2 &&
      typeof decoded[0] === "string" &&
      typeof decoded[1] === "string"
    ) {
      return { txHash: e.txHash, ledger: e.ledger, proofHash: decoded[1], sender: decoded[0] };
    }
    throw new Error(
      `getContractEvents: expected string commitment or [sender, commitment], got ${typeof decoded} for tx ${e.txHash}`,
    );
  });
}

/**
 * Testnet-only helper: fund an account via Friendbot so it can pay fees.
 * Used by the seed/dev bootstrap; not called on the request path.
 */
export async function fundWithFriendbot(publicKey: string): Promise<void> {
  const url = `https://friendbot.stellar.org/?addr=${encodeURIComponent(publicKey)}`;
  const res = await fetch(url);
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Friendbot funding failed (${res.status}): ${body}`);
  }
  logger.info({ publicKey }, "funded testnet account via friendbot");
}
