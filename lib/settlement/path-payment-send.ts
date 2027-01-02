/**
 * Path-payment client, part 2: send through Stellar's built-in exchange (#290).
 *
 * Builds, signs and submits one `PathPaymentStrictSend`: exactly `sendAmount`
 * leaves the source, and at least `destMin` must arrive or the network refuses
 * the whole operation. Quotes come from `path-payment.ts`; choosing `destMin`
 * is the caller's job. Testnet only: the transaction is signed for the testnet
 * passphrase, so no other network accepts it.
 *
 * A transaction is submitted once and never resubmitted here. When Horizon
 * gives no clear answer (timeout, lost connection, 5xx) the payment may still
 * have been applied, so it is looked up by hash; if that does not settle it,
 * `PathPaymentOutcomeUnknownError` carries the hash and callers must not pay again
 * before checking it. `lookupPathPayment` does that check later.
 *
 * Payments from one source take turns with everything else that account signs
 * (see lib/stellar/signer-lock.ts), so this needs Redis.
 */
import {
  Account,
  Asset,
  BASE_FEE,
  Keypair,
  Networks,
  Operation,
  StrKey,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import { AppError } from "../http/problem";
import { assetLabel, parseAsset, plainAmount, type SettlementAsset } from "./assets";
import { balanceStroops, horizonRequest, type HorizonBody } from "./horizon";
import { fromStroops, NoPathError, toStroops } from "./path-payment";

export type SendPathPaymentArgs = {
  /** Signs and pays; defaults to the operator key (STELLAR_SOURCE_SECRET). */
  source?: Keypair;
  sendAsset: SettlementAsset | string;
  /** Exact amount that leaves the source. */
  sendAmount: string;
  /** Recipient `G…` account; it must already trust `destAsset`. */
  destination: string;
  destAsset: SettlementAsset | string;
  /** The least that may arrive; below it nothing is sent. */
  destMin: string;
  /** Intermediate hops from the quote (empty = direct). */
  path?: SettlementAsset[];
};

export type PathPaymentResult = {
  txHash: string;
  ledger: number;
  /** Decimal string, 7 places. */
  sentAmount: string;
  /** What actually arrived, from the transaction result. Decimal string, 7 places. */
  receivedAmount: string;
};

export type SendOptions = {
  /** Horizon base URL; defaults to env.STELLAR_HORIZON_URL. */
  horizonUrl?: string;
  /** Injected for tests; defaults to global fetch. */
  fetchImpl?: typeof fetch;
  /**
   * Called with the signed transaction's hash just before it is submitted, so the
   * caller can store it first. If it throws, nothing is sent.
   */
  beforeSubmit?: (txHash: string) => Promise<void>;
  /** Delay between lookups after an unclear submission. Default 3 s. */
  pollIntervalMs?: number;
};

/** The source cannot cover the amount (plus its reserve and fee). */
export class UnderfundedError extends AppError {
  constructor(readonly account: string, sendAsset: SettlementAsset, amount: string) {
    super(
      422,
      "Insufficient balance",
      `The paying account cannot cover ${plainAmount(amount)} ${assetLabel(sendAsset)}, so nothing was sent.`,
    );
    this.name = "UnderfundedError";
  }
}

/** The exchange would have delivered less than `destMin`; nothing was sent. `txHash` is the refused transaction. */
export class UnderDestMinError extends AppError {
  constructor(destAsset: SettlementAsset, destMin: string, readonly txHash: string) {
    super(
      422,
      "Below minimum received",
      `The exchange would deliver less than ${plainAmount(destMin)} ${assetLabel(destAsset)}, so nothing was sent.`,
    );
    this.name = "UnderDestMinError";
  }
}

/** Refused for another reason; `code` is the network's or Horizon's own. Nothing was sent. */
export class PathPaymentRejectedError extends AppError {
  constructor(readonly code: string) {
    super(502, "Path payment refused", `The path payment was not made: ${code}.`);
    this.name = "PathPaymentRejectedError";
  }
}

/** Submitted, but not known to have succeeded or failed. Check `txHash` before paying again. */
export class PathPaymentOutcomeUnknownError extends AppError {
  readonly retryable = false;
  constructor(readonly txHash: string) {
    super(502, "Path payment outcome unknown", `Transaction ${txHash} was submitted but could not be confirmed.`);
    this.name = "PathPaymentOutcomeUnknownError";
  }
}

/** The network cannot apply the transaction later than this. */
const TX_VALID_SECONDS = 60;
/** Lookups go on this long past the validity: time for the last ledger to close and reach Horizon. */
const LOOKUP_MARGIN_SECONDS = 15;
/** Stellar's base reserve (0.5 XLM), held per account entry. */
const BASE_RESERVE = 5_000_000n;

const asAsset = (a: SettlementAsset | string): SettlementAsset => (typeof a === "string" ? parseAsset(a) : a);
const toSdkAsset = (a: SettlementAsset): Asset => (a.type === "native" ? Asset.native() : new Asset(a.code, a.issuer));

/** What the account can spend of `asset`: its balance less open offers, and for XLM less reserve and fee. */
function spendable(account: HorizonBody, asset: SettlementAsset): bigint {
  const lines = (account.balances ?? []) as Array<Record<string, unknown>>;
  const line = lines.find((l) =>
    asset.type === "native"
      ? l.asset_type === "native"
      : l.asset_code === asset.code && l.asset_issuer === asset.issuer,
  );
  if (!line) return 0n;
  const free = balanceStroops(line.balance) - balanceStroops(line.selling_liabilities);
  if (asset.type !== "native") return free;
  const count = (k: string) => BigInt(Number(account[k] ?? 0));
  const entries = 2n + count("subentry_count") + count("num_sponsoring") - count("num_sponsored");
  return free - entries * BASE_RESERVE - BigInt(BASE_FEE);
}

/** The transaction's outcome: the amount delivered, or the network's failure code. */
function decodeResult(resultXdr: string): { received: string } | { code: string } {
  const result = xdr.TransactionResult.fromXDR(resultXdr, "base64").result();
  const txCode = result.switch().name;
  if (txCode !== "txSuccess" && txCode !== "txFailed") return { code: txCode };
  const op = result.results()[0]!;
  if (op.switch().name !== "opInner") return { code: op.switch().name };
  const payment = op.tr().pathPaymentStrictSendResult();
  const opCode = payment.switch().name;
  if (opCode !== "pathPaymentStrictSendSuccess") return { code: opCode };
  return { received: fromStroops(BigInt(payment.success().last().amount().toString())) };
}

export async function sendPathPaymentStrictSend(
  args: SendPathPaymentArgs,
  opts: SendOptions = {},
): Promise<PathPaymentResult> {
  const sendAsset = asAsset(args.sendAsset);
  const destAsset = asAsset(args.destAsset);
  const sendAmount = fromStroops(toStroops(args.sendAmount));
  const destMin = fromStroops(toStroops(args.destMin));
  if (!StrKey.isValidEd25519PublicKey(args.destination)) {
    throw new AppError(422, "Invalid destination", "The destination is not a valid G… account.");
  }

  const source = args.source ?? Keypair.fromSecret((await import("../env")).env.STELLAR_SOURCE_SECRET);
  const base = (opts.horizonUrl ?? (await import("../env")).env.STELLAR_HORIZON_URL).replace(/\/$/, "");
  const fetchImpl = opts.fetchImpl ?? fetch;

  const { withSignerLock } = await import("../stellar/signer-lock");
  return withSignerLock(source.publicKey(), async () => {
    const account = await horizonRequest(fetchImpl, `${base}/accounts/${source.publicKey()}`);
    const sequence = account?.body?.sequence;
    if (account?.status === 404) throw new PathPaymentRejectedError("source account not found");
    if (account?.status !== 200 || typeof sequence !== "string") {
      throw new PathPaymentRejectedError("could not load the source account from Horizon");
    }
    // Checked here because the network does not report it reliably: for XLM the
    // transaction is held back (TRY_AGAIN_LATER) and Horizon answers 504, which
    // would look like an unknown outcome. An issuer can always send its own asset.
    const isIssuer = sendAsset.type !== "native" && sendAsset.issuer === source.publicKey();
    if (!isIssuer && spendable(account.body!, sendAsset) < toStroops(sendAmount)) {
      throw new UnderfundedError(source.publicKey(), sendAsset, sendAmount);
    }

    const tx = new TransactionBuilder(new Account(source.publicKey(), sequence), {
      fee: BASE_FEE,
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.pathPaymentStrictSend({
          sendAsset: toSdkAsset(sendAsset),
          sendAmount,
          destination: args.destination,
          destAsset: toSdkAsset(destAsset),
          destMin,
          path: (args.path ?? []).map(toSdkAsset),
        }),
      )
      .setTimeout(TX_VALID_SECONDS)
      .build();
    tx.sign(source);
    const txHash = tx.hash().toString("hex");

    const settle = (resultXdr: string, ledger: unknown): PathPaymentResult => {
      let outcome: ReturnType<typeof decodeResult>;
      try {
        outcome = decodeResult(resultXdr);
      } catch {
        // It may have been applied; an unreadable result must not look like a refusal.
        throw new PathPaymentOutcomeUnknownError(txHash);
      }
      if ("received" in outcome) {
        return { txHash, ledger: Number(ledger), sentAmount: sendAmount, receivedAmount: outcome.received };
      }
      switch (outcome.code) {
        case "pathPaymentStrictSendTooFewOffers":
          throw new NoPathError(sendAsset, destAsset, sendAmount, "strict-send");
        case "pathPaymentStrictSendUnderfunded":
        case "txInsufficientBalance":
          throw new UnderfundedError(source.publicKey(), sendAsset, sendAmount);
        case "pathPaymentStrictSendUnderDestmin":
          throw new UnderDestMinError(destAsset, destMin, txHash);
        default:
          throw new PathPaymentRejectedError(outcome.code);
      }
    };

    await opts.beforeSubmit?.(txHash);
    const sent = await horizonRequest(fetchImpl, `${base}/transactions`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({ tx: tx.toXDR() }).toString(),
    });
    if (sent?.status === 200 && typeof sent.body?.result_xdr === "string") {
      return settle(sent.body.result_xdr, sent.body.ledger);
    }
    // 408 is a timeout, so like a 5xx it says nothing about the outcome.
    if (sent && sent.status >= 400 && sent.status < 500 && sent.status !== 408) {
      const resultXdr = sent.body?.extras?.result_xdr;
      if (typeof resultXdr === "string") return settle(resultXdr, null);
      throw new PathPaymentRejectedError(String(sent.body?.title ?? `Horizon answered ${sent.status}`));
    }

    // Until the validity has passed, "not found" does not mean "will not be applied".
    const lookUntil = (Number(tx.timeBounds!.maxTime) + LOOKUP_MARGIN_SECONDS) * 1000;
    do {
      await new Promise((r) => setTimeout(r, opts.pollIntervalMs ?? 3_000));
      const found = await horizonRequest(fetchImpl, `${base}/transactions/${txHash}`);
      if (found?.status === 200 && typeof found.body?.result_xdr === "string") {
        return settle(found.body.result_xdr, found.body.ledger);
      }
    } while (Date.now() < lookUntil);
    throw new PathPaymentOutcomeUnknownError(txHash);
  });
}

/** What became of a path payment whose submission was unclear. */
export type PathPaymentLookup =
  | { status: "applied"; ledger: number; receivedAmount: string }
  /** Nothing moved, and nothing will: refused by the network, or expired without being applied. */
  | { status: "failed"; reason: string }
  /** Horizon cannot be asked, or its answer does not settle it yet. Ask again later. */
  | { status: "unavailable" };

/**
 * Look up a path payment by hash. `signedBefore` is a time by which it had been
 * signed: "not found" counts as "not applied" only once Horizon has a ledger
 * that closed after a transaction signed then would have expired.
 */
export async function lookupPathPayment(
  txHash: string,
  signedBefore: Date,
  opts: Pick<SendOptions, "horizonUrl" | "fetchImpl"> = {},
): Promise<PathPaymentLookup> {
  const base = (opts.horizonUrl ?? (await import("../env")).env.STELLAR_HORIZON_URL).replace(/\/$/, "");
  const fetchImpl = opts.fetchImpl ?? fetch;

  // Before the lookup: a ledger read afterwards could have closed in between.
  const ledgers = await horizonRequest(fetchImpl, `${base}/ledgers?order=desc&limit=1`);
  const found = await horizonRequest(fetchImpl, `${base}/transactions/${txHash}`);
  if (found?.status === 200 && typeof found.body?.result_xdr === "string") {
    const outcome = decodeResult(found.body.result_xdr);
    return "received" in outcome
      ? { status: "applied", ledger: Number(found.body.ledger), receivedAmount: outcome.received }
      : { status: "failed", reason: outcome.code };
  }
  const latest = (ledgers?.body?._embedded as { records?: Array<{ closed_at?: string }> } | undefined)?.records?.[0];
  const closedAt = Date.parse(latest?.closed_at ?? "");
  const expired = closedAt > signedBefore.getTime() + TX_VALID_SECONDS * 1000; // false when closedAt is NaN
  return found?.status === 404 && expired ? { status: "failed", reason: "expired" } : { status: "unavailable" };
}
